import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  // Placeholder: use a reverse domain you own (e.g. com.yourname.blackhalo) before
  // publishing. It must be unique in the App Store and Google Play.
  appId: 'app.blackhalo',
  appName: 'Black Halo',
  webDir: 'dist',
  // Matches the app's theme so there's no white flash while the web view loads.
  backgroundColor: '#05060a',
  ios: {
    contentInset: 'never',
  },
  plugins: {
    StatusBar: {
      style: 'DARK',
      backgroundColor: '#05060a',
      overlaysWebView: true,
    },
  },
};

export default config;
