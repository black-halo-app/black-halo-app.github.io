import './style.css';
import { BlackHoleRenderer, loadPhoto, type RenderParams } from './renderer';
import { detectBlackHoles, SHADOW_RADIUS, type BlackHole, type DetectOptions } from './detect';
import { MAX_HOLES } from './shaders/chunks';
import { HoleTracker } from './tracker';
import { CameraSource, DemoFeed, type Facing, type FrameSource } from './sources';
import { isNative, platform, saveOrShare, type SaveResult } from './platform';

type Mode = 'photo' | 'camera';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const canvas = $<HTMLCanvasElement>('canvas');
const overlay = $<HTMLCanvasElement>('overlay');
const frame = $<HTMLDivElement>('frame');
const stage = $<HTMLElement>('stage');
const app = $<HTMLElement>('app');
const countEl = $<HTMLParagraphElement>('count');
const toastEl = $<HTMLParagraphElement>('toast');
const sheet = $<HTMLDivElement>('sheet');
const showMask = $<HTMLButtonElement>('showMask');
const buttons = {
  save: $<HTMLButtonElement>('save'),
  flip: $<HTMLButtonElement>('flip'),
  capture: $<HTMLButtonElement>('capture'),
  compare: $<HTMLButtonElement>('compare'),
  back: $<HTMLButtonElement>('back'),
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

/** Camera first, like a camera app. */
let mode: Mode = 'camera';
let maskOn = false;
/** Photo mode: pressing "compare" shows the original picture. */
let comparing = false;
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
    paintSlider(sliders[k].el);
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
  renderer.render(comparing ? [] : holes, renderParams(0), 'photo');
  renderer.gl.finish();
  app.dataset.renderMs = (performance.now() - t0).toFixed(0); // for debugging
  drawOverlay();
  setCount(holes.length);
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
  buttons.save.disabled = buttons.compare.disabled = false;
  scheduleUpdate();
}

/** Opens a photo in the photo view. If it can't be read, you stay in the camera. */
async function openFile(file: File | undefined): Promise<void> {
  if (!file || !file.type.startsWith('image/')) return;
  toast('Opening…', 0);
  try {
    const source = await loadPhoto(file, renderer.maxImageSide);
    hideToast();
    openPhoto(source, file);
  } catch (err) {
    showError(err);
  }
}

/** Photo view: stops the live picture (remembering it) and shows the photo. */
function openPhoto(source: HTMLCanvasElement, file: File | null): void {
  photoFile = file;
  photoSource = source;
  setMode('photo');
}

/** Back to the camera: drops the photo and restarts whatever was running before. */
function closePhoto(): void {
  if (mode !== 'photo' || exporting) return;
  photoSource = null;
  photoFile = null;
  comparing = false;
  setMode('camera');
  if (resumeLive) void startLive(resumeLive);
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
      toast('Saving full size…', 0);
      const maxSide = Math.min(renderer.maxTextureSize, EXPORT_MAX_SIDE);
      const full = await loadPhoto(photoFile, maxSide, EXPORT_MAX_PIXELS);
      if (full.width > renderer.width) {
        out = await renderer.renderFullResolution(full, holes, renderParams(0), (f) =>
          toast(`Saving full size… ${Math.round(f * 100)}%`, 0),
        );
      }
    }
    const result = await saveImage(out);
    toast(SAVE_MESSAGES[result](out));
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
let lastCount = -1;
/** Disk rotation phase of the last live frame (so captures match what was on screen). */
let liveTime = 0;

/** What the camera view was showing when a photo was opened, to bring back on close. */
let resumeLive: (() => Promise<FrameSource>) | null = null;
let currentOpen: (() => Promise<FrameSource>) | null = null;

async function startLive(open: () => Promise<FrameSource>): Promise<void> {
  stopLive();
  currentOpen = open;
  let source: FrameSource;
  try {
    source = await open();
  } catch (err) {
    const denied = err instanceof DOMException && err.name === 'NotAllowedError';
    showError(denied ? new Error('Camera access is off. Allow it in your settings, then try again.') : err);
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
  buttons.flip.disabled = !(source instanceof CameraSource && source.canSwitch);
  buttons.capture.disabled = false;
  syncSideButton();
  configureExposure(source);
  lastFrame = fpsSince = performance.now();
  fpsFrames = 0;
  lastCount = -1;
  liveRaf = requestAnimationFrame(liveLoop);
}

function stopLive(): void {
  cancelAnimationFrame(liveRaf);
  live?.stop();
  live = null;
  frame.classList.remove('mirrored');
  fitLive();
  buttons.flip.disabled = buttons.capture.disabled = true;
  exposureChip.hidden = true;
  if (openKey === 'exposure') closeAdjust();
  syncSideButton();
}

/**
 * The button right of the shutter: switch camera while the camera is on (or
 * off, dimmed), × in the demo and in the photo view. × always goes one step back:
 * photo → camera view, demo → start screen.
 */
function syncSideButton(): void {
  const closable = mode === 'photo' || live instanceof DemoFeed;
  buttons.flip.hidden = closable;
  buttons.back.hidden = !closable;
  const label = mode === 'photo' ? 'Close photo' : 'Stop the demo';
  buttons.back.title = label;
  $('backLabel').textContent = label;
}

/** One step back from wherever you are: photo → camera view, demo → start screen. */
function goBack(): void {
  if (mode === 'photo') closePhoto();
  else if (live instanceof DemoFeed) {
    stopLive();
    showFrame(false);
  }
}

const exposureChip = $<HTMLButtonElement>('exposureChip');
const exposureSlider = $<HTMLInputElement>('exposure');
const exposureOut = $<HTMLOutputElement>('exposureOut');

/** Shows the exposure slider only if this camera supports exposure compensation. */
function configureExposure(source: FrameSource): void {
  const range = source instanceof CameraSource ? source.exposure : null;
  exposureChip.hidden = !range;
  if (!range) return;
  exposureSlider.min = String(range.min);
  exposureSlider.max = String(range.max);
  exposureSlider.step = String(range.step);
  exposureSlider.value = exposureSlider.defaultValue = String(range.value);
  exposureOut.textContent = formatEv(range.value);
  paintSlider(exposureSlider);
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
  // Frames change shape when the phone turns (or the camera switches).
  if (src.width !== fitSize.w || src.height !== fitSize.h) fitLive();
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
  if (maskOn) drawOverlay();

  // The count changes only when a hole appears or fades out completely.
  if (holes.length !== lastCount) {
    lastCount = holes.length;
    setCount(holes.length);
  }
  fpsFrames++;
  if (now - fpsSince > 500) {
    // Not shown: a camera app doesn't talk about frame rates. Kept for debugging.
    app.dataset.fps = ((fpsFrames * 1000) / (now - fpsSince)).toFixed(0);
    app.dataset.engine = renderer.usesLut ? 'lut' : 'trace';
    fpsFrames = 0;
    fpsSince = now;
  }
}

/**
 * Like a camera app, the live picture fills the viewfinder and its edges are
 * cropped, instead of sitting between black bars, when the crop is small
 * (phone cameras and the demo). Far-off shapes, such as a wide webcam in a tall
 * window, still fit whole. Photos are always shown whole.
 */
const fitSize = { w: 0, h: 0 };
function fitLive(): void {
  const src = live;
  let cover = false;
  if (src?.ready && mode === 'camera' && stage.clientHeight > 0) {
    fitSize.w = src.width;
    fitSize.h = src.height;
    const view = stage.clientWidth / stage.clientHeight;
    const pic = src.width / src.height;
    cover = Math.min(view, pic) / Math.max(view, pic) > 0.7; // loses under 30%
  } else {
    fitSize.w = fitSize.h = 0;
  }
  frame.classList.toggle('cover', cover);
}
new ResizeObserver(() => fitLive()).observe(stage);

/** What the viewfinder shows of the rendered frame: all of it, or the middle when filling. */
function visibleShot(): HTMLCanvasElement {
  if (!frame.classList.contains('cover')) return canvas;
  const view = stage.clientWidth / stage.clientHeight;
  const { width: w, height: h } = canvas;
  const sw = Math.min(w, Math.round(h * view));
  const sh = Math.min(h, Math.round(w / view));
  const shot = document.createElement('canvas');
  shot.width = sw;
  shot.height = sh;
  shot.getContext('2d')!.drawImage(canvas, (w - sw) / 2, (h - sh) / 2, sw, sh, 0, 0, sw, sh);
  return shot;
}

function currentFacing(): Facing {
  return live instanceof CameraSource ? live.facing : 'environment';
}

// ---- shared ---------------------------------------------------------------

function setMode(next: Mode): void {
  if (next === mode) return;
  if (next === 'photo') resumeLive = live ? currentOpen : null;
  mode = next;
  app.dataset.mode = mode;
  // Buttons that belong to one view (shutter/save, compare).
  document.querySelectorAll<HTMLElement>('.controls [data-mode], .topbar [data-mode]').forEach((el) => {
    el.hidden = el.dataset.mode !== mode;
  });

  holes = [];
  hideToast();
  if (mode === 'photo') {
    stopLive();
    if (photoSource) setPhoto(photoSource);
  } else {
    showFrame(false);
  }
  syncSideButton();
}

function showFrame(visible: boolean): void {
  frame.hidden = !visible;
  $('emptyCamera').hidden = visible;
  if (!visible) {
    overlay.hidden = true;
    setCount(null);
  }
}

/** Debug view: grid cells above threshold (magenta) and each hole's shadow radius. */
function drawOverlay(): void {
  overlay.hidden = !maskOn || frame.hidden;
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

/** Same verb as the button that did it: Save image -> Saved. */
const SAVE_MESSAGES: Record<SaveResult, (c: HTMLCanvasElement) => string> = {
  downloaded: (c) => `Saved, ${c.width} × ${c.height}`,
  shared: () => 'Shared',
  cancelled: () => 'Not saved',
};

/** Camera capture: re-render this exact frame with full ray tracing, then save it. */
function captureLive(): void {
  if (!live) return;
  renderer.render(holes, renderParams(liveTime), 'photo');
  // Copy right away, while the frame just drawn is still in the canvas.
  const shot = visibleShot();
  blink();
  saveImage(shot)
    .then((result) => {
      if (result !== 'cancelled') toast(SAVE_MESSAGES[result](shot));
    })
    .catch(showError);
}

/** A short white blink over the picture: the shot was taken. */
function blink(): void {
  const flash = $('flash');
  flash.classList.remove('on');
  void flash.offsetWidth; // restart the animation
  flash.classList.add('on');
}

/** The corner count. null hides it (nothing on screen). */
function setCount(n: number | null): void {
  countEl.hidden = n === null;
  countEl.classList.toggle('none', n === 0);
  countEl.textContent = n === 0 ? 'No bright lights' : `${n} black hole${n === 1 ? '' : 's'}`;
  for (const b of [buttons.capture, buttons.save]) b.classList.toggle('hot', !!n);
}

let toastTimer = 0;
/** A short message under the top bar. ms = 0 keeps it until the next message. */
function toast(text: string, ms = 2400, error = false): void {
  clearTimeout(toastTimer);
  toastEl.textContent = text;
  toastEl.classList.toggle('error', error);
  toastEl.hidden = false;
  if (ms) toastTimer = window.setTimeout(hideToast, ms);
}

function hideToast(): void {
  clearTimeout(toastTimer);
  toastEl.hidden = true;
}

function showError(err: unknown): void {
  toast(err instanceof Error ? err.message : String(err), 6000, true);
  console.error(err);
}

// ---- adjustments ------------------------------------------------------------

type AdjustKey = SliderKey | 'exposure';
let openKey: AdjustKey | null = null;

/** Shows one setting's slider in the sheet; the same button again closes it. */
function openAdjust(key: AdjustKey): void {
  if (openKey === key) return closeAdjust();
  openKey = key;
  sheet.hidden = false;
  sheet.querySelectorAll<HTMLElement>('.adjust').forEach((el) => (el.hidden = el.id !== `adj-${key}`));
  document.querySelectorAll<HTMLButtonElement>('[data-adjust]').forEach((chip) => {
    chip.setAttribute('aria-expanded', String(chip.dataset.adjust === key));
  });
}

function closeAdjust(): void {
  openKey = null;
  sheet.hidden = true;
  document.querySelectorAll('[data-adjust]').forEach((chip) => chip.setAttribute('aria-expanded', 'false'));
}

/** Ember fill up to the thumb, and a dot on the button when the value isn't the default. */
function paintSlider(el: HTMLInputElement): void {
  const min = parseFloat(el.min);
  const max = parseFloat(el.max);
  el.style.setProperty('--fill', `${((parseFloat(el.value) - min) / (max - min)) * 100}%`);
  const chip = document.querySelector(`[data-adjust="${el.id}"]`);
  chip?.classList.toggle('changed', el.value !== el.defaultValue);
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
 * "Install it as an app" line on the start screen, worded for this device.
 * Hidden inside the native apps and once installed. Where the browser offers
 * its own install dialog (Chrome, Edge), the line becomes a one-tap button.
 */
const installHint = $('installHint');
const installed =
  isNative ||
  matchMedia('(display-mode: standalone)').matches ||
  (navigator as Navigator & { standalone?: boolean }).standalone === true;
if (!installed) {
  const ua = navigator.userAgent;
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  const steps = ios
    ? 'in Safari, tap <strong>Share</strong>, then <strong>Add to Home Screen</strong>.'
    : /Android/.test(ua)
      ? 'open the browser menu <strong>⋮</strong> and tap <strong>Install app</strong> or <strong>Add to Home screen</strong>.'
      : 'in Chrome or Edge, click the install icon at the right of the address bar; in Safari, choose <strong>File › Add to Dock</strong>.';
  installHint.innerHTML = `Install it as an app to use it full screen and offline: ${steps}`;
  installHint.hidden = false;
}

type InstallPrompt = Event & { prompt(): Promise<void>; userChoice: Promise<{ outcome: string }> };
addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault(); // our own button instead of the browser's banner
  const prompt = e as InstallPrompt;
  installHint.innerHTML = 'Use it full screen and offline: <button class="link" type="button">install it as an app</button>.';
  installHint.hidden = false;
  installHint.querySelector('button')!.addEventListener('click', async () => {
    await prompt.prompt();
    if ((await prompt.userChoice).outcome === 'accepted') installHint.hidden = true;
  });
});
addEventListener('appinstalled', () => (installHint.hidden = true));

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
exposureSlider.addEventListener('input', () => {
  const ev = parseFloat(exposureSlider.value);
  exposureOut.textContent = formatEv(ev);
  paintSlider(exposureSlider);
  if (live instanceof CameraSource) live.setExposure(ev).catch((err) => console.warn('Exposure', err));
});

document.querySelectorAll<HTMLButtonElement>('[data-adjust]').forEach((chip) => {
  chip.addEventListener('click', () => openAdjust(chip.dataset.adjust as AdjustKey));
});
document.querySelectorAll<HTMLButtonElement>('[data-reset]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const input = $<HTMLInputElement>(btn.dataset.reset!);
    input.value = input.defaultValue;
    input.dispatchEvent(new Event('input'));
  });
});
// Tapping the picture or pressing Escape puts the sheet away.
frame.addEventListener('click', closeAdjust);
addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  // Escape steps back one level: first the sheet, then like ×.
  if (openKey) closeAdjust();
  else goBack();
});
buttons.back.addEventListener('click', goBack);

showMask.addEventListener('click', () => {
  maskOn = !maskOn;
  showMask.setAttribute('aria-pressed', String(maskOn));
  drawOverlay();
});

// Hold to see the original photo, let go to see the black holes again.
const setComparing = (on: boolean) => {
  if (comparing === on || mode !== 'photo') return;
  comparing = on;
  renderPhoto();
};
buttons.compare.addEventListener('pointerdown', () => setComparing(true));
for (const type of ['pointerup', 'pointerleave', 'pointercancel'] as const) {
  buttons.compare.addEventListener(type, () => setComparing(false));
}
buttons.compare.addEventListener('keydown', (e) => {
  if (e.key === ' ' || e.key === 'Enter') setComparing(true);
});
buttons.compare.addEventListener('keyup', () => setComparing(false));

const fileInput = $<HTMLInputElement>('file');
fileInput.addEventListener('change', () => {
  void openFile(fileInput.files?.[0]);
  fileInput.value = '';
});

/** Demos match the screen's shape, so they fill a phone in either orientation. */
const portrait = () => stage.clientHeight > stage.clientWidth;
$('startCamera').addEventListener('click', () => void startLive(() => CameraSource.open('environment')));
$('demoFeed').addEventListener('click', () => void startLive(async () => new DemoFeed(portrait())));
buttons.flip.addEventListener('click', () => {
  const next: Facing = currentFacing() === 'environment' ? 'user' : 'environment';
  void startLive(() => CameraSource.open(next));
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
