const http = require("http");
const { WebSocketServer } = require("ws");

const PORT = process.env.PORT || 8080;
const AUTH_TOKEN = process.env.AUTH_TOKEN || ""; // Opcional: pon un secreto en Render

const server = http.createServer((req, res) => {
  if (req.url === "/health") {
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("OK");
    return;
  }
  res.writeHead(200, { "Content-Type": "text/plain" });
  res.end("ESP32 LED WebSocket Relay running");
});

const wss = new WebSocketServer({ server });

let camSocket = null;
let lastCmd = "led:off";
const browsers = new Set();

function isAuthorized(req) {
  if (!AUTH_TOKEN) return true;
  const url = new URL(req.url || "/", "http://localhost");
  return url.searchParams.get("token") === AUTH_TOKEN;
}

wss.on("connection", (ws, req) => {
  if (!isAuthorized(req)) {
    ws.close(1008, "Unauthorized");
    return;
  }

  const url = new URL(req.url || "/", "http://localhost");

  if (url.pathname === "/cam") {
    camSocket = ws;
    console.log("ESP32 conectado");
    ws.send(lastCmd);

    ws.on("close", () => {
      if (camSocket === ws) camSocket = null;
      console.log("ESP32 desconectado");
    });
    return;
  }

  browsers.add(ws);
  ws.send(`state:${lastCmd}`);
  console.log("Navegador conectado");

  ws.on("message", (raw) => {
    const cmd = raw.toString().trim();
    if (cmd === "led:on" || cmd === "led:off") {
      lastCmd = cmd;
      if (camSocket && camSocket.readyState === camSocket.OPEN) {
        camSocket.send(cmd);
      }
      for (const client of browsers) {
        if (client.readyState === client.OPEN) {
          client.send(`state:${lastCmd}`);
        }
      }
    }
  });

  ws.on("close", () => {
    browsers.delete(ws);
    console.log("Navegador desconectado");
  });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Relay LED listo en puerto ${PORT}`);
});