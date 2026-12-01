import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.bigdaddy.casino',
  appName: 'BigDaddy Casino',
  webDir: 'dist',
  android: {
    backgroundColor: '#050608',
  },
  server: {
    androidScheme: 'https',
  },
};

export default config;
