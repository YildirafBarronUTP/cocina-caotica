'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Room, RESERVE_MS } = require('../server/room');

function makeRoom() {
  let t = 1000;
  const clock = { now: () => t, advance: (ms) => { t += ms; } };
  const room = new Room('sala', { now: clock.now, seed: 1 });
  const fake = () => { const msgs = []; return { msgs, send: (s) => msgs.push(JSON.parse(s)), last: () => msgs[msgs.length - 1] }; };
  return { room, clock, fake };
}
const roles = (room, ids) => ids.map((id) => room.role(id));

test('los primeros 4 juegan con chefs distintos; el 5º y 6º son espectadores', () => {
  const { room, fake } = makeRoom();
  const ids = [];
  for (let i = 0; i < 6; i++) ids.push(room.join(fake().send));
  const r = roles(room, ids);
  assert.deepEqual(r.map((x) => x.role), ['player', 'player', 'player', 'player', 'spectator', 'spectator']);
  assert.deepEqual(r.slice(0, 4).map((x) => x.slot), [0, 1, 2, 3]);
  assert.equal(new Set(room.slots).size, 4, 'cada slot tiene un dueño distinto');
});

test('un espectador no puede mover ni usar ningún chef', () => {
  const { room, fake } = makeRoom();
  const ids = [];
  for (let i = 0; i < 5; i++) ids.push(room.join(fake().send));
  const spec = ids[4];
  const before = JSON.stringify([...room.game.chefs.values()].map((c) => [c.x, c.y, c.fx, c.fy, c.held]));
  room.handle(spec, { t: 'input', dx: 1, dy: 0 });
  room.handle(spec, { t: 'interact' });
  room.handle(spec, { t: 'work', on: true });
  room.handle(spec, { t: 'start', level: 1 });
  for (let i = 0; i < 20; i++) room.tick(50);
  const after = JSON.stringify([...room.game.chefs.values()].map((c) => [c.x, c.y, c.fx, c.fy, c.held]));
  assert.equal(after, before);
  assert.equal(room.game.phase, 'lobby');
});

test('cada jugador solo controla SU chef', () => {
  const { room, fake } = makeRoom();
  const a = room.join(fake().send);
  const b = room.join(fake().send);
  const ca = room.game.chefs.get(0), cb = room.game.chefs.get(1);
  const bPos = [cb.x, cb.y];
  room.handle(a, { t: 'input', dx: 1, dy: 0 });
  room.tick(50);
  room.handle(a, { t: 'input', dx: 0, dy: 0 });
  assert.deepEqual([cb.x, cb.y], bPos);
  assert.notDeepEqual([ca.x, ca.y], [room.game.spawns[0].x, room.game.spawns[0].y]);
});

test('si un jugador se va, su lugar se reserva unos segundos y luego pasa al espectador más antiguo', () => {
  const { room, clock, fake } = makeRoom();
  const ids = [];
  for (let i = 0; i < 6; i++) ids.push(room.join(fake().send));
  room.leave(ids[1]);
  room.tick(50);
  assert.equal(room.role(ids[4]).role, 'spectator', 'reservado todavía');
  assert.equal(room.game.chefs.get(1).occupied, false, 'chef libre');
  clock.advance(RESERVE_MS + 1);
  room.tick(50);
  assert.deepEqual([room.role(ids[4]).role, room.role(ids[4]).slot], ['player', 1]);
  assert.equal(room.role(ids[5]).role, 'spectator');
  assert.equal(room.game.chefs.get(1).occupied, true);
});

test('recargar la página (mismo clientId) recupera el mismo chef', () => {
  const { room, fake } = makeRoom();
  const ids = [];
  for (let i = 0; i < 5; i++) ids.push(room.join(fake().send));
  const cid = room.role(ids[2]).clientId;
  room.game.chefs.get(2).held = { kind: 'plate', dirty: false, contents: [] };
  room.leave(ids[2]);
  room.tick(50);
  const again = room.join(fake().send, cid);
  assert.deepEqual([room.role(again).role, room.role(again).slot], ['player', 2]);
  assert.equal(room.game.chefs.get(2).held.kind, 'plate', 'conserva lo que tenía en la mano');
  assert.equal(room.role(ids[4]).role, 'spectator');
});

test('dos pestañas con el mismo clientId NO comparten chef', () => {
  const { room, fake } = makeRoom();
  const a = room.join(fake().send);
  const cid = room.role(a).clientId;
  const b = room.join(fake().send, cid);
  assert.notEqual(room.role(b).clientId, cid);
  assert.notEqual(room.role(b).slot, room.role(a).slot);
});

test('"dejar de jugar" libera el chef para el siguiente espectador; "unirme" toma un lugar libre', () => {
  const { room, fake } = makeRoom();
  const ids = [];
  for (let i = 0; i < 5; i++) ids.push(room.join(fake().send));
  room.handle(ids[0], { t: 'release' });
  assert.equal(room.role(ids[0]).role, 'spectator');
  assert.deepEqual([room.role(ids[4]).role, room.role(ids[4]).slot], ['player', 0]);
  room.tick(50);
  assert.equal(room.role(ids[0]).role, 'spectator', 'no vuelve solo');
  room.handle(ids[0], { t: 'claim' });
  assert.equal(room.role(ids[0]).role, 'spectator', 'no hay lugar');
  room.handle(ids[1], { t: 'release' });
  // el que pidió jugar (ids[0]) es el único espectador con ganas
  assert.deepEqual([room.role(ids[0]).role, room.role(ids[0]).slot], ['player', 1]);
});

test('máximo de jugadores configurable (2) y cada estado llega con el rol propio', () => {
  let t = 0;
  const room = new Room('x', { maxPlayers: 2, now: () => t });
  const boxes = [[], [], []];
  const ids = boxes.map((b) => room.join((s) => b.push(JSON.parse(s))));
  assert.deepEqual(ids.map((id) => room.role(id).role), ['player', 'player', 'spectator']);
  room.tick(50);
  const st = boxes.map((b) => b[b.length - 1]);
  assert.equal(st[0].t, 'state');
  assert.equal(st[0].you.slot, 0);
  assert.equal(st[1].you.slot, 1);
  assert.equal(st[2].you.role, 'spectator');
  assert.equal(st[2].room.spectators, 1);
  assert.equal(st[0].s.chefs.length, 2);
});

test('mensajes basura no rompen nada', () => {
  const { room, fake } = makeRoom();
  const a = room.join(fake().send, 'no-es-hex');
  for (const m of [null, 5, 'x', {}, { t: 'input', dx: 'a', dy: {} }, { t: 'start', level: 999 }, { t: 'start', level: -1 }, { t: '__proto__' }]) room.handle(a, m);
  room.tick(50);
  assert.equal(room.game.level, undefined);
  assert.ok(room.game.levelIndex >= 0);
});
