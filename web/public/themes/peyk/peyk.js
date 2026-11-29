/* ============================================================================
   Peyk — the scenery.

   A night sky seen from orbit: a dark limb along the bottom edge, three tilted
   orbits to the upper right with a satellite on each, a shooting star now and
   then, and a starfield that drifts, twinkles, glints and parallaxes with the
   pointer.

   The foreground is the Peyk craft itself, the app's logo come alive: a coral
   centre, an open ring, and a moon riding the gap in it. It hovers above the
   composer on a fresh chat and in the margin beside a transcript, and now and
   then flies one slow loop. It does not react to messages: motion beside the
   text pulls the eye off it.

   Everything it needs from the app arrives through ctx: mode, anchors, words,
   pointer. Nothing here queries the page or writes to its DOM.
   ========================================================================== */

import { createScene } from '../drivers/scene-kit.js';

const TAU = Math.PI * 2;
const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const pick = (arr) => arr[(Math.random() * arr.length) | 0];

const MAX_STARS = 280;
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
const SPRING_K = 2.2;                               // craft pull toward its resting place
const SPRING_D = 3;                                 // damping: it settles without bouncing
const LOOP_SECONDS = 8;                             // how long one occasional loop takes
const LOOP_EVERY = [35, 70];                        // seconds between loops
const STAR_DRIFT = [2, 4, 7];                       // px/s, far to near
const STAR_BLEED = 30;                              // how far past the edges stars wrap
const SPECK_DRIFT = 0.004;                          // share of the band per second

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
    const lean = -0.55 + i * 0.5 + rand(-0.08, 0.08);
    return {
      cx, cy, rx,
      ry: rx * rand(0.28, 0.4),
      lean,
      tilt: lean,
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
  let glints = [];
  let glintIn = 4;

  const par = { x: 0, y: 0 };
  const craft = {
    init: false,
    x: 0, y: 0, vx: 0, vy: 0,   // spring state
    fx: 0, fy: 0,               // where it is drawn
    speed: 0,
    trail: [],                  // recent drawn positions, oldest first
    moonA: 0.6,
    loop: -1,                   // progress through a loop, or -1 between loops
    loopIn: rand(...LOOP_EVERY),
  };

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

    // A word glint rides its word; it goes when the word does.
    for (const g of glints) {
      g.age += dt;
      g.r = g.w.rect();
    }
    glints = glints.filter((g) => g.r && g.age < g.life);
  }

  /* Now and then, once a reply is on the page, a word on it catches the light. */
  function stepWordGlints(ctx, dt) {
    if (ctx.mode !== 'idle' && ctx.mode !== 'done') return;
    glintIn -= dt;
    if (glintIn > 0) return;
    glintIn = rand(6, 12);
    if (glints.length >= MAX_WORD_GLINTS) return;
    const ws = ctx.words(40);
    if (!ws.length) return;
    const wd = pick(ws);
    const r = wd.rect();
    if (r) glints.push({ w: wd, r, age: 0, life: 1.4, col: pick(['star', 'ice', 'coral']) });
  }

  /* Where the craft rests. Only a fresh chat differs: sending and answering
     never move it. */
  function craftHome(ctx) {
    // The chat's own right edge: a source pane may stand beside it.
    const W = document.querySelector('main')?.getBoundingClientRect().right ?? ctx.w;
    const H = ctx.h;
    const k = craftScale;
    const cr = ctx.anchor('composer');

    if (ctx.mode === 'empty') {
      if (!cr) return { x: W * 0.8, y: H - 120 };
      return { x: cr.left + cr.width * 0.86, y: cr.top - 44 };
    }

    // In the margin beside the transcript, at a fixed height.
    const tr = ctx.anchor('transcript');
    if (tr && W - tr.right > 60) return { x: tr.right + (W - tr.right) / 2, y: 96 };
    // No margin (a phone): just above the composer's right end, clear of the
    // question bubbles that sit against the top right.
    if (cr) return { x: cr.right - 26 * k, y: cr.top - 26 * k };
    return { x: W - 26 * k - 4, y: 34 };
  }

  /* A slow hover, and every so often one gentle loop that starts and ends at
     rest. */
  function craftDrift(ctx, dt) {
    const c = craft;
    const k = craftScale;
    if (ctx.reduced) return { x: 0, y: 0 };
    let x = Math.cos(ctx.t * 0.3) * 5 * k;
    let y = Math.sin(ctx.t * 0.45) * 5 * k;

    if (c.loop < 0) {
      // A loop waits for a turn to finish.
      if (ctx.mode !== 'busy') c.loopIn -= dt;
      if (c.loopIn <= 0) c.loop = 0;
    } else {
      c.loop += dt / LOOP_SECONDS;
      if (c.loop >= 1) {
        c.loop = -1;
        c.loopIn = rand(...LOOP_EVERY);
      } else {
        const a = TAU * c.loop * c.loop * (3 - 2 * c.loop);
        x -= Math.sin(a) * 34 * k;
        y -= (1 - Math.cos(a)) * 22 * k;
      }
    }
    return { x, y };
  }

  function stepCraft(ctx, dt) {
    const c = craft;
    const W = ctx.w;
    const H = ctx.h;
    const home = craftHome(ctx);

    if (ctx.reduced || !c.init) {
      c.init = true;
      c.x = home.x;
      c.y = home.y;
      c.vx = 0;
      c.vy = 0;
      c.trail.length = 0;
    } else {
      c.vx += ((home.x - c.x) * SPRING_K - c.vx * SPRING_D) * dt;
      c.vy += ((home.y - c.y) * SPRING_K - c.vy * SPRING_D) * dt;
      c.x += c.vx * dt;
      c.y += c.vy * dt;
    }

    const drift = craftDrift(ctx, dt);
    const margin = 26 * craftScale;
    const fx = clamp(c.x + drift.x, margin, W - margin);
    const fy = clamp(c.y + drift.y, margin, H - margin);
    c.speed = dt > 0 && !ctx.reduced ? Math.hypot(fx - c.fx, fy - c.fy) / dt : 0;
    c.fx = fx;
    c.fy = fy;
    c.moonA += dt * (ctx.reduced ? 0 : 0.7);

    if (ctx.reduced) {
      c.trail.length = 0;
    } else {
      c.trail.push({ x: c.fx, y: c.fy });
      if (c.trail.length > MAX_TRAIL) c.trail.shift();
      stepWordGlints(ctx, dt);
    }
  }
  /* ========================================================= painting ==== */

  function paintBackdrop(ctx) {
    const bx = ctx.layer('bg');
    if (!bx || !sprites) return;
    const { w: W, h: H, t, pal, pointer } = ctx;
    ctx.clear('bg');

    // Stars drift slowly on their own, the near ones fastest, and wrap round
    // out of sight. The ones near the cursor are brightened and remembered for
    // the constellation lines.
    const near = [];
    const clock = ctx.reduced ? 0 : t;
    const span = W + STAR_BLEED * 2;
    for (const s of stars) {
      const d = DEPTH_PARALLAX[s.depth];
      const drifted = (s.nx * span - clock * STAR_DRIFT[s.depth]) % span;
      const x = (drifted < 0 ? drifted + span : drifted) - STAR_BLEED + par.x * d;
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
      const u = (s.u + clock * SPECK_DRIFT) % 1;
      const x = u * W + s.off * W * 0.03;
      const y = (0.9 - 0.7 * u) * H + s.off * H * 0.07;
      // Faded at both ends of the band, so the wrap is never seen.
      const ends = Math.min(1, u * 12, (1 - u) * 12);
      bx.globalAlpha = s.a * ends * (0.5 + 0.5 * Math.sin(t * s.sp + s.ph));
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
      // Each orbit rocks very slowly about its own tilt.
      o.tilt = o.lean + Math.sin(clock * 0.07 + o.ph) * 0.09;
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
    if (tr.length > 1 && c.speed > 12) {
      fg.strokeStyle = pal.coral;
      fg.lineCap = 'round';
      for (let i = 1; i < tr.length; i++) {
        const f = i / tr.length;
        fg.globalAlpha = f * 0.3 * Math.min(1, (c.speed - 12) / 40);
        fg.lineWidth = (0.6 + 2.4 * f) * k;
        fg.beginPath();
        fg.moveTo(tr[i - 1].x, tr[i - 1].y);
        fg.lineTo(tr[i].x, tr[i].y);
        fg.stroke();
      }
    }

    // Soft pre-rendered coral halo behind the whole craft.
    fg.globalAlpha = 0.35;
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
