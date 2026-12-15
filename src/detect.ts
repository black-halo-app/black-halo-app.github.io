import { createProgram, createRenderTarget, drawFullscreen, type Program, type RenderTarget } from './gl/gl';
import { LUMINANCE_FS } from './shaders/luminance.frag';

/** Longest side of the detection grid, in cells. */
const GRID_LONG_SIDE = 320;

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

  constructor(private gl: WebGL2RenderingContext) {
    this.program = createProgram(gl, LUMINANCE_FS);
  }

  analyze(image: WebGLTexture, srcW: number, srcH: number): LuminanceGrid {
    const gl = this.gl;
    const scale = Math.max(srcW, srcH) / GRID_LONG_SIDE;
    const w = Math.max(1, Math.round(srcW / scale));
    const h = Math.max(1, Math.round(srcH / scale));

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

    // A synchronous read is fine for photos (once per image). Camera mode will
    // switch to an async PBO + fence readback to avoid stalling the pipeline.
    const data = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, data);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    return { width: w, height: h, data, scale: srcW / w };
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
}

/** Shadow radius of a Schwarzschild black hole in units of Rs: (3√3 / 2) ≈ 2.598. */
export const SHADOW_RADIUS = 2.598;
/** Hysteresis band: blobs grow into neighbors this much dimmer than the threshold. */
const HYSTERESIS = 0.06;
/** Ignore blobs smaller than this many grid cells (noise, specular glints). */
const MIN_CELLS = 2;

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

  interface RawBlob { cells: number; sx: number; sy: number; sw: number; r: number; g: number; b: number; peak: number }
  const blobs: RawBlob[] = [];

  for (let start = 0; start < w * h; start++) {
    // Only seed from cells above the *high* threshold.
    if (visited[start] || data[start * 4 + 3] < hi) continue;

    const blob: RawBlob = { cells: 0, sx: 0, sy: 0, sw: 0, r: 0, g: 0, b: 0, peak: 0 };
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
      blob.r += data[o];
      blob.g += data[o + 1];
      blob.b += data[o + 2];
      if (luma > blob.peak) blob.peak = luma;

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

    if (blob.cells >= MIN_CELLS) blobs.push(blob);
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
      tint: [b.r / b.cells / 255, b.g / b.cells / 255, b.b / b.cells / 255],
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

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}
