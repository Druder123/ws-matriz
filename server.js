const http = require("http");
const { WebSocketServer } = require("ws");

const PORT = process.env.PORT || 8080;
const AUTH_TOKEN = process.env.AUTH_TOKEN || "";

const server = http.createServer((req, res) => {
  if (req.url && req.url.startsWith("/health")) {
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("OK");
    return;
  }
  res.writeHead(200, { "Content-Type": "text/plain" });
  res.end("ESP32 Relay (CAM LED + 16x16 Matrix) running");
});

const wss = new WebSocketServer({ server });

let camSocket = null;
let matrixSocket = null;

let lastCamCmd = "led:off";
let lastMatrixCmd = "matrix:off";
const browsers = new Set();

function isAuthorized(req) {
  if (!AUTH_TOKEN) return true;
  const url = new URL(req.url || "/", "http://localhost");
  return url.searchParams.get("token") === AUTH_TOKEN;
}

function broadcastToBrowsers(payload) {
  for (const client of browsers) {
    if (client.readyState === client.OPEN) {
      client.send(payload);
    }
  }
}

wss.on("connection", (ws, req) => {
  if (!isAuthorized(req)) {
    ws.close(1008, "Unauthorized");
    return;
  }

  const url = new URL(req.url || "/", "http://localhost");

  if (url.pathname === "/cam") {
    camSocket = ws;
    console.log("ESP32-CAM conectado");
    ws.send(lastCamCmd);

    ws.on("close", () => {
      if (camSocket === ws) camSocket = null;
      console.log("ESP32-CAM desconectado");
    });
    return;
  }

  if (url.pathname === "/matrix") {
    matrixSocket = ws;
    console.log("ESP32 Matrix conectado");
    ws.send(lastMatrixCmd);

    ws.on("close", () => {
      if (matrixSocket === ws) matrixSocket = null;
      console.log("ESP32 Matrix desconectado");
    });
    return;
  }

  browsers.add(ws);
  ws.send(`state:${lastCamCmd}`);
  ws.send(`matrixState:${lastMatrixCmd}`);
  console.log("Navegador conectado");

  ws.on("message", (raw) => {
    const cmd = raw.toString().trim();

    if (cmd === "led:on" || cmd === "led:off") {
      lastCamCmd = cmd;
      if (camSocket && camSocket.readyState === camSocket.OPEN) {
        camSocket.send(cmd);
      }
      broadcastToBrowsers(`state:${lastCamCmd}`);
      return;
    }

    if (
      cmd === "matrix:off" ||
      cmd === "matrix:rainbow" ||
      /^matrix:fill:#[0-9a-fA-F]{6}$/.test(cmd) ||
      /^matrix:brightness:\d{1,3}$/.test(cmd)
    ) {
      lastMatrixCmd = cmd;
      if (matrixSocket && matrixSocket.readyState === matrixSocket.OPEN) {
        matrixSocket.send(cmd);
      }
      broadcastToBrowsers(`matrixState:${lastMatrixCmd}`);
    }
  });

  ws.on("close", () => {
    browsers.delete(ws);
    console.log("Navegador desconectado");
  });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Relay listo en puerto ${PORT}`);
});