import { createDemoFeedCanvas } from './demo';

/** Anything the live loop can upload as a texture each frame. */
export interface FrameSource {
  readonly element: TexImageSource;
  readonly width: number;
  readonly height: number;
  /** True once frames are available. */
  readonly ready: boolean;
  /** Front cameras are displayed mirrored, like a selfie preview. */
  readonly mirrored: boolean;
  /** Called once per frame before upload (used by the demo feed to draw itself). */
  tick?(timeMs: number): void;
  stop(): void;
}

export type Facing = 'environment' | 'user';

export class CameraSource implements FrameSource {
  readonly element: HTMLVideoElement;
  private stream: MediaStream | null = null;

  private constructor(readonly facing: Facing) {
    const video = document.createElement('video');
    // Required for inline playback on iOS Safari.
    video.playsInline = true;
    video.muted = true;
    video.autoplay = true;
    this.element = video;
  }

  static async open(facing: Facing): Promise<CameraSource> {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error(
        window.isSecureContext
          ? 'This browser does not support camera access.'
          : 'Camera needs HTTPS. Open the app over https:// (see README: npm run dev:https).',
      );
    }
    const src = new CameraSource(facing);
    src.stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: { ideal: facing },
        width: { ideal: 1280 },
        height: { ideal: 720 },
      },
    });
    src.element.srcObject = src.stream;
    await src.element.play();
    return src;
  }

  get width(): number {
    return this.element.videoWidth;
  }
  get height(): number {
    return this.element.videoHeight;
  }
  get ready(): boolean {
    return this.element.readyState >= 2 && this.width > 0;
  }
  get mirrored(): boolean {
    return this.facing === 'user';
  }

  stop(): void {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.element.srcObject = null;
  }
}

/** Animated procedural scene for trying camera mode without a camera. */
export class DemoFeed implements FrameSource {
  readonly mirrored = false;
  readonly ready = true;
  private draw: (timeMs: number) => void;
  readonly element: HTMLCanvasElement;

  constructor() {
    const { canvas, draw } = createDemoFeedCanvas(1280, 720);
    this.element = canvas;
    this.draw = draw;
  }

  get width(): number {
    return this.element.width;
  }
  get height(): number {
    return this.element.height;
  }

  tick(timeMs: number): void {
    this.draw(timeMs);
  }

  stop(): void {}
}
