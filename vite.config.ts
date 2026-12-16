import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import basicSsl from '@vitejs/plugin-basic-ssl';

// `npm run dev:https` serves over HTTPS with a self-signed certificate, so phones
// on the same Wi-Fi can open the app and use the camera (getUserMedia needs HTTPS).
const https = process.env.HTTPS === '1';

/**
 * After a build, writes dist/sw.js from src/pwa/sw.template.js with the list of
 * every built file and a version hashed from their contents, so each deploy
 * that changes anything gets a new cache, and unchanged deploys keep theirs.
 */
function swPrecache(): Plugin {
  let outDir = 'dist';
  return {
    name: 'black-halo-sw-precache',
    apply: 'build',
    configResolved(config) {
      outDir = config.build.outDir;
    },
    closeBundle() {
      const files = walk(outDir)
        .map((file) => relative(outDir, file).split(sep).join('/'))
        .filter((file) => file !== 'sw.js' && !file.startsWith('.'))
        .sort();
      // The worker's own code counts too: a fix there alone must also start a fresh cache.
      const template = readFileSync('src/pwa/sw.template.js', 'utf8');
      const hash = createHash('sha256').update(template);
      for (const file of files) hash.update(file).update(readFileSync(join(outDir, file)));
      // './' first: the page itself, which the worker serves for offline navigations.
      const precache = ['./', ...files.filter((f) => f !== 'index.html')];
      // Match the code forms, not the bare names, so the template's comments stay as they are.
      const sw = template
        .replace("'__VERSION__'", JSON.stringify(hash.digest('hex').slice(0, 12)))
        .replace('= __PRECACHE__;', `= ${JSON.stringify(precache, null, 2)};`);
      if (sw.includes("'__VERSION__'") || sw.includes('= __PRECACHE__;') || sw === template) {
        throw new Error('sw.template.js placeholders not found');
      }
      writeFileSync(join(outDir, 'sw.js'), sw);
    },
  };
}

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) => (entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]));
}

export default defineConfig({
  // Relative base so the build also works inside Capacitor's native shells
  // and at any GitHub Pages path.
  base: './',
  plugins: [swPrecache(), ...(https ? [basicSsl()] : [])],
  server: { host: true },
});
