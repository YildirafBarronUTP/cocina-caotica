/* global Phaser */
(() => {
  'use strict';
  const TILE = 56;
  const MOVE_MS = 140;
  const CHEF_COLORS = [0xe74c3c, 0x3498db, 0x2ecc71, 0xf1c40f];
  const CHEF_CSS = ['#e74c3c', '#3498db', '#2ecc71', '#f1c40f'];
  const CHEF_NAMES = ['Chef Rojo', 'Chef Azul', 'Chef Verde', 'Chef Amarillo'];
  const ING_EMOJI = { tomato: '🍅', lettuce: '🥬', meat: '🥩', bread: '🍞' };
  const FAIL_MSG = {
    occupied: 'Ahí ya hay algo',
    'stove-needs-pan': 'En la hornalla solo va la sartén',
    'wrong-dish': 'Ese plato no coincide con ningún pedido',
    'not-a-dish': 'Para entregar necesitas un plato con comida',
    'rack-only-clean-empty': 'Al estante solo van platos limpios y vacíos',
    'only-dirty': 'Aquí solo van platos sucios',
    'chef-there': 'Hay un chef parado ahí',
    'nothing-to-trash': 'No hay comida para tirar',
  };
  const $ = (id) => document.getElementById(id);

  // ---------- Sala desde el link ----------
  const params = new URLSearchParams(location.search);
  let room = (params.get('sala') || '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 32);
  if (!room) {
    room = Math.random().toString(36).slice(2, 8);
    params.set('sala', room);
    history.replaceState(null, '', `${location.pathname}?${params}`);
  }
  $('link').value = `${location.origin}${location.pathname}?sala=${room}`;
  $('copy').onclick = () => {
    $('link').select();
    (navigator.clipboard ? navigator.clipboard.writeText($('link').value) : Promise.reject()).then(
      () => toast('¡Link copiado!', 'good'),
      () => { document.execCommand('copy'); toast('¡Link copiado!', 'good'); },
    );
    $('copy').blur();
  };

  const storage = {
    get(k) { try { return sessionStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { sessionStorage.setItem(k, v); } catch { /* sin storage */ } },
  };

  // ---------- Conexión ----------
  let ws = null;
  let latest = null;
  let you = null;
  let roomInfo = null;
  let retry = 0;

  function connect() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${proto}://${location.host}/ws`);
    ws.onopen = () => {
      retry = 0;
      ws.send(JSON.stringify({ t: 'join', room, clientId: storage.get('cc-client') }));
      setConn(true);
    };
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.t === 'welcome') {
        you = m.you;
        storage.set('cc-client', m.you.clientId);
      } else if (m.t === 'state') {
        latest = m.s;
        you = m.you;
        roomInfo = m.room;
        handleEvents(m.s.events);
        updateDom();
      }
    };
    ws.onclose = () => {
      setConn(false);
      sentDir = null; workOn = false;
      setTimeout(connect, Math.min(5000, 500 * 2 ** retry++));
    };
  }
  const send = (m) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); };
  function setConn(ok) {
    const el = $('conn');
    el.textContent = ok ? 'Conectado' : 'Reconectando…';
    el.className = `pill ${ok ? 'ok' : 'bad'}`;
  }
  // Para pruebas automáticas
  window.__cc = {
    get state() { return latest; },
    get you() { return you; },
    get connected() { return !!ws && ws.readyState === 1; },
    get room() { return roomInfo; },
  };

  // ---------- Teclado ----------
  const DIR_KEYS = {
    KeyW: [0, -1], ArrowUp: [0, -1], KeyS: [0, 1], ArrowDown: [0, 1],
    KeyA: [-1, 0], ArrowLeft: [-1, 0], KeyD: [1, 0], ArrowRight: [1, 0],
  };
  const held = []; // pila de teclas de dirección
  let sentDir = null;
  let workOn = false;
  function syncDir() {
    const top = held.length ? DIR_KEYS[held[held.length - 1]] : [0, 0];
    const key = top.join(',');
    if (key !== sentDir) { sentDir = key; send({ t: 'input', dx: top[0], dy: top[1] }); }
  }
  const typing = (e) => e.target && (e.target.tagName === 'SELECT' || e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA');
  window.addEventListener('keydown', (e) => {
    if (typing(e)) return;
    if (DIR_KEYS[e.code]) {
      e.preventDefault();
      if (!held.includes(e.code)) held.push(e.code);
      syncDir();
    } else if (e.code === 'Space') {
      e.preventDefault();
      if (!e.repeat) send({ t: 'interact' });
    } else if (e.code === 'KeyE') {
      e.preventDefault();
      if (!workOn) { workOn = true; send({ t: 'work', on: true }); }
    }
  });
  window.addEventListener('keyup', (e) => {
    if (DIR_KEYS[e.code]) {
      const i = held.indexOf(e.code);
      if (i >= 0) held.splice(i, 1);
      syncDir();
    } else if (e.code === 'KeyE' && workOn) {
      workOn = false; send({ t: 'work', on: false });
    }
  });
  window.addEventListener('blur', () => {
    held.length = 0; syncDir();
    if (workOn) { workOn = false; send({ t: 'work', on: false }); }
  });

  // ---------- Botones ----------
  const click = (id, fn) => { $(id).addEventListener('click', (e) => { fn(e); e.currentTarget.blur(); }); };
  click('claimBtn', () => send({ t: 'claim' }));
  click('releaseBtn', () => send({ t: 'release' }));
  click('startBtn', () => send({ t: 'start', level: Number($('levelSel').value) || 0 }));
  click('againBtn', () => send({ t: 'start', level: latest ? latest.level : 0 }));
  click('nextBtn', () => send({ t: 'start', level: latest ? latest.level + 1 : 0 }));
  click('lobbyBtn', () => send({ t: 'lobby' }));
  $('levelSel').addEventListener('change', () => $('levelSel').blur());

  // ---------- DOM (HUD, lista de jugadores) ----------
  const cache = {};
  const setHtml = (id, html) => { if (cache[id] !== html) { cache[id] = html; $(id).innerHTML = html; } };
  const show = (id, on) => $(id).classList.toggle('hidden', !on);
  const fmt = (ms) => { const s = Math.ceil(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

  function updateDom() {
    const s = latest;
    const isPlayer = you && you.role === 'player';

    setHtml('orders', s.phase === 'playing' ? s.orders.map((o) => {
      const f = Math.max(0, o.timeLeft / o.total);
      const col = f > 0.5 ? '#2ecc71' : f > 0.25 ? '#f39c12' : '#e74c3c';
      return `<div class="order"><div class="name">${esc(o.name)}</div><div class="ings">${o.items.map((i) => ING_EMOJI[i]).join('')}</div>` +
        `<div class="bar"><div style="width:${(f * 100).toFixed(1)}%;background:${col}"></div></div></div>`;
    }).join('') : '<div class="muted">Los pedidos aparecen al empezar la partida.</div>');
    $('timer').textContent = s.phase === 'lobby' ? 'Práctica' : fmt(s.timeLeft);
    $('score').textContent = `${s.score} pts`;
    $('level').textContent = s.levelName;

    // Lobby
    show('lobbyBar', s.phase === 'lobby');
    if (s.phase === 'lobby') {
      $('lobbyText').textContent = isPlayer
        ? 'Modo práctica: muévanse y prueben la cocina. Elijan nivel y empiecen cuando quieran.'
        : 'Modo práctica. Esperando a que los jugadores empiecen la partida…';
      show('levelSel', isPlayer);
      show('startBtn', isPlayer);
      const opts = s.levelNames.map((n, i) => `<option value="${i}">${esc(n)}</option>`).join('');
      if (cache.levelOpts !== opts) { cache.levelOpts = opts; $('levelSel').innerHTML = opts; $('levelSel').value = String(Math.max(0, s.level)); }
    }

    // Fin
    show('endPanel', s.phase === 'ended');
    if (s.phase === 'ended') {
      $('endStats').textContent = `${s.score} puntos · ${s.delivered} entregados · ${s.failed} vencidos`;
      show('endBtns', isPlayer);
      show('endWait', !isPlayer);
      show('nextBtn', s.level >= 0 && s.level + 1 < s.levelNames.length);
    }

    // Rol propio
    if (you) {
      setHtml('you', isPlayer
        ? `Juegas como <b style="color:${CHEF_CSS[you.slot]}">${CHEF_NAMES[you.slot]}</b>`
        : '👀 Estás <b>mirando</b> (espectador).' + (you.wantsPlay ? '<br><span class="muted">Entrarás automáticamente cuando se libere un lugar.</span>' : ''));
      show('claimBtn', !isPlayer && !you.wantsPlay);
      show('releaseBtn', isPlayer);
    }
    if (roomInfo) {
      setHtml('players', roomInfo.players.map((p) => {
        const mine = isPlayer && you.slot === p.slot;
        const st = mine ? '<b>(tú)</b>' : p.taken ? 'jugando' : p.reserved ? '<span class="muted">reconectando…</span>' : '<span class="muted">libre</span>';
        return `<li><span class="dot" style="background:${CHEF_CSS[p.slot]}"></span>${p.chef} ${st}</li>`;
      }).join(''));
      setHtml('specs', roomInfo.spectators ? `👀 Espectadores: ${roomInfo.spectators}` : '');
    }
  }

  function toast(text, cls = '') {
    const el = document.createElement('div');
    el.textContent = text;
    if (cls) el.className = cls;
    $('toast').appendChild(el);
    setTimeout(() => el.remove(), 2300);
    while ($('toast').children.length > 3) $('toast').firstChild.remove();
  }
  function handleEvents(events) {
    for (const ev of events || []) {
      if (ev.type === 'delivered') toast(ev.points ? `¡Pedido entregado! +${ev.points}` : '¡Plato entregado! (práctica)', 'good');
      else if (ev.type === 'expired') toast('Un pedido venció (−10)', 'bad');
      else if (ev.type === 'burnt') toast('¡Se quemó la carne!', 'bad');
      else if (ev.type === 'fail' && you && you.slot === ev.slot && FAIL_MSG[ev.reason]) toast(FAIL_MSG[ev.reason]);
    }
  }

  // ---------- Dibujo ----------
  function drawIng(g, ing, cx, cy, s) {
    const t = ing.type, st = ing.state;
    if (t === 'tomato') {
      if (st === 'raw') {
        g.fillStyle(0xd63031); g.fillCircle(cx, cy, 13 * s);
        g.fillStyle(0xff7675); g.fillCircle(cx - 4 * s, cy - 4 * s, 4 * s);
        g.fillStyle(0x27ae60); g.fillCircle(cx, cy - 12 * s, 3.5 * s);
      } else {
        for (const [ox, oy] of [[-6, 3], [6, 3], [0, -6]]) {
          g.fillStyle(0xd63031); g.fillCircle(cx + ox * s, cy + oy * s, 6.5 * s);
          g.fillStyle(0xfab1a0); g.fillCircle(cx + ox * s, cy + oy * s, 3.5 * s);
        }
      }
    } else if (t === 'lettuce') {
      if (st === 'raw') {
        g.fillStyle(0x2d8a34); g.fillCircle(cx, cy, 14 * s);
        g.fillStyle(0x6ab04c); g.fillCircle(cx, cy, 9 * s);
        g.fillStyle(0xbadc58); g.fillCircle(cx, cy, 4 * s);
      } else {
        for (const [ox, oy] of [[-7, 2], [6, 4], [0, -6], [4, -1]]) {
          g.fillStyle(0x6ab04c); g.fillEllipse(cx + ox * s, cy + oy * s, 11 * s, 7 * s);
        }
      }
    } else if (t === 'meat') {
      if (st === 'raw') {
        g.fillStyle(0xe17e8d); g.fillRoundedRect(cx - 14 * s, cy - 10 * s, 28 * s, 20 * s, 6 * s);
        g.fillStyle(0xfadde1); g.fillRect(cx - 8 * s, cy - 3 * s, 16 * s, 3 * s);
      } else {
        const col = st === 'chopped' ? 0xe8909c : st === 'cooked' ? 0x8b4513 : 0x222222;
        g.fillStyle(col); g.fillCircle(cx, cy, 11 * s);
        if (st === 'cooked') { g.fillStyle(0x5d2e0c); g.fillRect(cx - 7 * s, cy - 4 * s, 14 * s, 2 * s); g.fillRect(cx - 7 * s, cy + 2 * s, 14 * s, 2 * s); }
        if (st === 'burnt') { g.fillStyle(0x777777, 0.6); g.fillCircle(cx + 6 * s, cy - 12 * s, 5 * s); g.fillCircle(cx - 3 * s, cy - 17 * s, 4 * s); }
      }
    } else if (t === 'bread') {
      g.fillStyle(0xd9a05b); g.fillEllipse(cx, cy, 30 * s, 22 * s);
      g.fillStyle(0xf5deb3);
      for (const [ox, oy] of [[-6, -3], [3, -5], [6, 2], [-2, 3]]) g.fillCircle(cx + ox * s, cy + oy * s, 1.6 * s);
    }
  }
  function drawPlate(g, p, cx, cy, s) {
    g.fillStyle(0x000000, 0.25); g.fillCircle(cx + 2 * s, cy + 3 * s, 17 * s);
    g.fillStyle(p.dirty ? 0xbfb6a3 : 0xffffff); g.fillCircle(cx, cy, 17 * s);
    g.fillStyle(p.dirty ? 0xa89f8b : 0xe9eef2); g.fillCircle(cx, cy, 12 * s);
    if (p.dirty) { g.fillStyle(0x7a5a35, 0.8); g.fillCircle(cx - 5 * s, cy - 3 * s, 3 * s); g.fillCircle(cx + 6 * s, cy + 4 * s, 2.5 * s); }
    const n = p.contents.length;
    const pos = n === 1 ? [[0, 0]] : n === 2 ? [[-6, 0], [6, 0]] : [[-6, 4], [6, 4], [0, -6]];
    p.contents.forEach((ing, i) => drawIng(g, ing, cx + pos[i][0] * s, cy + pos[i][1] * s, 0.6 * s));
  }
  function drawPan(g, p, cx, cy, s) {
    g.fillStyle(0x2d3436); g.fillRect(cx + 10 * s, cy - 3 * s, 16 * s, 6 * s);
    g.fillStyle(0x2d3436); g.fillCircle(cx, cy, 16 * s);
    g.fillStyle(0x4b5559); g.fillCircle(cx, cy, 12 * s);
    if (p.contents) drawIng(g, p.contents, cx, cy, 0.85 * s);
  }
  function drawItem(g, it, cx, cy, s = 1) {
    if (it.kind === 'ing') drawIng(g, it, cx, cy, s);
    else if (it.kind === 'plate') drawPlate(g, it, cx, cy, s);
    else if (it.kind === 'pan') drawPan(g, it, cx, cy, s);
  }
  function drawBar(g, cx, cy, frac, color) {
    g.fillStyle(0x000000, 0.75); g.fillRect(cx - 20, cy - 4, 40, 8);
    g.fillStyle(color); g.fillRect(cx - 18, cy - 2, 36 * Math.max(0, Math.min(1, frac)), 4);
  }
  function itemProgress(g, it, cx, cy, onStove, time) {
    if (it.kind === 'ing' && it.state === 'raw' && it.chop > 0) drawBar(g, cx, cy - 22, it.chop, 0x55efc4);
    const m = it.kind === 'pan' ? it.contents : null;
    if (m && onStove) {
      if (m.state === 'chopped') drawBar(g, cx, cy - 24, m.cook, 0x2ecc71);
      else if (m.state === 'cooked') {
        const f = (m.cook - 1) / (7000 / 6000);
        if (Math.floor(time / 200) % 2 === 0 || f < 0.5) drawBar(g, cx, cy - 24, f, 0xe74c3c);
      }
    }
  }

  const TILE_KINDS_COUNTER = new Set(['C', 'X', 'S', 'T', 'L', 'M', 'B', 'W', 'R', 'P', 'D', 'G']);

  class KitchenScene extends Phaser.Scene {
    constructor() { super('kitchen'); }
    create() {
      this.rowsKey = '';
      this.staticG = this.add.graphics();
      this.dynG = this.add.graphics();
      this.staticTexts = [];
      this.countTexts = new Map();
      this.labels = [0, 1, 2, 3].map(() => this.add.text(0, 0, '', {
        fontFamily: 'system-ui, sans-serif', fontSize: '13px', fontStyle: 'bold', color: '#ffffff', stroke: '#000000', strokeThickness: 4,
      }).setOrigin(0.5, 1).setDepth(10));
      this.display = new Map(); // slot -> {x,y} en píxeles (suavizado)
    }

    drawStatic(rows) {
      const g = this.staticG;
      g.clear();
      this.staticTexts.forEach((t) => t.destroy());
      this.staticTexts = [];
      this.countTexts.forEach((t) => t.destroy());
      this.countTexts.clear();
      const w = rows[0].length, h = rows.length;
      if (this.scale.width !== w * TILE || this.scale.height !== h * TILE) this.scale.setGameSize(w * TILE, h * TILE);
      const label = (x, y, txt, size = 10, color = '#ffffff') => {
        const t = this.add.text(x, y, txt, { fontFamily: 'system-ui, sans-serif', fontSize: `${size}px`, fontStyle: 'bold', color, stroke: '#000', strokeThickness: 3 }).setOrigin(0.5);
        this.staticTexts.push(t);
        return t;
      };
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const ch = rows[y][x];
        const px = x * TILE, py = y * TILE, cx = px + TILE / 2, cy = py + TILE / 2;
        if (ch === '#') {
          g.fillStyle(0x5b4d6e); g.fillRect(px, py, TILE, TILE);
          g.fillStyle(0x4a3d5c);
          g.fillRect(px, py + TILE / 2 - 1, TILE, 2);
          g.fillRect(px + (y % 2 ? TILE / 2 : 0), py, 2, TILE / 2);
          g.fillRect(px + (y % 2 ? 0 : TILE / 2), py + TILE / 2, 2, TILE / 2);
          continue;
        }
        if (ch === '.') {
          g.fillStyle((x + y) % 2 ? 0xefe3c8 : 0xe6d8b8); g.fillRect(px, py, TILE, TILE);
          continue;
        }
        if (TILE_KINDS_COUNTER.has(ch)) {
          g.fillStyle(0x6e4529); g.fillRect(px, py, TILE, TILE);
          g.fillStyle(0xb07a4f); g.fillRoundedRect(px + 3, py + 3, TILE - 6, TILE - 9, 6);
        }
        switch (ch) {
          case 'X':
            g.fillStyle(0xf3e9d2); g.fillRoundedRect(px + 9, py + 10, TILE - 18, TILE - 22, 5);
            g.fillStyle(0x95a5a6); g.fillRect(px + TILE - 16, py + 8, 4, 16);
            break;
          case 'S':
            g.fillStyle(0x3d3d3d); g.fillRoundedRect(px + 5, py + 5, TILE - 10, TILE - 13, 5);
            g.lineStyle(3, 0x777777); g.strokeCircle(cx, cy - 2, 16);
            break;
          case 'T': case 'L': case 'M': case 'B': {
            g.fillStyle(0xc89b62); g.fillRect(px + 7, py + 7, TILE - 14, TILE - 16);
            g.lineStyle(2, 0x8a6236); g.strokeRect(px + 7, py + 7, TILE - 14, TILE - 16);
            const type = { T: 'tomato', L: 'lettuce', M: 'meat', B: 'bread' }[ch];
            drawIng(g, { type, state: 'raw' }, cx, cy - 2, 0.75);
            break;
          }
          case 'W':
            g.fillStyle(0x9fb7c4); g.fillRoundedRect(px + 6, py + 7, TILE - 12, TILE - 15, 6);
            g.fillStyle(0x5dade2); g.fillRoundedRect(px + 10, py + 11, TILE - 20, TILE - 23, 5);
            g.fillStyle(0xbdc3c7); g.fillRect(cx - 2, py + 3, 4, 8);
            break;
          case 'R':
            g.fillStyle(0xd9d9d9); g.fillRoundedRect(px + 6, py + 7, TILE - 12, TILE - 15, 4);
            label(cx, py + TILE - 9, 'Platos', 9);
            break;
          case 'P':
            g.fillStyle(0x555555); g.fillRoundedRect(px + 6, py + 7, TILE - 12, TILE - 15, 4);
            label(cx, py + TILE - 9, 'Sucios', 9);
            break;
          case 'D':
            g.fillStyle(0x27ae60); g.fillRoundedRect(px + 4, py + 5, TILE - 8, TILE - 11, 5);
            g.fillStyle(0xffffff, 0.9); g.fillTriangle(cx - 9, cy - 10, cx - 9, cy + 6, cx + 9, cy - 2);
            label(cx, py + TILE - 10, 'ENTREGA', 9);
            break;
          case 'G':
            g.fillStyle(0x636e72); g.fillCircle(cx, cy - 2, 17);
            g.fillStyle(0x2d3436); g.fillCircle(cx, cy - 2, 12);
            label(cx, py + TILE - 9, 'Basura', 9);
            break;
          default: break;
        }
        if (ch === 'R' || ch === 'P' || ch === 'W') {
          const t = this.add.text(px + TILE - 6, py + 6, '', { fontFamily: 'system-ui', fontSize: '12px', fontStyle: 'bold', color: '#fff', stroke: '#000', strokeThickness: 3 }).setOrigin(1, 0).setDepth(5);
          this.countTexts.set(`${x},${y}`, t);
        }
      }
    }

    update(time, delta) {
      const s = latest;
      if (!s) return;
      const key = s.rows.join('|');
      if (key !== this.rowsKey) { this.rowsKey = key; this.drawStatic(s.rows); this.display.clear(); }
      const g = this.dynG;
      g.clear();
      const tiles = s.rows;

      // Estaciones con pilas de platos
      for (const st of s.stations) {
        const cx = st.x * TILE + TILE / 2, cy = st.y * TILE + TILE / 2 - 4;
        const shown = Math.min(st.count, 4);
        for (let i = 0; i < shown; i++) drawPlate(g, { dirty: st.type !== 'R', contents: [] }, cx, cy - i * 3, 0.8);
        if (st.type === 'W' && st.progress > 0) drawBar(g, cx, cy - 22, st.progress, 0x74b9ff);
        const t = this.countTexts.get(`${st.x},${st.y}`);
        if (t) t.setText(st.count > 0 ? `x${st.count}` : '');
      }

      // Objetos sobre las casillas
      for (const { x, y, item } of s.items) {
        const cx = x * TILE + TILE / 2, cy = y * TILE + TILE / 2 - (tiles[y][x] === '.' ? 0 : 3);
        const onStove = tiles[y][x] === 'S';
        if (onStove && item.kind === 'pan' && item.contents && item.contents.state !== 'burnt') {
          g.fillStyle(0xff6b00, 0.35 + 0.15 * Math.sin(time / 120)); g.fillCircle(cx, cy, 22);
        }
        drawItem(g, item, cx, cy);
        itemProgress(g, item, cx, cy, onStove, time);
      }

      // Casilla objetivo de mi chef
      const mine = you && you.role === 'player' ? s.chefs.find((c) => c.slot === you.slot) : null;
      if (mine && s.phase !== 'ended') {
        g.lineStyle(3, 0xffffff, 0.85);
        g.strokeRoundedRect((mine.x + mine.fx) * TILE + 2, (mine.y + mine.fy) * TILE + 2, TILE - 4, TILE - 4, 6);
      }

      // Chefs (con movimiento suavizado entre casillas)
      const speed = TILE / MOVE_MS * 1.15;
      this.labels.forEach((l) => l.setVisible(false));
      for (const c of s.chefs) {
        const tx = c.x * TILE + TILE / 2, ty = c.y * TILE + TILE / 2;
        let d = this.display.get(c.slot);
        if (!d) { d = { x: tx, y: ty }; this.display.set(c.slot, d); }
        const dx = tx - d.x, dy = ty - d.y, dist = Math.hypot(dx, dy);
        if (dist > TILE * 2.5 || dist <= speed * delta) { d.x = tx; d.y = ty; } else { d.x += dx / dist * speed * delta; d.y += dy / dist * speed * delta; }
        this.drawChef(g, c, d.x, d.y, time);
        const l = this.labels[c.slot];
        const isMe = mine && mine.slot === c.slot;
        l.setText(c.occupied ? (isMe ? `${CHEF_NAMES[c.slot]} (tú)` : CHEF_NAMES[c.slot]) : `${CHEF_NAMES[c.slot]} (libre)`);
        l.setColor(isMe ? '#ffe08a' : '#ffffff');
        l.setPosition(d.x, d.y - 22).setVisible(true).setAlpha(c.occupied ? 1 : 0.6);
      }
    }

    drawChef(g, c, x, y, time) {
      const a = c.occupied ? 1 : 0.45;
      const col = CHEF_COLORS[c.slot];
      const px = -c.fy, py = c.fx; // perpendicular
      g.fillStyle(0x000000, 0.25 * a); g.fillEllipse(x + 2, y + 6, 40, 30);
      // manos
      const wob = c.busy ? Math.sin(time / 50) * 4 : 0;
      g.fillStyle(0xf5cba7, a);
      g.fillCircle(x + c.fx * 15 + px * 11, y + c.fy * 15 + py * 11 + wob, 5);
      g.fillCircle(x + c.fx * 15 - px * 11, y + c.fy * 15 - py * 11 - wob, 5);
      // cuerpo
      g.fillStyle(0x000000, a); g.fillCircle(x, y, 19);
      g.fillStyle(col, a); g.fillCircle(x, y, 17);
      // gorro de chef
      g.fillStyle(0xdfe6e9, a); g.fillCircle(x - c.fx * 2, y - c.fy * 2, 11);
      g.fillStyle(0xffffff, a); g.fillCircle(x - c.fx * 3 - 3, y - c.fy * 3 - 3, 6);
      // nariz para saber a dónde mira
      g.fillStyle(0xf5cba7, a); g.fillCircle(x + c.fx * 13, y + c.fy * 13, 4);
      if (c.held) drawItem(g, c.held, x + c.fx * 22, y + c.fy * 22, 0.75);
    }
  }

  new Phaser.Game({
    type: Phaser.AUTO,
    parent: 'game',
    width: 14 * TILE,
    height: 10 * TILE,
    backgroundColor: '#2b2433',
    scale: { mode: Phaser.Scale.FIT, autoCenter: Phaser.Scale.CENTER_HORIZONTALLY },
    scene: [KitchenScene],
    banner: false,
  });

  connect();
})();
