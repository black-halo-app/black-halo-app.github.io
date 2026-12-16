/**
 * A harbor at night, drawn procedurally: the sample photo and the demo feed.
 * Everything is placed relative to the canvas, so it composes in portrait and
 * landscape. Only real lights (white-hot cores) pass the default threshold;
 * windows, reflections and stars are kept dimmer on purpose.
 */

type Ctx = CanvasRenderingContext2D;
type RGB = readonly [number, number, number];

function makeRandom(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

const rgba = ([r, g, b]: RGB, a: number) => `rgba(${r},${g},${b},${a})`;

/** A light: white-hot core, colored halo, soft falloff. */
function glow(ctx: Ctx, x: number, y: number, r: number, color: RGB, a = 1): void {
  const g = ctx.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, `rgba(255,255,255,${a})`);
  g.addColorStop(0.06, `rgba(255,255,255,${a})`);
  g.addColorStop(0.13, rgba(color, 0.85 * a));
  g.addColorStop(0.38, rgba(color, 0.2 * a));
  g.addColorStop(1, rgba(color, 0));
  ctx.fillStyle = g;
  ctx.fillRect(x - r, y - r, r * 2, r * 2);
}

/** Where things are, for a given canvas size. */
function layout(w: number, h: number) {
  const portrait = h > w;
  const u = Math.min(w, h);
  const horizon = h * (portrait ? 0.6 : 0.63);
  const deck = horizon - h * 0.045;
  const bridge = { x0: -0.04 * w, x1: portrait ? 1.04 * w : 0.7 * w };
  // 3 lamps + moon, street lamp, sign, boat, plane = 8, the app's black hole limit.
  const lampCount = 3;
  const lamps = Array.from({ length: lampCount }, (_, i) => ({
    x: bridge.x0 + ((i + 0.5) / lampCount) * (bridge.x1 - bridge.x0),
    y: deck - h * 0.022,
  }));
  return {
    portrait,
    u,
    horizon,
    deck,
    bridge,
    lamps,
    // Moon and street lamp on opposite sides, so neither crowds the other.
    // Low enough to stay clear of the top bar on a phone.
    moon: { x: w * (portrait ? 0.72 : 0.2), y: h * (portrait ? 0.2 : 0.14) },
    street: { x: w * (portrait ? 0.16 : 0.9), y: h * (portrait ? 0.34 : 0.3) },
    sign: { x: w * (portrait ? 0.62 : 0.78), y: horizon - h * 0.13 },
    quay: h * 0.9,
  };
}
type Layout = ReturnType<typeof layout>;

// ---- the still part --------------------------------------------------------

function drawSky(ctx: Ctx, w: number, h: number, L: Layout): void {
  const sky = ctx.createLinearGradient(0, 0, 0, L.horizon);
  sky.addColorStop(0, '#03050f');
  sky.addColorStop(0.55, '#0e1533');
  sky.addColorStop(0.85, '#2a2347');
  sky.addColorStop(1, '#4a3048');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, L.horizon);

  const rand = makeRandom(5);
  for (let i = 0; i < 380; i++) {
    const y = rand() * L.horizon * 0.62;
    ctx.fillStyle = `rgba(215,222,255,${0.12 + rand() * 0.4})`;
    const s = (0.6 + rand()) * L.u * 0.0016;
    ctx.fillRect(rand() * w, y, s, s);
  }

  // Low clouds, lit orange-violet from below by the city.
  for (let i = 0; i < 6; i++) {
    const cx = rand() * w;
    const cy = L.horizon * (0.55 + rand() * 0.3);
    const rx = w * (0.25 + rand() * 0.35);
    const ry = h * (0.02 + rand() * 0.025);
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, rx);
    g.addColorStop(0, 'rgba(120,80,110,0.16)');
    g.addColorStop(1, 'rgba(120,80,110,0)');
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(1, ry / rx);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, rx, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}

/** Two skyline layers: hazy blue far away, dark with warm windows up close. */
function drawSkyline(ctx: Ctx, w: number, h: number, L: Layout): void {
  const rand = makeRandom(13);
  const layers = [
    { color: '#1a1e3b', minH: 0.04, maxH: 0.12, win: [150, 170, 230] as RGB, winA: 0.18, scale: 0.6 },
    { color: '#090b16', minH: 0.06, maxH: 0.24, win: [255, 196, 120] as RGB, winA: 0.42, scale: 1 },
  ];
  for (const layer of layers) {
    let x = -10;
    while (x < w) {
      const bw = L.u * (0.04 + rand() * 0.07) * layer.scale + L.u * 0.02;
      const bh = h * (layer.minH + rand() * (layer.maxH - layer.minH));
      const top = L.horizon - bh;
      ctx.fillStyle = layer.color;
      ctx.fillRect(x, top, bw, bh);
      const cell = L.u * 0.011 * layer.scale + 2;
      for (let wy = top + cell; wy < L.horizon - cell; wy += cell * 1.5) {
        for (let wx = x + cell * 0.6; wx < x + bw - cell; wx += cell * 1.25) {
          if (rand() < 0.28) {
            ctx.fillStyle = rgba(layer.win, layer.winA * (0.45 + rand() * 0.55));
            ctx.fillRect(wx, wy, cell * 0.55, cell * 0.75);
          }
        }
      }
      // An antenna with a dim red aviation light on some of the tall ones.
      if (layer.scale === 1 && bh > h * 0.19) {
        ctx.fillRect(x + bw / 2 - 1, top - h * 0.03, 2, h * 0.03);
        ctx.fillStyle = 'rgba(255,70,60,0.55)';
        ctx.beginPath();
        ctx.arc(x + bw / 2, top - h * 0.03, L.u * 0.004, 0, Math.PI * 2);
        ctx.fill();
      }
      x += bw + L.u * 0.004;
    }
  }
}

/** A suspension bridge across the harbor, lamps along the deck (the lights come later). */
function drawBridge(ctx: Ctx, h: number, L: Layout): void {
  const { x0, x1 } = L.bridge;
  const span = x1 - x0;
  const towers = [x0 + span * 0.22, x0 + span * 0.78];
  const towerTop = L.deck - h * 0.17;
  ctx.strokeStyle = '#141626';
  ctx.fillStyle = '#0b0c15';

  for (const tx of towers) {
    ctx.fillRect(tx - L.u * 0.012, towerTop, L.u * 0.024, L.deck - towerTop + h * 0.05);
    ctx.fillStyle = 'rgba(255,190,130,0.12)'; // lit on one side by the deck lamps
    ctx.fillRect(tx - L.u * 0.012, towerTop, L.u * 0.006, L.deck - towerTop);
    ctx.fillStyle = '#0b0c15';
  }

  // Main cable: sags between the towers, falls to the deck at both ends.
  ctx.lineWidth = Math.max(1.5, L.u * 0.0025);
  ctx.strokeStyle = 'rgba(180,150,140,0.35)';
  ctx.beginPath();
  ctx.moveTo(x0, L.deck - h * 0.02);
  ctx.quadraticCurveTo(x0 + span * 0.12, towerTop + h * 0.08, towers[0], towerTop);
  ctx.quadraticCurveTo(x0 + span * 0.5, L.deck + h * 0.02, towers[1], towerTop);
  ctx.quadraticCurveTo(x0 + span * 0.88, towerTop + h * 0.08, x1, L.deck - h * 0.02);
  ctx.stroke();

  // Hangers from cable to deck.
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(180,150,140,0.16)';
  for (let i = 1; i < 24; i++) {
    const x = towers[0] + ((towers[1] - towers[0]) * i) / 24;
    const t = (x - towers[0]) / (towers[1] - towers[0]);
    const cableY = towerTop + (L.deck - towerTop) * 0.95 * (1 - (2 * t - 1) ** 2);
    ctx.beginPath();
    ctx.moveTo(x, cableY);
    ctx.lineTo(x, L.deck);
    ctx.stroke();
  }

  // Deck: a dark slab with a warm lit edge, so it reads against the buildings.
  ctx.fillStyle = '#05060b';
  ctx.fillRect(x0, L.deck, span, h * 0.016);
  ctx.fillStyle = 'rgba(255,196,140,0.32)';
  ctx.fillRect(x0, L.deck, span, Math.max(1.5, h * 0.0022));
  ctx.fillStyle = 'rgba(255,196,140,0.08)';
  ctx.fillRect(x0, L.deck + h * 0.016, span, Math.max(1, h * 0.0015));
  // Lamp posts.
  ctx.fillStyle = '#10121e';
  for (const lamp of L.lamps) ctx.fillRect(lamp.x - 1.5, lamp.y, 3, L.deck - lamp.y);
}

function drawWater(ctx: Ctx, w: number, h: number, L: Layout, scene: HTMLCanvasElement): void {
  const water = ctx.createLinearGradient(0, L.horizon, 0, h);
  water.addColorStop(0, '#120f24');
  water.addColorStop(0.35, '#080a18');
  water.addColorStop(1, '#04050b');
  ctx.fillStyle = water;
  ctx.fillRect(0, L.horizon, w, h - L.horizon);

  // The skyline and bridge mirrored in the water, faint and squashed.
  const band = L.horizon - h * 0.3;
  ctx.save();
  ctx.globalAlpha = 0.14;
  ctx.translate(0, L.horizon * 2);
  ctx.scale(1, -1);
  ctx.drawImage(scene, 0, band, w, L.horizon - band, 0, band, w, L.horizon - band);
  ctx.restore();
  const fade = ctx.createLinearGradient(0, L.horizon, 0, L.horizon + h * 0.22);
  fade.addColorStop(0, 'rgba(8,10,24,0)');
  fade.addColorStop(1, 'rgba(8,10,24,0.95)');
  ctx.fillStyle = fade;
  ctx.fillRect(0, L.horizon, w, h * 0.22);

  // Ripples: thin dark and light lines, longer near the viewer.
  const rand = makeRandom(29);
  for (let i = 0; i < 260; i++) {
    const t = rand();
    const y = L.horizon + (h - L.horizon) * t * t;
    const len = L.u * (0.02 + t * 0.12) * (0.4 + rand());
    ctx.fillStyle = rand() < 0.5 ? 'rgba(0,0,0,0.35)' : 'rgba(140,150,200,0.05)';
    ctx.fillRect(rand() * w, y, len, 1 + t * 2);
  }
}

/** The quay in front: stone edge, railing, and the street lamp's pole. */
function drawQuay(ctx: Ctx, w: number, h: number, L: Layout): void {
  ctx.fillStyle = '#050509';
  ctx.fillRect(0, L.quay, w, h - L.quay);
  ctx.fillStyle = '#0d0d14';
  ctx.fillRect(0, L.quay, w, h * 0.006);

  ctx.strokeStyle = '#08080d';
  ctx.lineWidth = L.u * 0.006;
  ctx.beginPath();
  ctx.moveTo(0, L.quay - h * 0.05);
  ctx.lineTo(w, L.quay - h * 0.05);
  for (let x = L.u * 0.04; x < w; x += L.u * 0.11) {
    ctx.moveTo(x, L.quay - h * 0.05);
    ctx.lineTo(x, L.quay);
  }
  ctx.stroke();

  const { x, y } = L.street;
  const towardCenter = x < w / 2 ? 1 : -1;
  ctx.lineWidth = L.u * 0.012;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(x - towardCenter * L.u * 0.06, h);
  ctx.lineTo(x - towardCenter * L.u * 0.06, y + L.u * 0.05);
  ctx.quadraticCurveTo(x - towardCenter * L.u * 0.06, y, x, y);
  ctx.stroke();
  ctx.fillStyle = '#0b0b12';
  ctx.fillRect(x - L.u * 0.025, y - L.u * 0.012, L.u * 0.05, L.u * 0.014);
}

function drawBackdrop(ctx: Ctx, w: number, h: number, L: Layout): void {
  drawSky(ctx, w, h, L);
  drawSkyline(ctx, w, h, L);
  drawBridge(ctx, h, L);
  drawWater(ctx, w, h, L, ctx.canvas);
  drawQuay(ctx, w, h, L);
}

// ---- the lights --------------------------------------------------------------

const SODIUM: RGB = [255, 168, 86];
const WARM_WHITE: RGB = [255, 214, 160];
const MOON: RGB = [205, 218, 255];
const NEON: RGB = [255, 80, 150];

/** A light's broken reflection on the water. `t` makes it shimmer. */
function reflect(ctx: Ctx, L: Layout, h: number, x: number, y: number, color: RGB, strength: number, t: number): void {
  const top = L.horizon + 2;
  const bottom = Math.min(L.quay, L.horizon + (L.horizon - y) * 1.6 + h * 0.05);
  const rand = makeRandom(Math.round(x * 13 + y));
  for (let yy = top; yy < bottom; yy += L.u * 0.006) {
    const k = 1 - (yy - top) / (bottom - top);
    const wobble = Math.sin(t * 1.9 + yy * 0.09) * L.u * 0.006;
    const half = L.u * (0.006 + rand() * 0.02) * (0.6 + (1 - k));
    ctx.fillStyle = rgba(color, 0.42 * strength * k * (0.5 + rand() * 0.5));
    ctx.fillRect(x - half + wobble, yy, half * 2, Math.max(1.5, L.u * 0.0025));
  }
}

/** The lights of the still scene. `t` (seconds) only adds shimmer and sway. */
function drawLights(ctx: Ctx, h: number, L: Layout, t: number): void {
  // Moon: a lit disc with a cold halo.
  glow(ctx, L.moon.x, L.moon.y, L.u * 0.16, MOON, 0.55);
  ctx.fillStyle = '#f4f6ff';
  ctx.beginPath();
  ctx.arc(L.moon.x, L.moon.y, L.u * 0.022, 0, Math.PI * 2);
  ctx.fill();
  reflect(ctx, L, h, L.moon.x, L.moon.y, MOON, 0.6, t);

  for (const [i, lamp] of L.lamps.entries()) {
    glow(ctx, lamp.x, lamp.y, L.u * 0.06, WARM_WHITE, 0.95 + 0.05 * Math.sin(t * 3 + i));
    reflect(ctx, L, h, lamp.x, lamp.y, WARM_WHITE, 0.9, t + i);
  }

  glow(ctx, L.street.x, L.street.y, L.u * 0.2, SODIUM);
  reflect(ctx, L, h, L.street.x, L.street.y, SODIUM, 0.5, t);
}

/** Only in the live feed: a flickering sign, a boat crossing, a plane's strobe. */
function drawTraffic(ctx: Ctx, w: number, h: number, L: Layout, t: number): void {
  if (Math.sin(t * 2.3) + Math.sin(t * 7.1) * 0.4 > -0.25) {
    glow(ctx, L.sign.x, L.sign.y, L.u * 0.07, NEON);
    reflect(ctx, L, h, L.sign.x, L.sign.y, NEON, 0.7, t);
  }

  // A small boat crossing every 16 s, its mast light on.
  const p = (t % 16) / 16;
  const bx = -0.15 * w + p * 1.3 * w;
  const by = L.horizon + (h - L.horizon) * 0.3;
  ctx.fillStyle = '#05060b';
  ctx.beginPath();
  ctx.ellipse(bx, by, L.u * 0.05, L.u * 0.012, 0, 0, Math.PI);
  ctx.fill();
  ctx.fillRect(bx - 1, by - L.u * 0.05, 2, L.u * 0.05);
  glow(ctx, bx, by - L.u * 0.05, L.u * 0.05, WARM_WHITE);
  reflect(ctx, L, h, bx, by - L.u * 0.05, WARM_WHITE, 0.5, t);

  // A plane high up: its strobe flashes for a moment every 1.4 s.
  const q = (t % 24) / 24;
  if (t % 1.4 < 0.14) glow(ctx, w * (1.1 - q * 1.2), h * 0.2 + q * h * 0.04, L.u * 0.04, [255, 255, 255]);
}

// ---- public -------------------------------------------------------------------

/** The sample photo. */
export function createDemoScene(width = 1600, height = 1067): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const ctx = c.getContext('2d')!;
  const L = layout(width, height);
  drawBackdrop(ctx, width, height, L);
  drawLights(ctx, height, L, 0);
  return c;
}

/** The animated demo for camera mode; call `draw(timeMs)` every frame. */
export function createDemoFeedCanvas(width: number, height: number) {
  const L = layout(width, height);
  const backdrop = document.createElement('canvas');
  backdrop.width = width;
  backdrop.height = height;
  drawBackdrop(backdrop.getContext('2d')!, width, height, L);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;

  const draw = (timeMs: number) => {
    const t = timeMs / 1000;
    ctx.drawImage(backdrop, 0, 0);
    drawLights(ctx, height, L, t);
    drawTraffic(ctx, width, height, L, t);
  };
  draw(0);
  return { canvas, draw };
}
