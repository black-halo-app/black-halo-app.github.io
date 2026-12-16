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

/** Exposure compensation range in EV, from the Image Capture spec (Android only today). */
export interface ExposureRange {
  min: number;
  max: number;
  step: number;
  value: number;
}

// Not in TypeScript's DOM lib yet: Image Capture extensions to MediaStreamTrack.
type ImageCaptureCapabilities = MediaTrackCapabilities & {
  exposureCompensation?: { min: number; max: number; step: number };
};
type ImageCaptureSettings = MediaTrackSettings & { exposureCompensation?: number };
type ImageCaptureConstraints = MediaTrackConstraints & {
  advanced?: (MediaTrackConstraintSet & { exposureCompensation?: number })[];
};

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

  /**
   * The camera's exposure compensation range, or null where the platform doesn't
   * expose it (iOS WebKit, most desktop webcams).
   */
  get exposure(): ExposureRange | null {
    const track = this.videoTrack;
    if (!track?.getCapabilities) return null;
    const range = (track.getCapabilities() as ImageCaptureCapabilities).exposureCompensation;
    if (!range || range.max <= range.min) return null;
    const value = (track.getSettings() as ImageCaptureSettings).exposureCompensation ?? 0;
    return { min: range.min, max: range.max, step: range.step || 0.1, value };
  }

  /** Sets exposure compensation in EV. Negative values keep lights from clipping the frame. */
  async setExposure(ev: number): Promise<void> {
    const constraints: ImageCaptureConstraints = { advanced: [{ exposureCompensation: ev }] };
    await this.videoTrack?.applyConstraints(constraints);
  }

  private get videoTrack(): MediaStreamTrack | undefined {
    return this.stream?.getVideoTracks()[0];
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

  /** Portrait on a phone held upright, like a real camera's frames. */
  constructor(portrait = false) {
    const { canvas, draw } = portrait ? createDemoFeedCanvas(720, 1280) : createDemoFeedCanvas(1280, 720);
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
