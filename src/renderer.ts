import { createGL, createImageTexture, createProgram, drawFullscreen, updateTexture, type Program } from './gl/gl';
import { LensLut } from './gl/lut';
import { LuminanceAnalyzer, type BlackHole, type LuminanceGrid } from './detect';
import { MAX_HOLES } from './shaders/chunks';
import { compositeShader } from './shaders/composite.frag';

export interface RenderParams {
  tiltDeg: number;
  doppler: number;       // 0..1
  tintAmount: number;    // 0..1
  diskBrightness: number;
  time: number;          // disk rotation phase
}

/** 'photo' = exact ray tracing; 'live' = lookup table (or a cheaper trace as fallback). */
export type Quality = 'photo' | 'live';

/** Owns the WebGL context: uploads frames, analyzes them, renders black holes over them. */
export class BlackHoleRenderer {
  readonly gl: WebGL2RenderingContext;
  private photoProgram: Program;
  private liveProgram: Program;
  private lut: LensLut | null = null;
  private analyzer: LuminanceAnalyzer;
  private texture: WebGLTexture | null = null;

  width = 0;
  height = 0;
  grid: LuminanceGrid | null = null;

  constructor(readonly canvas: HTMLCanvasElement) {
    const gl = (this.gl = createGL(canvas));
    this.photoProgram = createProgram(gl, compositeShader('trace', 320));
    this.analyzer = new LuminanceAnalyzer(gl);
    try {
      if (LensLut.isSupported(gl)) this.lut = new LensLut(gl);
    } catch (err) {
      console.warn('Lens LUT unavailable, falling back to live ray tracing.', err);
      this.lut = null;
    }
    this.liveProgram = this.lut
      ? createProgram(gl, compositeShader('lut'))
      : createProgram(gl, compositeShader('trace', 100));
  }

  get usesLut(): boolean {
    return this.lut !== null;
  }

  /** Largest image side we process. Bounded by the GPU and kept sane for mobile memory. */
  get maxImageSide(): number {
    return Math.min(this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE) as number, 3072);
  }

  /** Photo mode: upload a still image and analyze it synchronously. */
  setImage(source: TexImageSource & { width: number; height: number }): void {
    const gl = this.gl;
    if (this.texture) gl.deleteTexture(this.texture);
    this.texture = createImageTexture(gl, source);
    this.resize(source.width, source.height);
    this.grid = this.analyzer.analyze(this.texture, this.width, this.height);
  }

  /** Camera mode: upload the current frame (reuses the texture). */
  setFrame(source: TexImageSource, width: number, height: number): void {
    if (!this.texture) this.texture = createImageTexture(this.gl, source);
    else updateTexture(this.gl, this.texture, source);
    this.resize(width, height);
  }

  /** Camera mode: start async detection on the current frame (no-op if one is in flight). */
  requestDetection(): void {
    if (this.texture) this.analyzer.begin(this.texture, this.width, this.height);
  }

  /** Camera mode: the latest finished detection grid, or null if none is ready yet. */
  pollDetection(): LuminanceGrid | null {
    const grid = this.analyzer.poll();
    if (grid) this.grid = grid;
    return grid;
  }

  render(holes: BlackHole[], params: RenderParams, quality: Quality = 'photo'): void {
    if (!this.texture) return;
    const gl = this.gl;
    const live = quality === 'live';
    const p = live ? this.liveProgram : this.photoProgram;

    if (live && this.lut) this.lut.update(params.tiltDeg);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.width, this.height);
    gl.useProgram(p.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.uniform1i(p.uniform('u_image'), 0);
    if (live && this.lut) this.lut.bind(p, 1);
    gl.uniform2f(p.uniform('u_size'), this.width, this.height);

    const count = Math.min(holes.length, MAX_HOLES);
    const centers = new Float32Array(MAX_HOLES * 3);
    const tints = new Float32Array(MAX_HOLES * 3);
    for (let i = 0; i < count; i++) {
      const h = holes[i];
      centers.set([h.x, h.y, h.rs], i * 3);
      tints.set(h.tint, i * 3);
    }
    gl.uniform1i(p.uniform('u_count'), count);
    gl.uniform3fv(p.uniform('u_holes'), centers);
    gl.uniform3fv(p.uniform('u_tints'), tints);
    gl.uniform1f(p.uniform('u_tilt'), (params.tiltDeg * Math.PI) / 180);
    gl.uniform1f(p.uniform('u_doppler'), params.doppler);
    gl.uniform1f(p.uniform('u_tintAmount'), params.tintAmount);
    gl.uniform1f(p.uniform('u_diskBrightness'), params.diskBrightness);
    gl.uniform1f(p.uniform('u_time'), params.time);
    drawFullscreen(gl);
  }

  private resize(width: number, height: number): void {
    if (width === this.width && height === this.height) return;
    this.width = width;
    this.height = height;
    this.canvas.width = width;
    this.canvas.height = height;
  }
}

/** Decodes a user photo (respecting EXIF orientation) and downsizes it to maxSide. */
export async function loadPhoto(file: Blob, maxSide: number): Promise<HTMLCanvasElement> {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const k = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * k);
  canvas.height = Math.round(bitmap.height * k);
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas;
}
