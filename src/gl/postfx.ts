import { createProgram, drawFullscreen, type Program } from './gl';
import { BLOOM_DOWN_FS, BLOOM_UP_FS, FINAL_FS } from '../shaders/post.frag';

interface Target {
  fbo: WebGLFramebuffer;
  tex: WebGLTexture;
  w: number;
  h: number;
}

/** Where the composite shader renders: the picture (RGBA8) + HDR glow (RGBA16F) in one pass. */
export interface SceneTarget {
  fbo: WebGLFramebuffer;
  color: WebGLTexture;
  glow: WebGLTexture;
  w: number;
  h: number;
}

const MAX_LEVELS = 6;

/**
 * Bloom post-processing. The scene is rendered offscreen, its glow buffer is
 * blurred through a mip pyramid (dual Kawase), and the final pass adds it back.
 */
export class PostFX {
  private scene: SceneTarget | null = null;
  private tile: SceneTarget | null = null;
  private down: Target[] = [];
  private up: Target[] = [];
  private downProgram: Program;
  private upProgram: Program;
  private finalProgram: Program;

  static isSupported(gl: WebGL2RenderingContext): boolean {
    return gl.getExtension('EXT_color_buffer_float') !== null;
  }

  constructor(private gl: WebGL2RenderingContext) {
    this.downProgram = createProgram(gl, BLOOM_DOWN_FS);
    this.upProgram = createProgram(gl, BLOOM_UP_FS);
    this.finalProgram = createProgram(gl, FINAL_FS);
  }

  /** Number of bloom levels currently in use (the final pass normalizes by it). */
  get levels(): number {
    return this.down.length;
  }

  /** Binds the full-frame scene target, (re)creating it and the bloom chain at w x h. */
  bindScene(w: number, h: number): SceneTarget {
    if (!this.scene || this.scene.w !== w || this.scene.h !== h) {
      if (this.scene) this.deleteScene(this.scene);
      this.scene = this.createScene(w, h);
      this.buildChain(w, h);
    }
    this.bind(this.scene);
    return this.scene;
  }

  /** Binds a reusable tile-sized scene target (for tiled full-resolution export). */
  bindTile(size: number): SceneTarget {
    if (!this.tile || this.tile.w !== size) {
      if (this.tile) this.deleteScene(this.tile);
      this.tile = this.createScene(size, size);
    }
    this.bind(this.tile);
    return this.tile;
  }

  /** Blurs the full-frame scene's glow buffer into the bloom pyramid. */
  bloom(): void {
    const gl = this.gl;
    if (!this.scene || this.down.length === 0) return;

    let src: WebGLTexture = this.scene.glow;
    let srcW = this.scene.w;
    let srcH = this.scene.h;
    gl.useProgram(this.downProgram.program);
    for (const level of this.down) {
      this.pass(level, this.downProgram, src, srcW, srcH);
      src = level.tex;
      srcW = level.w;
      srcH = level.h;
    }

    gl.useProgram(this.upProgram.program);
    for (let i = this.down.length - 2; i >= 0; i--) {
      const smaller = i === this.down.length - 2 ? this.down[i + 1] : this.up[i + 1];
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.down[i].tex);
      gl.uniform1i(this.upProgram.uniform('u_base'), 1);
      this.pass(this.up[i], this.upProgram, smaller.tex, smaller.w, smaller.h);
    }
  }

  /**
   * Draws scene + bloom into `out` (null = the canvas). For export tiles, pass the
   * tile's scene target, the tile origin and the full image size.
   */
  present(
    out: { fbo: WebGLFramebuffer | null; w: number; h: number },
    glow: number,
    source: SceneTarget | null = this.scene,
    offset: [number, number] = [0, 0],
    fullSize?: [number, number],
  ): void {
    const gl = this.gl;
    if (!source || !this.scene) return;
    const p = this.finalProgram;
    const bloomTex = this.down.length > 1 ? this.up[0].tex : this.down[0]?.tex ?? this.scene.glow;
    const full = fullSize ?? [this.scene.w, this.scene.h];

    gl.bindFramebuffer(gl.FRAMEBUFFER, out.fbo);
    gl.viewport(0, 0, out.w, out.h);
    gl.useProgram(p.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, source.color);
    gl.uniform1i(p.uniform('u_scene'), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, bloomTex);
    gl.uniform1i(p.uniform('u_bloom'), 1);
    gl.uniform2f(p.uniform('u_sceneTexSize'), source.w, source.h);
    gl.uniform2f(p.uniform('u_offset'), offset[0], offset[1]);
    gl.uniform2f(p.uniform('u_fullSize'), full[0], full[1]);
    gl.uniform1f(p.uniform('u_glow'), glow / Math.max(1, this.levels));
    drawFullscreen(gl);
  }

  private pass(dst: Target, p: Program, src: WebGLTexture, srcW: number, srcH: number): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
    gl.viewport(0, 0, dst.w, dst.h);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, src);
    gl.uniform1i(p.uniform('u_src'), 0);
    gl.uniform2f(p.uniform('u_srcTexel'), 1 / srcW, 1 / srcH);
    gl.uniform2f(p.uniform('u_dstSize'), dst.w, dst.h);
    drawFullscreen(gl);
  }

  private bind(target: SceneTarget): void {
    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, target.fbo);
    this.gl.viewport(0, 0, target.w, target.h);
  }

  private buildChain(w: number, h: number): void {
    const gl = this.gl;
    for (const t of [...this.down, ...this.up]) {
      gl.deleteFramebuffer(t.fbo);
      gl.deleteTexture(t.tex);
    }
    this.down = [];
    this.up = [];
    let lw = w;
    let lh = h;
    for (let i = 0; i < MAX_LEVELS; i++) {
      lw = Math.max(1, Math.ceil(lw / 2));
      lh = Math.max(1, Math.ceil(lh / 2));
      if (Math.min(lw, lh) < 4) break;
      this.down.push(this.createTarget(lw, lh, gl.RGBA16F));
      this.up.push(this.createTarget(lw, lh, gl.RGBA16F));
    }
  }

  private createScene(w: number, h: number): SceneTarget {
    const gl = this.gl;
    const color = this.createTexture(w, h, gl.RGBA8);
    const glow = this.createTexture(w, h, gl.RGBA16F);
    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, color, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, glow, 0);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error(`Scene framebuffer incomplete (0x${status.toString(16)})`);
    }
    return { fbo, color, glow, w, h };
  }

  private deleteScene(s: SceneTarget): void {
    this.gl.deleteFramebuffer(s.fbo);
    this.gl.deleteTexture(s.color);
    this.gl.deleteTexture(s.glow);
  }

  private createTarget(w: number, h: number, format: number): Target {
    const gl = this.gl;
    const tex = this.createTexture(w, h, format);
    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { fbo, tex, w, h };
  }

  private createTexture(w: number, h: number, format: number): WebGLTexture {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, format, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }
}
