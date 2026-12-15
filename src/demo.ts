/** Procedural night street with light sources, for testing without a photo or camera. */

type Ctx = CanvasRenderingContext2D;

function makeRandom(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

function glow(ctx: Ctx, x: number, y: number, r: number, color: string, alpha = 1): void {
  const g = ctx.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, `rgba(255,255,255,${alpha})`);
  g.addColorStop(0.12, color.replace(/[\d.]+\)$/, `${0.9 * alpha})`));
  g.addColorStop(0.35, color.replace(/[\d.]+\)$/, `${0.25 * alpha})`));
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
}

/** Sky, stars, skyline with windows, street. Everything that doesn't move. */
function drawBackdrop(ctx: Ctx, width: number, height: number): void {
  const rand = makeRandom(7);
  const sky = ctx.createLinearGradient(0, 0, 0, height);
  sky.addColorStop(0, '#04060f');
  sky.addColorStop(0.6, '#141a35');
  sky.addColorStop(1, '#2a2230');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, width, height);

  // Stars: dim, so they stay below a sensible threshold.
  const s = width / 1600;
  for (let i = 0; i < 500; i++) {
    ctx.fillStyle = `rgba(220,225,255,${0.15 + rand() * 0.45})`;
    ctx.fillRect(rand() * width, rand() * height * 0.65, 1.5 * s, 1.5 * s);
  }

  // Skyline with moderately bright windows.
  let x = 0;
  while (x < width) {
    const w = (60 + rand() * 120) * s;
    const h = (120 + rand() * 260) * s;
    ctx.fillStyle = '#07070c';
    ctx.fillRect(x, height * 0.78 - h, w, h + height);
    for (let wy = height * 0.78 - h + 14 * s; wy < height * 0.76; wy += 22 * s) {
      for (let wx = x + 10 * s; wx < x + w - 12 * s; wx += 18 * s) {
        if (rand() < 0.22) {
          ctx.fillStyle = `rgba(255,200,120,${0.25 + rand() * 0.3})`;
          ctx.fillRect(wx, wy, 8 * s, 11 * s);
        }
      }
    }
    x += w + 4 * s;
  }

  ctx.fillStyle = '#0d0d12';
  ctx.fillRect(0, height * 0.78, width, height * 0.22);
}

/** Street lamps, moon and an LED. `t` (seconds) animates them; t = 0 is the still scene. */
function drawLights(ctx: Ctx, width: number, height: number, t: number): void {
  const s = width / 1600;
  glow(ctx, width * 0.8, height * 0.16, 110 * s, 'rgba(200,215,255,0.9)');

  for (const [i, f] of [0.15, 0.45, 0.68].entries()) {
    const sway = Math.sin(t * 0.9 + i * 1.7) * 6 * s;
    const lx = width * f + sway;
    const ly = height * 0.5;
    ctx.strokeStyle = '#1a1a22';
    ctx.lineWidth = 8 * s;
    ctx.beginPath();
    ctx.moveTo(width * f, height * 0.95);
    ctx.lineTo(lx, ly);
    ctx.stroke();
    glow(ctx, lx, ly, 120 * s, 'rgba(255,170,80,0.9)');
  }

  glow(ctx, width * 0.92, height * 0.62, 45 * s, 'rgba(140,190,255,0.9)');
}

/** Things that only exist in the live feed: a flickering sign and a passing car. */
function drawTraffic(ctx: Ctx, width: number, height: number, t: number): void {
  const s = width / 1600;
  // Neon sign that flickers on and off.
  const on = Math.sin(t * 2.3) + Math.sin(t * 7.1) * 0.4 > -0.2;
  if (on) glow(ctx, width * 0.3, height * 0.3, 55 * s, 'rgba(255,90,160,0.9)');

  // Car driving left to right every ~8 s: two headlights close together.
  const period = 8;
  const p = (t % period) / period;
  const cx = -0.2 * width + p * 1.4 * width;
  const cy = height * 0.88;
  for (const dx of [-38, 38]) glow(ctx, cx + dx * s, cy, 60 * s, 'rgba(255,245,225,0.9)');
}

/** A still scene for photo mode. */
export function createDemoScene(width = 1600, height = 1000): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const ctx = c.getContext('2d')!;
  drawBackdrop(ctx, width, height);
  drawLights(ctx, width, height, 0);
  return c;
}

/** An animated scene for camera mode; call `draw(timeMs)` every frame. */
export function createDemoFeedCanvas(width: number, height: number) {
  const backdrop = document.createElement('canvas');
  backdrop.width = width;
  backdrop.height = height;
  drawBackdrop(backdrop.getContext('2d')!, width, height);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;

  const draw = (timeMs: number) => {
    const t = timeMs / 1000;
    ctx.drawImage(backdrop, 0, 0);
    drawLights(ctx, width, height, t);
    drawTraffic(ctx, width, height, t);
  };
  draw(0);
  return { canvas, draw };
}
