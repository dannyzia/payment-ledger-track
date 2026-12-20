import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.cosmo.ledgertrack',
  // The launcher label, read by scripts/prepare-android.mjs into strings.xml so
  // AndroidManifest's @string/app_name stays the single source (CLT-T-170).
  appName: 'dp Ledger Track',
  webDir: 'build',
  server: {
    androidScheme: 'https',
    cleartext: false,
  },
  plugins: {
    Haptics: {},
    Preferences: {},
    LocalNotifications: {
      smallIcon: 'ic_launcher',
      iconColor: '#2B4C7E',
    },
  },
};

export default config;
