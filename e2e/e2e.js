'use strict';
// Prueba de punta a punta en navegadores reales (Playwright, Chromium headless).
// Arranca el servidor con 2 jugadores máximo y abre 3 pestañas: 2 jugadores + 1 espectador.
// Uso: npm run test:e2e   (requiere: npm i -D playwright && npx playwright install chromium)
const { spawn } = require('child_process');
const path = require('path');
const assert = require('assert/strict');
const { chromium } = require('playwright');

const PORT = 3999;
const BASE = `http://127.0.0.1:${PORT}`;
const ROOM = 'e2e' + Date.now().toString(36);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'index.js')], {
    env: { ...process.env, PORT: String(PORT), MAX_PLAYERS: '2' }, stdio: 'inherit',
  });
  for (let i = 0; i < 50; i++) { try { if ((await fetch(BASE + '/healthz')).ok) break; } catch { /* aún no */ } await sleep(100); }

  const browser = await chromium.launch();
  const errors = [];
  const open = async (name) => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: name === 'A' ? 2 : 1 });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`${name}: ${m.text()}`); });
    await page.goto(`${BASE}/?sala=${ROOM}`);
    await page.waitForFunction(() => window.__cc && window.__cc.state && window.__cc.you);
    return page;
  };
  const you = (p) => p.evaluate(() => window.__cc.you);
  const st = (p) => p.evaluate(() => window.__cc.state);
  const chef = async (p, slot) => (await st(p)).chefs.find((c) => c.slot === slot);
  const key = async (p, k) => { await p.keyboard.press(k); await sleep(220); };
  const itemAt = async (p, x, y) => { const s = await st(p); const f = s.items.find((i) => i.x === x && i.y === y); return f ? f.item : null; };
  let n = 0;
  const ok = (msg) => console.log(`  ✓ ${++n}. ${msg}`);

  try {
    const A = await open('A');
    const B = await open('B');
    const C = await open('C');
    assert.equal((await you(A)).slot, 0); assert.equal((await you(B)).slot, 1); assert.equal((await you(C)).role, 'spectator');
    ok('2 jugadores con chefs distintos y el 3º entra como espectador');
    assert.match(await C.textContent('#you'), /mirando/);
    assert.equal(await A.inputValue('#link'), `${BASE}/?sala=${ROOM}`);
    ok('el espectador ve que está mirando y el link para invitar es correcto');

    // --- Chef Rojo (A) con teclado real ---
    let c = await chef(A, 0);
    assert.deepEqual([c.x, c.y], [3, 3]);
    await key(A, 'KeyW'); await key(A, 'KeyW');
    c = await chef(A, 0); assert.deepEqual([c.x, c.y, c.fx, c.fy], [3, 2, 0, -1]);
    ok('moverse con WASD; la mesada bloquea pero el chef gira');
    await key(A, 'ArrowLeft'); await key(A, 'ArrowUp'); await key(A, 'Space');
    c = await chef(A, 0); assert.equal(c.held.type, 'tomato');
    ok('agarrar un tomate del cajón (flechas + Espacio)');
    await key(A, 'KeyD'); await key(A, 'KeyW'); await key(A, 'Space');
    assert.equal((await itemAt(A, 3, 1)).type, 'tomato'); assert.equal((await chef(A, 0)).held, null);
    ok('soltar el tomate en la mesada');
    await key(A, 'Space'); await key(A, 'KeyS'); await key(A, 'Space');
    assert.equal((await itemAt(A, 3, 4)).type, 'tomato');
    assert.equal((await itemAt(B, 3, 4)).type, 'tomato');
    ok('levantarlo y soltarlo en el SUELO (y el otro jugador lo ve igual)');
    await key(A, 'Space');
    await key(A, 'KeyW');
    for (let i = 0; i < 4; i++) await key(A, 'KeyD');
    await key(A, 'KeyW'); await key(A, 'Space');
    assert.equal((await itemAt(A, 7, 1)).type, 'tomato');
    await A.keyboard.down('KeyE'); await sleep(2400); await A.keyboard.up('KeyE'); await sleep(100);
    assert.equal((await itemAt(A, 7, 1)).state, 'chopped');
    ok('cortar en la tabla manteniendo E');
    await key(A, 'Space');
    for (let i = 0; i < 4; i++) await key(A, 'KeyD');
    await key(A, 'KeyW'); await key(A, 'Space'); // tomate picado en mesada (11,1)
    assert.equal((await itemAt(A, 11, 1)).state, 'chopped');
    await key(A, 'KeyD'); await key(A, 'KeyW'); await key(A, 'Space');
    assert.equal((await chef(A, 0)).held.kind, 'plate');
    ok('tomar un plato limpio del estante');
    await key(A, 'KeyA'); await key(A, 'KeyW'); await key(A, 'Space');
    c = await chef(A, 0); assert.equal(c.held.contents[0].type, 'tomato');
    ok('emplatar: plato en mano + tomate picado en la mesada');
    await key(A, 'KeyS'); await key(A, 'Space');
    let it = await itemAt(A, 11, 4);
    assert.equal(it.kind, 'plate'); assert.equal(it.contents.length, 1); assert.equal((await chef(A, 0)).held, null);
    ok('soltar el PLATO con comida en el suelo (el bug del streamer)');
    await key(A, 'Space'); await key(A, 'KeyW'); await key(A, 'KeyW'); await key(A, 'Space');
    it = await itemAt(A, 11, 1);
    assert.equal(it.kind, 'plate'); assert.equal((await chef(A, 0)).held, null);
    ok('volver a levantarlo y soltarlo en una mesada');

    // --- Chef Azul (B) se mueve; A lo ve ---
    const b0 = await chef(A, 1);
    await key(B, 'KeyS');
    await A.waitForFunction((y) => window.__cc.state.chefs.find((c) => c.slot === 1).y === y + 1, b0.y);
    ok('el movimiento de un jugador se ve en la pantalla del otro');

    // --- El espectador no puede controlar nada ---
    const before = JSON.stringify((await st(A)).chefs.map((c) => [c.x, c.y, c.fx, c.fy]));
    await key(C, 'KeyD'); await key(C, 'KeyA'); await key(C, 'Space');
    await sleep(200);
    assert.equal(JSON.stringify((await st(A)).chefs.map((c) => [c.x, c.y, c.fx, c.fy])), before);
    ok('las teclas del espectador no mueven a ningún chef');

    await A.screenshot({ path: path.join(__dirname, 'captura-practica.png') });

    // --- B se va: el espectador hereda el Chef Azul ---
    await B.context().close();
    await C.waitForFunction(() => window.__cc.you.role === 'player', null, { timeout: 15000 });
    assert.equal((await you(C)).slot, 1);
    assert.match(await C.textContent('#you'), /Chef Azul/);
    ok('cuando un jugador se va, el espectador toma su chef (tras 8 s de reserva)');
    const cz = await chef(C, 1);
    await key(C, cz.x < 7 ? 'KeyD' : 'KeyA');
    assert.notEqual((await chef(C, 1)).x, cz.x);
    ok('y ahora sí puede controlarlo');

    // --- Empezar partida ---
    await A.click('#startBtn');
    await C.waitForFunction(() => window.__cc.state.phase === 'playing');
    assert.equal(await C.locator('.order').count(), 2);
    ok('empezar la partida: ambos ven los 2 primeros pedidos');
    await sleep(500);
    await A.screenshot({ path: path.join(__dirname, 'captura-partida.png') });

    assert.deepEqual(errors, [], 'sin errores en consola');
    ok('sin errores de JavaScript en ninguna pestaña');
    console.log(`\nE2E OK (${n} comprobaciones)`);
  } finally {
    await browser.close();
    srv.kill();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
