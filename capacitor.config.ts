/**
 * Capacitor Android packaging configuration for Stories of Empires on TSBE.
 * Consumed by `run-build.ts` for signed Android APK & Play Store AAB builds.
 */
export interface TsbeCapacitorConfig {
  appId: string;
  appName: string;
  webDir: string;
  android: {
    allowMixedContent: boolean;
    buildOptions: {
      keystorePathEnv: string;
      keystoreAliasEnv: string;
      signingType: 'apksigner';
    };
  };
  server: {
    androidScheme: 'https';
  };
}

const config: TsbeCapacitorConfig = {
  appId: 'com.empireledger.game',
  appName: 'Stories of Empires',
  webDir: 'dist',
  android: {
    allowMixedContent: false,
    buildOptions: {
      keystorePathEnv: 'TSBE_KEYSTORE_PATH',
      keystoreAliasEnv: 'TSBE_KEYSTORE_ALIAS',
      signingType: 'apksigner',
    },
  },
  server: {
    androidScheme: 'https',
  },
};

export default config;
