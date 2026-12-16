import './style.css';
import { BlackHoleRenderer, loadPhoto, type RenderParams } from './renderer';
import { detectBlackHoles, SHADOW_RADIUS, type BlackHole, type DetectOptions } from './detect';
import { MAX_HOLES } from './shaders/chunks';
import { createDemoScene } from './demo';
import { HoleTracker } from './tracker';
import { CameraSource, DemoFeed, type Facing, type FrameSource } from './sources';
import { isNative, platform, saveOrShare, type SaveResult } from './platform';

type Mode = 'photo' | 'camera';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const canvas = $<HTMLCanvasElement>('canvas');
const overlay = $<HTMLCanvasElement>('overlay');
const frame = $<HTMLDivElement>('frame');
const stage = $<HTMLElement>('stage');
const status = $<HTMLParagraphElement>('status');
const showMask = $<HTMLInputElement>('showMask');
const buttons = {
  save: $<HTMLButtonElement>('save'),
  flip: $<HTMLButtonElement>('flip'),
  stop: $<HTMLButtonElement>('stopCamera'),
  capture: $<HTMLButtonElement>('capture'),
};

const sliders = {
  threshold: { el: $<HTMLInputElement>('threshold'), fmt: (v: number) => `${Math.round(v * 100)}%` },
  size: { el: $<HTMLInputElement>('size'), fmt: (v: number) => `${v.toFixed(2)}×` },
  tilt: { el: $<HTMLInputElement>('tilt'), fmt: (v: number) => `${v.toFixed(1)}°` },
  doppler: { el: $<HTMLInputElement>('doppler'), fmt: (v: number) => `${Math.round(v * 100)}%` },
  tint: { el: $<HTMLInputElement>('tint'), fmt: (v: number) => `${Math.round(v * 100)}%` },
  brightness: { el: $<HTMLInputElement>('brightness'), fmt: (v: number) => v.toFixed(2) },
  glow: { el: $<HTMLInputElement>('glow'), fmt: (v: number) => `${Math.round(v * 100)}%` },
};

/** Export limits: the GPU's texture size and ~16 MP (iOS Safari's canvas area limit). */
const EXPORT_MAX_SIDE = 8192;
const EXPORT_MAX_PIXELS = 16_000_000;
type SliderKey = keyof typeof sliders;
const value = (k: SliderKey) => parseFloat(sliders[k].el.value);

let renderer: BlackHoleRenderer;
try {
  renderer = new BlackHoleRenderer(canvas);
} catch (err) {
  showError(err);
  throw err;
}

if (!renderer.hasBloom) {
  sliders.glow.el.disabled = true;
  sliders.glow.el.title = 'Glow needs float render targets, which this GPU lacks.';
}

let mode: Mode = 'photo';
let holes: BlackHole[] = [];
let photoSource: HTMLCanvasElement | null = null;
/** The original file, re-decoded at full resolution on export (null for the demo scene). */
let photoFile: File | null = null;
let exporting = false;
/** A slider moved during an export; re-render the preview when it's done. */
let exportDirty = false;

const detectOptions = (): DetectOptions => ({
  threshold: value('threshold'),
  size: value('size'),
  maxHoles: MAX_HOLES,
});

const renderParams = (time: number): RenderParams => ({
  tiltDeg: value('tilt'),
  doppler: value('doppler'),
  tintAmount: value('tint'),
  diskBrightness: value('brightness'),
  glow: renderer.hasBloom ? value('glow') : 0,
  time,
});

// ---- photo mode -----------------------------------------------------------

let pending = false;

/** Coalesce slider changes into one render per animation frame. */
function scheduleUpdate(): void {
  for (const k of Object.keys(sliders) as SliderKey[]) {
    const out = document.getElementById(`${k}Out`);
    if (out) out.textContent = sliders[k].fmt(value(k));
  }
  // Camera mode reads the sliders every frame anyway.
  if (mode !== 'photo' || pending) return;
  pending = true;
  requestAnimationFrame(() => {
    pending = false;
    renderPhoto();
  });
}

function renderPhoto(): void {
  if (exporting) {
    exportDirty = true; // re-render once the export finishes
    return;
  }
  if (!renderer.grid || !photoSource) return;
  const t0 = performance.now();
  holes = detectBlackHoles(renderer.grid, renderer.width, renderer.height, detectOptions());
  renderer.render(holes, renderParams(0), 'photo');
  renderer.gl.finish();
  const ms = performance.now() - t0;
  drawOverlay();
  setStatus(`${plural(holes.length)} · ${renderer.width}×${renderer.height} · ${ms.toFixed(0)} ms`);
}

function setPhoto(source: HTMLCanvasElement): void {
  photoSource = source;
  try {
    renderer.setImage(source);
  } catch (err) {
    showError(err);
    return;
  }
  showFrame(true);
  buttons.save.disabled = false;
  scheduleUpdate();
}

async function openFile(file: File | undefined): Promise<void> {
  if (!file || !file.type.startsWith('image/')) return;
  if (mode !== 'photo') setMode('photo');
  setStatus('Loading…');
  try {
    setPhoto(await loadPhoto(file, renderer.maxImageSide));
    photoFile = file;
  } catch (err) {
    showError(err);
  }
}

/** Saves the photo at full resolution (tiled, exact ray tracing), matching the preview. */
async function exportPhoto(): Promise<void> {
  if (!photoSource || exporting) return;
  // Render now, in case Save is pressed before a pending preview frame has drawn.
  renderPhoto();
  exporting = true;
  buttons.save.disabled = true;
  try {
    let out: HTMLCanvasElement = canvas;
    if (photoFile) {
      setStatus('Exporting… decoding photo');
      const maxSide = Math.min(renderer.maxTextureSize, EXPORT_MAX_SIDE);
      const full = await loadPhoto(photoFile, maxSide, EXPORT_MAX_PIXELS);
      if (full.width > renderer.width) {
        out = await renderer.renderFullResolution(full, holes, renderParams(0), (f) =>
          setStatus(`Exporting… ${Math.round(f * 100)}%`),
        );
      }
    }
    const result = await saveImage(out);
    setStatus(`${SAVE_MESSAGES[result]} ${out.width}×${out.height} · ${plural(holes.length)}`);
  } catch (err) {
    showError(err);
  } finally {
    exporting = false;
    buttons.save.disabled = false;
    // Apply slider moves made during the export (only then, so the "Saved" message stays).
    if (exportDirty) {
      exportDirty = false;
      scheduleUpdate();
    }
  }
}

// ---- camera mode ----------------------------------------------------------

const tracker = new HoleTracker();
let live: FrameSource | null = null;
let liveRaf = 0;
let lastFrame = 0;
let fpsFrames = 0;
let fpsSince = 0;
/** Disk rotation phase of the last live frame (so captures match what was on screen). */
let liveTime = 0;

async function startLive(open: () => Promise<FrameSource>): Promise<void> {
  stopLive();
  setStatus('Starting…');
  let source: FrameSource;
  try {
    source = await open();
  } catch (err) {
    const denied = err instanceof DOMException && err.name === 'NotAllowedError';
    showError(denied ? new Error('Camera permission was denied.') : err);
    return;
  }
  if (mode !== 'camera') {
    source.stop();
    return;
  }
  live = source;
  tracker.reset();
  frame.classList.toggle('mirrored', source.mirrored);
  showFrame(true);
  buttons.flip.disabled = !(source instanceof CameraSource);
  buttons.stop.disabled = false;
  buttons.capture.disabled = false;
  configureExposure(source);
  lastFrame = fpsSince = performance.now();
  fpsFrames = 0;
  liveRaf = requestAnimationFrame(liveLoop);
}

function stopLive(): void {
  cancelAnimationFrame(liveRaf);
  live?.stop();
  live = null;
  frame.classList.remove('mirrored');
  buttons.flip.disabled = buttons.stop.disabled = buttons.capture.disabled = true;
  exposureControl.hidden = true;
}

const exposureControl = $<HTMLDivElement>('exposureControl');
const exposureSlider = $<HTMLInputElement>('exposure');
const exposureOut = $<HTMLOutputElement>('exposureOut');

/** Shows the exposure slider only if this camera supports exposure compensation. */
function configureExposure(source: FrameSource): void {
  const range = source instanceof CameraSource ? source.exposure : null;
  exposureControl.hidden = !range;
  if (!range) return;
  exposureSlider.min = String(range.min);
  exposureSlider.max = String(range.max);
  exposureSlider.step = String(range.step);
  exposureSlider.value = String(range.value);
  exposureOut.textContent = formatEv(range.value);
}

function formatEv(ev: number): string {
  return `${ev > 0 ? '+' : ''}${ev.toFixed(1)} EV`;
}

function liveLoop(now: number): void {
  liveRaf = requestAnimationFrame(liveLoop);
  const src = live;
  if (!src) return;
  src.tick?.(now);
  if (!src.ready) return;

  const dt = Math.min(0.1, (now - lastFrame) / 1000);
  lastFrame = now;

  renderer.setFrame(src.element, src.width, src.height);
  // Detection runs one frame behind: read last frame's grid, then start this frame's.
  const grid = renderer.pollDetection();
  if (grid) {
    const opts = { ...detectOptions(), minCells: 1 };
    tracker.update(detectBlackHoles(grid, renderer.width, renderer.height, opts));
  }
  renderer.requestDetection();

  holes = tracker.step(dt, MAX_HOLES);
  liveTime = (now / 1000) * 0.8;
  renderer.render(holes, renderParams(liveTime), 'live');
  if (showMask.checked) drawOverlay();

  fpsFrames++;
  if (now - fpsSince > 500 && now > flashUntil) {
    const fps = (fpsFrames * 1000) / (now - fpsSince);
    fpsFrames = 0;
    fpsSince = now;
    const engine = renderer.usesLut ? 'LUT' : 'trace';
    setStatus(`${plural(holes.length)} · ${renderer.width}×${renderer.height} · ${fps.toFixed(0)} fps · ${engine}`);
  }
}

function currentFacing(): Facing {
  return live instanceof CameraSource ? live.facing : 'environment';
}

// ---- shared ---------------------------------------------------------------

function setMode(next: Mode): void {
  if (next === mode) return;
  mode = next;
  document.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((tab) => {
    const active = tab.dataset.tab === mode;
    tab.classList.toggle('active', active);
    tab.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll<HTMLElement>('.panel [data-mode]').forEach((el) => {
    el.hidden = el.dataset.mode !== mode;
  });

  holes = [];
  if (mode === 'photo') {
    stopLive();
    if (photoSource) setPhoto(photoSource);
    else {
      showFrame(false);
      setStatus('No photo loaded.');
    }
  } else {
    showFrame(false);
    setStatus('Camera is off.');
  }
}

function showFrame(visible: boolean): void {
  frame.hidden = !visible;
  $('emptyPhoto').hidden = visible || mode !== 'photo';
  $('emptyCamera').hidden = visible || mode !== 'camera';
  if (!visible) overlay.hidden = true;
}

/** Debug view: grid cells above threshold (magenta) and each hole's shadow radius. */
function drawOverlay(): void {
  overlay.hidden = !showMask.checked || frame.hidden;
  if (overlay.hidden || !renderer.grid) return;

  const { width: gw, height: gh, data } = renderer.grid;
  if (overlay.width !== renderer.width || overlay.height !== renderer.height) {
    overlay.width = renderer.width;
    overlay.height = renderer.height;
  }
  const ctx = overlay.getContext('2d')!;
  ctx.clearRect(0, 0, overlay.width, overlay.height);

  // Mask as a tiny image (flip rows: grid is y-up, canvas is y-down), then scale up.
  const mask = new ImageData(gw, gh);
  const hi = value('threshold') * 255;
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      const src = (y * gw + x) * 4;
      if (data[src + 3] < hi) continue;
      const dst = ((gh - 1 - y) * gw + x) * 4;
      mask.data[dst] = 255;
      mask.data[dst + 2] = 200;
      mask.data[dst + 3] = 140;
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
    ctx.beginPath();
    ctx.arc(h.x, renderer.height - h.y, h.rs * SHADOW_RADIUS, 0, Math.PI * 2);
    ctx.stroke();
  }
}

/**
 * Encodes a canvas as JPEG and saves/shares it for the current platform.
 * (toBlob snapshots the canvas synchronously, so the live loop can keep drawing.)
 */
async function saveImage(source: HTMLCanvasElement): Promise<SaveResult> {
  const blob = await new Promise<Blob>((resolve, reject) =>
    source.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Could not encode the image.'))),
      'image/jpeg',
      0.95,
    ),
  );
  return saveOrShare(blob, `black-halo-${Date.now()}.jpg`);
}

const SAVE_MESSAGES: Record<SaveResult, string> = {
  downloaded: 'Saved',
  shared: 'Shared',
  cancelled: 'Not saved',
};

/** Camera capture: re-render this exact frame with full ray tracing, then save it. */
function captureLive(): void {
  if (!live) return;
  renderer.render(holes, renderParams(liveTime), 'photo');
  saveImage(canvas)
    .then((result) => {
      if (result !== 'cancelled') flashStatus(`${SAVE_MESSAGES[result]} ${canvas.width}×${canvas.height}`);
    })
    .catch(showError);
}

/** Shows a message briefly in camera mode, where the status line is refreshed every 500 ms. */
let flashUntil = 0;
function flashStatus(text: string): void {
  setStatus(text);
  flashUntil = performance.now() + 2000;
}

function plural(n: number): string {
  return `${n} black hole${n === 1 ? '' : 's'}`;
}

function setStatus(text: string): void {
  status.classList.remove('error');
  status.textContent = text;
}

function showError(err: unknown): void {
  status.classList.add('error');
  status.textContent = err instanceof Error ? err.message : String(err);
  console.error(err);
}

// ---- app lifecycle --------------------------------------------------------

if (isNative) document.documentElement.classList.add('native', platform);
// Installed to the home screen (PWA) counts as an app too: same touch behavior.
if (isNative || matchMedia('(display-mode: standalone)').matches) {
  document.documentElement.classList.add('app');
}

// PWA: cache the whole app for offline use. Production web builds only: in dev
// a worker would serve stale files, and the native shells bundle the files already.
if ('serviceWorker' in navigator && import.meta.env.PROD && !isNative) {
  addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch((err) => console.warn('Service worker failed:', err));
  });
}

/**
 * Release the camera while the app/tab is in the background (iOS cuts it off
 * anyway) and bring it back, same lens, when the user returns.
 */
let resumeFacing: Facing | null = null;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    if (live instanceof CameraSource) {
      resumeFacing = live.facing;
      stopLive();
    }
  } else if (resumeFacing) {
    const facing = resumeFacing;
    resumeFacing = null;
    if (mode === 'camera') void startLive(() => CameraSource.open(facing));
  }
});

// ---- wiring -------------------------------------------------------------

for (const { el } of Object.values(sliders)) el.addEventListener('input', scheduleUpdate);
showMask.addEventListener('change', drawOverlay);
exposureSlider.addEventListener('input', () => {
  const ev = parseFloat(exposureSlider.value);
  exposureOut.textContent = formatEv(ev);
  if (live instanceof CameraSource) live.setExposure(ev).catch((err) => console.warn('Exposure', err));
});

document.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((tab) => {
  tab.addEventListener('click', () => setMode(tab.dataset.tab as Mode));
});

for (const id of ['file', 'file2']) {
  const input = $<HTMLInputElement>(id);
  input.addEventListener('change', () => {
    void openFile(input.files?.[0]);
    input.value = '';
  });
}

$('demo').addEventListener('click', () => {
  photoFile = null;
  setPhoto(createDemoScene());
});
$('startCamera').addEventListener('click', () => void startLive(() => CameraSource.open('environment')));
$('demoFeed').addEventListener('click', () => void startLive(async () => new DemoFeed()));
buttons.flip.addEventListener('click', () => {
  const next: Facing = currentFacing() === 'environment' ? 'user' : 'environment';
  void startLive(() => CameraSource.open(next));
});
buttons.stop.addEventListener('click', () => {
  stopLive();
  showFrame(false);
  setStatus('Camera is off.');
});
buttons.save.addEventListener('click', () => void exportPhoto());
buttons.capture.addEventListener('click', captureLive);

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

canvas.addEventListener('webglcontextlost', (e) => {
  e.preventDefault();
  stopLive();
  showError(new Error('The GPU context was lost. Reload the page to continue.'));
});

scheduleUpdate();
