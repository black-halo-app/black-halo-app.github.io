import { createDemoFeedCanvas } from './demo';
import { nativeExposureRange, setNativeExposure } from './exposure-ios';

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
  /** More than one camera to switch between. */
  canSwitch = false;
  /** iPhone app only, experimental: exposure through the native plugin (exposure-ios.ts). */
  private nativeRange: ExposureRange | null = null;
  private nativeChanged = false;

  private constructor(public facing: Facing) {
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
    src.stream = await openStream(facing);
    // Trust the camera we got over the one we asked for: mirroring and the next
    // switch go by it. Laptop webcams often don't say which way they face.
    const actual = src.videoTrack?.getSettings().facingMode;
    if (actual === 'user' || actual === 'environment') src.facing = actual;
    // Device list is complete only after permission, i.e. now.
    const devices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
    src.canSwitch = devices.filter((d) => d.kind === 'videoinput').length > 1;
    if (!src.webExposure) src.nativeRange = await nativeExposureRange(src.facing);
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
    return this.webExposure ?? this.nativeRange;
  }

  private get webExposure(): ExposureRange | null {
    const track = this.videoTrack;
    if (!track?.getCapabilities) return null;
    const range = (track.getCapabilities() as ImageCaptureCapabilities).exposureCompensation;
    if (!range || range.max <= range.min) return null;
    const value = (track.getSettings() as ImageCaptureSettings).exposureCompensation ?? 0;
    return { min: range.min, max: range.max, step: range.step || 0.1, value };
  }

  /** Sets exposure compensation in EV. Negative values keep lights from clipping the frame. */
  async setExposure(ev: number): Promise<void> {
    if (this.nativeRange) {
      this.nativeChanged = true;
      return setNativeExposure(this.facing, ev);
    }
    const constraints: ImageCaptureConstraints = { advanced: [{ exposureCompensation: ev }] };
    await this.videoTrack?.applyConstraints(constraints);
  }

  private get videoTrack(): MediaStreamTrack | undefined {
    return this.stream?.getVideoTracks()[0];
  }

  stop(): void {
    // The native setting outlives the web view's camera: put it back.
    if (this.nativeChanged) void setNativeExposure(this.facing, 0).catch(() => {});
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.element.srcObject = null;
  }
}

/**
 * Asks for the camera facing the given way. "exact" first: iOS Safari treats
 * an "ideal" facing as a hint and can hand back the camera already in use, so
 * switching would only mirror the picture. Where no camera faces that way
 * (most laptops have one), takes whichever camera there is.
 */
async function openStream(facing: Facing): Promise<MediaStream> {
  const size = { width: { ideal: 1280 }, height: { ideal: 720 } };
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { exact: facing }, ...size } });
  } catch (err) {
    const name = (err as { name?: string } | null)?.name;
    if (name !== 'OverconstrainedError' && name !== 'NotFoundError') throw err;
    return navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: facing }, ...size } });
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
