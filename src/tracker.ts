import { SHADOW_RADIUS, type BlackHole } from './detect';

interface Track {
  x: number;
  y: number;
  rs: number;
  tint: [number, number, number];
  peak: number;
  /** 0..1, eased toward `target` over time; drives grow-in / shrink-out. */
  fade: number;
  target: number;
  /** Detection rounds in a row this track went unmatched. */
  missed: number;
}

const POS_SMOOTHING = 0.45;   // EMA weight of a new detection for position
const SIZE_SMOOTHING = 0.2;   // ...and for size (slower: avoids "breathing")
const GRACE_ROUNDS = 4;       // unmatched rounds before a hole starts fading out
const FADE_IN_RATE = 5;       // 1/s
const FADE_OUT_RATE = 7;      // 1/s

/** Keeps black holes stable across video frames. */
export class HoleTracker {
  private tracks: Track[] = [];

  reset(): void {
    this.tracks = [];
  }

  /** Feed a fresh set of detections (called whenever async detection completes). */
  update(detections: BlackHole[]): void {
    // All candidate pairs within reach, closest first (greedy matching).
    const pairs: { t: number; d: number; dist: number }[] = [];
    this.tracks.forEach((tr, t) => {
      detections.forEach((det, d) => {
        const dist = Math.hypot(tr.x - det.x, tr.y - det.y);
        const reach = SHADOW_RADIUS * Math.max(tr.rs, det.rs) * 1.5;
        if (dist < reach) pairs.push({ t, d, dist });
      });
    });
    pairs.sort((a, b) => a.dist - b.dist);

    const usedT = new Set<number>();
    const usedD = new Set<number>();
    for (const { t, d } of pairs) {
      if (usedT.has(t) || usedD.has(d)) continue;
      usedT.add(t);
      usedD.add(d);
      const tr = this.tracks[t];
      const det = detections[d];
      tr.x += (det.x - tr.x) * POS_SMOOTHING;
      tr.y += (det.y - tr.y) * POS_SMOOTHING;
      tr.rs += (det.rs - tr.rs) * SIZE_SMOOTHING;
      for (let c = 0; c < 3; c++) tr.tint[c] += (det.tint[c] - tr.tint[c]) * SIZE_SMOOTHING;
      tr.peak = det.peak;
      tr.missed = 0;
      tr.target = 1;
    }

    this.tracks.forEach((tr, t) => {
      if (usedT.has(t)) return;
      if (++tr.missed > GRACE_ROUNDS) tr.target = 0;
    });

    detections.forEach((det, d) => {
      if (usedD.has(d)) return;
      this.tracks.push({ ...det, tint: [...det.tint], fade: 0, target: 1, missed: 0 });
    });
  }

  /** Advance fades by dt seconds and return the holes to draw this frame. */
  step(dt: number, maxHoles: number): BlackHole[] {
    for (const tr of this.tracks) {
      const rate = tr.target > tr.fade ? FADE_IN_RATE : FADE_OUT_RATE;
      tr.fade += (tr.target - tr.fade) * (1 - Math.exp(-dt * rate));
    }
    // Drop holes that have fully faded out.
    this.tracks = this.tracks.filter((tr) => tr.target > 0 || tr.fade > 0.01);

    return this.tracks
      .filter((tr) => tr.fade > 0.01)
      .sort((a, b) => b.rs * b.fade - a.rs * a.fade)
      .slice(0, maxHoles)
      .map((tr) => ({
        x: tr.x,
        y: tr.y,
        // Ease the size so holes "open" and "close" rather than pop.
        rs: tr.rs * smoothstep(tr.fade),
        tint: tr.tint,
        peak: tr.peak,
      }));
  }
}

function smoothstep(t: number): number {
  return t * t * (3 - 2 * t);
}
