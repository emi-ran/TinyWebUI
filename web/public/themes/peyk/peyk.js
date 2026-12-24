/* ============================================================================
   Peyk — the scenery.

   A night sky seen from orbit: a dark limb along the bottom edge, three tilted
   orbits to the upper right with a satellite on each, a shooting star now and
   then, and a starfield that drifts, twinkles, glints and parallaxes with the
   pointer.

   The foreground is the Peyk craft itself, the app's logo come alive: a coral
   centre, an open ring, and a moon riding the gap in it. On a fresh chat it IS
   the logo over the greeting (the static one is hidden while the scene runs):
   full size, in the logo's own coral, floating in place. The first message
   launches it: it hops off, thins into the white-ringed craft on the way, and
   glides to the margin beside the transcript, where it hovers and now and then
   flies one slow loop. A new chat brings it home to the greeting again. A voice
   call draws it into the call's picture: it grows as it flies there and hands
   over to the picture as it lands, and comes back out of it when the call ends.
   It does not react to messages: motion beside the text pulls the eye off it.

   Everything it needs from the app arrives through ctx: mode, anchors, words,
   pointer. Nothing here queries the page or writes to its DOM.
   ========================================================================== */

import { createScene } from '../drivers/scene-kit.js';
import { closeOrbit, openOrbit } from './orbit.js';

// The call's picture stays hidden until the craft has arrived (peyk.css reads
// this), so the two are never on screen apart.
function setLanded(on) {
  const root = document.documentElement.dataset;
  if (on === (root.peykLanded === 'true')) return;
  if (on) root.peykLanded = 'true';
  else delete root.peykLanded;
}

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
const DOCK_SPRING = [4, 4];                         // K, D flying home to the greeting
const LIVE_SPRING = [18, 8.5];                      // K, D flying into a call's picture
const LOGO_GAP = 0.66;                              // the logo's own ring gap, rad
const FLOAT_SECONDS = 11;                           // one rise and fall while it sits as the logo
const STAR_DRIFT = [2, 4, 7];                       // px/s, far to near
const STAR_BLEED = 30;                              // how far past the edges stars wrap
const SPECK_DRIFT = 0.004;                          // share of the band per second

/* ----------------------------------------------------------- helpers ---- */

const lerp = (a, b, t) => a + (b - a) * t;
/** Exponential approach: the share of the way to cover this frame at `rate` per second. */
const ease = (rate, dt) => 1 - Math.exp(-rate * dt);

function parseHex(s) {
  const text = String(s).trim();
  // A computed colour, or a mix already made here: rgb(r, g, b) or color(srgb r g b).
  const rgb = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/.exec(text);
  if (rgb) return [rgb[1], rgb[2], rgb[3]].map(Number);
  const srgb = /^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/.exec(text);
  if (srgb) return [srgb[1], srgb[2], srgb[3]].map((v) => Math.round(Number(v) * 255));
  const h = text.replace(/^#/, '');
  const full = h.length === 3 ? h.replace(/./g, (c) => c + c) : h;
  if (!/^[0-9a-f]{6}$/i.test(full)) return null;
  const n = parseInt(full, 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
}
/** Two palette colours mixed; a value that is not plain hex just switches halfway. */
function mixColor(a, b, t) {
  const pa = parseHex(a), pb = parseHex(b);
  if (!pa || !pb) return t < 0.5 ? a : b;
  const c = pa.map((v, i) => Math.round(lerp(v, pb[i], t)));
  return `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
}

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

function sizeOrbits(ctx, small, orbits) {
  const base = Math.min(ctx.w, ctx.h) * (small ? 0.62 : 1);
  const cx = ctx.w * 0.72;
  const cy = ctx.h * 0.3;
  for (let i = 0; i < 3; i++) {
    const o = orbits[i] ??= {
      lean: -0.55 + i * 0.5 + rand(-0.08, 0.08),
      ratio: rand(0.28, 0.4),
      a: rand(0.1, 0.2),
      speed: rand(0.05, 0.09) * (Math.random() < 0.5 ? -1 : 1),
      ph: rand(0, TAU),
    };
    o.cx = cx;
    o.cy = cy;
    o.rx = base * (0.28 + i * 0.16);
    o.ry = o.rx * o.ratio;
  }
}

function orbitPoint(o, th) {
  const x = Math.cos(th) * o.rx;
  const y = Math.sin(th) * o.ry;
  const c = o.cosTilt;
  const s = o.sinTilt;
  return { x: o.cx + x * c - y * s, y: o.cy + x * s + y * c };
}

function strokeRim(c, lw, alpha) {
  c.globalAlpha = alpha;
  c.lineWidth = lw;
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
  let spritePalette = '';
  const starPool = [];
  let stars = [];
  let brightStars = [];
  let specks = [];
  let flare = null;
  let flareIn = rand(5, 9);
  let planet = null;
  const orbits = [];
  let craftScale = 1;
  let meteor = null;
  let meteorIn = rand(3, 8);
  let glints = [];
  let clearAll = false;
  let previousHalo = null;
  let glintIn = 4;

  const par = { x: 0, y: 0 };
  let peek = null;              // the stand-in craft for screens with no margin
  const craft = {
    init: false,
    q: 0,                       // how far it has taken on the call picture's drawing
    ink: null,                  // that picture's colour
    x: 0, y: 0, vx: 0, vy: 0,   // spring state
    fx: 0, fy: 0,               // where it is drawn
    speed: 0,
    trail: [],                  // recent drawn positions, oldest first
    moonA: 0.6,
    loop: -1,                   // progress through a loop, or -1 between loops
    loopIn: rand(...LOOP_EVERY),
    k: 1,                       // drawn size, as a share of CRAFT_R
    m: 0,                       // 0 the white-ringed craft, 1 the coral logo
    a: 1,                       // opacity: 0 once handed over to a call's picture
    docked: false,              // sitting as the logo over the greeting
    inCall: false,              // flying to, or inside, a call's picture
    spark: 0,                   // the logo's occasional glint, 0..1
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

  const unmount = createScene({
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

    // Keyboard animation resizes the viewport repeatedly. Preserve the sky's
    // random positions and orbit phases, including stars that come back.
    setup(ctx) {
      const small = ctx.w < 720;
      const palette = [ctx.pal.star, ctx.pal.ice, ctx.pal.coral].join('|');
      if (palette !== spritePalette) {
        sprites = buildSprites(ctx.pal);
        spritePalette = palette;
      }
      const n = Math.min(MAX_STARS, Math.round((ctx.w * ctx.h) / 8500 * (small ? 0.4 : 1)));
      if (stars.length !== n) {
        if (starPool.length < n) starPool.push(...seedStars(n - starPool.length));
        stars = starPool.slice(0, n);
        brightStars = stars.filter((s) => s.bright);
      }
      if (!specks.length) specks = seedSpecks(ctx, small);
      const R = Math.max(ctx.w * 0.9, 480);
      planet = { cx: ctx.w * 0.5, cy: ctx.h * 0.88 + R, R };
      sizeOrbits(ctx, small, orbits);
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
  // Some mobile browsers resize only the visual viewport. Never persist
  // keyboard geometry across zoom, a layout resize or a theme change.
  const viewport = window.visualViewport;
  const style = document.documentElement.style;
  function clearViewport() {
    for (const key of ['height', 'top', 'bottom']) style.removeProperty('--peyk-' + key);
  }
  function fitViewport() {
    if (!viewport || viewport.scale !== 1 || viewport.height >= innerHeight - 1) {
      clearViewport();
      return;
    }
    const top = Math.max(0, viewport.offsetTop);
    style.setProperty('--peyk-height', viewport.height + 'px');
    style.setProperty('--peyk-top', top + 'px');
    style.setProperty('--peyk-bottom', (top + viewport.height) + 'px');
  }
  viewport?.addEventListener('resize', fitViewport);
  viewport?.addEventListener('scroll', fitViewport);
  window.addEventListener('resize', fitViewport);
  fitViewport();

  // A tap on the craft opens the game. It is painted behind the page, so the
  // hit is worked out from where it was last drawn; anything that answers a
  // click itself comes first.
  const root = document.documentElement;
  const OWN_CLICK = 'a,button,input,textarea,select,label,summary,dialog,[role="button"],[role="menu"],[role="dialog"],[contenteditable="true"]';
  const onCraft = (e) => craft.init && craft.a > 0.5 && !craft.inCall && root.dataset.live !== 'true'
    && e.target instanceof Element && !e.target.closest(OWN_CLICK)
    && Math.hypot(e.clientX - craft.fx, e.clientY - craft.fy) < Math.max(24, CRAFT_R * craft.k + 8);
  const onClick = (e) => { if (onCraft(e) && !String(getSelection())) openOrbit(); };
  const onHover = (e) => {
    const over = e.pointerType === 'mouse' && onCraft(e);
    if (over !== (root.dataset.peykCraft === 'true')) {
      if (over) root.dataset.peykCraft = 'true';
      else delete root.dataset.peykCraft;
    }
  };
  addEventListener('click', onClick);
  addEventListener('pointermove', onHover, { passive: true });

  // Without a margin beside the transcript (a phone) the craft is not on screen
  // while a reply is written, so a small one waits over the composer instead.
  peek = document.createElement('button');
  peek.type = 'button';
  peek.className = 'peyk-craft-button';
  peek.hidden = true;
  peek.setAttribute('aria-label', root.lang === 'tr' ? 'Yörünge' : 'Orbit');
  peek.innerHTML = '<svg viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="8.5" fill="#d85a30"/>'
    + '<path d="M54 32A22 22 0 1 1 32 10" fill="none" stroke="#ff8a5c" stroke-width="7" stroke-linecap="round"/>'
    + '<circle cx="47.6" cy="16.4" r="7.5" fill="#8fd8e8"/></svg>';
  peek.addEventListener('click', openOrbit);
  document.body.append(peek);

  return () => {
    removeEventListener('click', onClick);
    removeEventListener('pointermove', onHover);
    delete root.dataset.peykCraft;
    peek.remove();
    closeOrbit();
    viewport?.removeEventListener('resize', fitViewport);
    viewport?.removeEventListener('scroll', fitViewport);
    window.removeEventListener('resize', fitViewport);
    clearViewport();
    unmount();
    setLanded(false);
  };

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
    if (tr && W - tr.right > 60) return { x: tr.right + (W - tr.right) / 2, y: 96, margin: true };
    // Without a margin, fade the craft out towards the composer.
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
      // A loop waits for a turn to finish, and never starts from the logo's place or a call.
      if (ctx.mode !== 'busy' && !c.docked && !c.inCall) c.loopIn -= dt;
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

  /* The logo over a fresh chat's greeting: its centre, and the size that makes
     the craft's ring the logo's ring (22 of the mark's 64 units). */
  function dockSpot(ctx) {
    const r = ctx.anchor('mascot');
    if (!r) return null;
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, k: (r.width * 22 / 64) / CRAFT_R };
  }

  /* A voice call's picture, sized to its ring (LiveVisual draws it at 0.34 of its width). */
  function callSpot(ctx) {
    if (!ctx.live) return null;
    const r = ctx.anchor('live');
    if (!r) return null;
    const el = document.querySelector('.live-visual');
    return {
      x: r.left + r.width / 2,
      y: r.top + r.height / 2,
      k: (r.width * 0.34) / CRAFT_R,
      // Its ink changes with the call's state, so it is read each frame.
      color: el ? getComputedStyle(el).color : null,
      angle: el && el.dataset.angle !== undefined ? Number(el.dataset.angle) : null,
    };
  }

  function stepCraft(ctx, dt) {
    const c = craft;
    const W = ctx.w;
    const H = ctx.h;
    const call = callSpot(ctx);
    const dock = call ? null : dockSpot(ctx);
    const home = call || dock || craftHome(ctx);
    const snap = ctx.reduced || !c.init;
    const hide = !call && !dock && !home.margin;
    if (peek) {
      peek.hidden = !(hide && ctx.mode === 'busy');
      if (!peek.hidden) {
        // The transcript's bottom right corner: the text field is only part of the
        // composer's box, and a queue or task card may stand between the two.
        const log = ctx.anchor('scroller');
        peek.style.left = (log ? log.right - 36 : home.x) + 'px';
        peek.style.top = (log ? log.bottom - 28 : home.y) + 'px';
      }
    }

    // Lifting off the greeting: a small hop up and back, so it leaves rather than slides.
    if (!snap && c.docked && !dock && !call) {
      c.vx -= 60 * c.k;
      c.vy -= 220 * c.k;
    }
    // The greeting can move at once (the sidebar closing or opening shifts the page by its width):
    // the logo moves with it, rather than flying after it, shrinking to a craft on the way.
    if (dock && c.docked && Number.isFinite(c.dockX) && !snap) {
      const dx = dock.x - c.dockX;
      const dy = dock.y - c.dockY;
      if (Math.hypot(dx, dy) > 24) { c.x += dx; c.y += dy; c.trail.length = 0; }
    }
    c.dockX = dock ? dock.x : NaN;
    c.dockY = dock ? dock.y : NaN;
    c.docked = !!dock;
    c.inCall = !!call;

    if (snap) {
      c.init = true;
      c.x = home.x;
      c.y = home.y;
      c.vx = 0;
      c.vy = 0;
      c.trail.length = 0;
    } else {
      const [K, D] = call ? LIVE_SPRING : dock ? DOCK_SPRING : [SPRING_K, SPRING_D];
      c.vx += ((home.x - c.x) * K - c.vx * D) * dt;
      c.vy += ((home.y - c.y) * K - c.vy * D) * dt;
      c.x += c.vx * dt;
      c.y += c.vy * dt;
    }

    // Once on the picture it rides it wherever the layout carries it (the first
    // line of the call moves the picture far at once), never left behind.
    if (call && c.arrived) {
      c.x = home.x;
      c.y = home.y;
      c.vx = 0;
      c.vy = 0;
      c.k = call.k;
      c.q = 1;
    }
    // How close it is to where it is going, for the changes that land with it.
    const dist = Math.hypot(home.x - c.x, home.y - c.y);
    const near = clamp(1 - dist / 140, 0, 1);

    // The logo's look comes on as it nears the greeting, and goes in the first
    // second after it lifts off.
    const mTo = dock ? near * near : 0;
    // Its size grows with that look, or straight away toward a call's picture.
    const kTo = call ? call.k : dock ? lerp(craftScale, dock.k, mTo) : craftScale;
    // In a call it hands over to the picture once it is there.
    const landed = call && (c.arrived || (dist < 12 && c.q > 0.95 && Math.abs(c.k - call.k) < 0.04 * call.k));
    // Once there it stays handed over until the call ends, so a nudge does not blink the picture.
    c.arrived = call ? c.arrived || !!landed : false;
    setLanded(c.arrived);
    // Nearing the call's picture it takes on the picture's own drawing (same
    // ring, weight, gap and ink), so the swap to the real one cannot be seen.
    const qTo = call ? (dist < 12 ? 1 : near * near) : 0;
    if (call && call.color) c.ink = call.color;
    if (snap) {
      c.q = qTo;
      c.m = mTo;
      c.k = kTo;
      c.a = call || hide ? 0 : 1;
    } else {
      c.q += (qTo - c.q) * ease(call ? 9 : 4, dt);
      c.m += (mTo - c.m) * ease(dock ? 5 : 3, dt);
      c.k += (kTo - c.k) * ease(call ? 6 : 3.5, dt);
      c.a += ((landed || hide ? 0 : 1) - c.a) * ease(landed ? 7 : 9, dt);
    }

    const drift = craftDrift(ctx, dt);
    const free = (1 - c.m) * (1 - c.q);
    let fx = c.x + drift.x * free;
    let fy = c.y + drift.y * free;
    // Over a call's picture it is pinned to it, so it follows the picture as the
    // slot opens under it and lands exactly, with no spring lag or drift.
    if (call) {
      fx = lerp(fx, call.x, c.q);
      fy = lerp(fy, call.y, c.q);
      c.k = lerp(c.k, call.k, c.q);
    }
    // Sitting as the logo, it is pinned to the greeting and floats there.
    if (dock) {
      fx = lerp(fx, dock.x, c.m);
      fy = lerp(fy, dock.y, c.m);
    }
    const phase = (ctx.t / FLOAT_SECONDS) % 1;
    if (!ctx.reduced) fy += (Math.cos(phase * TAU) - 1) * 3.5 * c.m;
    c.spark = ctx.reduced ? 0 : Math.max(0, 1 - Math.abs(phase - 0.74) / 0.05) * c.m;

    const margin = 26 * craftScale;
    if (!dock && !call) {
      fx = clamp(fx, margin, W - margin);
      fy = clamp(fy, margin, H - margin);
    }
    c.speed = dt > 0 && !ctx.reduced ? Math.hypot(fx - c.fx, fy - c.fy) / dt : 0;
    c.fx = fx;
    c.fy = fy;
    // As the logo, the moon turns slower; under reduced motion it rests where the mark has it.
    if (ctx.reduced) { if (dock) c.moonA = -Math.PI / 4; }
    else c.moonA += dt * (call ? 1.4 : lerp(0.7, 0.35, c.m));
    // Over a call's picture the moon turns to where the picture's own is, and
    // stays with it, so the swap keeps its heading.
    if (call && call.angle !== null && Number.isFinite(call.angle)) {
      const d = Math.atan2(Math.sin(call.angle - c.moonA), Math.cos(call.angle - c.moonA));
      c.moonA += d * (ctx.reduced ? 1 : ease(2 + 40 * c.q * c.q, dt));
    }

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
      strokeRim(bx, 10, 0.08);
      strokeRim(bx, 3, 0.2);
      strokeRim(bx, 1, 0.8);
    }

    // Orbits, each with a satellite and a fading trail. The far half is dimmer.
    bx.strokeStyle = pal.star;
    for (const o of orbits) {
      // Each orbit rocks very slowly about its own tilt.
      o.tilt = o.lean + Math.sin(clock * 0.07 + o.ph) * 0.09;
      o.cosTilt = Math.cos(o.tilt);
      o.sinTilt = Math.sin(o.tilt);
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
    // Clear the previous drawing, including the last frame of a fade.
    // Trails and word glints can extend well beyond the halo.
    if (clearAll) ctx.clear('fg');
    else if (previousHalo) {
      const { x, y, r } = previousHalo;
      fg.clearRect(x - r, y - r, 2 * r, 2 * r);
    }
    const visible = craft.init && craft.a >= 0.01;
    clearAll = glints.length > 0 || (visible && craft.speed > 12);
    previousHalo = visible && !clearAll
      ? { x: craft.fx, y: craft.fy, r: Math.ceil(45 * craft.k) + 2 }
      : null;
    if (!visible && !glints.length) return;

    // A word glint: small, and gone within a second.
    for (const g of glints) {
      const r = g.r;
      const alpha = Math.sin(Math.PI * (g.age / g.life)) * 0.85;
      drawGlint(fg, sprites[g.col].glint, r.left + r.width * 0.5, r.top, 7, alpha);
    }

    paintCraft(fg, pal);
    fg.globalAlpha = 1;
  }

  /* The Peyk craft: a coral centre, an open ring, and a moon riding the gap.
     `m` morphs it into the logo itself: the mark's proportions (a 7-unit ring,
     8.5-unit core and 7.5-unit moon on a 22-unit radius) in its brand coral. */
  function paintCraft(fg, pal) {
    const c = craft;
    if (!c.init || c.a < 0.01) return;
    const k = c.k;
    const m = c.m;
    const A = c.a;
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
        fg.globalAlpha = f * 0.3 * Math.min(1, (c.speed - 12) / 40) * A;
        fg.lineWidth = (0.6 + 2.4 * f) * Math.min(k, 1.4);
        fg.beginPath();
        fg.moveTo(tr[i - 1].x, tr[i - 1].y);
        fg.lineTo(tr[i].x, tr[i].y);
        fg.stroke();
      }
    }

    // Soft pre-rendered coral halo behind the whole craft; as the logo it
    // breathes up once a float, the glint the static mark used to have.
    const halo = 90 * k;
    const q = c.q;
    const ink = c.ink || pal.star;
    fg.globalAlpha = (0.35 - 0.12 * m + 0.4 * c.spark) * A * (1 - q);
    fg.drawImage(sprites.coral.halo, x - halo / 2, y - halo / 2, halo, halo);

    // The call picture's drawing (LiveVisual.vue): ring 0.34 of its width, 0.05
    // thick, 1.3 rad gap, core 0.095 and moon 0.055 of the width, all one ink.
    const gap = lerp(lerp(CRAFT_GAP, LOGO_GAP, m), 1.3, q);
    fg.globalAlpha = lerp(0.9, 1, Math.max(m, q)) * A;
    fg.strokeStyle = mixColor(mixColor(pal.star, pal.brand, m), ink, q);
    fg.lineWidth = lerp(lerp(2.2 * k, R * 7 / 22, m), R * 0.05 / 0.34, q);
    fg.lineCap = 'round';
    fg.beginPath();
    fg.arc(x, y, R, c.moonA + gap, c.moonA + TAU - gap);
    fg.stroke();

    fg.globalAlpha = A;
    fg.fillStyle = mixColor(mixColor(pal.coral, pal.brand, m), ink, q);
    fg.beginPath();
    fg.arc(x, y, lerp(lerp(4.5 * k, R * 8.5 / 22, m), R * 0.095 / 0.34, q), 0, TAU);
    fg.fill();

    fg.fillStyle = mixColor(mixColor(pal.star, pal.brand, m), ink, q);
    fg.beginPath();
    fg.arc(x + Math.cos(c.moonA) * R, y + Math.sin(c.moonA) * R, lerp(lerp(3 * k, R * 7.5 / 22, m), R * 0.055 / 0.34, q), 0, TAU);
    fg.fill();
  }
}
