const http = require("http");
const { WebSocketServer } = require("ws");

const PORT = process.env.PORT || 8080;
const AUTH_TOKEN = process.env.AUTH_TOKEN || "";
const SNAP_COOLDOWN_MS = 1500;
const SNAP_TIMEOUT_MS = 8000;

const server = http.createServer((req, res) => {
  if (req.url && req.url.startsWith("/health")) {
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("OK");
    return;
  }
  res.writeHead(200, { "Content-Type": "text/plain" });
  res.end("ESP32 Relay running");
});

const wss = new WebSocketServer({ server });

let camSocket = null;
let matrixSocket = null;

let lastCamCmd = "led:off";
let lastMatrixCmd = "matrix:off";
let lastMatrixFrame = Array(256).fill("000000");

let snapInFlight = false;
let lastSnapAt = 0;
let snapTimer = null;
let lastPhotoBuffer = null;

const browsers = new Set();

function isAuthorized(req) {
  if (!AUTH_TOKEN) return true;
  const url = new URL(req.url || "/", "http://localhost");
  return url.searchParams.get("token") === AUTH_TOKEN;
}

function broadcastToBrowsers(payload, isBinary = false) {
  for (const client of browsers) {
    if (client.readyState === client.OPEN) {
      client.send(payload, { binary: isBinary });
    }
  }
}

function clearSnapLock() {
  snapInFlight = false;
  if (snapTimer) {
    clearTimeout(snapTimer);
    snapTimer = null;
  }
}

function sendMatrixSnapshot(ws) {
  if (ws.readyState !== ws.OPEN) return;
  ws.send(`matrix:frame:${lastMatrixFrame.join(",")}`);
  if (lastMatrixCmd.startsWith("matrix:brightness:")) {
    ws.send(lastMatrixCmd);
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

    ws.on("message", (data, isBinary) => {
      if (!isBinary) return;
      lastPhotoBuffer = Buffer.from(data);
      clearSnapLock();
      broadcastToBrowsers("camBusy:0");
      broadcastToBrowsers(lastPhotoBuffer, true);
    });

    ws.on("close", () => {
      if (camSocket === ws) camSocket = null;
      clearSnapLock();
      broadcastToBrowsers("camBusy:0");
      console.log("ESP32-CAM desconectado");
    });
    return;
  }

  if (url.pathname === "/matrix") {
    matrixSocket = ws;
    console.log("ESP32 Matrix conectado");
    sendMatrixSnapshot(ws);
    if (lastMatrixCmd === "matrix:rainbow" || lastMatrixCmd === "matrix:off") {
      ws.send(lastMatrixCmd);
    }

    ws.on("close", () => {
      if (matrixSocket === ws) matrixSocket = null;
      console.log("ESP32 Matrix desconectado");
    });
    return;
  }

  browsers.add(ws);
  ws.send(`state:${lastCamCmd}`);
  ws.send(`matrixState:${lastMatrixCmd}`);
  ws.send(`matrixFrame:${lastMatrixFrame.join(",")}`);
  ws.send(`camBusy:${snapInFlight ? 1 : 0}`);
  if (lastPhotoBuffer) {
    ws.send(lastPhotoBuffer, { binary: true });
  }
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

    if (cmd === "cam:snap") {
      const now = Date.now();
      if (!camSocket || camSocket.readyState !== camSocket.OPEN) {
        ws.send("camError:ESP32-CAM desconectado");
        return;
      }
      if (snapInFlight) {
        ws.send("camError:Camara ocupada, espera un momento");
        return;
      }
      if (now - lastSnapAt < SNAP_COOLDOWN_MS) {
        ws.send("camError:Espera un poco antes de otra captura");
        return;
      }

      snapInFlight = true;
      lastSnapAt = now;
      camSocket.send("cam:snap");
      broadcastToBrowsers("camBusy:1");

      snapTimer = setTimeout(() => {
        clearSnapLock();
        broadcastToBrowsers("camBusy:0");
        broadcastToBrowsers("camError:Tiempo agotado esperando la foto");
      }, SNAP_TIMEOUT_MS);
      return;
    }

    const pxMatch = cmd.match(/^matrix:px:(\d+),(\d+),#([0-9a-fA-F]{6})$/);
    if (pxMatch) {
      const x = Number(pxMatch[1]);
      const y = Number(pxMatch[2]);
      const hex = pxMatch[3].toLowerCase();
      if (x >= 0 && x < 16 && y >= 0 && y < 16) {
        lastMatrixFrame[y * 16 + x] = hex;
        lastMatrixCmd = "matrix:custom";
        if (matrixSocket && matrixSocket.readyState === matrixSocket.OPEN) {
          matrixSocket.send(cmd);
        }
        broadcastToBrowsers(`matrixPx:${x},${y},#${hex}`);
      }
      return;
    }

    if (cmd.startsWith("matrix:frame:")) {
      const parts = cmd.slice("matrix:frame:".length).split(",");
      if (parts.length === 256 && parts.every((p) => /^[0-9a-fA-F]{6}$/.test(p))) {
        lastMatrixFrame = parts.map((p) => p.toLowerCase());
        lastMatrixCmd = "matrix:custom";
        if (matrixSocket && matrixSocket.readyState === matrixSocket.OPEN) {
          matrixSocket.send(cmd);
        }
        broadcastToBrowsers(`matrixFrame:${lastMatrixFrame.join(",")}`);
      }
      return;
    }

    if (
      cmd === "matrix:off" ||
      cmd === "matrix:rainbow" ||
      /^matrix:fill:#[0-9a-fA-F]{6}$/.test(cmd) ||
      /^matrix:brightness:\d{1,3}$/.test(cmd)
    ) {
      if (cmd === "matrix:off") {
        lastMatrixFrame = Array(256).fill("000000");
      } else if (cmd.startsWith("matrix:fill:#")) {
        const hex = cmd.slice("matrix:fill:#".length).toLowerCase();
        lastMatrixFrame = Array(256).fill(hex);
      }
      lastMatrixCmd = cmd;
      if (matrixSocket && matrixSocket.readyState === matrixSocket.OPEN) {
        matrixSocket.send(cmd);
      }
      broadcastToBrowsers(`matrixState:${lastMatrixCmd}`);
      if (cmd === "matrix:off" || cmd.startsWith("matrix:fill:#")) {
        broadcastToBrowsers(`matrixFrame:${lastMatrixFrame.join(",")}`);
      }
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