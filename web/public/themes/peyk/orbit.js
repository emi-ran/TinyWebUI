/* ============================================================================
   Yörünge — the little game behind a tap on the Peyk craft, to pass the wait.

   The craft circles the planet; a tap hops it between the inner and the outer
   orbit. Stars score, rocks end the run. Every rock is placed well ahead of the
   craft, never two orbits at once, with room to hop between one and the next.
   ========================================================================== */

const TAU = Math.PI * 2;
const BEST_KEY = 'peyk.orbit.best';
const LOOKAHEAD = 4.6;        // rad of path filled ahead of the craft (under a lap)
const WARMUP = 2.5;           // rad with nothing on it when a run starts
const GROW = 0.45;            // s an item takes to appear
const HOLD = 600;             // ms after a crash before a tap starts again

const WORDS = document.documentElement.lang === 'tr'
  ? { title: 'Yörünge', start: 'Başlamak için dokun', over: 'Çarptın', again: 'Tekrar için dokun', star: 'Yıldız', best: 'En iyi', ready: 'Cevap hazır', close: 'Kapat' }
  : { title: 'Orbit', start: 'Tap to start', over: 'Crashed', again: 'Tap to retry', star: 'Stars', best: 'Best', ready: 'Reply ready', close: 'Close' };

const readBest = () => {
  try { return Number(localStorage.getItem(BEST_KEY)) || 0; } catch { return 0; }
};
const saveBest = (n) => {
  try { localStorage.setItem(BEST_KEY, String(n)); } catch { /* private mode */ }
};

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
  dialog.setAttribute('aria-label', WORDS.title);
  const canvas = document.createElement('canvas');
  canvas.tabIndex = 0;
  canvas.setAttribute('aria-label', WORDS.start);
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
  let size = 0, rIn = 0, rOut = 0;
  let state = 'idle';
  let a = -Math.PI / 2, r = 0, lane = 1;
  let items = [], frontier = 0, score = 0, best = readBest();
  let hit = null, crashedAt = 0, moon = 0.6;
  let raf = 0, last = 0;

  const speed = () => Math.min(2.7, 1.45 + score * 0.045);

  function reset() {
    a = -Math.PI / 2;
    lane = 1;
    r = rOut;
    items = [];
    hit = null;
    score = 0;
    frontier = a + WARMUP;
  }

  // One thing per place on the path, so there is always a free orbit; the gap
  // after it is time enough to see the next and hop.
  function fill() {
    while (frontier < a + LOOKAHEAD) {
      items.push({ a: frontier, lane: Math.random() < 0.5 ? 0 : 1, rock: Math.random() < 0.5, age: 0 });
      frontier += speed() * (0.65 + Math.random() * 0.4);
    }
  }

  function fit() {
    const next = Math.round(Math.min(420, innerWidth - 32, innerHeight - 96));
    if (next === size) return;
    size = next;
    const dpr = Math.min(devicePixelRatio || 1, 2);
    canvas.style.width = canvas.style.height = size + 'px';
    canvas.width = canvas.height = size * dpr;
    x.setTransform(dpr, 0, 0, dpr, 0, 0);
    rIn = size * 0.215;
    rOut = size * 0.365;
    r = lane ? rOut : rIn;
  }

  function tap() {
    if (state === 'play') { lane ^= 1; return; }
    if (state === 'over' && performance.now() - crashedAt < HOLD) return;
    reset();
    state = 'play';
  }

  function step(dt) {
    moon += dt * 1.6;
    if (state !== 'play') return;
    a += speed() * dt;
    r += ((lane ? rOut : rIn) - r) * Math.min(1, dt * 16);
    fill();
    for (const item of items) item.age += dt;
    items = items.filter((item) => {
      const radius = item.lane ? rOut : rIn;
      const along = (item.a - a) * radius;
      if (Math.abs(along) < 13 && Math.abs(r - radius) < 15) {
        if (!item.rock) { score++; return false; }
        hit = item;
        state = 'over';
        crashedAt = performance.now();
        if (score > best) saveBest((best = score));
        return true;
      }
      // Gone once it is well behind, long before the craft laps to it again.
      return a - item.a < 0.7;
    });
  }

  function dot(px, py, radius, color) {
    x.fillStyle = color;
    x.beginPath();
    x.arc(px, py, radius, 0, TAU);
    x.fill();
  }

  function text(value, y, px, color) {
    x.fillStyle = color;
    x.font = `${px}px system-ui, sans-serif`;
    x.textAlign = 'center';
    x.fillText(value, size / 2, y);
  }

  function draw() {
    const c = size / 2;
    x.clearRect(0, 0, size, size);
    for (const [sx, sy, s] of specks) dot(sx * size, sy * size, s, 'rgba(244,241,255,.25)');
    x.strokeStyle = 'rgba(244,241,255,.16)';
    x.lineWidth = 1;
    for (const radius of [rIn, rOut]) {
      x.beginPath();
      x.arc(c, c, radius, 0, TAU);
      x.stroke();
    }
    dot(c, c, size * 0.11, '#262040');

    for (const item of items) {
      const radius = item.lane ? rOut : rIn;
      const px = c + Math.cos(item.a) * radius;
      const py = c + Math.sin(item.a) * radius;
      const k = Math.min(1, item.age / GROW);
      x.globalAlpha = k;
      if (item.rock) {
        dot(px, py, 9 * k, item === hit ? '#ff8a5c' : '#9a94ad');
        dot(px + 2, py - 2, 3 * k, 'rgba(23,18,31,.45)');
      } else {
        x.fillStyle = '#ffd37a';
        x.beginPath();
        for (let i = 0; i < 8; i++) {
          const rr = (i % 2 ? 2.6 : 8) * k;
          const t = (i / 8) * TAU - Math.PI / 2;
          x.lineTo(px + Math.cos(t) * rr, py + Math.sin(t) * rr);
        }
        x.fill();
      }
      x.globalAlpha = 1;
    }

    const px = c + Math.cos(a) * r;
    const py = c + Math.sin(a) * r;
    dot(px, py, 5, '#d85a30');
    x.strokeStyle = '#ff8a5c';
    x.lineWidth = 2;
    x.beginPath();
    x.arc(px, py, 11, moon + 0.6, moon - 0.6 + TAU);
    x.stroke();
    dot(px + Math.cos(moon) * 11, py + Math.sin(moon) * 11, 3, '#8fd8e8');

    x.fillStyle = 'rgba(244,241,255,.75)';
    x.font = '13px system-ui, sans-serif';
    x.textAlign = 'left';
    x.fillText(`${WORDS.star} ${score}   ${WORDS.best} ${best}`, 16, 26);
    if (state === 'idle') text(WORDS.start, c + 5, 14, '#f4f1ff');
    if (state === 'over') {
      text(WORDS.over, c - 4, 16, '#ff8a5c');
      text(WORDS.again, c + 17, 13, '#f4f1ff');
    }
  }

  function frame(now) {
    raf = requestAnimationFrame(frame);
    const dt = Math.min(Math.max((now - (last || now)) / 1000, 0), 0.04);
    last = now;
    fit();
    step(dt);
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

  canvas.addEventListener('pointerdown', (e) => { e.preventDefault(); tap(); });
  // Keys stay in the game: none may reach the composer or the app's shortcuts.
  dialog.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); shut(); return; }
    if ((e.code === 'Space' || e.key === 'ArrowUp' || e.key === 'ArrowDown') && !(e.target instanceof HTMLButtonElement)) {
      e.preventDefault();
      if (!e.repeat) tap();
    }
  });
  dialog.addEventListener('cancel', (e) => { e.preventDefault(); shut(); });
  close.addEventListener('click', shut);
  ready.addEventListener('click', shut);

  fit();
  reset();
  raf = requestAnimationFrame(frame);
}
