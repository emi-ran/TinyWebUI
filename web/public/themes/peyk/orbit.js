/* ============================================================================
   The little games behind a tap on the Peyk craft, to pass the wait.

   A different one opens each time (never the same twice in a row):
     Yörünge  — hop the craft between two orbits; stars score, rocks end the run.
     Göktaşı  — drag the craft sideways under a rain of rocks and stars.
     Kenetlen — tap when the sweeping marker is over the lit arc.
   Each one gets harder as it goes: a level every few stars, with faster, denser
   and trickier things on the way, and keeps its own best score.

   The shell here owns the dialog, the canvas, the loop, the start / crash
   screens and the score; a game only says how it moves and what it looks like.
   ========================================================================== */

const TAU = Math.PI * 2;
const HOLD = 600;             // ms after a crash before a tap starts again
const LAST_KEY = 'peyk.game.last';

const tr = document.documentElement.lang === 'tr';
const WORDS = tr
  ? { start: 'Başlamak için dokun', over: 'Çarptın', missed: 'Iskaladın', again: 'Tekrar için dokun', star: 'Yıldız', level: 'Seviye', best: 'En iyi', ready: 'Cevap hazır', close: 'Kapat' }
  : { start: 'Tap to start', over: 'Crashed', missed: 'Missed', again: 'Tap to retry', star: 'Stars', level: 'Level', best: 'Best', ready: 'Reply ready', close: 'Close' };

const read = (key) => {
  try { return localStorage.getItem(key); } catch { return null; }
};
const write = (key, value) => {
  try { localStorage.setItem(key, String(value)); } catch { /* private mode */ }
};
const rand = (lo, hi) => lo + Math.random() * (hi - lo);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const wrap = (v) => ((v + Math.PI) % TAU + TAU) % TAU - Math.PI;

/* ---- Yörünge ------------------------------------------------------------ */

function orbit(g) {
  const LOOKAHEAD = 4.6;      // rad of path filled ahead of the craft (under a lap)
  const WARMUP = 2.5;         // rad with nothing on it when a run starts
  const GROW = 0.45;          // s an item takes to appear
  let a = 0, r = 0, lane = 1, items = [], frontier = 0, hit = null;
  let rIn = 0, rOut = 0;

  const level = () => 1 + Math.floor(g.score / 5);
  const speed = () => Math.min(4.2, 1.4 + g.score * 0.07);
  // Seconds from one thing to the next: a hop takes under a third of one, so
  // there is always time, but less of it with every level.
  const gap = (l) => rand(Math.max(0.42, 0.65 - (l - 1) * 0.05), Math.max(0.6, 1.05 - (l - 1) * 0.07));

  function fill() {
    const l = level();
    while (frontier < a + LOOKAHEAD) {
      const rock = Math.random() < Math.min(0.68, 0.45 + (l - 1) * 0.04);
      const l0 = Math.random() < 0.5 ? 0 : 1;
      items.push({
        a: frontier, lane: l0, laneF: l0, rock, age: 0, flipped: false,
        // From level 3 more and more rocks change orbit as they near: seen early enough to follow.
        drift: rock && l >= 3 && Math.random() < Math.min(0.5, 0.2 + (l - 3) * 0.06),
        gold: !rock && l >= 2 && Math.random() < 0.1,
      });
      frontier += speed() * gap(l);
    }
  }

  return {
    name: tr ? 'Yörünge' : 'Orbit',
    id: 'orbit',
    resize() { rIn = g.size * 0.215; rOut = g.size * 0.365; r = lane ? rOut : rIn; },
    start() {
      a = -Math.PI / 2; lane = 1; r = rOut; items = []; hit = null;
      frontier = a + WARMUP;
    },
    tap() { lane ^= 1; },
    step(dt) {
      a += speed() * dt;
      r += ((lane ? rOut : rIn) - r) * Math.min(1, dt * 16);
      g.level = level();
      fill();
      for (const item of items) {
        item.age += dt;
        if (item.drift && !item.flipped && item.a - a < 2.4) { item.flipped = true; item.lane ^= 1; }
        item.laneF += (item.lane - item.laneF) * Math.min(1, dt * 7);
      }
      items = items.filter((item) => {
        const radius = rIn + (rOut - rIn) * item.laneF;
        const along = (item.a - a) * radius;
        if (Math.abs(along) < 13 && Math.abs(r - radius) < 15) {
          if (!item.rock) { g.gain(item.gold ? 3 : 1); return false; }
          hit = item;
          g.lose();
          return true;
        }
        // Gone once it is well behind, long before the craft laps to it again.
        return a - item.a < 0.7;
      });
    },
    draw() {
      const c = g.c;
      g.x.strokeStyle = 'rgba(244,241,255,.16)';
      g.x.lineWidth = 1;
      for (const radius of [rIn, rOut]) {
        g.x.beginPath();
        g.x.arc(c, c, radius, 0, TAU);
        g.x.stroke();
      }
      g.dot(c, c, g.size * 0.11, '#262040');
      for (const item of items) {
        const radius = rIn + (rOut - rIn) * item.laneF;
        const px = c + Math.cos(item.a) * radius;
        const py = c + Math.sin(item.a) * radius;
        const k = Math.min(1, item.age / GROW);
        g.x.globalAlpha = k;
        if (item.rock) g.rock(px, py, 9 * k, item === hit ? '#ff8a5c' : item.drift ? '#b79ad8' : '#9a94ad');
        else g.star(px, py, (item.gold ? 11 : 8) * k, item.gold ? '#fff1b8' : '#ffd37a');
        g.x.globalAlpha = 1;
      }
      g.craft(c + Math.cos(a) * r, c + Math.sin(a) * r);
    },
  };
}

/* ---- Göktaşı ------------------------------------------------------------ */

function rockfall(g) {
  let px = 0, tx = 0, things = [], t = 0, spawn = 0;
  const keys = { left: false, right: false };
  const level = () => 1 + Math.floor(g.score / 8);
  const baseY = () => g.size - 46;

  return {
    name: tr ? 'Göktaşı' : 'Rockfall',
    id: 'rockfall',
    resize() { px = tx = clamp(px || g.size / 2, 14, g.size - 14); },
    start() {
      px = tx = g.size / 2; things = []; t = 0; spawn = 0.6;
      keys.left = keys.right = false;
    },
    pointer(x) { tx = clamp(x, 14, g.size - 14); },
    key(code, down) {
      if (code === 'ArrowLeft') keys.left = down;
      else if (code === 'ArrowRight') keys.right = down;
    },
    step(dt) {
      t += dt;
      const l = level();
      g.level = l;
      const dir = (keys.right ? 1 : 0) - (keys.left ? 1 : 0);
      if (dir) tx = clamp(tx + dir * dt * g.size * 1.1, 14, g.size - 14);
      px += (tx - px) * Math.min(1, dt * 14);

      spawn -= dt;
      if (spawn <= 0) {
        spawn = Math.max(0.24, 0.78 - (l - 1) * 0.07) * rand(0.7, 1.3);
        const rock = Math.random() < Math.min(0.78, 0.55 + (l - 1) * 0.03);
        things.push({
          x: rand(16, g.size - 16), y: -14, rock,
          vy: g.size * (0.4 + (l - 1) * 0.05) * rand(0.85, 1.2),
          r: rock ? rand(8, 8 + Math.min(8, l * 1.5)) : 8,
          // From level 3 some rocks sway as they fall; from 5 some are twice as fast.
          sway: rock && l >= 3 && Math.random() < 0.4 ? { amp: rand(14, 34), ph: rand(0, TAU) } : null,
          fast: rock && l >= 5 && Math.random() < 0.25,
          gold: !rock && l >= 2 && Math.random() < 0.1,
          born: t,
        });
      }

      things = things.filter((o) => {
        o.y += o.vy * (o.fast ? 1.8 : 1) * dt;
        if (o.sway) o.dx = Math.sin((t - o.born) * 3 + o.sway.ph) * o.sway.amp; else o.dx = 0;
        const dx = o.x + o.dx - px, dy = o.y - baseY();
        const d = Math.hypot(dx, dy);
        if (o.rock && d < o.r + 8) { o.hit = true; g.lose(); return true; }
        if (!o.rock && d < o.r + 13) { g.gain(o.gold ? 3 : 1); return false; }
        return o.y < g.size + 20;
      });
    },
    draw() {
      for (const o of things) {
        const ox = o.x + (o.dx || 0);
        if (o.rock) g.rock(ox, o.y, o.r, o.hit ? '#ff8a5c' : o.fast ? '#d9a08a' : o.sway ? '#b79ad8' : '#9a94ad');
        else g.star(ox, o.y, o.gold ? 11 : 8, o.gold ? '#fff1b8' : '#ffd37a');
      }
      g.craft(px, baseY());
    },
  };
}

/* ---- Kenetlen ----------------------------------------------------------- */

function dock(g) {
  let ang = 0, dir = 1, arcC = 0, arcW = 1, rate = 2, pulse = 0;
  const level = () => 1 + Math.floor(g.score / 5);
  const R = () => g.size * 0.3;

  function place() { arcC = ang + dir * rand(1.2, 3.0); }

  return {
    name: tr ? 'Kenetlen' : 'Dock',
    id: 'dock',
    start() { ang = -Math.PI / 2; dir = 1; arcW = 1.05; rate = 2; pulse = 0; place(); },
    tap() {
      if (Math.abs(wrap(ang - arcC)) <= arcW / 2 + 0.05) {
        g.gain(1);
        pulse = 1;
        rate = Math.min(5.4, rate + 0.2);
        arcW = Math.max(0.36, arcW - 0.05);
        // Past level 3 the marker may turn round at a hit.
        if (level() >= 3 && Math.random() < 0.4) dir = -dir;
        place();
      } else {
        g.lose(WORDS.missed);
      }
    },
    step(dt) {
      g.level = level();
      ang += dir * rate * dt;
      pulse = Math.max(0, pulse - dt * 3);
      // Gone past the arc without a tap: that is a miss too.
      if (wrap(ang - arcC) * dir > arcW / 2 + 0.05) g.lose(WORDS.missed);
    },
    draw() {
      const c = g.c, x = g.x, R0 = R();
      x.strokeStyle = 'rgba(244,241,255,.16)';
      x.lineWidth = 1;
      x.beginPath(); x.arc(c, c, R0, 0, TAU); x.stroke();
      if (pulse > 0) {
        x.strokeStyle = `rgba(255,211,122,${pulse * 0.5})`;
        x.beginPath(); x.arc(c, c, R0 + (1 - pulse) * 26, 0, TAU); x.stroke();
      }
      x.lineCap = 'round';
      x.strokeStyle = '#ffd37a';
      x.lineWidth = 12;
      x.beginPath(); x.arc(c, c, R0, arcC - arcW / 2, arcC + arcW / 2); x.stroke();
      x.lineCap = 'butt';
      g.dot(c, c, g.size * 0.11, '#262040');
      g.craft(c + Math.cos(ang) * R0, c + Math.sin(ang) * R0);
    },
  };
}

const GAMES = [orbit, rockfall, dock];

/* ---- The shell ---------------------------------------------------------- */

let open = null;

export function closeOrbit() {
  open?.();
}

export function openOrbit() {
  if (open) return;
  const root = document.documentElement;
  const before = document.activeElement;

  const dialog = document.createElement('dialog');
  dialog.className = 'peyk-game';
  const canvas = document.createElement('canvas');
  canvas.tabIndex = 0;
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'peyk-game-close';
  close.setAttribute('aria-label', WORDS.close);
  close.textContent = '×';
  const ready = document.createElement('button');
  ready.type = 'button';
  ready.className = 'peyk-game-ready';
  ready.textContent = WORDS.ready;
  ready.hidden = true;
  dialog.append(canvas, close, ready);
  document.body.append(dialog);
  dialog.showModal();
  canvas.focus();

  const x = canvas.getContext('2d');
  const specks = Array.from({ length: 44 }, () => [Math.random(), Math.random(), Math.random() < 0.15 ? 1.4 : 0.8]);
  let state = 'idle', crashedAt = 0, note = '';
  let raf = 0, last = 0, best = 0, moon = 0.6;

  const g = {
    x, size: 0, c: 0, score: 0, level: 1,
    dot(px, py, radius, color) {
      x.fillStyle = color;
      x.beginPath();
      x.arc(px, py, radius, 0, TAU);
      x.fill();
    },
    rock(px, py, radius, color) {
      g.dot(px, py, radius, color);
      g.dot(px + radius * 0.22, py - radius * 0.22, radius / 3, 'rgba(23,18,31,.45)');
    },
    star(px, py, radius, color) {
      x.fillStyle = color;
      x.beginPath();
      for (let i = 0; i < 8; i++) {
        const rr = i % 2 ? radius * 0.32 : radius;
        const t = (i / 8) * TAU - Math.PI / 2;
        x.lineTo(px + Math.cos(t) * rr, py + Math.sin(t) * rr);
      }
      x.fill();
    },
    craft(px, py) {
      g.dot(px, py, 5, '#d85a30');
      x.strokeStyle = '#ff8a5c';
      x.lineWidth = 2;
      x.beginPath();
      x.arc(px, py, 11, moon + 0.6, moon - 0.6 + TAU);
      x.stroke();
      g.dot(px + Math.cos(moon) * 11, py + Math.sin(moon) * 11, 3, '#8fd8e8');
    },
    gain(n) { g.score += n; },
    lose(text) {
      if (state !== 'play') return;
      state = 'over';
      note = text || WORDS.over;
      crashedAt = performance.now();
      if (g.score > best) write(`peyk.${game.id}.best`, (best = g.score));
    },
  };

  // Not the one played last, so a tap never brings back what was just left.
  const lastId = read(LAST_KEY);
  const made = GAMES.map((make) => make(g));
  const choices = made.filter((m) => m.id !== lastId);
  const game = choices[Math.floor(Math.random() * choices.length)];
  write(LAST_KEY, game.id);
  best = Number(read(`peyk.${game.id}.best`)) || 0;
  dialog.setAttribute('aria-label', game.name);
  canvas.setAttribute('aria-label', WORDS.start);

  function fit() {
    const next = Math.round(Math.min(420, innerWidth - 32, innerHeight - 96));
    if (next === g.size) return;
    g.size = next;
    g.c = next / 2;
    const dpr = Math.min(devicePixelRatio || 1, 2);
    canvas.style.width = canvas.style.height = next + 'px';
    canvas.width = canvas.height = next * dpr;
    x.setTransform(dpr, 0, 0, dpr, 0, 0);
    game.resize?.();
  }

  function begin() {
    g.score = 0;
    g.level = 1;
    game.start();
  }

  function tap() {
    if (state === 'play') { game.tap?.(); return; }
    if (state === 'over' && performance.now() - crashedAt < HOLD) return;
    begin();
    state = 'play';
  }

  function text(value, y, px, color, weight = '') {
    x.fillStyle = color;
    x.font = `${weight} ${px}px system-ui, sans-serif`;
    x.textAlign = 'center';
    x.fillText(value, g.c, y);
  }

  function draw() {
    x.clearRect(0, 0, g.size, g.size);
    for (const [sx, sy, s] of specks) g.dot(sx * g.size, sy * g.size, s, 'rgba(244,241,255,.25)');
    game.draw();

    x.textAlign = 'left';
    x.fillStyle = 'rgba(244,241,255,.75)';
    x.font = '13px system-ui, sans-serif';
    x.fillText(`${WORDS.star} ${g.score}   ${WORDS.level} ${g.level}`, 16, 26);
    x.fillStyle = 'rgba(244,241,255,.45)';
    x.font = '12px system-ui, sans-serif';
    x.fillText(`${WORDS.best} ${best}`, 16, 44);

    if (state !== 'play') {
      x.fillStyle = 'rgba(16,12,24,.55)';
      x.fillRect(0, 0, g.size, g.size);
      if (state === 'idle') {
        text(game.name, g.c - 12, 18, '#f4f1ff', '600');
        text(WORDS.start, g.c + 14, 14, 'rgba(244,241,255,.8)');
      } else {
        text(note, g.c - 12, 17, '#ff8a5c', '600');
        text(`${WORDS.star} ${g.score}`, g.c + 10, 14, '#f4f1ff');
        text(WORDS.again, g.c + 32, 13, 'rgba(244,241,255,.7)');
      }
    }
  }

  function frame(now) {
    raf = requestAnimationFrame(frame);
    const dt = Math.min(Math.max((now - (last || now)) / 1000, 0), 0.04);
    last = now;
    fit();
    moon += dt * 1.6;
    if (state === 'play') game.step(dt);
    draw();
  }

  // The reply landing never interrupts a run; it only offers the way back.
  let waited = root.dataset.busy === 'true';
  const busy = new MutationObserver(() => {
    if (root.dataset.busy === 'true') { waited = true; ready.hidden = true; }
    else if (waited) ready.hidden = false;
  });
  busy.observe(root, { attributes: true, attributeFilter: ['data-busy'] });

  function shut() {
    open = null;
    cancelAnimationFrame(raf);
    busy.disconnect();
    dialog.remove();
    if (before instanceof HTMLElement) before.focus({ preventScroll: true });
  }
  open = shut;

  const at = (e) => e.clientX - canvas.getBoundingClientRect().left;
  canvas.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    canvas.setPointerCapture?.(e.pointerId);
    if (state === 'play') game.pointer?.(at(e));
    tap();
  });
  canvas.addEventListener('pointermove', (e) => { if (state === 'play') game.pointer?.(at(e)); });
  // Keys stay in the game: none may reach the composer or the app's shortcuts.
  dialog.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); shut(); return; }
    if (e.target instanceof HTMLButtonElement) return;
    if (e.code === 'ArrowLeft' || e.code === 'ArrowRight') { e.preventDefault(); game.key?.(e.code, true); return; }
    if (e.code === 'Space' || e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      if (!e.repeat) tap();
    }
  });
  dialog.addEventListener('keyup', (e) => {
    e.stopPropagation();
    if (e.code === 'ArrowLeft' || e.code === 'ArrowRight') game.key?.(e.code, false);
  });
  dialog.addEventListener('cancel', (e) => { e.preventDefault(); shut(); });
  close.addEventListener('click', shut);
  ready.addEventListener('click', shut);

  fit();
  begin();
  raf = requestAnimationFrame(frame);
}
