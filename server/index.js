'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const { Room } = require('./room');
const { TICK_MS } = require('./game');

const PUBLIC = path.join(__dirname, '..', 'public');
const STATIC = {
  '/': path.join(PUBLIC, 'index.html'),
  '/index.html': path.join(PUBLIC, 'index.html'),
  '/client.js': path.join(PUBLIC, 'client.js'),
  '/style.css': path.join(PUBLIC, 'style.css'),
  '/vendor/phaser.min.js': require.resolve('phaser/dist/phaser.min.js'),
};
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const MAX_ROOMS = 500;
const ROOM_IDLE_MS = 60000;
const MAX_PLAYERS = Math.max(1, Math.min(4, Number(process.env.MAX_PLAYERS) || 4));

function createServer() {
  const rooms = new Map();

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/healthz') { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('ok'); return; }
    const file = STATIC[url.pathname];
    if (!file || req.method !== 'GET') { res.writeHead(404); res.end('No encontrado'); return; }
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(500); res.end('Error'); return; }
      res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
      res.end(data);
    });
  });

  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 2048 });

  wss.on('connection', (ws) => {
    let room = null;
    let connId = null;
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    const send = (str) => { if (ws.readyState === ws.OPEN) ws.send(str); };

    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      if (!msg || typeof msg !== 'object') return;
      if (msg.t === 'join') {
        if (room) return; // una sala por conexión
        const id = String(msg.room || '').toLowerCase();
        if (!/^[a-z0-9-]{1,32}$/.test(id)) { ws.close(4000, 'sala inválida'); return; }
        room = rooms.get(id);
        if (!room) {
          if (rooms.size >= MAX_ROOMS) { ws.close(4001, 'servidor lleno'); return; }
          room = new Room(id, { maxPlayers: MAX_PLAYERS });
          rooms.set(id, room);
        }
        connId = room.join(send, msg.clientId, msg.name);
        return;
      }
      if (room) room.handle(connId, msg);
    });

    ws.on('close', () => { if (room) room.leave(connId); room = null; });
    ws.on('error', () => {});
  });

  // Bucle del juego: todas las salas avanzan juntas a 20 ticks/s
  let last = Date.now();
  const loop = setInterval(() => {
    const now = Date.now();
    const dt = Math.min(200, now - last); // si el servidor se trabó, no saltar demasiado
    last = now;
    for (const [id, room] of rooms) {
      if (room.conns.size === 0) {
        if (room.emptySince && now - room.emptySince > ROOM_IDLE_MS) rooms.delete(id);
        continue;
      }
      try { room.tick(dt); } catch (e) { console.error('Error en sala', id, e); }
    }
  }, TICK_MS);

  // Detecta conexiones muertas (importante detrás de proxies como Render)
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) { ws.terminate(); continue; }
      ws.isAlive = false;
      ws.ping();
    }
  }, 15000);

  server.on('close', () => { clearInterval(loop); clearInterval(heartbeat); });
  return { server, wss, rooms };
}

if (require.main === module) {
  const PORT = process.env.PORT || 3000;
  const { server } = createServer();
  server.listen(PORT, () => console.log(`Servidor listo en http://localhost:${PORT}`));
}

module.exports = { createServer };
