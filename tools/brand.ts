/**
 * Draws Black Halo's icon and splash screen with the app's own renderer, so the
 * branding is a real ray-traced black hole rather than an illustration of one.
 * scripts/brand.mjs opens this page in headless Chrome and screenshots it.
 */
import { BlackHoleRenderer, type RenderParams } from '../src/renderer';
import type { BlackHole } from '../src/detect';

type Kind = 'icon' | 'maskable' | 'splash';

const query = new URLSearchParams(location.search);
const kind = (query.get('kind') ?? 'icon') as Kind;
const size = Number(query.get('size') ?? 1024);

/** Seeded random numbers, so every run draws the same stars. */
function makeRandom(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

/**
 * The background the black hole bends. Lensing is only visible if there is
 * something behind the hole to distort, so: deep blue space, a faint warm
 * nebula band and a few hundred stars.
 * The splash gets the app's flat background color instead: it then hands over
 * to the app without a visible jump, and a flat PNG is tiny (stars don't compress).
 */
function drawSpace(n: number, plain: boolean): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = n;
  const ctx = canvas.getContext('2d')!;
  if (plain) {
    ctx.fillStyle = '#05060a';
    ctx.fillRect(0, 0, n, n);
    return canvas;
  }

  const sky = ctx.createRadialGradient(n / 2, n / 2, 0, n / 2, n / 2, n * 0.75);
  sky.addColorStop(0, '#0d1230');
  sky.addColorStop(1, '#03040a');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, n, n);

  // A tilted band of faint warm gas, like a slice of a galaxy behind the hole.
  ctx.save();
  ctx.translate(n / 2, n / 2);
  ctx.rotate(-0.45);
  const band = ctx.createLinearGradient(0, -n * 0.18, 0, n * 0.18);
  band.addColorStop(0, 'rgba(120,70,140,0)');
  band.addColorStop(0.5, 'rgba(150,90,120,0.22)');
  band.addColorStop(1, 'rgba(120,70,140,0)');
  ctx.fillStyle = band;
  ctx.fillRect(-n, -n * 0.18, n * 2, n * 0.36);
  ctx.restore();

  // Stars stay dim (< 0.75 luma) so nothing here could pass as a light source.
  const rand = makeRandom(11);
  const s = n / 1024;
  for (let i = 0; i < 420; i++) {
    const r = (0.6 + rand() * 1.4) * s;
    ctx.fillStyle = `rgba(225,230,255,${0.25 + rand() * 0.45})`;
    ctx.beginPath();
    ctx.arc(rand() * n, rand() * n, r, 0, Math.PI * 2);
    ctx.fill();
  }
  return canvas;
}

/**
 * How big the hole is relative to the image. The disk reaches ~9 rs from the
 * center, so: the icon fills its tile (0.052 * 9 = 47% of the width); the
 * maskable web icon must fit the 80% circle browsers crop it to (36%); the
 * splash stays small, because the platforms crop a 2732 px square down to the
 * screen's aspect ratio around the center.
 */
const RS_FRACTION: Record<Kind, number> = { icon: 0.052, maskable: 0.04, splash: 0.018 };

const PARAMS: RenderParams = {
  tiltDeg: 9,          // just above edge-on: the Interstellar look with the lensed arch
  doppler: 0.55,       // left side visibly brighter: the disk is spinning
  tintAmount: 0,       // pure blackbody color, no lamp tint
  diskBrightness: 2.1,
  glow: 0.45,
  time: 1.7,           // disk rotation phase: picks a pleasing streak pattern
};

const canvas = document.getElementById('c') as HTMLCanvasElement;
canvas.width = canvas.height = size;
canvas.style.width = canvas.style.height = `${size}px`;

const renderer = new BlackHoleRenderer(canvas);
renderer.setImage(drawSpace(size, kind === 'splash'));

const hole: BlackHole = {
  x: size / 2,
  y: size / 2,
  rs: size * RS_FRACTION[kind],
  tint: [1, 1, 1],
  peak: 1,
};
renderer.render([hole], PARAMS, 'photo');

// Tell the screenshot script the frame is final.
renderer.gl.finish();
document.body.dataset.ready = '1';
