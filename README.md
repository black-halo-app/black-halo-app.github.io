# Black Halo

Turns light sources in photos and the live camera into Interstellar-style black holes.
Everything runs on the device: no server, no ML model.

**Try it live: https://black-halo-app.github.io/** (camera mode works on phones too).
Every push to `main` redeploys it via GitHub Actions (`.github/workflows/deploy.yml`).
It's also a PWA: install it from the browser (Chrome: install icon in the address bar; iPhone:
Share → Add to Home Screen) and it works offline.

## Run

```bash
npm install
npm run dev
```

Open the printed URL. It works like a phone's camera app: **Turn on camera**, or **Try the demo** for an
animated night harbor without a camera. The buttons above the shutter (Threshold, Size, Tilt, Doppler, Color, Disk,
Glow, Exposure where supported, Detect) open one slider at a time.

To use a photo instead, tap the gallery button left of the shutter or drop an image on the page. In the photo view the shutter saves the image and holding the half-circle button at the top right
shows the original. The button right of the shutter switches cameras; in the photo view and the demo it becomes ×
(or Esc), one step back: photo → camera, demo → start screen.

### On a phone

Browsers only allow the camera over HTTPS (or on `localhost`). To test on a phone on the same Wi-Fi:

```bash
npm run dev:https
```

Open the `https://192.168.…` "Network" URL it prints on the phone and accept the self-signed certificate warning.

## Native apps (iOS and Android)

The `ios/` and `android/` folders are [Capacitor](https://capacitorjs.com) projects that wrap the same web app.

| | Needs |
|---|---|
| iOS | Xcode (from the Mac App Store). Uses Swift Package Manager, so no CocoaPods. A free Apple ID is enough to run on your own iPhone. If `xcodebuild` says the developer directory is the command line tools, run `sudo xcode-select -s /Applications/Xcode.app`. |
| Android | Android Studio (bundles the SDK and Java). |

```bash
npm run ios       # build the web app, sync it into ios/, open Xcode
npm run android   # same for Android Studio
```

Then press Run in Xcode / Android Studio. After changing web code, `npm run sync` copies it into both projects.

Native specifics:

- **Permissions:** camera (`NSCameraUsageDescription` / `CAMERA`) and, on iOS, adding to Photos
  (`NSPhotoLibraryAddUsageDescription`, needed by the share sheet's "Save Image").
- **Saving:** the app writes the JPEG to its cache and opens the system share sheet (`src/platform.ts`).
- **Exposure:** the slider appears only where the camera supports exposure compensation (Android).
  iOS WebKit doesn't expose camera exposure to web content, so on iPhone it needs a native camera plugin later.
- **App ID:** `app.blackhalo` in `capacitor.config.ts` is a placeholder; change it to a reverse domain you own
  before publishing.
- **Simulator:** the iOS Simulator has no camera; use **Try the demo** there, and a real iPhone for the camera.

## Icons and splash screens

The icon is a real render, not an illustration: `tools/brand.html` draws one black hole with the app's own
shader over a starfield, and

```bash
npm run brand    # needs Google Chrome
```

screenshots it in headless Chrome into `assets/` (1024 px icon, 2732 px splash), writes the web icons into
`public/icons/`, and runs `capacitor-assets generate` to cut every iOS and Android size. Tweak the look in
`tools/brand.ts` (`PARAMS`, `RS_FRACTION`), preview it at `/tools/brand.html?kind=icon` under `npm run dev`.

## PWA

- `public/manifest.webmanifest`: name, colors, icons (including a maskable one for Android's circle crop).
- `src/pwa/sw.template.js`: the service worker. After each build a small plugin in `vite.config.ts` writes
  `dist/sw.js` with the list of every built file and a version hashed from their contents, so the whole app is
  cached on the first visit and each deploy replaces the cache. The page is fetched network-first (new deploys
  show up when online), everything else cache-first (hashed file names never change content).
- The worker is registered only in production web builds (`src/main.ts`): not under `npm run dev`, and not in
  the native shells, which bundle the files anyway.
- `npm run build && npm run preview` serves the production build locally to test it; stop the server and
  reload, and the app still loads.

## How it works

1. **Luminance pass** (`src/shaders/luminance.frag.ts`): the GPU shrinks the frame to a small grid
   (320 cells wide for photos, 160 live), keeping the brightest sample in each cell (max-pooling) so small,
   intense lights survive.
2. **Detection** (`src/detect.ts`): connected components with hysteresis thresholding on that grid,
   sizing (the shadow of 2.6 Rs covers the light), non-maximum suppression (max 8 holes), and a tint taken
   from the light's colored glow (its core is usually clipped to white).
   Live, the grid is read back asynchronously (PBO + fence), one frame behind, so the GPU never stalls.
3. **Tracking** (`src/tracker.ts`, camera only): matches detections across frames, smooths position and size,
   and grows holes in and shrinks them out instead of popping.
4. **Black hole shader** (`src/shaders/`): ray tracing of light paths around a non-spinning (Schwarzschild)
   black hole: shadow, gravitational lensing of the image, and a thin accretion disk with a blackbody
   temperature profile, Doppler beaming and gravitational redshift.
   - Photo mode traces every pixel exactly.
   - Camera mode traces once into a lensing lookup table (4 half-float textures, rebuilt only when the
     tilt changes) and just reads it each frame, which is fast enough for phones.
5. **Bloom** (`src/gl/postfx.ts`, `src/shaders/post.frag.ts`): the composite shader also writes the disk's raw
   HDR light to a second render target; a dual-filter (Kawase) pyramid blurs it, and the final pass adds it
   back with a soft shoulder above white.
6. **Export**: photos are previewed at up to 2048 px and saved at full resolution (up to 16 MP / the GPU's
   texture limit) by re-rendering in 512 px tiles with exact ray tracing; bloom is reused from the preview.
   Camera captures re-render the current frame with exact ray tracing.

## Code map

| File | Role |
|---|---|
| `src/main.ts` | UI, photo flow, camera render loop |
| `src/renderer.ts` | WebGL context, frame upload, photo/live rendering |
| `src/detect.ts` | Luminance analyzer (sync + async), blob detection |
| `src/tracker.ts` | Hole tracking and smoothing |
| `src/sources.ts` | Camera (with exposure) and demo-feed frame sources |
| `src/demo.ts` | The night-harbor scene for the animated demo |
| `src/platform.ts` | Native vs web: share sheet, Web Share, download |
| `src/gl/lut.ts` | Lensing lookup table |
| `src/gl/postfx.ts` | Scene targets, bloom pyramid, final pass |
| `src/shaders/chunks.ts` | Shared GLSL: physics, disk shading, tone mapping |
| `src/shaders/composite.frag.ts` | Final shader, traced or LUT variant |
| `src/pwa/sw.template.js` | Service worker (offline cache) |
| `tools/brand.ts`, `scripts/brand.mjs` | Icon and splash rendering |

## Roadmap

- [x] Phase 1: web photo mode
- [x] Phase 2: camera mode (async detection, tracking, lensing lookup table)
- [x] Phase 3: bloom, full-resolution tiled export, high-quality camera capture
- [x] Phase 4: Capacitor shells for iOS and Android (permissions, native share/save, exposure on Android)
- [x] App icons and splash screens (rendered by the app's own shader)
- [x] PWA (offline, installable)
- [ ] Native camera plugin for iOS exposure control. Open question: iOS's web engine owns the camera feed in
  its own process, so native exposure settings likely won't reach it; needs testing on a real iPhone. If
  WebKit adds `exposureCompensation` to camera tracks, the existing slider appears on iOS without changes.
