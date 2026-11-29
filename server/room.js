'use strict';
// Sala: decide quién juega y quién mira. Regla de oro: cada personaje (slot)
// pertenece como máximo a UNA conexión, y solo el servidor asigna slots.
const crypto = require('crypto');
const { Game, MAX_SLOTS } = require('./game');
const { LEVELS } = require('./levels');

const CHEF_NAMES = ['Chef Rojo', 'Chef Azul', 'Chef Verde', 'Chef Amarillo'];
const RESERVE_MS = 8000; // si alguien recarga la página, su chef le espera 8 s

const newId = () => crypto.randomBytes(8).toString('hex');

class Room {
  constructor(id, opts = {}) {
    this.id = id;
    this.now = opts.now || (() => Date.now());
    this.maxPlayers = Math.min(MAX_SLOTS, opts.maxPlayers || MAX_SLOTS);
    this.game = new Game({ level: 0, seed: opts.seed });
    this.conns = new Map();                       // connId -> { send, clientId, name, slot, wantsPlay, joinedAt }
    this.slots = new Array(this.maxPlayers).fill(null); // slot -> connId
    this.reserved = new Map();                    // slot -> { clientId, until }
    this.emptySince = this.now();
    this.joinSeq = 0;
  }

  // ---- conexión ----
  join(send, clientId, name) {
    const connId = newId();
    if (typeof clientId !== 'string' || !/^[a-f0-9]{16}$/.test(clientId) || this.clientActive(clientId)) {
      // Id inválido o ya usado por otra pestaña: identidad nueva (evita dos controles del mismo chef)
      clientId = newId();
    }
    const conn = { send, clientId, name: String(name || '').slice(0, 16), slot: null, wantsPlay: true, joinedAt: ++this.joinSeq };
    this.conns.set(connId, conn);
    this.emptySince = null;

    // ¿Tenía un chef reservado (recargó la página)?
    for (const [slot, r] of this.reserved) {
      if (r.clientId === clientId && r.until > this.now() && this.slots[slot] === null) {
        this.reserved.delete(slot);
        this.assign(connId, slot);
        break;
      }
    }
    if (conn.slot === null) this.fillFreeSlots();
    this.sendWelcome(connId);
    return connId;
  }

  leave(connId) {
    const conn = this.conns.get(connId);
    if (!conn) return;
    if (conn.slot !== null) {
      const slot = conn.slot;
      this.unassign(connId);
      this.reserved.set(slot, { clientId: conn.clientId, until: this.now() + RESERVE_MS });
    }
    this.conns.delete(connId);
    if (this.conns.size === 0) this.emptySince = this.now();
  }

  clientActive(clientId) {
    for (const c of this.conns.values()) if (c.clientId === clientId) return true;
    return false;
  }

  // ---- slots ----
  assign(connId, slot) {
    const conn = this.conns.get(connId);
    if (!conn || conn.slot !== null || this.slots[slot] !== null) return false;
    this.slots[slot] = connId;
    conn.slot = slot;
    conn.wantsPlay = true;
    this.game.occupy(slot);
    return true;
  }

  unassign(connId) {
    const conn = this.conns.get(connId);
    if (!conn || conn.slot === null) return;
    if (this.slots[conn.slot] === connId) this.slots[conn.slot] = null;
    this.game.vacate(conn.slot);
    conn.slot = null;
  }

  freeSlot() {
    const now = this.now();
    for (let s = 0; s < this.slots.length; s++) {
      if (this.slots[s] !== null) continue;
      const r = this.reserved.get(s);
      if (r && r.until > now) continue;
      if (r) this.reserved.delete(s);
      return s;
    }
    return -1;
  }

  // Asciende a espectadores (por orden de llegada) a los lugares libres
  fillFreeSlots() {
    const waiting = [...this.conns.entries()]
      .filter(([, c]) => c.slot === null && c.wantsPlay)
      .sort((a, b) => a[1].joinedAt - b[1].joinedAt);
    for (const [connId] of waiting) {
      const s = this.freeSlot();
      if (s < 0) break;
      this.assign(connId, s);
    }
  }

  role(connId) {
    const c = this.conns.get(connId);
    if (!c) return null;
    return c.slot !== null
      ? { role: 'player', slot: c.slot, chef: CHEF_NAMES[c.slot], clientId: c.clientId }
      : { role: 'spectator', slot: null, chef: null, clientId: c.clientId, wantsPlay: c.wantsPlay };
  }

  sendWelcome(connId) {
    const c = this.conns.get(connId);
    if (c) c.send(JSON.stringify({ t: 'welcome', room: this.id, you: this.role(connId) }));
  }

  // ---- mensajes del cliente ----
  handle(connId, msg) {
    const conn = this.conns.get(connId);
    if (!conn || !msg || typeof msg !== 'object') return;
    const slot = conn.slot;
    switch (msg.t) {
      case 'input': if (slot !== null) this.game.setInput(slot, msg.dx, msg.dy); break;
      case 'interact': if (slot !== null) this.game.interact(slot); break;
      case 'work': if (slot !== null) this.game.setWork(slot, msg.on); break;
      case 'start':
        if (slot !== null && this.game.phase !== 'playing') {
          this.game.start(this.validLevel(msg.level));
        }
        break;
      case 'lobby':
        if (slot !== null && this.game.phase === 'ended') {
          const occupied = this.slots.map((c, i) => (c !== null ? i : -1)).filter((i) => i >= 0);
          this.game.loadLevel(this.game.levelIndex >= 0 ? this.game.levelIndex : 0, occupied);
        }
        break;
      case 'claim': // espectador pide jugar
        conn.wantsPlay = true;
        if (slot === null) this.fillFreeSlots();
        break;
      case 'release': // jugador pasa a mirar
        if (slot !== null) {
          this.unassign(connId);
          conn.wantsPlay = false;
          this.fillFreeSlots();
        }
        break;
      case 'name':
        conn.name = String(msg.name || '').slice(0, 16);
        break;
      default: break;
    }
  }

  validLevel(l) {
    return Number.isInteger(l) && l >= 0 && l < LEVELS.length ? l : 0;
  }

  // ---- bucle ----
  tick(dt) {
    this.fillFreeSlots(); // por si venció una reserva
    this.game.tick(dt);
    const snap = JSON.stringify(this.game.snapshot());
    const players = this.slots.map((connId, i) => {
      const c = connId ? this.conns.get(connId) : null;
      return { slot: i, chef: CHEF_NAMES[i], taken: !!c, name: c ? c.name : '', reserved: !c && this.reserved.has(i) && this.reserved.get(i).until > this.now() };
    });
    const spectators = [...this.conns.values()].filter((c) => c.slot === null).length;
    const lobby = JSON.stringify({ players, spectators });
    for (const [connId, c] of this.conns) {
      c.send(`{"t":"state","you":${JSON.stringify(this.role(connId))},"room":${lobby},"s":${snap}}`);
    }
  }
}

module.exports = { Room, CHEF_NAMES, RESERVE_MS };
