'use strict';
// Lógica pura del juego (sin red). El servidor es la única fuente de verdad:
// los clientes solo envían intenciones (dirección, interactuar, trabajar).
const { LEVELS, RECIPES } = require('./levels');

const TICK_MS = 50;
const MOVE_MS = 140;          // tiempo entre pasos al mantener una dirección
const CHOP_MS = 2000;
const WASH_MS = 2000;
const COOK_MS = 6000;         // crudo picado -> cocido
const BURN_MS = 7000;         // cocido -> quemado
const DIRTY_RETURN_MS = 4000; // tras entregar, vuelve un plato sucio
const MAX_PLATE = 3;
const MAX_ORDERS = 4;
const EXPIRE_PENALTY = 10;
const MAX_SLOTS = 4;

const CRATES = { T: 'tomato', L: 'lettuce', M: 'meat', B: 'bread' };
const CHOPPABLE = new Set(['tomato', 'lettuce', 'meat']);
// Casillas donde se puede apoyar un objeto (si están vacías)
const SURFACES = new Set(['.', 'C', 'X', 'S', 'T', 'L', 'M', 'B']);

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- Objetos ----------
const makeIng = (type) => ({ kind: 'ing', type, state: 'raw', chop: 0, cook: 0 });
const makePlate = (dirty = false) => ({ kind: 'plate', dirty, contents: [] });
const makePan = () => ({ kind: 'pan', contents: null });

function plateReady(ing) {
  if (!ing || ing.kind !== 'ing') return false;
  if (ing.type === 'bread') return ing.state === 'raw';
  if (ing.type === 'meat') return ing.state === 'cooked';
  return ing.state === 'chopped';
}
function canAddToPlate(plate, ing) {
  return plate && plate.kind === 'plate' && !plate.dirty && plateReady(ing) &&
    plate.contents.length < MAX_PLATE && !plate.contents.some((c) => c.type === ing.type);
}
const panAccepts = (pan, ing) =>
  pan && pan.kind === 'pan' && pan.contents === null && ing && ing.kind === 'ing' &&
  ing.type === 'meat' && (ing.state === 'chopped' || ing.state === 'cooked' || ing.state === 'burnt');
const sameDish = (contents, recipeItems) =>
  contents.length === recipeItems.length && recipeItems.every((t) => contents.some((c) => c.type === t));

class Game {
  /**
   * @param {object} opts { level: índice o definición de nivel, seed, occupied: [slots] }
   */
  constructor(opts = {}) {
    this.seed = opts.seed != null ? opts.seed : (Math.random() * 1e9) | 0;
    this.rng = mulberry32(this.seed);
    this.events = [];
    this.loadLevel(opts.level != null ? opts.level : 0, opts.occupied || []);
  }

  // ---------- Carga de nivel ----------
  loadLevel(level, occupiedSlots = []) {
    const def = typeof level === 'number' ? LEVELS[level] : level;
    if (!def) throw new Error('Nivel inexistente');
    this.levelIndex = typeof level === 'number' ? level : -1;
    this.def = def;
    this.h = def.rows.length;
    this.w = def.rows[0].length;
    this.tiles = [];
    this.items = [];
    this.spawns = [];
    this.stations = new Map(); // "x,y" -> { type, count, progress }
    this.racks = [];
    this.returns = [];
    for (let y = 0; y < this.h; y++) {
      const row = def.rows[y];
      if (row.length !== this.w) throw new Error(`Fila ${y} con ancho distinto`);
      this.tiles.push([]);
      this.items.push([]);
      for (let x = 0; x < this.w; x++) {
        let ch = row[x];
        if (ch >= '1' && ch <= '4') { this.spawns[+ch - 1] = { x, y }; ch = '.'; }
        this.tiles[y].push(ch);
        this.items[y].push(null);
        if (ch === 'S') this.items[y][x] = makePan();
        if (ch === 'R') { const s = { type: 'R', count: def.plates || 3, progress: 0 }; this.stations.set(`${x},${y}`, s); this.racks.push(s); }
        if (ch === 'P') { const s = { type: 'P', count: 0, progress: 0 }; this.stations.set(`${x},${y}`, s); this.returns.push(s); }
        if (ch === 'W') this.stations.set(`${x},${y}`, { type: 'W', count: 0, progress: 0 });
      }
    }
    // Si a algún racks/returns hubiera varios, los platos van al primero.
    this.phase = 'lobby';
    this.timeLeft = def.duration || 180000;
    this.score = 0;
    this.delivered = 0;
    this.failed = 0;
    this.orders = [];
    this.nextOrderId = 1;
    this.nextOrderIn = 0;
    this.pendingReturns = []; // ms restantes por cada plato sucio en camino
    this.chefs = new Map();
    for (const s of occupiedSlots) this.occupy(s);
  }

  start(level) {
    const occupied = [...this.chefs.values()].filter((c) => c.occupied).map((c) => c.slot);
    this.loadLevel(level != null ? level : (this.levelIndex >= 0 ? this.levelIndex : this.def), occupied);
    this.phase = 'playing';
    this.spawnOrder();
    this.spawnOrder();
    this.nextOrderIn = this.def.orderEvery || 18000;
  }

  // ---------- Helpers de grilla ----------
  inBounds(x, y) { return x >= 0 && y >= 0 && x < this.w && y < this.h; }
  tile(x, y) { return this.inBounds(x, y) ? this.tiles[y][x] : '#'; }
  chefAt(x, y) { for (const c of this.chefs.values()) if (c.x === x && c.y === y) return c; return null; }
  walkable(x, y) { return this.tile(x, y) === '.' && !this.chefAt(x, y); }
  station(x, y) { return this.stations.get(`${x},${y}`) || null; }

  // ---------- Chefs ----------
  occupy(slot) {
    if (!(slot >= 0 && slot < MAX_SLOTS)) return null;
    let c = this.chefs.get(slot);
    if (!c) {
      const pos = this.findSpawn(slot);
      if (!pos) return null;
      c = { slot, x: pos.x, y: pos.y, fx: 0, fy: 1, held: null, dx: 0, dy: 0, step: null, moveCd: 0, working: false, busy: false, occupied: true };
      this.chefs.set(slot, c);
    }
    c.occupied = true;
    return c;
  }

  vacate(slot) {
    const c = this.chefs.get(slot);
    if (!c) return;
    // El chef se queda en la cocina con lo que tenía en la mano (nada se pierde).
    c.occupied = false;
    c.dx = 0; c.dy = 0; c.step = null; c.working = false; c.busy = false;
  }

  findSpawn(slot) {
    const sp = this.spawns[slot];
    if (sp && this.walkable(sp.x, sp.y)) return sp;
    // BFS desde el punto de aparición hasta una casilla de suelo libre
    const start = sp || this.spawns.find(Boolean) || { x: 1, y: 1 };
    const seen = new Set([`${start.x},${start.y}`]);
    const q = [start];
    while (q.length) {
      const p = q.shift();
      if (this.walkable(p.x, p.y)) return p;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const n = { x: p.x + dx, y: p.y + dy };
        const k = `${n.x},${n.y}`;
        if (!seen.has(k) && this.tile(n.x, n.y) === '.') { seen.add(k); q.push(n); }
      }
    }
    return null;
  }

  activeChef(slot) {
    const c = this.chefs.get(slot);
    return c && c.occupied && this.phase !== 'ended' ? c : null;
  }

  setInput(slot, dx, dy) {
    const c = this.activeChef(slot);
    if (!c) return;
    dx = Math.sign(Number(dx) || 0);
    dy = Math.sign(Number(dy) || 0);
    if (dx !== 0) dy = 0; // solo un eje a la vez
    const changed = dx !== c.dx || dy !== c.dy;
    c.dx = dx; c.dy = dy;
    if (changed && (dx || dy)) {
      c.fx = dx; c.fy = dy;       // girar es inmediato aunque esté bloqueado
      c.step = { dx, dy };        // garantiza 1 paso aunque la tecla se suelte antes del tick
    }
  }

  setWork(slot, on) {
    const c = this.activeChef(slot);
    if (c) c.working = !!on;
  }

  tryMove(c, dx, dy) {
    const nx = c.x + dx, ny = c.y + dy;
    c.fx = dx; c.fy = dy;
    if (this.walkable(nx, ny)) { c.x = nx; c.y = ny; return true; }
    return false;
  }

  // ---------- Interacción (agarrar / soltar / combinar) ----------
  interact(slot) {
    const c = this.activeChef(slot);
    if (!c) return { ok: false, reason: 'no-chef' };
    const tx = c.x + c.fx, ty = c.y + c.fy;
    const res = this._interact(c, tx, ty);
    if (!res.ok) this.events.push({ type: 'fail', slot, reason: res.reason });
    return res;
  }

  _interact(c, tx, ty) {
    const tile = this.tile(tx, ty);
    if (tile === '#') return { ok: false, reason: 'wall' };
    const here = this.items[ty][tx];
    const st = this.station(tx, ty);
    const held = c.held;

    // --- Manos vacías: agarrar ---
    if (!held) {
      if (here) { c.held = here; this.items[ty][tx] = null; return { ok: true, action: 'pickup' }; }
      if (CRATES[tile]) { c.held = makeIng(CRATES[tile]); return { ok: true, action: 'take' }; }
      if (st && st.count > 0) {
        st.count--;
        c.held = makePlate(st.type !== 'R');
        if (st.type === 'W' && st.count === 0) st.progress = 0;
        return { ok: true, action: 'take-plate' };
      }
      return { ok: false, reason: 'nothing' };
    }

    // --- Con algo en la mano ---
    if (tile === 'G') return this._trash(c);
    if (tile === 'D') return this._deliver(c);
    if (tile === 'R') {
      if (held.kind === 'plate' && !held.dirty && held.contents.length === 0) {
        st.count++; c.held = null; return { ok: true, action: 'stack-plate' };
      }
      return { ok: false, reason: 'rack-only-clean-empty' };
    }
    if (tile === 'P' || tile === 'W') {
      if (held.kind === 'plate' && held.dirty) { st.count++; c.held = null; return { ok: true, action: 'stack-dirty' }; }
      return { ok: false, reason: 'only-dirty' };
    }

    if (here) return this._combine(c, here, tx, ty);

    if (!SURFACES.has(tile)) return { ok: false, reason: 'not-surface' };
    if (tile === 'S' && held.kind !== 'pan') return { ok: false, reason: 'stove-needs-pan' };
    if (tile === '.' && this.chefAt(tx, ty)) return { ok: false, reason: 'chef-there' };
    this.items[ty][tx] = held;
    c.held = null;
    return { ok: true, action: tile === '.' ? 'drop-floor' : 'place' };
  }

  _combine(c, here, tx, ty) {
    const held = c.held;
    // Plato en mano + ingrediente listo en la mesa -> al plato
    if (held.kind === 'plate' && here.kind === 'ing' && canAddToPlate(held, here)) {
      held.contents.push(here); this.items[ty][tx] = null; return { ok: true, action: 'plate-add' };
    }
    // Ingrediente en mano + plato en la mesa
    if (held.kind === 'ing' && here.kind === 'plate' && canAddToPlate(here, held)) {
      here.contents.push(held); c.held = null; return { ok: true, action: 'plate-add' };
    }
    // Plato en mano + sartén con carne cocida
    if (held.kind === 'plate' && here.kind === 'pan' && here.contents && canAddToPlate(held, here.contents)) {
      held.contents.push(here.contents); here.contents = null; return { ok: true, action: 'plate-from-pan' };
    }
    // Sartén con carne cocida en mano + plato en la mesa
    if (held.kind === 'pan' && here.kind === 'plate' && held.contents && canAddToPlate(here, held.contents)) {
      here.contents.push(held.contents); held.contents = null; return { ok: true, action: 'plate-from-pan' };
    }
    // Sartén vacía en mano + carne picada en la mesa
    if (held.kind === 'pan' && panAccepts(held, here)) {
      held.contents = here; this.items[ty][tx] = null; return { ok: true, action: 'pan-add' };
    }
    // Carne picada en mano + sartén vacía (en hornalla o mesa)
    if (held.kind === 'ing' && here.kind === 'pan' && panAccepts(here, held)) {
      here.contents = held; c.held = null; return { ok: true, action: 'pan-add' };
    }
    return { ok: false, reason: 'occupied' };
  }

  _trash(c) {
    const held = c.held;
    if (held.kind === 'ing') { c.held = null; return { ok: true, action: 'trash' }; }
    // Platos y sartenes nunca se destruyen (si no, la partida quedaría trabada)
    if (held.kind === 'plate' && held.contents.length) { held.contents = []; return { ok: true, action: 'trash-contents' }; }
    if (held.kind === 'pan' && held.contents) { held.contents = null; return { ok: true, action: 'trash-contents' }; }
    return { ok: false, reason: 'nothing-to-trash' };
  }

  _deliver(c) {
    const held = c.held;
    if (held.kind !== 'plate' || held.dirty || held.contents.length === 0) return { ok: false, reason: 'not-a-dish' };
    if (this.phase === 'playing') {
      const order = this.orders.find((o) => sameDish(held.contents, RECIPES[o.recipe].items));
      if (!order) return { ok: false, reason: 'wrong-dish' };
      this.orders.splice(this.orders.indexOf(order), 1);
      const tip = Math.ceil(10 * order.timeLeft / order.total);
      const pts = RECIPES[order.recipe].reward + tip;
      this.score += pts;
      this.delivered++;
      this.events.push({ type: 'delivered', recipe: order.recipe, points: pts });
      if (this.orders.length === 0) this.nextOrderIn = Math.min(this.nextOrderIn, 1500);
    } else {
      // Práctica en el lobby: se acepta cualquier receta del nivel
      if (!this.def.recipes.some((r) => sameDish(held.contents, RECIPES[r].items))) return { ok: false, reason: 'wrong-dish' };
      this.events.push({ type: 'delivered', recipe: null, points: 0 });
    }
    c.held = null;
    this.pendingReturns.push(DIRTY_RETURN_MS);
    return { ok: true, action: 'deliver' };
  }

  // ---------- Pedidos ----------
  spawnOrder() {
    if (this.orders.length >= MAX_ORDERS) return;
    const list = this.def.recipes;
    const recipe = list[Math.floor(this.rng() * list.length)];
    const total = RECIPES[recipe].time;
    this.orders.push({ id: this.nextOrderId++, recipe, timeLeft: total, total });
  }

  // ---------- Simulación ----------
  tick(dt = TICK_MS) {
    if (this.phase === 'ended') return;

    for (const c of this.chefs.values()) {
      if (!c.occupied) continue;
      c.moveCd -= dt;
      if (c.step) {
        this.tryMove(c, c.step.dx, c.step.dy);
        c.step = null;
        c.moveCd = MOVE_MS;
      } else if ((c.dx || c.dy) && c.moveCd <= 0) {
        this.tryMove(c, c.dx, c.dy);
        c.moveCd = MOVE_MS;
      }
      if (!c.dx && !c.dy && c.moveCd < 0) c.moveCd = 0;
    }

    // Cortar y lavar (manteniendo la tecla de trabajo, con las manos vacías)
    for (const c of this.chefs.values()) {
      c.busy = false;
      if (!c.occupied || !c.working || c.held) continue;
      const tx = c.x + c.fx, ty = c.y + c.fy;
      const tile = this.tile(tx, ty);
      if (tile === 'X') {
        const it = this.items[ty][tx];
        if (it && it.kind === 'ing' && it.state === 'raw' && CHOPPABLE.has(it.type)) {
          c.busy = true;
          it.chop = Math.min(1, it.chop + dt / CHOP_MS);
          if (it.chop >= 1) it.state = 'chopped';
        }
      } else if (tile === 'W') {
        const st = this.station(tx, ty);
        if (st.count > 0) {
          c.busy = true;
          st.progress += dt / WASH_MS;
          if (st.progress >= 1) {
            st.progress = 0;
            st.count--;
            this.racks[0].count++;
          }
        }
      }
    }

    // Cocción en hornallas
    for (let y = 0; y < this.h; y++) for (let x = 0; x < this.w; x++) {
      if (this.tiles[y][x] !== 'S') continue;
      const pan = this.items[y][x];
      if (!pan || pan.kind !== 'pan' || !pan.contents) continue;
      const m = pan.contents;
      if (m.state === 'burnt') continue;
      m.cook += dt / COOK_MS;
      if (m.state === 'chopped' && m.cook >= 1) m.state = 'cooked';
      if (m.state === 'cooked' && m.cook >= 1 + BURN_MS / COOK_MS) { m.state = 'burnt'; this.events.push({ type: 'burnt' }); }
    }

    // Platos sucios que vuelven
    for (let i = this.pendingReturns.length - 1; i >= 0; i--) {
      this.pendingReturns[i] -= dt;
      if (this.pendingReturns[i] <= 0) {
        this.pendingReturns.splice(i, 1);
        (this.returns[0] || this.racks[0]).count++;
      }
    }

    if (this.phase !== 'playing') return;

    this.timeLeft -= dt;
    for (let i = this.orders.length - 1; i >= 0; i--) {
      const o = this.orders[i];
      o.timeLeft -= dt;
      if (o.timeLeft <= 0) {
        this.orders.splice(i, 1);
        this.failed++;
        this.score = Math.max(0, this.score - EXPIRE_PENALTY);
        this.events.push({ type: 'expired', recipe: o.recipe });
      }
    }
    this.nextOrderIn -= dt;
    if (this.nextOrderIn <= 0 || this.orders.length === 0) {
      this.spawnOrder();
      this.nextOrderIn = this.def.orderEvery || 18000;
    }
    if (this.timeLeft <= 0) {
      this.timeLeft = 0;
      this.phase = 'ended';
      for (const c of this.chefs.values()) { c.dx = 0; c.dy = 0; c.step = null; c.working = false; c.busy = false; }
      this.events.push({ type: 'ended', score: this.score });
    }
  }

  // ---------- Conteo (para tests de "nada se pierde") ----------
  countPlates() {
    let n = 0;
    for (const s of this.stations.values()) n += s.count;
    n += this.pendingReturns.length;
    for (const row of this.items) for (const it of row) if (it && it.kind === 'plate') n++;
    for (const c of this.chefs.values()) if (c.held && c.held.kind === 'plate') n++;
    return n;
  }
  countPans() {
    let n = 0;
    for (const row of this.items) for (const it of row) if (it && it.kind === 'pan') n++;
    for (const c of this.chefs.values()) if (c.held && c.held.kind === 'pan') n++;
    return n;
  }

  // ---------- Estado para los clientes ----------
  snapshot() {
    const items = [];
    for (let y = 0; y < this.h; y++) for (let x = 0; x < this.w; x++) if (this.items[y][x]) items.push({ x, y, item: this.items[y][x] });
    const stations = [];
    for (const [k, s] of this.stations) { const [x, y] = k.split(',').map(Number); stations.push({ x, y, type: s.type, count: s.count, progress: s.progress }); }
    const snap = {
      phase: this.phase,
      level: this.levelIndex,
      levelName: this.def.name,
      levelNames: LEVELS.map((l) => l.name),
      rows: this.tiles.map((r) => r.join('')),
      timeLeft: this.timeLeft,
      score: this.score,
      delivered: this.delivered,
      failed: this.failed,
      orders: this.orders.map((o) => ({ id: o.id, recipe: o.recipe, name: RECIPES[o.recipe].name, items: RECIPES[o.recipe].items, timeLeft: o.timeLeft, total: o.total })),
      chefs: [...this.chefs.values()].map((c) => ({ slot: c.slot, x: c.x, y: c.y, fx: c.fx, fy: c.fy, held: c.held, occupied: c.occupied, busy: c.busy })),
      items,
      stations,
      events: this.events,
    };
    this.events = [];
    return snap;
  }
}

module.exports = {
  Game, TICK_MS, MOVE_MS, CHOP_MS, WASH_MS, COOK_MS, BURN_MS, DIRTY_RETURN_MS, MAX_SLOTS,
  makeIng, makePlate, makePan, plateReady, canAddToPlate,
};
