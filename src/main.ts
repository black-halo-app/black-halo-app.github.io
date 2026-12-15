import './style.css';
import { BlackHoleRenderer, loadPhoto, type RenderParams } from './renderer';
import { detectBlackHoles, SHADOW_RADIUS, type BlackHole } from './detect';
import { MAX_HOLES } from './shaders/blackhole.frag';
import { createDemoScene } from './demo';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const canvas = $<HTMLCanvasElement>('canvas');
const overlay = $<HTMLCanvasElement>('overlay');
const frame = $<HTMLDivElement>('frame');
const empty = $<HTMLDivElement>('empty');
const stage = $<HTMLElement>('stage');
const status = $<HTMLParagraphElement>('status');
const saveBtn = $<HTMLButtonElement>('save');
const showMask = $<HTMLInputElement>('showMask');

const sliders = {
  threshold: { el: $<HTMLInputElement>('threshold'), fmt: (v: number) => `${Math.round(v * 100)}%` },
  size: { el: $<HTMLInputElement>('size'), fmt: (v: number) => `${v.toFixed(2)}×` },
  tilt: { el: $<HTMLInputElement>('tilt'), fmt: (v: number) => `${v.toFixed(1)}°` },
  doppler: { el: $<HTMLInputElement>('doppler'), fmt: (v: number) => `${Math.round(v * 100)}%` },
  tint: { el: $<HTMLInputElement>('tint'), fmt: (v: number) => `${Math.round(v * 100)}%` },
  brightness: { el: $<HTMLInputElement>('brightness'), fmt: (v: number) => v.toFixed(2) },
};
type SliderKey = keyof typeof sliders;
const value = (k: SliderKey) => parseFloat(sliders[k].el.value);

let renderer: BlackHoleRenderer;
try {
  renderer = new BlackHoleRenderer(canvas);
} catch (err) {
  showError(err);
  throw err;
}

let holes: BlackHole[] = [];
let pending = false;

/** Coalesce UI changes into one render per animation frame. */
function scheduleUpdate(): void {
  if (pending) return;
  pending = true;
  requestAnimationFrame(() => {
    pending = false;
    update();
  });
}

function update(): void {
  for (const k of Object.keys(sliders) as SliderKey[]) {
    const out = document.getElementById(`${k}Out`);
    if (out) out.textContent = sliders[k].fmt(value(k));
  }
  if (!renderer.grid) return;

  const t0 = performance.now();
  holes = detectBlackHoles(renderer.grid, renderer.width, renderer.height, {
    threshold: value('threshold'),
    size: value('size'),
    maxHoles: MAX_HOLES,
  });
  const params: RenderParams = {
    tiltDeg: value('tilt'),
    doppler: value('doppler'),
    tintAmount: value('tint'),
    diskBrightness: value('brightness'),
    time: 0,
  };
  renderer.render(holes, params);
  renderer.gl.finish();
  const ms = performance.now() - t0;

  drawOverlay();
  const n = holes.length;
  status.classList.remove('error');
  status.textContent =
    `${n} light source${n === 1 ? '' : 's'} → black hole${n === 1 ? '' : 's'} · ` +
    `${renderer.width}×${renderer.height} · ${ms.toFixed(0)} ms`;
}

/** Debug view: grid cells above threshold (magenta) and each hole's shadow radius. */
function drawOverlay(): void {
  overlay.hidden = !showMask.checked;
  if (!showMask.checked || !renderer.grid) return;

  const { width: gw, height: gh, data } = renderer.grid;
  overlay.width = renderer.width;
  overlay.height = renderer.height;
  const ctx = overlay.getContext('2d')!;
  ctx.clearRect(0, 0, overlay.width, overlay.height);

  // Mask as a tiny image (flip rows: grid is y-up, canvas is y-down), then scale up.
  const mask = new ImageData(gw, gh);
  const hi = value('threshold') * 255;
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      const src = (y * gw + x) * 4;
      const dst = ((gh - 1 - y) * gw + x) * 4;
      if (data[src + 3] >= hi) {
        mask.data[dst] = 255;
        mask.data[dst + 1] = 0;
        mask.data[dst + 2] = 200;
        mask.data[dst + 3] = 140;
      }
    }
  }
  const tmp = document.createElement('canvas');
  tmp.width = gw;
  tmp.height = gh;
  tmp.getContext('2d')!.putImageData(mask, 0, 0);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(tmp, 0, 0, overlay.width, overlay.height);

  ctx.lineWidth = Math.max(2, renderer.width / 600);
  ctx.strokeStyle = '#3cf0ff';
  for (const h of holes) {
    const y = renderer.height - h.y;
    ctx.beginPath();
    ctx.arc(h.x, y, h.rs * SHADOW_RADIUS, 0, Math.PI * 2);
    ctx.stroke();
  }
}

function setSource(source: HTMLCanvasElement): void {
  try {
    renderer.setImage(source);
  } catch (err) {
    showError(err);
    return;
  }
  empty.hidden = true;
  frame.hidden = false;
  saveBtn.disabled = false;
  scheduleUpdate();
}

async function openFile(file: File | undefined): Promise<void> {
  if (!file || !file.type.startsWith('image/')) return;
  status.textContent = 'Loading…';
  try {
    setSource(await loadPhoto(file, renderer.maxImageSide));
  } catch (err) {
    showError(err);
  }
}

function showError(err: unknown): void {
  status.classList.add('error');
  status.textContent = err instanceof Error ? err.message : String(err);
  console.error(err);
}

// ---- wiring -------------------------------------------------------------
for (const { el } of Object.values(sliders)) el.addEventListener('input', scheduleUpdate);
showMask.addEventListener('change', drawOverlay);

for (const id of ['file', 'file2']) {
  const input = $<HTMLInputElement>(id);
  input.addEventListener('change', () => {
    void openFile(input.files?.[0]);
    input.value = '';
  });
}

$('demo').addEventListener('click', () => setSource(createDemoScene()));

stage.addEventListener('dragover', (e) => {
  e.preventDefault();
  stage.classList.add('dragging');
});
stage.addEventListener('dragleave', () => stage.classList.remove('dragging'));
stage.addEventListener('drop', (e) => {
  e.preventDefault();
  stage.classList.remove('dragging');
  void openFile(e.dataTransfer?.files[0]);
});

saveBtn.addEventListener('click', () => {
  canvas.toBlob((blob) => {
    if (!blob) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'black-halo.png';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }, 'image/png');
});

canvas.addEventListener('webglcontextlost', (e) => {
  e.preventDefault();
  showError(new Error('The GPU context was lost. Reload the page to continue.'));
});

update();
