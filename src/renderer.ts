import { createGL, createImageTexture, createProgram, drawFullscreen, type Program } from './gl/gl';
import { LuminanceAnalyzer, type BlackHole, type LuminanceGrid } from './detect';
import { BLACKHOLE_FS, MAX_HOLES } from './shaders/blackhole.frag';

export interface RenderParams {
  tiltDeg: number;
  doppler: number;       // 0..1
  tintAmount: number;    // 0..1
  diskBrightness: number;
  time: number;
}

/** Owns the WebGL context: uploads the photo, analyzes it, renders black holes over it. */
export class BlackHoleRenderer {
  readonly gl: WebGL2RenderingContext;
  private program: Program;
  private analyzer: LuminanceAnalyzer;
  private texture: WebGLTexture | null = null;

  width = 0;
  height = 0;
  grid: LuminanceGrid | null = null;

  constructor(readonly canvas: HTMLCanvasElement) {
    this.gl = createGL(canvas);
    this.program = createProgram(this.gl, BLACKHOLE_FS);
    this.analyzer = new LuminanceAnalyzer(this.gl);
  }

  /** Largest image side we process. Bounded by the GPU and kept sane for mobile memory. */
  get maxImageSide(): number {
    return Math.min(this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE) as number, 3072);
  }

  setImage(source: TexImageSource & { width: number; height: number }): void {
    const gl = this.gl;
    if (this.texture) gl.deleteTexture(this.texture);
    this.texture = createImageTexture(gl, source);
    this.width = source.width;
    this.height = source.height;
    this.canvas.width = this.width;
    this.canvas.height = this.height;
    this.grid = this.analyzer.analyze(this.texture, this.width, this.height);
  }

  render(holes: BlackHole[], params: RenderParams): void {
    if (!this.texture) return;
    const gl = this.gl;
    const p = this.program;

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.width, this.height);
    gl.useProgram(p.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.uniform1i(p.uniform('u_image'), 0);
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
