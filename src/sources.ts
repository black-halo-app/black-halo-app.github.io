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
  /** More than one camera to switch between. */
  canSwitch = false;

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
    const knowsFacing = actual === 'user' || actual === 'environment';
    if (knowsFacing) src.facing = actual;
    // Switching makes sense with two or more cameras. The device list can't be
    // relied on alone: iPhone Safari may list just the camera in use. A camera
    // that says which way it faces is a phone's or tablet's, and those have a
    // front and a back one; laptop webcams don't say.
    const devices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
    src.canSwitch = knowsFacing || devices.filter((d) => d.kind === 'videoinput').length > 1;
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

  private get videoTrack(): MediaStreamTrack | undefined {
    return this.stream?.getVideoTracks()[0];
  }

  stop(): void {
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
