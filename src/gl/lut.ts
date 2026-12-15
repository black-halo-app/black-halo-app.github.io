import { createProgram, drawFullscreen, type Program } from './gl';
import { LENS_LUT_FS } from '../shaders/lensLut.frag';

const TARGETS = 4;

/**
 * Precomputed lensing geometry for one disk tilt, stored in 4 RGBA16F textures.
 * Camera mode samples it instead of ray tracing every pixel every frame.
 */
export class LensLut {
  private textures: WebGLTexture[] = [];
  private fbo: WebGLFramebuffer;
  private program: Program;
  private tiltDeg = NaN;

  /** Rendering to half-float textures needs EXT_color_buffer_float in WebGL2. */
  static isSupported(gl: WebGL2RenderingContext): boolean {
    return gl.getExtension('EXT_color_buffer_float') !== null;
  }

  constructor(private gl: WebGL2RenderingContext, readonly size = 768) {
    this.program = createProgram(gl, LENS_LUT_FS);
    this.fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    for (let i = 0; i < TARGETS; i++) {
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, size, size);
      // Half-float textures are filterable in core WebGL2: free bilinear smoothing.
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, tex, 0);
      this.textures.push(tex);
    }
    gl.drawBuffers(this.textures.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error(`Lens LUT framebuffer incomplete (0x${status.toString(16)})`);
    }
  }

  /** Recomputes the table if the tilt changed. Returns true if it re-rendered. */
  update(tiltDeg: number): boolean {
    if (tiltDeg === this.tiltDeg) return false;
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.viewport(0, 0, this.size, this.size);
    gl.useProgram(this.program.program);
    gl.uniform1f(this.program.uniform('u_lutSize'), this.size);
    gl.uniform1f(this.program.uniform('u_tilt'), (tiltDeg * Math.PI) / 180);
    drawFullscreen(gl);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.tiltDeg = tiltDeg;
    return true;
  }

  /** Binds the 4 tables to consecutive texture units and points the samplers at them. */
  bind(program: Program, firstUnit: number): void {
    const gl = this.gl;
    for (let i = 0; i < TARGETS; i++) {
      gl.activeTexture(gl.TEXTURE0 + firstUnit + i);
      gl.bindTexture(gl.TEXTURE_2D, this.textures[i]);
      gl.uniform1i(program.uniform(`u_lut${i}`), firstUnit + i);
    }
  }
}
