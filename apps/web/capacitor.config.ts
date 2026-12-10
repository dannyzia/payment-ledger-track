import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.cosmo.ledgertrack',
  // The launcher label only: phones truncate long labels. The in-app name is the
  // full "dp Ledger Track" in the i18n catalog.
  appName: 'dp Ledger',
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
