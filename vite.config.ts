import { defineConfig } from 'vite';
import basicSsl from '@vitejs/plugin-basic-ssl';

// `npm run dev:https` serves over HTTPS with a self-signed certificate, so phones
// on the same Wi-Fi can open the app and use the camera (getUserMedia needs HTTPS).
const https = process.env.HTTPS === '1';

export default defineConfig({
  // Relative base so the build also works inside Capacitor's native shells.
  base: './',
  plugins: https ? [basicSsl()] : [],
  server: { host: true },
});
