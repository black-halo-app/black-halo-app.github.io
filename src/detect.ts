import { createProgram, createRenderTarget, drawFullscreen, type Program, type RenderTarget } from './gl/gl';
import { LUMINANCE_FS } from './shaders/luminance.frag';

/** Longest side of the detection grid, in cells (photos: detail; live: speed). */
export const PHOTO_GRID = 320;
export const LIVE_GRID = 160;

/** Small RGBA8 grid: rgb = brightest color in the cell, a = its luma. Rows are y-up. */
export interface LuminanceGrid {
  width: number;
  height: number;
  data: Uint8Array;
  /** Source pixels per grid cell (x and y). */
  scale: number;
}

/** Runs the max-pooling luminance pass on the GPU and reads the small result back. */
export class LuminanceAnalyzer {
  private program: Program;
  private target: RenderTarget | null = null;
  // Async readback state (camera mode).
  private pbo: WebGLBuffer | null = null;
  private pboBytes = 0;
  private fence: WebGLSync | null = null;
  private pending: { w: number; h: number; scale: number } | null = null;

  constructor(private gl: WebGL2RenderingContext) {
    this.program = createProgram(gl, LUMINANCE_FS);
  }

  /** Photo mode: render and read back synchronously (once per image). */
  analyze(image: WebGLTexture, srcW: number, srcH: number, longSide = PHOTO_GRID): LuminanceGrid {
    const gl = this.gl;
    const { w, h, scale } = this.renderGrid(image, srcW, srcH, longSide);
    const data = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, data);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { width: w, height: h, data, scale };
  }

  /**
   * Camera mode: render the grid and start a non-blocking readback into a PBO.
   * Returns false if the previous readback hasn't finished yet (nothing is started).
   */
  begin(image: WebGLTexture, srcW: number, srcH: number, longSide = LIVE_GRID): boolean {
    if (this.fence) return false;
    const gl = this.gl;
    const dims = this.renderGrid(image, srcW, srcH, longSide);
    const bytes = dims.w * dims.h * 4;

    if (!this.pbo) this.pbo = gl.createBuffer();
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pbo);
    if (bytes !== this.pboBytes) {
      gl.bufferData(gl.PIXEL_PACK_BUFFER, bytes, gl.STREAM_READ);
      this.pboBytes = bytes;
    }
    gl.readPixels(0, 0, dims.w, dims.h, gl.RGBA, gl.UNSIGNED_BYTE, 0); // into the PBO
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    this.fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    this.pending = dims;
    return true;
  }

  /** Camera mode: returns the grid once the GPU has finished, otherwise null. Never blocks. */
  poll(): LuminanceGrid | null {
    if (!this.fence || !this.pending) return null;
    const gl = this.gl;
    const status = gl.clientWaitSync(this.fence, 0, 0);
    if (status === gl.TIMEOUT_EXPIRED) return null;
    gl.deleteSync(this.fence);
    this.fence = null;
    if (status === gl.WAIT_FAILED) return null;

    const { w, h, scale } = this.pending;
    const data = new Uint8Array(w * h * 4);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pbo);
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, data);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    return { width: w, height: h, data, scale };
  }

  /** Renders the luminance grid; leaves its framebuffer bound for reading. */
  private renderGrid(image: WebGLTexture, srcW: number, srcH: number, longSide: number) {
    const gl = this.gl;
    const k = Math.max(srcW, srcH) / longSide;
    const w = Math.max(1, Math.round(srcW / k));
    const h = Math.max(1, Math.round(srcH / k));

    if (!this.target || this.target.width !== w || this.target.height !== h) {
      if (this.target) {
        gl.deleteFramebuffer(this.target.fbo);
        gl.deleteTexture(this.target.tex);
      }
      this.target = createRenderTarget(gl, w, h);
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.target.fbo);
    gl.viewport(0, 0, w, h);
    gl.useProgram(this.program.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, image);
    gl.uniform1i(this.program.uniform('u_image'), 0);
    gl.uniform2f(this.program.uniform('u_srcSize'), srcW, srcH);
    gl.uniform2f(this.program.uniform('u_dstSize'), w, h);
    drawFullscreen(gl);
    return { w, h, scale: srcW / w };
  }
}

/** A detected light source, already converted into black-hole parameters (image px, y-up). */
export interface BlackHole {
  x: number;
  y: number;
  /** Schwarzschild radius in image pixels. The visible shadow is ~2.6x this. */
  rs: number;
  /** Average color of the light source, 0..1, used to tint the accretion disk. */
  tint: [number, number, number];
  peak: number;
}

export interface DetectOptions {
  /** Luma threshold 0..1: how bright a pixel must be to count as a light source. */
  threshold: number;
  /** Multiplier on black-hole size. */
  size: number;
  /** Maximum number of black holes to keep. */
  maxHoles: number;
  /**
   * Ignore blobs smaller than this many grid cells (noise, specular glints).
   * The coarser live grid needs 1, or small lights fit in one cell and vanish;
   * the live tracker's fade-in then filters one-frame glints instead.
   */
  minCells?: number;
}

/** Shadow radius of a Schwarzschild black hole in units of Rs: (3√3 / 2) ≈ 2.598. */
export const SHADOW_RADIUS = 2.598;
/** Hysteresis band: blobs grow into neighbors this much dimmer than the threshold. */
const HYSTERESIS = 0.06;

/**
 * Finds bright blobs in the grid and turns them into black holes.
 * Connected components with 8-connectivity and hysteresis thresholding.
 */
export function detectBlackHoles(
  grid: LuminanceGrid,
  imgW: number,
  imgH: number,
  opts: DetectOptions,
): BlackHole[] {
  const { width: w, height: h, data } = grid;
  const hi = Math.round(opts.threshold * 255);
  const lo = Math.round(Math.max(0, opts.threshold - HYSTERESIS) * 255);
  const visited = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);

  interface RawBlob {
    cells: number; sx: number; sy: number; sw: number; peak: number;
    x0: number; y0: number; x1: number; y1: number;   // bounding box in cells
    tint: [number, number, number];
  }
  const blobs: RawBlob[] = [];

  for (let start = 0; start < w * h; start++) {
    // Only seed from cells above the *high* threshold.
    if (visited[start] || data[start * 4 + 3] < hi) continue;

    const blob: RawBlob = {
      cells: 0, sx: 0, sy: 0, sw: 0, peak: 0,
      x0: w, y0: h, x1: 0, y1: 0, tint: [1, 1, 1],
    };
    let sp = 0;
    stack[sp++] = start;
    visited[start] = 1;

    while (sp > 0) {
      const idx = stack[--sp];
      const x = idx % w;
      const y = (idx / w) | 0;
      const o = idx * 4;
      const luma = data[o + 3];
      // Weight the centroid by brightness so the hole sits on the hottest spot.
      const weight = luma * luma;
      blob.cells++;
      blob.sx += (x + 0.5) * weight;
      blob.sy += (y + 0.5) * weight;
      blob.sw += weight;
      if (luma > blob.peak) blob.peak = luma;
      blob.x0 = Math.min(blob.x0, x);
      blob.x1 = Math.max(blob.x1, x);
      blob.y0 = Math.min(blob.y0, y);
      blob.y1 = Math.max(blob.y1, y);

      // ...but let the blob grow into neighbors above the *low* threshold.
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if ((dx === 0 && dy === 0) || nx < 0 || nx >= w) continue;
          const n = ny * w + nx;
          if (!visited[n] && data[n * 4 + 3] >= lo) {
            visited[n] = 1;
            stack[sp++] = n;
          }
        }
      }
    }

    if (blob.cells >= (opts.minCells ?? 2)) {
      blob.tint = glowTint(grid, visited, blob, lo);
      blobs.push(blob);
    }
  }

  // Convert blobs to black holes in image pixel coordinates.
  const minDim = Math.min(imgW, imgH);
  const minRs = minDim * 0.006 * opts.size;
  const maxRs = minDim * 0.09 * opts.size;
  const scale = grid.scale;

  const holes: BlackHole[] = blobs.map((b) => {
    const areaPx = b.cells * scale * scale;
    const eqRadius = Math.sqrt(areaPx / Math.PI);
    // Shadow (2.6 Rs) should comfortably swallow the light source.
    const rs = clamp((eqRadius * 1.25 * opts.size) / SHADOW_RADIUS, minRs, maxRs);
    return {
      x: (b.sx / b.sw) * scale,
      y: (b.sy / b.sw) * scale,
      rs,
      tint: b.tint,
      peak: b.peak / 255,
    };
  });

  // Non-maximum suppression: biggest holes win, nearby smaller ones are dropped.
  holes.sort((a, b) => b.rs - a.rs);
  const kept: BlackHole[] = [];
  for (const cand of holes) {
    const tooClose = kept.some(
      (k) => Math.hypot(k.x - cand.x, k.y - cand.y) < SHADOW_RADIUS * 1.6 * (k.rs + cand.rs),
    );
    if (!tooClose) kept.push(cand);
    if (kept.length >= opts.maxHoles) break;
  }
  return kept;
}

/**
 * The color of a light source. Its core is usually clipped to pure white, so
 * the hue lives in the glow around it: average a ring of cells around the
 * blob, weighted by saturation² x brightness² so colored glow dominates and
 * dark or gray background barely counts. Returns white if there's no clear hue.
 */
function glowTint(
  grid: LuminanceGrid,
  visited: Uint8Array,
  blob: { x0: number; y0: number; x1: number; y1: number; cells: number },
  lo: number,
): [number, number, number] {
  const { width: w, height: h, data } = grid;
  const pad = Math.ceil(Math.sqrt(blob.cells)) + 2;
  let r = 0, g = 0, b = 0, sum = 0;
  for (let y = Math.max(0, blob.y0 - pad); y <= Math.min(h - 1, blob.y1 + pad); y++) {
    for (let x = Math.max(0, blob.x0 - pad); x <= Math.min(w - 1, blob.x1 + pad); x++) {
      const i = y * w + x;
      const o = i * 4;
      if (visited[i] || data[o + 3] >= lo) continue;   // skip cores (this or other blobs)
      const cr = data[o], cg = data[o + 1], cb = data[o + 2];
      const max = Math.max(cr, cg, cb);
      if (max < 24) continue;
      const sat = (max - Math.min(cr, cg, cb)) / max;
      const l = data[o + 3] / 255;
      const weight = sat * sat * l * l;   // bright, saturated glow >> dim tinted sky
      r += (cr / max) * weight;
      g += (cg / max) * weight;
      b += (cb / max) * weight;
      sum += weight;
    }
  }
  if (sum < 0.05) return [1, 1, 1];
  const m = Math.max(r, g, b);
  return [r / m, g / m, b / m];
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}
