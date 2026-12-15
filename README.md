# Black Halo

Turns light sources in photos (and soon, the live camera) into Interstellar-style black holes.
Everything runs on the device: no server, no ML model.

## Run

```bash
npm install
npm run dev
```

Open the printed URL, then choose a photo or click **Try demo scene**.

## How it works

1. **Luminance pass** (`src/shaders/luminance.frag.ts`): the GPU shrinks the photo to a grid about 320 cells wide,
   keeping the brightest sample in each cell (max-pooling) so small, intense lights survive.
2. **Detection** (`src/detect.ts`): connected components with hysteresis thresholding on that grid,
   then sizing (the shadow of 2.6 Rs covers the light) and non-maximum suppression (max 8 holes).
3. **Black hole shader** (`src/shaders/blackhole.frag.ts`): per-pixel ray tracing of light paths around a
   non-spinning (Schwarzschild) black hole: shadow, gravitational lensing of the photo, and a thin accretion
   disk with a blackbody temperature profile, Doppler beaming and gravitational redshift.

The luminosity slider only re-runs steps 2–3; step 1 runs once per image.

## Roadmap

- [x] Phase 1: web photo mode
- [ ] Camera mode: `getUserMedia`, async readback, blob tracking + smoothing, precomputed lensing lookup tables for mobile
- [ ] Bloom and glow polish, high-quality export at full resolution
- [ ] Capacitor shells for iOS and Android (exposure lock, save to gallery, share)
- [ ] PWA (offline, installable)
