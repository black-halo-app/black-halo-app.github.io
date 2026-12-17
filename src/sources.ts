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

  /**
   * Opens the camera facing that way. `quick`: one direct request only, no
   * fallbacks, throwing if it doesn't give exactly that camera (used to try a
   * switch while the current camera still runs).
   */
  static async open(facing: Facing, quick = false): Promise<CameraSource> {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error(
        window.isSecureContext
          ? 'This browser does not support camera access.'
          : 'Camera needs HTTPS. Open the app over https:// (see README: npm run dev:https).',
      );
    }
    const src = new CameraSource(facing);
    src.stream = quick ? await openExact(facing) : await openStream(facing);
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

type Video = MediaTrackConstraints;
const SIZE: Video = { width: { ideal: 1280 }, height: { ideal: 720 } };
const getVideo = (video: Video) => navigator.mediaDevices.getUserMedia({ audio: false, video: { ...video, ...SIZE } });
const stopStream = (s: MediaStream) => s.getTracks().forEach((t) => t.stop());

/** Which way a stream's camera faces, if the browser says. */
function streamFacing(s: MediaStream): Facing | undefined {
  const f = s.getVideoTracks()[0]?.getSettings().facingMode;
  return f === 'user' || f === 'environment' ? f : undefined;
}

/** Which way a listed camera faces, from its capabilities or its name, if either tells. */
function deviceFacing(d: MediaDeviceInfo): Facing | undefined {
  const caps = (d as InputDeviceInfo).getCapabilities?.().facingMode;
  if (caps?.includes('user')) return 'user';
  if (caps?.includes('environment')) return 'environment';
  if (/front|user|facetime|selfie/i.test(d.label)) return 'user';
  if (/back|rear|environment/i.test(d.label)) return 'environment';
  return undefined;
}

/** Errors that mean "not this camera" rather than "no camera at all" (permission, no support). */
function recoverable(err: unknown): boolean {
  const name = (err as { name?: string } | null)?.name ?? '';
  return ['OverconstrainedError', 'NotFoundError', 'NotReadableError', 'AbortError'].includes(name);
}

/** The camera facing that way, directly, or an error: no fallbacks. */
async function openExact(facing: Facing): Promise<MediaStream> {
  const s = await getVideo({ facingMode: { exact: facing } });
  if (streamFacing(s) === (facing === 'user' ? 'environment' : 'user')) {
    stopStream(s);
    throw Object.assign(new Error('Got the other camera'), { name: 'OverconstrainedError' });
  }
  return s;
}

/**
 * Opens the camera facing the given way, trying in turn:
 * 1. by direction, "exact" (an "ideal" direction is only a hint to iOS Safari,
 *    which can hand back the camera already in use);
 * 2. camera by camera from the device list, skipping ones known to face the
 *    other way, until one says it faces the right way;
 * 3. whichever camera there is (most laptops have one webcam).
 */
async function openStream(facing: Facing): Promise<MediaStream> {
  try {
    const s = await getVideo({ facingMode: { exact: facing } });
    if (streamFacing(s) !== (facing === 'user' ? 'environment' : 'user')) return s;
    stopStream(s);
  } catch (err) {
    if (!recoverable(err)) throw err;
  }

  const cameras = (await navigator.mediaDevices.enumerateDevices().catch(() => [])).filter((d) => d.kind === 'videoinput');
  for (const camera of cameras) {
    const hint = deviceFacing(camera);
    if (hint && hint !== facing) continue;
    try {
      const s = await getVideo({ deviceId: { exact: camera.deviceId } });
      if (streamFacing(s) === facing || (!streamFacing(s) && hint === facing)) return s;
      stopStream(s);
    } catch (err) {
      if (!recoverable(err)) throw err;
    }
  }
  return getVideo({ facingMode: { ideal: facing } });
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
