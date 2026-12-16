// Renders the source images for app icons and splash screens into assets/,
// using tools/brand.html (the real shader) in headless Chrome, and the web
// app's icons into public/icons/. `npm run brand` then runs
// `capacitor-assets generate`, which cuts every iOS and Android size from assets/.
//
//   npm run brand            # needs Google Chrome installed
//   CHROME=/path/to/chrome npm run brand
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import { createServer } from 'vite';

const CHROME =
  process.env.CHROME ??
  ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium']
    .find(existsSync);
if (!CHROME) throw new Error('Google Chrome not found: set CHROME=/path/to/chrome');

// File names are the ones @capacitor/assets looks for.
const JOBS = [
  { file: 'icon-only.png', kind: 'icon', size: 1024 },       // iOS icon, PWA icons, legacy Android icon
  // Android adaptive icon: the tool insets it into the launcher's safe zone itself.
  { file: 'icon-foreground.png', kind: 'icon', size: 1024 },
  { file: 'splash.png', kind: 'splash', size: 2732 },         // no splash-dark: the app is always dark
  { file: 'icon-maskable.png', kind: 'maskable', size: 1024 }, // web only, see PWA_ICONS
];

// The web app's icons (public/ is copied into the build as is).
const PWA_ICONS = [
  { from: 'icon-only.png', file: 'icon-192.png', size: 192 },     // manifest: Android home screen
  { from: 'icon-only.png', file: 'icon-512.png', size: 512 },     // manifest: install dialog, splash
  { from: 'icon-maskable.png', file: 'maskable-512.png', size: 512 }, // manifest: cropped to a circle
  { from: 'icon-only.png', file: 'apple-touch-icon.png', size: 180 }, // iOS "Add to Home Screen"
  { from: 'icon-only.png', file: 'favicon-64.png', size: 64 },    // browser tab
];

const out = resolve('assets');
mkdirSync(out, { recursive: true });

const server = await createServer({ logLevel: 'warn', server: { port: 5199, strictPort: true, host: '127.0.0.1' } });
await server.listen();
// A throwaway profile: with the default one, headless Chrome hands the job to
// an already-running Chrome and waits forever.
const profile = mkdtempSync(join(tmpdir(), 'black-halo-chrome-'));

try {
  for (const { file, kind, size } of JOBS) {
    // Async on purpose: a sync spawn would freeze this process, and with it the
    // Vite server that Chrome is waiting on.
    await promisify(execFile)(CHROME, [
      '--headless',
      '--hide-scrollbars',
      `--user-data-dir=${profile}`,
      '--force-device-scale-factor=1', // 1 CSS px = 1 image px, whatever the screen
      // Real GPU on purpose: SwiftShader's WebGL2 lacks float render targets (bloom).
      `--window-size=${size},${size}`,
      `--screenshot=${resolve(out, file)}`,
      `http://127.0.0.1:5199/tools/brand.html?kind=${kind}&size=${size}`,
    ], { timeout: 120_000 });
    console.log(`assets/${file}  ${size}x${size}`);
  }
  // Android draws the adaptive foreground over this layer; ours is opaque, so a flat color is enough.
  writeFileSync(resolve(out, 'icon-background.png'), solidPng(1024, [5, 6, 10]));
  console.log('assets/icon-background.png  1024x1024');

  const web = resolve('public/icons');
  mkdirSync(web, { recursive: true });
  for (const { from, file, size } of PWA_ICONS) {
    // Lanczos keeps the thin photon ring crisp; a dithered palette PNG is ~5x smaller.
    await sharp(resolve(out, from)).resize(size, size, { kernel: 'lanczos3' })
      .png({ palette: true, compressionLevel: 9 })
      .toFile(resolve(web, file));
    console.log(`public/icons/${file}  ${size}x${size}`);
  }
} finally {
  await server.close();
  rmSync(profile, { recursive: true, force: true });
}

/** A one-color RGB PNG, written by hand so the script needs no image library. */
function solidPng(n, [r, g, b]) {
  const { deflateSync, crc32 } = zlibHelpers();
  const row = Buffer.alloc(1 + n * 3);
  for (let x = 0; x < n; x++) row.set([r, g, b], 1 + x * 3);
  const raw = Buffer.concat(Array.from({ length: n }, () => row));
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(n, 0); ihdr.writeUInt32BE(n, 4);
  ihdr.set([8, 2, 0, 0, 0], 8); // 8-bit, RGB, deflate, no filter, no interlace
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

function zlibHelpers() {
  // node:zlib has crc32 since Node 22.2.
  return process.getBuiltinModule('node:zlib');
}
