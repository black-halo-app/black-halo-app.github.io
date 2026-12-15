import { defineConfig } from 'vite';

// Relative base so the build also works inside Capacitor's native shells.
export default defineConfig({
  base: './',
  server: { host: true },
});
