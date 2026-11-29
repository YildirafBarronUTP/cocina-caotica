'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Game, CHOP_MS, WASH_MS, COOK_MS, BURN_MS, DIRTY_RETURN_MS, MOVE_MS, makeIng, makePlate } = require('../server/game');
const { LEVELS, RECIPES } = require('../server/levels');

// Mapa de pruebas: el chef 1 aparece en (3,2) mirando hacia abajo.
const TEST_LEVEL = {
  name: 'test', recipes: ['salad', 'burger'], duration: 300000, orderEvery: 999999, plates: 2,
  rows: [
    '#########',
    '#TLMBXSR#',
    '#..1..2.#',
    '#C.....D#',
    '#X.....G#',
    '#W.3.4.P#',
    '#########',
  ],
};

function setup() {
  const g = new Game({ level: TEST_LEVEL, seed: 1, occupied: [0] });
  return { g, c: g.chefs.get(0) };
}
// Coloca al chef en (x,y) mirando hacia (fx,fy) sin pasar por la simulación
function place(c, x, y, fx, fy) { c.x = x; c.y = y; c.fx = fx; c.fy = fy; }
const run = (g, ms) => { for (let t = 0; t < ms; t += 50) g.tick(50); };
const up = [0, -1], down = [0, 1], left = [-1, 0], right = [1, 0];

test('agarrar de un cajón y soltar en el suelo, luego volver a agarrar', () => {
  const { g, c } = setup();
  place(c, 1, 2, ...up); // mirando el cajón de tomate (1,1)
  assert.equal(g.interact(0).action, 'take');
  assert.deepEqual([c.held.type, c.held.state], ['tomato', 'raw']);
  place(c, 2, 2, ...right); // mira (3,2) suelo
  assert.equal(g.interact(0).action, 'drop-floor');
  assert.equal(c.held, null);
  assert.equal(g.items[2][3].type, 'tomato');
  assert.equal(g.interact(0).action, 'pickup');
  assert.equal(c.held.type, 'tomato');
  assert.equal(g.items[2][3], null);
});

test('soltar un PLATO en el suelo y en la mesada (bug del streamer)', () => {
  const { g, c } = setup();
  place(c, 6, 2, ...[0, -1]); g.chefs.get(0).x = 7; c.fx = 0; c.fy = -1; // mira el estante (7,1)
  assert.equal(g.interact(0).action, 'take-plate');
  assert.equal(c.held.kind, 'plate');
  // al suelo
  place(c, 4, 3, ...down);
  assert.equal(g.interact(0).action, 'drop-floor');
  assert.equal(g.items[4][4].kind, 'plate');
  assert.equal(g.interact(0).action, 'pickup');
  // a la mesada
  place(c, 2, 3, ...left);
  assert.equal(g.interact(0).action, 'place');
  assert.equal(g.items[3][1].kind, 'plate');
  assert.equal(c.held, null);
  assert.equal(g.interact(0).action, 'pickup');
  assert.equal(c.held.kind, 'plate');
  // plato con comida también se puede soltar en suelo y mesada
  c.held.contents.push(Object.assign(makeIng('tomato'), { state: 'chopped' }));
  assert.equal(g.interact(0).action, 'place');
  assert.equal(g.items[3][1].contents.length, 1);
  assert.equal(g.interact(0).action, 'pickup');
  place(c, 4, 3, ...down);
  assert.equal(g.interact(0).action, 'drop-floor');
  assert.equal(g.items[4][4].contents[0].type, 'tomato');
});

test('soltar sobre la tabla y sobre un cajón (encima)', () => {
  const { g, c } = setup();
  c.held = makePlate();
  place(c, 1, 2, ...up); // cajón de tomate vacío: se puede apoyar encima
  assert.equal(g.interact(0).action, 'place');
  assert.equal(g.items[1][1].kind, 'plate');
  assert.equal(g.interact(0).action, 'pickup'); // y recuperarlo, en vez de sacar un tomate
  assert.equal(c.held.kind, 'plate');
  place(c, 2, 4, ...left); // tabla (1,4)
  assert.equal(g.interact(0).action, 'place');
  assert.equal(g.items[4][1].kind, 'plate');
});

test('no se puede soltar en pared, ni donde hay otro chef, ni en una mesada ocupada', () => {
  const { g, c } = setup();
  g.occupy(1);
  c.held = makeIng('tomato');
  place(c, 3, 2, ...up); // (3,1) es cajón M -> sí se puede. Probamos pared:
  place(c, 1, 3, ...down);  // fuera del mapa? (1,4) es tabla. Usamos pared real:
  place(c, 2, 2, 0, -1);    // (2,1) cajón L... buscamos pared:
  place(c, 4, 5, 0, 1);     // (4,6) pared
  assert.equal(g.interact(0).reason, 'wall');
  assert.ok(c.held, 'sigue en la mano');
  const other = g.chefs.get(1);
  place(other, 5, 4, 0, 1);
  place(c, 4, 4, ...right); // mira al chef 2
  assert.equal(g.interact(0).reason, 'chef-there');
  assert.ok(c.held);
  g.items[3][1] = makeIng('lettuce');
  place(c, 2, 3, ...left);
  assert.equal(g.interact(0).reason, 'occupied');
  assert.equal(c.held.type, 'tomato');
  assert.equal(g.items[3][1].type, 'lettuce');
});

test('cortar: solo en la tabla, con manos vacías, manteniendo trabajar', () => {
  const { g, c } = setup();
  g.items[4][1] = makeIng('tomato');
  place(c, 2, 4, ...left);
  g.setWork(0, true);
  run(g, CHOP_MS / 2);
  assert.equal(g.items[4][1].state, 'raw');
  assert.ok(g.items[4][1].chop > 0.4);
  g.setWork(0, false);
  run(g, CHOP_MS);
  assert.equal(g.items[4][1].state, 'raw', 'sin mantener no avanza');
  g.setWork(0, true);
  run(g, CHOP_MS / 2 + 100);
  assert.equal(g.items[4][1].state, 'chopped');
  // pan no se corta
  g.items[4][1] = makeIng('bread');
  run(g, CHOP_MS * 2);
  assert.equal(g.items[4][1].state, 'raw');
  // con algo en la mano no corta
  g.items[4][1] = makeIng('lettuce');
  c.held = makePlate();
  run(g, CHOP_MS * 2);
  assert.equal(g.items[4][1].state, 'raw');
  // en una mesada común no corta
  c.held = null;
  g.items[3][1] = makeIng('lettuce');
  place(c, 2, 3, ...left);
  run(g, CHOP_MS * 2);
  assert.equal(g.items[3][1].state, 'raw');
});

test('emplatar: plato en mano + ingrediente, ingrediente + plato en mesa, rechazos', () => {
  const { g, c } = setup();
  const chopped = (t) => Object.assign(makeIng(t), { state: 'chopped' });
  g.items[3][1] = chopped('tomato');
  c.held = makePlate();
  place(c, 2, 3, ...left);
  assert.equal(g.interact(0).action, 'plate-add');
  assert.equal(c.held.contents.length, 1);
  assert.equal(g.items[3][1], null);
  // dejo el plato y le agrego lechuga picada desde la mano
  assert.equal(g.interact(0).action, 'place');
  c.held = chopped('lettuce');
  assert.equal(g.interact(0).action, 'plate-add');
  assert.equal(c.held, null);
  assert.deepEqual(g.items[3][1].contents.map((i) => i.type), ['tomato', 'lettuce']);
  // crudo no entra
  c.held = makeIng('tomato');
  assert.equal(g.interact(0).reason, 'occupied');
  assert.equal(c.held.state, 'raw');
  // duplicado no entra
  c.held = chopped('tomato');
  assert.equal(g.interact(0).reason, 'occupied');
  // plato sucio no acepta comida
  g.items[3][1] = makePlate(true);
  c.held = chopped('tomato');
  assert.equal(g.interact(0).reason, 'occupied');
  // pan crudo sí entra
  g.items[3][1] = makePlate();
  c.held = makeIng('bread');
  assert.equal(g.interact(0).action, 'plate-add');
});

test('sartén: carne picada se cocina en la hornalla y luego se quema', () => {
  const { g, c } = setup();
  place(c, 6, 2, ...up); // hornalla (6,1) con sartén
  assert.equal(g.items[1][6].kind, 'pan');
  c.held = makeIng('meat');
  assert.equal(g.interact(0).reason, 'occupied', 'carne cruda sin picar no va a la sartén');
  c.held.state = 'chopped';
  assert.equal(g.interact(0).action, 'pan-add');
  run(g, COOK_MS + 100);
  assert.equal(g.items[1][6].contents.state, 'cooked');
  run(g, BURN_MS + 100);
  assert.equal(g.items[1][6].contents.state, 'burnt');
});

test('sartén: solo la sartén va en la hornalla; emplatar desde la sartén en ambos sentidos', () => {
  const { g, c } = setup();
  place(c, 6, 2, ...up);
  assert.equal(g.interact(0).action, 'pickup'); // levanto la sartén
  assert.equal(c.held.kind, 'pan');
  const pan = c.held;
  c.held = makePlate();
  assert.equal(g.interact(0).reason, 'stove-needs-pan');
  c.held = pan;
  assert.equal(g.interact(0).action, 'place');
  // carne cocida en sartén + plato en mano
  g.items[1][6].contents = Object.assign(makeIng('meat'), { state: 'cooked', cook: 1 });
  c.held = makePlate();
  assert.equal(g.interact(0).action, 'plate-from-pan');
  assert.equal(c.held.contents[0].type, 'meat');
  assert.equal(g.items[1][6].contents, null);
  // sartén en mano + plato en mesa
  g.items[3][1] = makePlate();
  c.held = pan; g.items[1][6] = null;
  pan.contents = Object.assign(makeIng('meat'), { state: 'cooked', cook: 1 });
  place(c, 2, 3, ...left);
  assert.equal(g.interact(0).action, 'plate-from-pan');
  assert.equal(g.items[3][1].contents[0].type, 'meat');
  assert.equal(pan.contents, null);
  // quemada no se emplata
  pan.contents = Object.assign(makeIng('meat'), { state: 'burnt', cook: 3 });
  g.items[3][1] = makePlate();
  assert.equal(g.interact(0).reason, 'occupied');
  // sartén se puede dejar en el suelo
  place(c, 4, 3, ...down);
  assert.equal(g.interact(0).action, 'drop-floor');
});

test('sartén vacía en mano recoge carne picada de la mesa', () => {
  const { g, c } = setup();
  const pan = g.items[1][6]; g.items[1][6] = null; c.held = pan;
  g.items[3][1] = Object.assign(makeIng('meat'), { state: 'chopped' });
  place(c, 2, 3, ...left);
  assert.equal(g.interact(0).action, 'pan-add');
  assert.equal(pan.contents.type, 'meat');
  assert.equal(g.items[3][1], null);
});

test('basura: destruye ingredientes, vacía platos y sartenes pero NUNCA los destruye', () => {
  const { g, c } = setup();
  place(c, 6, 4, ...right); // basura (7,4)
  c.held = makeIng('tomato');
  assert.equal(g.interact(0).action, 'trash');
  assert.equal(c.held, null);
  c.held = makePlate();
  c.held.contents.push(Object.assign(makeIng('tomato'), { state: 'chopped' }));
  assert.equal(g.interact(0).action, 'trash-contents');
  assert.equal(c.held.kind, 'plate');
  assert.equal(c.held.contents.length, 0);
  assert.equal(g.interact(0).reason, 'nothing-to-trash');
  assert.equal(c.held.kind, 'plate');
  c.held = makePlate(true);
  assert.equal(g.interact(0).reason, 'nothing-to-trash');
  assert.ok(c.held.dirty);
});

test('entregar: pedido correcto suma puntos y vuelve un plato sucio; incorrecto se rechaza sin perder el plato', () => {
  const { g } = setup();
  g.start();
  const c = g.chefs.get(0);
  g.orders = [{ id: 99, recipe: 'salad', timeLeft: 60000, total: 60000 }];
  place(c, 6, 3, ...right); // entrega (7,3)
  const ch = (t) => Object.assign(makeIng(t), { state: 'chopped' });
  c.held = makePlate();
  c.held.contents.push(ch('tomato'));
  assert.equal(g.interact(0).reason, 'wrong-dish');
  assert.equal(c.held.contents.length, 1, 'el plato sigue en la mano');
  c.held.contents.push(ch('lettuce'));
  const before = g.score;
  assert.equal(g.interact(0).action, 'deliver');
  assert.equal(c.held, null);
  assert.equal(g.delivered, 1);
  assert.equal(g.score - before, RECIPES.salad.reward + 10);
  const ret = g.returns[0];
  const c0 = ret.count;
  run(g, DIRTY_RETURN_MS + 100);
  assert.equal(ret.count, c0 + 1);
  // plato vacío o ingrediente suelto no se entrega
  c.held = makePlate();
  assert.equal(g.interact(0).reason, 'not-a-dish');
  c.held = makeIng('tomato');
  assert.equal(g.interact(0).reason, 'not-a-dish');
});

test('lavar: plato sucio al fregadero, mantener trabajar, aparece limpio en el estante', () => {
  const { g, c } = setup();
  place(c, 6, 5, ...right); // ventanilla de sucios (7,5)
  g.returns[0].count = 1;
  assert.equal(g.interact(0).action, 'take-plate');
  assert.ok(c.held.dirty);
  // un plato limpio no va a la ventanilla
  place(c, 2, 5, ...left); // fregadero (1,5)
  assert.equal(g.interact(0).action, 'stack-dirty');
  const sink = g.station(1, 5);
  assert.equal(sink.count, 1);
  const rack = g.racks[0].count;
  g.setWork(0, true);
  run(g, WASH_MS + 100);
  assert.equal(sink.count, 0);
  assert.equal(g.racks[0].count, rack + 1);
  // plato limpio no va al fregadero
  c.held = makePlate();
  g.setWork(0, false);
  assert.equal(g.interact(0).reason, 'only-dirty');
  // volver a guardar plato limpio vacío en el estante
  place(c, 6, 2, ...[1, 0]); c.x = 7; c.y = 2; c.fx = 0; c.fy = -1;
  assert.equal(g.interact(0).action, 'stack-plate');
  assert.equal(g.racks[0].count, rack + 2);
});

test('movimiento: un toque mueve exactamente 1 casilla; mesadas y chefs bloquean; girar sin moverse', () => {
  const { g, c } = setup();
  g.occupy(1);
  const o = g.chefs.get(1);
  place(c, 3, 2, 0, 1);
  g.setInput(0, 1, 0); g.setInput(0, 0, 0); // toque rápido entre ticks
  g.tick(50);
  assert.deepEqual([c.x, c.y], [4, 2]);
  run(g, 500);
  assert.deepEqual([c.x, c.y], [4, 2], 'soltada la tecla no sigue');
  g.setInput(0, 0, -1); g.tick(50); g.setInput(0, 0, 0);
  assert.deepEqual([c.x, c.y, c.fx, c.fy], [4, 2, 0, -1], 'bloqueado por el cajón pero gira');
  place(o, 5, 2, 0, 1);
  g.setInput(0, 1, 0); run(g, 400); g.setInput(0, 0, 0);
  assert.deepEqual([c.x, c.y], [4, 2], 'otro chef bloquea');
  place(o, 5, 3, 0, 1);
  g.setInput(0, 1, 0); run(g, MOVE_MS * 2 + 10); g.setInput(0, 0, 0);
  assert.equal(c.x, 6, 'mantener avanza varias casillas');
  // los objetos en el suelo no bloquean
  g.items[2][5] = makeIng('tomato');
  place(c, 4, 2, 1, 0);
  g.setInput(0, 1, 0); g.tick(50); g.setInput(0, 0, 0);
  assert.equal(c.x, 5);
  // diagonal se reduce a un eje
  g.setInput(0, 1, 1);
  assert.deepEqual([c.dx, c.dy], [1, 0]);
});

test('pedidos: vencen, restan puntos, y siempre hay al menos un pedido', () => {
  const { g } = setup();
  g.start();
  assert.equal(g.orders.length, 2);
  g.score = 15;
  run(g, RECIPES.burger.time + 100);
  assert.ok(g.failed >= 2);
  assert.ok(g.score >= 0);
  assert.ok(g.orders.length >= 1);
});

test('fin de partida al terminar el tiempo; se ignoran entradas', () => {
  const { g } = setup();
  g.start();
  const c = g.chefs.get(0);
  run(g, TEST_LEVEL.duration + 100);
  assert.equal(g.phase, 'ended');
  const pos = [c.x, c.y];
  g.setInput(0, 1, 0); g.tick(50);
  assert.deepEqual([c.x, c.y], pos);
  assert.equal(g.interact(0).reason, 'no-chef');
});

test('chef libre (jugador se fue) conserva lo que tenía y no se mueve', () => {
  const { g, c } = setup();
  c.held = makePlate();
  g.setInput(0, 1, 0);
  g.vacate(0);
  run(g, 500);
  assert.equal(c.held.kind, 'plate');
  assert.equal(g.interact(0).reason, 'no-chef');
  g.occupy(0);
  assert.equal(g.chefs.get(0), c, 'el mismo chef vuelve a estar disponible');
});

test('todos los niveles son válidos y todas las estaciones son alcanzables', () => {
  for (const [i, lvl] of LEVELS.entries()) {
    const g = new Game({ level: i, seed: 1, occupied: [0, 1, 2, 3] });
    assert.equal(g.chefs.size, 4, `${lvl.name}: 4 chefs`);
    assert.ok(g.racks.length && g.returns.length, `${lvl.name}: estante y ventanilla`);
    // casillas de suelo alcanzables desde cualquier punto de aparición
    const reach = new Set();
    for (const sp of g.spawns) {
      const q = [sp];
      reach.add(`${sp.x},${sp.y}`);
      while (q.length) {
        const p = q.shift();
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const k = `${p.x + dx},${p.y + dy}`;
          if (!reach.has(k) && g.tile(p.x + dx, p.y + dy) === '.') { reach.add(k); q.push({ x: p.x + dx, y: p.y + dy }); }
        }
      }
    }
    const needed = new Set(['D', 'R', 'P', 'W', 'G', 'X']);
    for (const r of lvl.recipes) for (const it of RECIPES[r].items) {
      needed.add({ tomato: 'T', lettuce: 'L', meat: 'M', bread: 'B' }[it]);
      if (it === 'meat') needed.add('S');
    }
    for (let y = 0; y < g.h; y++) for (let x = 0; x < g.w; x++) {
      const t = g.tile(x, y);
      if (t === '.' || t === '#') continue;
      const ok = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => reach.has(`${x + dx},${y + dy}`));
      assert.ok(ok, `${lvl.name}: casilla ${t} en (${x},${y}) inalcanzable`);
      needed.delete(t);
    }
    assert.equal(needed.size, 0, `${lvl.name}: faltan estaciones ${[...needed]}`);
  }
});

test('se puede completar cada receta de cada nivel de punta a punta (bot)', () => {
  // Un bot "teletransportado" junto a cada estación ejecuta la receta real usando interact/work.
  for (const [li, lvl] of LEVELS.entries()) {
    for (const r of lvl.recipes) {
      const g = new Game({ level: li, seed: 2, occupied: [0] });
      g.start();
      g.orders = [{ id: 1, recipe: r, timeLeft: 99999, total: 99999 }];
      const c = g.chefs.get(0);
      const goTo = (ch) => {
        for (let y = 0; y < g.h; y++) for (let x = 0; x < g.w; x++) {
          if (g.tile(x, y) !== ch) continue;
          for (const [dx, dy] of [[0, 1], [0, -1], [1, 0], [-1, 0]]) {
            const fx = x + dx, fy = y + dy;
            if (g.tile(fx, fy) === '.' && !g.chefAt(fx, fy)) { c.x = fx; c.y = fy; c.fx = -dx; c.fy = -dy; return; }
          }
        }
        throw new Error('no hay ' + ch);
      };
      const goToFree = (ch) => { // estación de ese tipo sin objeto encima
        for (let y = 0; y < g.h; y++) for (let x = 0; x < g.w; x++) {
          if (g.tile(x, y) !== ch || g.items[y][x]) continue;
          for (const [dx, dy] of [[0, 1], [0, -1], [1, 0], [-1, 0]]) {
            const fx = x + dx, fy = y + dy;
            if (g.tile(fx, fy) === '.') { c.x = fx; c.y = fy; c.fx = -dx; c.fy = -dy; return; }
          }
        }
        throw new Error('no hay ' + ch + ' libre');
      };
      const expectOk = (res, what) => assert.ok(res.ok, `${lvl.name}/${r}: ${what} -> ${res.reason}`);
      // plato limpio a una mesada libre
      goTo('R'); expectOk(g.interact(0), 'tomar plato');
      goToFree('C'); expectOk(g.interact(0), 'apoyar plato');
      const plateSpot = { x: c.x + c.fx, y: c.y + c.fy };
      const backToPlate = () => { const k = [[0, 1], [0, -1], [1, 0], [-1, 0]].find(([dx, dy]) => g.tile(plateSpot.x + dx, plateSpot.y + dy) === '.'); c.x = plateSpot.x + k[0]; c.y = plateSpot.y + k[1]; c.fx = -k[0]; c.fy = -k[1]; };
      for (const ing of RECIPES[r].items) {
        const crate = { tomato: 'T', lettuce: 'L', meat: 'M', bread: 'B' }[ing];
        goTo(crate); expectOk(g.interact(0), 'sacar ' + ing);
        if (ing !== 'bread') {
          goToFree('X'); expectOk(g.interact(0), 'a la tabla');
          g.setWork(0, true); run(g, CHOP_MS + 100); g.setWork(0, false);
          expectOk(g.interact(0), 'levantar picado');
        }
        if (ing === 'meat') {
          goTo('S'); expectOk(g.interact(0), 'a la sartén');
          run(g, COOK_MS + 100);
          backToPlate(); g.interact(0); // (no tengo nada en la mano: levanto el plato)
          goTo('S'); expectOk(g.interact(0), 'servir de la sartén');
          backToPlate(); expectOk(g.interact(0), 'apoyar plato');
        } else {
          backToPlate(); expectOk(g.interact(0), 'emplatar ' + ing);
        }
      }
      backToPlate(); expectOk(g.interact(0), 'levantar plato');
      goTo('D'); expectOk(g.interact(0), 'entregar');
      assert.equal(g.delivered, 1, `${lvl.name}/${r}`);
    }
  }
});

test('fuzz: 4 chefs al azar durante mucho tiempo -> nada se pierde ni se rompe', () => {
  for (let li = 0; li < LEVELS.length; li++) {
    const g = new Game({ level: li, seed: 7 + li, occupied: [0, 1, 2, 3] });
    g.start();
    const plates = g.countPlates();
    const pans = g.countPans();
    let seed = 12345 + li;
    const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    for (let i = 0; i < 20000; i++) {
      const s = Math.floor(rnd() * 4);
      const r = rnd();
      if (r < 0.3) { const d = [[1, 0], [-1, 0], [0, 1], [0, -1], [0, 0]][Math.floor(rnd() * 5)]; g.setInput(s, d[0], d[1]); }
      else if (r < 0.55) g.interact(s);
      else if (r < 0.65) g.setWork(s, rnd() < 0.5);
      else if (r < 0.67) { g.vacate(s); g.occupy(s); }
      g.tick(50);
      if (g.phase === 'ended') g.start(li);
      assert.equal(g.countPlates(), plates, 'platos constantes');
      assert.equal(g.countPans(), pans, 'sartenes constantes');
      const pos = new Set();
      for (const c of g.chefs.values()) {
        assert.equal(g.tile(c.x, c.y), '.', 'chef sobre suelo');
        const k = `${c.x},${c.y}`;
        assert.ok(!pos.has(k), 'dos chefs en la misma casilla');
        pos.add(k);
      }
      JSON.stringify(g.snapshot());
    }
  }
});
