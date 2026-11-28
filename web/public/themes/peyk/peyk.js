/* ============================================================================
   Peyk — the scenery.

   A night sky seen from orbit: a dark limb along the bottom edge, three tilted
   orbits to the upper right with a satellite on each, a shooting star now and
   then, and a starfield that twinkles, glints and parallaxes with the pointer.

   The foreground is the Peyk craft itself, the app's logo come alive: a coral
   centre, an open ring, and a moon riding the gap in it. It flies between the
   places the app is in (above the composer, the margin beside the transcript,
   the window edge) and it keeps away from the cursor.

   Everything it needs from the app arrives through ctx: mode, anchors, words,
   pointer. Nothing here queries the page or writes to its DOM.
   ========================================================================== */

import { createScene } from '../drivers/scene-kit.js';

const TAU = Math.PI * 2;
const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const pick = (arr) => arr[(Math.random() * arr.length) | 0];

const MAX_STARS = 280;
const MAX_RINGS = 12;
const MAX_SPARKS = 90;
const MAX_WORD_GLINTS = 2;
const MAX_CONSTELLATION = 12;
const MAX_SPECKS = 60;
const MAX_TRAIL = 14;
const BRIGHT_SHARE = 0.14;
const DEPTH_PARALLAX = [2.5, 5, 8];                 // px at full pointer offset
const DEPTH_RADIUS = [[0.6, 1.0], [0.9, 1.45], [1.2, 2.0]];
const DEPTH_ALPHA = [[0.35, 0.55], [0.5, 0.75], [0.7, 0.95]];
const CRAFT_R = 22;                                 // ring radius at full size, px
const CRAFT_GAP = 0.75;                             // half-width of the ring gap, rad
const SPRING_K = 30;                                // craft pull toward its target
const SPRING_D = 9.3;                               // craft damping
const MAX_SPEED = 1200;                             // px/s

/* ----------------------------------------------------------- helpers ---- */

function makeCanvas(size) {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  return c;
}

/* One soft halo and one four-point glint per colour, drawn once per palette.
   Stars are then drawn with drawImage, never with shadowBlur or per-frame
   gradients. */
function buildSprites(pal) {
  const out = {};
  for (const key of ['star', 'ice', 'coral']) {
    const col = pal[key];

    const hc = makeCanvas(96);
    const hx = hc.getContext('2d');
    const g = hx.createRadialGradient(48, 48, 0, 48, 48, 48);
    g.addColorStop(0, col);
    g.addColorStop(1, 'transparent');
    hx.fillStyle = g;
    hx.fillRect(0, 0, 96, 96);

    const gc = makeCanvas(64);
    const gx = gc.getContext('2d');
    gx.fillStyle = col;
    gx.beginPath();
    gx.moveTo(32, 0);
    gx.quadraticCurveTo(35, 29, 64, 32);
    gx.quadraticCurveTo(35, 35, 32, 64);
    gx.quadraticCurveTo(29, 35, 0, 32);
    gx.quadraticCurveTo(29, 29, 32, 0);
    gx.fill();
    gx.beginPath();
    gx.arc(32, 32, 3, 0, TAU);
    gx.fill();

    out[key] = { halo: hc, glint: gc };
  }
  return out;
}

function seedStars(n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const r0 = Math.random();
    const depth = r0 < 0.45 ? 0 : r0 < 0.8 ? 1 : 2;
    const bright = Math.random() < BRIGHT_SHARE;
    const c = Math.random();
    const col = c < 0.06 ? 'coral' : c < 0.26 ? 'ice' : 'star';
    const [rMin, rMax] = DEPTH_RADIUS[depth];
    const [aMin, aMax] = DEPTH_ALPHA[depth];
    out.push({
      nx: Math.random(),
      ny: Math.random(),
      depth,
      col,
      bright,
      r: bright ? rand(1.3, 2.0) : rand(rMin, rMax),
      base: rand(aMin, aMax),
      sp: rand(0.6, 2.2),
      ph: rand(0, TAU),
      halo: rand(14, 24),
      gp: rand(3.5, 7),
      gph: rand(0, TAU),
      gl: rand(10, 14),
    });
  }
  return out;
}

/* Tiny specks along a faint diagonal band, lower left to upper right. */
function seedSpecks(ctx, small) {
  const n = Math.min(MAX_SPECKS, Math.round((ctx.w * ctx.h / 20000) * (small ? 0.5 : 1)));
  return Array.from({ length: n }, () => ({
    u: Math.random(),
    off: rand(-1, 1),
    ph: rand(0, TAU),
    sp: rand(1, 3),
    r: rand(0.35, 0.7),
    a: rand(0.15, 0.4),
  }));
}

function seedOrbits(ctx, small) {
  const base = Math.min(ctx.w, ctx.h) * (small ? 0.62 : 1);
  const cx = ctx.w * 0.72;
  const cy = ctx.h * 0.3;
  return [0, 1, 2].map((i) => {
    const rx = base * (0.28 + i * 0.16);
    return {
      cx, cy, rx,
      ry: rx * rand(0.28, 0.4),
      tilt: -0.55 + i * 0.5 + rand(-0.08, 0.08),
      a: rand(0.1, 0.2),
      speed: rand(0.05, 0.09) * (Math.random() < 0.5 ? -1 : 1),
      ph: rand(0, TAU),
    };
  });
}

function orbitPoint(o, th) {
  const x = Math.cos(th) * o.rx;
  const y = Math.sin(th) * o.ry;
  const c = Math.cos(o.tilt);
  const s = Math.sin(o.tilt);
  return { x: o.cx + x * c - y * s, y: o.cy + x * s + y * c };
}

/* A point at distance s along the rectangle's perimeter, clockwise from its
   top-left corner. */
function perimeter(s, x0, y0, L, H) {
  if (s < L) return { x: x0 + s, y: y0 };
  s -= L;
  if (s < H) return { x: x0 + L, y: y0 + s };
  s -= H;
  if (s < L) return { x: x0 + L - s, y: y0 + H };
  s -= L;
  return { x: x0, y: y0 + H - s };
}

function strokeArc(c, x, y, r, lw, alpha) {
  c.globalAlpha = alpha;
  c.lineWidth = lw;
  c.beginPath();
  c.arc(x, y, r, 0, TAU);
  c.stroke();
}

function drawGlint(c, sprite, x, y, size, alpha) {
  if (alpha <= 0.01) return;
  c.globalAlpha = alpha;
  c.drawImage(sprite, x - size / 2, y - size / 2, size, size);
}

/* ------------------------------------------------------------- scene ---- */

export function mount() {
  let sprites = null;
  let stars = [];
  let brightStars = [];
  let specks = [];
  let flare = null;
  let flareIn = rand(5, 9);
  let planet = null;
  let orbits = [];
  let craftScale = 1;
  let meteor = null;
  let meteorIn = rand(3, 8);
  let rings = [];
  let sparks = [];
  let glints = [];
  let doneFx = false;
  let wired = false;

  const par = { x: 0, y: 0 };
  const craft = {
    init: false,
    x: 0, y: 0, vx: 0, vy: 0,   // spring state
    ox: 0, oy: 0,               // pointer drift, decays back
    fx: 0, fy: 0,               // where it is drawn
    speed: 0,
    trail: [],                  // recent drawn positions, oldest first
    moonA: 0.6,
    ringT: 0.5,
    trailT: 0,
    glintT: 1.5,
  };

  function addRing(x, y, r1, life, a, col) {
    if (rings.length >= MAX_RINGS) return;
    rings.push({ x, y, r0: 4, r1, life, a, col, age: 0 });
  }

  function addSpark(x, y, vx, vy, life, size, col) {
    if (sparks.length >= MAX_SPARKS) return;
    sparks.push({ x, y, vx, vy, life, size, col, age: 0 });
  }

  function spawnMeteor(ctx) {
    const ang = Math.PI * 0.2 + rand(-0.15, 0.15);
    const sp = rand(900, 1200);
    meteor = {
      x: rand(0.1, 0.7) * ctx.w,
      y: rand(0.02, 0.3) * ctx.h,
      vx: Math.cos(ang) * sp,
      vy: Math.sin(ang) * sp,
      age: 0,
      life: rand(0.9, 1.2),
    };
    meteorIn = rand(6, 14);
  }

  return createScene({
    layers: [{ name: 'bg', z: -1 }, { name: 'fg', z: 5 }],
    vars: {
      star: '--peyk-star',
      ice: '--peyk-ice',
      coral: '--peyk-coral',
      brand: '--peyk-brand',
      planet: '--peyk-planet',
    },
    fallbacks: {
      star: '#f4f1ff',
      ice: '#8fd8e8',
      coral: '#ff8a5c',
      brand: '#d85a30',
      planet: '#17121f',
    },

    /* Mount, resize and palette change all come through here. Sprites are
       rebuilt for the current palette; the starfield is kept unless its count
       has to change, so a resize does not reshuffle the sky. */
    setup(ctx) {
      if (!wired) {
        wired = true;
        ctx.on('mode', (c) => { doneFx = c.mode === 'done'; });
        ctx.on('pointerdown', (c, p) => {
          if (!c.reduced) addRing(p.x, p.y, 26, 0.9, 0.6, 'coral');
        });
      }
      const small = ctx.w < 720;
      sprites = buildSprites(ctx.pal);
      const n = Math.min(MAX_STARS, Math.round((ctx.w * ctx.h) / 6500 * (small ? 0.55 : 1)));
      if (stars.length !== n) stars = seedStars(n);
      brightStars = stars.filter((s) => s.bright);
      if (!specks.length) specks = seedSpecks(ctx, small);
      const R = Math.max(ctx.w * 0.9, 480);
      planet = { cx: ctx.w * 0.5, cy: ctx.h * 0.88 + R, R };
      orbits = seedOrbits(ctx, small);
      craftScale = small ? 0.72 : 1;
    },

    update(ctx, dt) {
      const W = ctx.w;
      const H = ctx.h;
      const p = ctx.pointer;
      const tx = p.inside ? clamp((p.x - W / 2) / (W / 2), -1, 1) : 0;
      const ty = p.inside ? clamp((p.y - H / 2) / (H / 2), -1, 1) : 0;
      const kp = 1 - Math.exp(-dt * 3);
      par.x += (tx - par.x) * kp;
      par.y += (ty - par.y) * kp;

      stepEffects(ctx, dt);
      stepCraft(ctx, dt);
    },

    draw(ctx) {
      paintBackdrop(ctx);
      paintForeground(ctx);
    },
  });

  /* ============================================================ state ==== */

  function stepEffects(ctx, dt) {
    if (ctx.reduced) {
      meteor = null;
      flare = null;
      rings = [];
      sparks = [];
      glints = [];
      return;
    }

    // A bright star flares now and then.
    if (flare) {
      flare.age += dt;
      if (flare.age >= flare.life) flare = null;
    }
    flareIn -= dt;
    if (!flare && flareIn <= 0 && brightStars.length) {
      flare = { s: pick(brightStars), age: 0, life: 1.2 };
      flareIn = rand(5, 9);
    }

    meteorIn -= dt;
    if (!meteor && meteorIn <= 0) spawnMeteor(ctx);
    if (meteor) {
      meteor.age += dt;
      meteor.x += meteor.vx * dt;
      meteor.y += meteor.vy * dt;
      if (meteor.age >= meteor.life) meteor = null;
    }

    for (const r of rings) r.age += dt;
    rings = rings.filter((r) => r.age < r.life);

    const drag = Math.exp(-dt * 2.5);
    for (const s of sparks) {
      s.age += dt;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      s.vx *= drag;
      s.vy *= drag;
    }
    sparks = sparks.filter((s) => s.age < s.life);

    // A word glint rides its word; it goes when the word does.
    for (const g of glints) {
      g.age += dt;
      g.r = g.w.rect();
    }
    glints = glints.filter((g) => g.r && g.age < g.life);
  }

  /* Where the craft wants to be, by mode. The spring does the moving. */
  function craftTarget(ctx) {
    const W = ctx.w;
    const H = ctx.h;
    const k = craftScale;
    const m = ctx.mode;

    if (m === 'busy') {
      const inset = 34;
      const L = W - inset * 2;
      const Hh = H - inset * 2;
      const P = 2 * (L + Hh);
      const s = ((ctx.t * 0.035) % 1) * P;      // about a 28 s lap
      return perimeter(s, inset, inset, L, Hh);
    }

    const cr = ctx.anchor('composer');

    if (m === 'empty') {
      if (!cr) return { x: W * 0.8, y: H - 120 };
      const a = ctx.t * 0.5;
      return {
        x: cr.left + cr.width * 0.86 + Math.cos(a) * 16 * k,
        y: cr.top - 44 + Math.sin(a) * 10 * k,
      };
    }

    if (m === 'done') {
      if (!cr) return { x: W * 0.5, y: H - 120 };
      return { x: cr.left + cr.width * 0.5, y: cr.top - 30 };
    }

    // idle: park in the margin beside the transcript, or top right if none.
    const bob = Math.sin(ctx.t * 0.9) * 3;
    const tr = ctx.anchor('transcript');
    if (tr) {
      const room = W - tr.right;
      if (room > 40) return { x: tr.right + room / 2, y: Math.max(44, tr.top + 40) + bob };
    }
    // No margin (a phone): just above the composer's right end, clear of the
    // question bubbles that sit against the top right.
    if (cr) return { x: cr.right - 26 * k, y: cr.top - 26 * k + bob };
    return { x: W - 26 * k - 4, y: 34 + bob };
  }

  function stepCraft(ctx, dt) {
    const c = craft;
    const W = ctx.w;
    const H = ctx.h;
    const target = craftTarget(ctx);

    if (ctx.reduced || !c.init) {
      c.init = true;
      c.x = target.x;
      c.y = target.y;
      c.vx = 0;
      c.vy = 0;
      c.ox = 0;
      c.oy = 0;
      c.trail.length = 0;
    } else {
      c.vx += ((target.x - c.x) * SPRING_K - c.vx * SPRING_D) * dt;
      c.vy += ((target.y - c.y) * SPRING_K - c.vy * SPRING_D) * dt;
      const sp = Math.hypot(c.vx, c.vy);
      if (sp > MAX_SPEED) {
        c.vx *= MAX_SPEED / sp;
        c.vy *= MAX_SPEED / sp;
      }
      c.x += c.vx * dt;
      c.y += c.vy * dt;

      // Shy of the cursor: a gentle push away inside 90px, decaying back.
      const p = ctx.pointer;
      if (p.inside) {
        const ex = c.x + c.ox - p.x;
        const ey = c.y + c.oy - p.y;
        const d = Math.hypot(ex, ey);
        if (d < 90 && d > 0.001) {
          const f = ((90 - d) / 90) * 240 * dt;
          c.ox += (ex / d) * f;
          c.oy += (ey / d) * f;
          const m = Math.hypot(c.ox, c.oy);
          if (m > 60) {
            c.ox *= 60 / m;
            c.oy *= 60 / m;
          }
        }
      }
      const dec = Math.exp(-dt * 3.5);
      c.ox *= dec;
      c.oy *= dec;
    }

    const margin = 26 * craftScale;
    c.fx = clamp(c.x + c.ox, margin, W - margin);
    c.fy = clamp(c.y + c.oy, margin, H - margin);
    c.speed = Math.hypot(c.vx, c.vy);
    c.moonA += dt * (ctx.reduced ? 0 : ctx.mode === 'busy' ? 2.6 : 1.6);

    if (ctx.reduced) {
      c.trail.length = 0;
    } else {
      c.trail.push({ x: c.fx, y: c.fy });
      if (c.trail.length > MAX_TRAIL) c.trail.shift();
      signals(ctx, dt);
    }
  }

  /* Rings, sparkle trails, the done burst and the word glints. */
  function signals(ctx, dt) {
    const c = craft;
    const k = craftScale;
    const m = ctx.mode;
    const x = c.fx;
    const y = c.fy;

    // A fast craft leaves a small sparkle trail behind it.
    if (c.speed > 200) {
      c.trailT -= dt;
      if (c.trailT <= 0) {
        c.trailT = 0.035;
        addSpark(x, y, rand(-8, 8), rand(-8, 8), rand(0.45, 0.7), rand(4, 6), 'ice');
      }
    }

    if (m === 'empty') {
      c.ringT -= dt;
      if (c.ringT <= 0) {
        c.ringT = 4;
        addRing(x, y, 60 * k, 1.6, 0.6, 'ice');
      }
    } else if (m === 'busy') {
      c.ringT -= dt;
      if (c.ringT <= 0) {
        c.ringT = 0.9;
        addRing(x, y, 70 * k, 1.2, 0.6, 'brand');
      }
    } else {
      c.ringT = 0.6;
    }

    if (m === 'done' && doneFx && ctx.modeAge > 0.9) {
      doneFx = false;
      for (let i = 0; i < 36; i++) {
        const a = (i / 36) * TAU + rand(-0.1, 0.1);
        const sp = rand(60, 200);
        addSpark(x, y, Math.cos(a) * sp, Math.sin(a) * sp, rand(0.9, 1.5), rand(8, 16), pick(['star', 'ice', 'coral']));
      }
      addRing(x, y, 120 * k, 1.8, 0.7, 'coral');
    }

    if (m === 'idle' || m === 'done') {
      c.glintT -= dt;
      if (c.glintT <= 0) {
        c.glintT = rand(2, 4);
        if (glints.length < MAX_WORD_GLINTS) {
          const ws = ctx.words(40);
          if (ws.length) {
            const wd = pick(ws);
            const r = wd.rect();
            if (r) glints.push({ w: wd, r, age: 0, life: 1.1, col: pick(['star', 'ice', 'coral']) });
          }
        }
      }
    } else {
      c.glintT = 1.5;
    }
  }

  /* ========================================================= painting ==== */

  function paintBackdrop(ctx) {
    const bx = ctx.layer('bg');
    if (!bx || !sprites) return;
    const { w: W, h: H, t, pal, pointer } = ctx;
    ctx.clear('bg');

    // Stars, with the ones near the cursor brightened and remembered for the
    // constellation lines.
    const near = [];
    for (const s of stars) {
      const d = DEPTH_PARALLAX[s.depth];
      const x = s.nx * W + par.x * d;
      const y = s.ny * H + par.y * d;
      let a = s.base * (0.6 + 0.4 * Math.sin(t * s.sp + s.ph));
      if (pointer.inside) {
        const dx = x - pointer.x;
        const dy = y - pointer.y;
        if (dx * dx + dy * dy < 14400) {
          a = Math.min(1, a + 0.4);
          if (near.length < 24) near.push({ x, y });
        }
      }

      bx.globalAlpha = a;
      bx.fillStyle = pal[s.col];
      bx.beginPath();
      bx.arc(x, y, s.r, 0, TAU);
      bx.fill();

      if (s.bright) {
        const sp = sprites[s.col];
        bx.globalAlpha = a * 0.45;
        bx.drawImage(sp.halo, x - s.halo, y - s.halo, s.halo * 2, s.halo * 2);
        const g = Math.pow(Math.max(0, Math.sin((TAU * t) / s.gp + s.gph)), 6);
        if (g > 0.03) {
          const L = s.gl * (0.55 + 0.45 * g);
          bx.globalAlpha = g * 0.9;
          bx.drawImage(sp.glint, x - L / 2, y - L / 2, L, L);
        }
        if (flare && flare.s === s) {
          const q = flare.age / flare.life;
          const f = Math.sin(Math.PI * q);
          const L = 34 * f + 6;
          bx.globalAlpha = f * 0.6;
          bx.drawImage(sp.halo, x - 30 * f, y - 30 * f, 60 * f, 60 * f);
          bx.globalAlpha = f * 0.95;
          bx.drawImage(sp.glint, x - L / 2, y - L / 2, L, L);
        }
      }
    }

    // A faint diagonal band of tiny twinkling specks. Kept dim on purpose.
    bx.fillStyle = pal.ice;
    for (const s of specks) {
      const x = s.u * W + s.off * W * 0.03;
      const y = (0.9 - 0.7 * s.u) * H + s.off * H * 0.07;
      bx.globalAlpha = s.a * (0.5 + 0.5 * Math.sin(t * s.sp + s.ph));
      bx.beginPath();
      bx.arc(x, y, s.r, 0, TAU);
      bx.fill();
    }

    if (near.length > 1) {
      bx.strokeStyle = pal.star;
      bx.globalAlpha = 0.35;
      bx.lineWidth = 0.6;
      bx.beginPath();
      let lines = 0;
      for (let i = 0; i < near.length && lines < MAX_CONSTELLATION; i++) {
        for (let j = i + 1; j < near.length && lines < MAX_CONSTELLATION; j++) {
          const dx = near[i].x - near[j].x;
          const dy = near[i].y - near[j].y;
          if (dx * dx + dy * dy < 9025) {
            bx.moveTo(near[i].x, near[i].y);
            bx.lineTo(near[j].x, near[j].y);
            lines++;
          }
        }
      }
      if (lines) bx.stroke();
    }

    // The planet: only its top shows, a dark limb with a thin coral rim.
    if (planet) {
      bx.globalAlpha = 1;
      bx.fillStyle = pal.planet;
      bx.beginPath();
      bx.arc(planet.cx, planet.cy, planet.R, 0, TAU);
      bx.fill();
      bx.strokeStyle = pal.coral;
      strokeArc(bx, planet.cx, planet.cy, planet.R, 10, 0.08);
      strokeArc(bx, planet.cx, planet.cy, planet.R, 3, 0.2);
      strokeArc(bx, planet.cx, planet.cy, planet.R, 1, 0.8);
    }

    // Orbits, each with a satellite and a fading trail. The far half is dimmer.
    bx.strokeStyle = pal.star;
    for (const o of orbits) {
      bx.lineWidth = 1;
      bx.globalAlpha = o.a;
      bx.beginPath();
      bx.ellipse(o.cx, o.cy, o.rx, o.ry, o.tilt, 0, Math.PI);
      bx.stroke();
      bx.globalAlpha = o.a * 0.4;
      bx.beginPath();
      bx.ellipse(o.cx, o.cy, o.rx, o.ry, o.tilt, Math.PI, TAU);
      bx.stroke();

      const th = o.ph + t * o.speed;
      const back = Math.sign(o.speed);
      if (!ctx.reduced) {
        for (let k = 1; k <= 7; k++) {
          const q = orbitPoint(o, th - back * k * 0.075);
          bx.globalAlpha = o.a * 2.2 * (1 - k / 8);
          bx.fillStyle = pal.ice;
          bx.beginPath();
          bx.arc(q.x, q.y, 0.4 + 1.2 * (1 - k / 8), 0, TAU);
          bx.fill();
        }
      }
      const sat = orbitPoint(o, th);
      bx.globalAlpha = Math.sin(th) > 0 ? 0.95 : 0.45;
      bx.fillStyle = pal.ice;
      bx.beginPath();
      bx.arc(sat.x, sat.y, 1.9, 0, TAU);
      bx.fill();
    }

    // The shooting star: a short tail that tapers to nothing.
    if (meteor) {
      const m = meteor;
      const f = 1 - m.age / m.life;
      const sp = Math.hypot(m.vx, m.vy);
      const ux = m.vx / sp;
      const uy = m.vy / sp;
      const L = 170;
      bx.strokeStyle = pal.star;
      bx.lineCap = 'round';
      for (let i = 0; i < 10; i++) {
        const a0 = i / 10;
        const a1 = (i + 1) / 10;
        bx.globalAlpha = f * (1 - a0) * 0.9;
        bx.lineWidth = 0.4 + 1.6 * (1 - a0);
        bx.beginPath();
        bx.moveTo(m.x - ux * L * a0, m.y - uy * L * a0);
        bx.lineTo(m.x - ux * L * a1, m.y - uy * L * a1);
        bx.stroke();
      }
      bx.globalAlpha = f;
      bx.fillStyle = pal.star;
      bx.beginPath();
      bx.arc(m.x, m.y, 1.6, 0, TAU);
      bx.fill();
    }

    bx.globalAlpha = 1;
  }

  function paintForeground(ctx) {
    const fg = ctx.layer('fg');
    if (!fg || !sprites) return;
    const pal = ctx.pal;
    ctx.clear('fg');

    for (const r of rings) {
      const q = r.age / r.life;
      const e = 1 - (1 - q) * (1 - q);
      fg.globalAlpha = r.a * (1 - q);
      fg.strokeStyle = pal[r.col];
      fg.lineWidth = 2;
      fg.beginPath();
      fg.arc(r.x, r.y, r.r0 + (r.r1 - r.r0) * e, 0, TAU);
      fg.stroke();
    }

    for (const s of sparks) {
      const q = s.age / s.life;
      drawGlint(fg, sprites[s.col].glint, s.x, s.y, s.size * (1 - 0.5 * q), (1 - q) * 0.9);
    }

    // A word glint: small, and gone within a second.
    for (const g of glints) {
      const r = g.r;
      const alpha = Math.sin(Math.PI * (g.age / g.life)) * 0.85;
      drawGlint(fg, sprites[g.col].glint, r.left + r.width * 0.5, r.top, 7, alpha);
    }

    paintCraft(fg, pal);
    fg.globalAlpha = 1;
  }

  /* The Peyk craft: a coral centre, an open ring, and a moon riding the gap. */
  function paintCraft(fg, pal) {
    const c = craft;
    if (!c.init) return;
    const k = craftScale;
    const R = CRAFT_R * k;
    const x = c.fx;
    const y = c.fy;

    // Comet trail: tapered, oldest segments faintest.
    const tr = c.trail;
    if (tr.length > 1 && c.speed > 25) {
      fg.strokeStyle = pal.coral;
      fg.lineCap = 'round';
      for (let i = 1; i < tr.length; i++) {
        const f = i / tr.length;
        fg.globalAlpha = f * 0.55;
        fg.lineWidth = (0.6 + 2.4 * f) * k;
        fg.beginPath();
        fg.moveTo(tr[i - 1].x, tr[i - 1].y);
        fg.lineTo(tr[i].x, tr[i].y);
        fg.stroke();
      }
    }

    // Soft pre-rendered coral halo behind the whole craft.
    fg.globalAlpha = 0.5;
    fg.drawImage(sprites.coral.halo, x - 45 * k, y - 45 * k, 90 * k, 90 * k);

    fg.globalAlpha = 0.9;
    fg.strokeStyle = pal.star;
    fg.lineWidth = 2.2 * k;
    fg.beginPath();
    fg.arc(x, y, R, c.moonA + CRAFT_GAP, c.moonA + TAU - CRAFT_GAP);
    fg.stroke();

    fg.globalAlpha = 1;
    fg.fillStyle = pal.coral;
    fg.beginPath();
    fg.arc(x, y, 4.5 * k, 0, TAU);
    fg.fill();

    fg.fillStyle = pal.star;
    fg.beginPath();
    fg.arc(x + Math.cos(c.moonA) * R, y + Math.sin(c.moonA) * R, 3 * k, 0, TAU);
    fg.fill();
  }
}
