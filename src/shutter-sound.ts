/**
 * The shutter sound, synthesized with Web Audio: no sound file to download or
 * cache. A camera shutter is two quick clicks (the curtain opens, then closes),
 * each a burst of noise shaped by a band-pass filter, with a short low thump
 * under the first one for body. About 0.15 s in all.
 *
 * Browsers start audio only after a tap, so the first call must come from the
 * shutter button's click handler. On iPhone, the ring/silent switch mutes it.
 */
let ctx: AudioContext | null = null;

export function playShutter(): void {
  try {
    ctx ??= new AudioContext();
    if (ctx.state === 'suspended') void ctx.resume();
    shutterSound(ctx, ctx.currentTime + 0.01);
  } catch {
    // No audio on this device: the shot is still taken, just silently.
  }
}

/** Schedules the sound on any audio context (also used to render it offline in tests). */
export function shutterSound(audio: BaseAudioContext, at: number): void {
  thump(audio, at, 0.35);
  click(audio, at, 0.9, 3200);
  click(audio, at + 0.075, 0.55, 2400);
}

/** A short burst of filtered noise that dies away fast. */
function click(audio: BaseAudioContext, at: number, level: number, pitch: number): void {
  const length = Math.floor(audio.sampleRate * 0.045);
  const buffer = audio.createBuffer(1, length, audio.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / length) ** 5;

  const source = audio.createBufferSource();
  source.buffer = buffer;
  const band = audio.createBiquadFilter();
  band.type = 'bandpass';
  band.frequency.value = pitch;
  band.Q.value = 0.9;
  const gain = audio.createGain();
  gain.gain.value = level;
  source.connect(band).connect(gain).connect(audio.destination);
  source.start(at);
}

/** A low, quickly fading tone: the mechanism's weight. */
function thump(audio: BaseAudioContext, at: number, level: number): void {
  const osc = audio.createOscillator();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(180, at);
  osc.frequency.exponentialRampToValueAtTime(70, at + 0.05);
  const gain = audio.createGain();
  gain.gain.setValueAtTime(level, at);
  gain.gain.exponentialRampToValueAtTime(0.001, at + 0.06);
  osc.connect(gain).connect(audio.destination);
  osc.start(at);
  osc.stop(at + 0.07);
}
