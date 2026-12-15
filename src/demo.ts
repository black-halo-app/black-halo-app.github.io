/** Procedural night scene with a few light sources, for testing without a photo. */
export function createDemoScene(width = 1600, height = 1000): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const ctx = c.getContext('2d')!;
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

  // Sky
  const sky = ctx.createLinearGradient(0, 0, 0, height);
  sky.addColorStop(0, '#04060f');
  sky.addColorStop(0.6, '#141a35');
  sky.addColorStop(1, '#2a2230');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, width, height);

  // Stars (dim: they should stay below a sensible threshold)
  for (let i = 0; i < 500; i++) {
    const a = 0.15 + rand() * 0.45;
    ctx.fillStyle = `rgba(220,225,255,${a})`;
    ctx.fillRect(rand() * width, rand() * height * 0.65, 1.5, 1.5);
  }

  // City skyline
  ctx.fillStyle = '#07070c';
  let x = 0;
  while (x < width) {
    const w = 60 + rand() * 120;
    const h = 120 + rand() * 260;
    ctx.fillRect(x, height * 0.78 - h, w, h + height);
    // Lit windows (moderately bright)
    for (let wy = height * 0.78 - h + 14; wy < height * 0.76; wy += 22) {
      for (let wx = x + 10; wx < x + w - 12; wx += 18) {
        if (rand() < 0.22) {
          ctx.fillStyle = `rgba(255,200,120,${0.25 + rand() * 0.3})`;
          ctx.fillRect(wx, wy, 8, 11);
        }
      }
    }
    ctx.fillStyle = '#07070c';
    x += w + 4;
  }

  // Street
  ctx.fillStyle = '#0d0d12';
  ctx.fillRect(0, height * 0.78, width, height * 0.22);

  const glow = (gx: number, gy: number, r: number, color: string) => {
    const g = ctx.createRadialGradient(gx, gy, 0, gx, gy, r);
    g.addColorStop(0, '#ffffff');
    g.addColorStop(0.12, color);
    g.addColorStop(0.35, color.replace(/[\d.]+\)$/, '0.25)'));
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(gx, gy, r, 0, Math.PI * 2);
    ctx.fill();
  };

  // Moon
  glow(width * 0.8, height * 0.16, 110, 'rgba(200,215,255,0.9)');

  // Street lamps
  const lamps = [0.15, 0.45, 0.68];
  for (const f of lamps) {
    const lx = width * f;
    const ly = height * 0.5;
    ctx.strokeStyle = '#1a1a22';
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.moveTo(lx, height * 0.95);
    ctx.lineTo(lx, ly);
    ctx.stroke();
    glow(lx, ly, 120, 'rgba(255,170,80,0.9)');
  }

  // A small cold LED
  glow(width * 0.92, height * 0.62, 45, 'rgba(140,190,255,0.9)');

  return c;
}
