'use strict';
/**
 * CollabCanvas server: static file hosting + WebSocket transport.
 *
 * Deliberately thin — all board state lives in server/room.js and all
 * message validation in shared/protocol.js. This file only:
 *   1. serves public/ and shared/protocol.js over HTTP,
 *   2. upgrades connections to WebSocket (the `ws` package),
 *   3. routes validated messages into rooms and broadcasts the results,
 *   4. heartbeats connections so dead sockets leave their room promptly.
 *
 * Run:  npm install && npm start        (PORT env var, default 3000)
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const { parseMessage } = require('../shared/protocol');
const { RoomManager } = require('./room');

const PORT = Number(process.env.PORT) || 3000;
const ROOT = path.join(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  // The browser loads the exact same validation module the server uses.
  const file = urlPath === '/shared/protocol.js'
    ? path.join(ROOT, 'shared', 'protocol.js')
    : path.join(PUBLIC_DIR, urlPath === '/' ? 'index.html' : urlPath);

  // Path-traversal guard: resolved file must stay under public/ (or be the
  // one shared module above).
  const inPublic = file.startsWith(PUBLIC_DIR + path.sep);
  const isShared = file === path.join(ROOT, 'shared', 'protocol.js');
  if (!inPublic && !isShared) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404).end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
});

const rooms = new RoomManager();
const wss = new WebSocketServer({ server, maxPayload: 256 * 1024 });

function send(ws, obj) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(obj));
}

function broadcast(room, obj, exceptWs) {
  for (const client of wss.clients) {
    if (client !== exceptWs && client.roomId === room.id) send(client, obj);
  }
}

wss.on('connection', (ws) => {
  ws.id = crypto.randomUUID();
  ws.roomId = null;
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (raw) => {
    const parsed = parseMessage(raw.toString());
    if (!parsed.ok) { send(ws, { type: 'error', error: parsed.error }); return; }
    const msg = parsed.value;

    if (msg.type === 'ping') { send(ws, { type: 'pong' }); return; }

    if (msg.type === 'join') {
      if (ws.roomId) leaveCurrentRoom(ws);
      const room = rooms.getOrCreate(msg.room);
      const member = room.join(ws.id, msg.name, msg.color);
      ws.roomId = room.id;
      // Snapshot = full stroke log + presence. This is also the reconnect
      // path: a dropped client rejoins and replays the log to resync.
      send(ws, { type: 'welcome', clientId: ws.id, ...room.snapshot() });
      broadcast(room, { type: 'member-joined', member }, ws);
      return;
    }

    if (!ws.roomId) { send(ws, { type: 'error', error: 'join a room first' }); return; }
    const room = rooms.get(ws.roomId);
    if (!room) { send(ws, { type: 'error', error: 'room no longer exists' }); return; }

    switch (msg.type) {
      case 'stroke': {
        const r = room.addStroke(ws.id, msg.stroke);
        if (!r.ok) { send(ws, { type: 'error', error: r.error }); return; }
        broadcast(room, { type: 'stroke', stroke: r.stroke }); // echo to author too: server copy is canonical
        break;
      }
      case 'undo': {
        const r = room.undo(ws.id);
        if (!r.ok) { send(ws, { type: 'error', error: r.error }); return; }
        broadcast(room, { type: 'undo', strokeId: r.strokeId, authorId: ws.id });
        break;
      }
      case 'clear': {
        const r = room.clear(ws.id);
        if (!r.ok) { send(ws, { type: 'error', error: r.error }); return; }
        broadcast(room, { type: 'clear', authorId: ws.id });
        break;
      }
      case 'cursor': {
        // Presence is ephemeral: relayed, never stored in the stroke log.
        broadcast(room, { type: 'cursor', clientId: ws.id, x: msg.x, y: msg.y }, ws);
        break;
      }
    }
  });

  function leaveCurrentRoom(socket) {
    const room = rooms.leave(socket.roomId, socket.id);
    if (room) broadcast(room, { type: 'member-left', clientId: socket.id }, socket);
    socket.roomId = null;
  }

  ws.on('close', () => { if (ws.roomId) leaveCurrentRoom(ws); });
  ws.on('error', () => { /* close handler performs cleanup */ });
});

// Heartbeat: terminate sockets that stop answering pings so their presence
// cursor does not linger in the room forever.
const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 30_000);
wss.on('close', () => clearInterval(heartbeat));

if (require.main === module) {
  server.listen(PORT, () => {
    console.log('CollabCanvas listening on http://localhost:' + PORT);
  });
}

module.exports = { server, rooms };
