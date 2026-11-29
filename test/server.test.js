'use strict';
// Prueba de red real: servidor HTTP + WebSocket con varios clientes.
const test = require('node:test');
const assert = require('node:assert/strict');
const WebSocket = require('ws');
const { createServer } = require('../server');

function client(port, room, clientId) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const c = { ws, last: null, welcome: null, waiters: [] };
    ws.on('message', (d) => {
      const m = JSON.parse(d.toString());
      if (m.t === 'welcome') { c.welcome = m; resolve(c); }
      if (m.t === 'state') c.last = m;
      c.waiters = c.waiters.filter((w) => !w(m));
    });
    ws.on('open', () => ws.send(JSON.stringify({ t: 'join', room, clientId })));
    ws.on('error', reject);
  });
}
const send = (c, m) => c.ws.send(JSON.stringify(m));
const until = (c, pred, ms = 3000) => new Promise((res, rej) => {
  const to = setTimeout(() => rej(new Error('timeout')), ms);
  c.waiters.push((m) => { if (m.t === 'state' && pred(m)) { clearTimeout(to); res(m); return true; } return false; });
});

test('servidor real: archivos, salas por link, roles y sincronía', async () => {
  const { server, wss } = createServer();
  await new Promise((r) => server.listen(0, r));
  const port = server.address().port;
  try {
    for (const p of ['/', '/client.js', '/style.css', '/vendor/phaser.min.js', '/healthz']) {
      const r = await fetch(`http://127.0.0.1:${port}${p}`);
      assert.equal(r.status, 200, p);
    }
    assert.equal((await fetch(`http://127.0.0.1:${port}/../package.json`)).status, 404);

    const cs = [];
    for (let i = 0; i < 5; i++) cs.push(await client(port, 'abc123'));
    const other = await client(port, 'otra-sala');
    assert.deepEqual(cs.map((c) => c.welcome.you.role), ['player', 'player', 'player', 'player', 'spectator']);
    assert.equal(other.welcome.you.role, 'player', 'otra sala es independiente');
    assert.equal(other.welcome.you.slot, 0);

    // el jugador 1 se mueve; todos (incluido el espectador) lo ven igual
    const start = (await until(cs[4], () => true)).s.chefs.find((c) => c.slot === 0);
    send(cs[0], { t: 'input', dx: 1, dy: 0 });
    await new Promise((r) => setTimeout(r, 120));
    send(cs[0], { t: 'input', dx: 0, dy: 0 });
    const seen = await until(cs[4], (m) => m.s.chefs.find((c) => c.slot === 0).x !== start.x);
    const x = seen.s.chefs.find((c) => c.slot === 0).x;
    assert.ok(x > start.x);
    // el espectador intenta mover: no pasa nada
    send(cs[4], { t: 'input', dx: -1, dy: 0 });
    await new Promise((r) => setTimeout(r, 300));
    const chefs = cs[0].last.s.chefs;
    assert.equal(chefs.find((c) => c.slot === 0).x, x);

    // el jugador 2 se desconecta: tras la reserva el espectador hereda el chef 2
    cs[1].ws.close();
    // (espera real de la reserva de 8 s)
    const promoted = until(cs[4], (m) => m.you.role === 'player', 12000);
    const m = await promoted;
    assert.equal(m.you.slot, 1);

    // empezar partida
    send(cs[0], { t: 'start', level: 1 });
    const st = await until(cs[2], (mm) => mm.s.phase === 'playing');
    assert.equal(st.s.level, 1);
    assert.equal(st.s.orders.length, 2);
    for (const c of [...cs, other]) c.ws.terminate();
  } finally {
    for (const ws of wss.clients) ws.terminate();
    await new Promise((r) => server.close(r));
  }
});
