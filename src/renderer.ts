import {
  createGL, createImageTexture, createProgram, createRenderTarget, drawFullscreen, updateTexture,
  type Program,
} from './gl/gl';
import { LensLut } from './gl/lut';
import { PostFX } from './gl/postfx';
import { LuminanceAnalyzer, type BlackHole, type LuminanceGrid } from './detect';
import { MAX_HOLES } from './shaders/chunks';
import { compositeShader } from './shaders/composite.frag';

export interface RenderParams {
  tiltDeg: number;
  doppler: number;       // 0..1
  tintAmount: number;    // 0..1
  diskBrightness: number;
  glow: number;          // bloom strength, 0 = off
  time: number;          // disk rotation phase
}

/** 'photo' = exact ray tracing; 'live' = lookup table (or a cheaper trace as fallback). */
export type Quality = 'photo' | 'live';

/** Longest side of the interactive photo preview. Export renders at full resolution. */
const PREVIEW_MAX_SIDE = 2048;
/** Export tile size: keeps each GPU submission short (mobile GPU watchdogs). */
const EXPORT_TILE = 512;

/** Owns the WebGL context: uploads frames, analyzes them, renders black holes over them. */
export class BlackHoleRenderer {
  readonly gl: WebGL2RenderingContext;
  private photoProgram: Program;
  private liveProgram: Program;
  private lut: LensLut | null = null;
  private post: PostFX | null = null;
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
    }
    this.liveProgram = this.lut
      ? createProgram(gl, compositeShader('lut'))
      : createProgram(gl, compositeShader('trace', 100));
    if (PostFX.isSupported(gl)) this.post = new PostFX(gl);
  }

  get usesLut(): boolean {
    return this.lut !== null;
  }

  get hasBloom(): boolean {
    return this.post !== null;
  }

  get maxTextureSize(): number {
    return this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE) as number;
  }

  /** Largest side of the interactive photo preview. */
  get maxImageSide(): number {
    return Math.min(this.maxTextureSize, PREVIEW_MAX_SIDE);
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

  /** Renders the current frame to the canvas: scene -> bloom -> present. */
  render(holes: BlackHole[], params: RenderParams, quality: Quality = 'photo'): void {
    if (!this.texture) return;
    const gl = this.gl;
    const size: [number, number] = [this.width, this.height];
    if (this.post) {
      this.post.bindScene(this.width, this.height);
      this.drawComposite(this.texture, holes, params, quality, size, [0, 0]);
      this.post.bloom();
      this.post.present({ fbo: null, w: this.width, h: this.height }, params.glow);
    } else {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.width, this.height);
      this.drawComposite(this.texture, holes, params, quality, size, [0, 0]);
    }
  }

  /**
   * Renders `source` (the full-resolution photo) in tiles with exact ray tracing.
   * `holes` are in preview coordinates and are scaled up, so the export matches
   * the preview exactly. Bloom is reused from the preview: it is low-frequency
   * and resolution-independent, so upsampling it is invisible.
   */
  async renderFullResolution(
    source: HTMLCanvasElement,
    holes: BlackHole[],
    params: RenderParams,
    onProgress: (fraction: number) => void,
  ): Promise<HTMLCanvasElement> {
    const gl = this.gl;
    const W = source.width;
    const H = source.height;
    const k = W / this.width;
    const scaled = holes.map((h) => ({ ...h, x: h.x * k, y: h.y * k, rs: h.rs * k }));

    // Make sure the preview (and its bloom pyramid) reflects these exact params.
    this.render(holes, params, 'photo');

    const tex = createImageTexture(gl, source);
    const outTile = createRenderTarget(gl, EXPORT_TILE, EXPORT_TILE);
    const pixels = new Uint8Array(EXPORT_TILE * EXPORT_TILE * 4);
    const out = document.createElement('canvas');
    out.width = W;
    out.height = H;
    const ctx = out.getContext('2d')!;
    const total = Math.ceil(W / EXPORT_TILE) * Math.ceil(H / EXPORT_TILE);
    let done = 0;

    try {
      for (let ty = 0; ty < H; ty += EXPORT_TILE) {
        for (let tx = 0; tx < W; tx += EXPORT_TILE) {
          const tw = Math.min(EXPORT_TILE, W - tx);
          const th = Math.min(EXPORT_TILE, H - ty);

          if (this.post) {
            const tile = this.post.bindTile(EXPORT_TILE);
            this.drawComposite(tex, scaled, params, 'photo', [W, H], [tx, ty]);
            this.post.present({ fbo: outTile.fbo, w: tw, h: th }, params.glow, tile, [tx, ty], [W, H]);
          } else {
            gl.bindFramebuffer(gl.FRAMEBUFFER, outTile.fbo);
            gl.viewport(0, 0, EXPORT_TILE, EXPORT_TILE);
            this.drawComposite(tex, scaled, params, 'photo', [W, H], [tx, ty]);
          }

          gl.bindFramebuffer(gl.FRAMEBUFFER, outTile.fbo);
          gl.readPixels(0, 0, tw, th, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
          // GL rows are bottom-up; canvas rows are top-down.
          const img = ctx.createImageData(tw, th);
          const row = tw * 4;
          for (let r = 0; r < th; r++) {
            img.data.set(pixels.subarray(r * row, (r + 1) * row), (th - 1 - r) * row);
          }
          ctx.putImageData(img, tx, H - ty - th);

          onProgress(++done / total);
          await new Promise((resolve) => setTimeout(resolve, 0)); // keep the UI responsive
        }
      }
    } finally {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.deleteTexture(tex);
      gl.deleteFramebuffer(outTile.fbo);
      gl.deleteTexture(outTile.tex);
    }
    return out;
  }

  /** Draws the composite shader into the currently bound framebuffer/viewport. */
  private drawComposite(
    texture: WebGLTexture,
    holes: BlackHole[],
    params: RenderParams,
    quality: Quality,
    size: [number, number],
    offset: [number, number],
  ): void {
    const gl = this.gl;
    const live = quality === 'live';
    const p = live ? this.liveProgram : this.photoProgram;

    if (live && this.lut && this.lut.update(params.tiltDeg)) {
      // Rebuilding the LUT changed the framebuffer binding; restore the scene target.
      if (this.post) this.post.bindScene(size[0], size[1]);
      else {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, size[0], size[1]);
      }
    }

    gl.useProgram(p.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.uniform1i(p.uniform('u_image'), 0);
    if (live && this.lut) this.lut.bind(p, 1);
    gl.uniform2f(p.uniform('u_size'), size[0], size[1]);
    gl.uniform2f(p.uniform('u_offset'), offset[0], offset[1]);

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

/**
 * Decodes a photo (respecting EXIF orientation), downsized so its longest side is
 * at most maxSide and its area at most maxPixels.
 */
export async function loadPhoto(file: Blob, maxSide: number, maxPixels = Infinity): Promise<HTMLCanvasElement> {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const k = Math.min(
    1,
    maxSide / Math.max(bitmap.width, bitmap.height),
    Math.sqrt(maxPixels / (bitmap.width * bitmap.height)),
  );
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * k);
  canvas.height = Math.round(bitmap.height * k);
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas;
}
