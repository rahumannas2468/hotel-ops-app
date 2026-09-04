import type { CapacitorConfig } from '@capacitor/cli';

// NAS Hotel Ops — native wrapper configuration.
//
// IMPORTANT DESIGN DECISION: `server.url` points at the LIVE production
// web app (not bundled/offline HTML). This means every operational
// config change (floors, rooms, departments, task types — all driven by
// shared-data.js via GET /api/constants) and every server.js/public/*
// change ships to installed apps the instant it's deployed to Railway —
// with zero app-store review, zero rebuild, zero version bump.
//
// Only changes under this mobile/ directory itself (native shell code,
// icons, splash screen, push-notification native config, permissions,
// minimum OS version) require a new native build and a new store
// submission. See /root/.claude/plans/snappy-painting-fern.md for the
// full architecture rationale.
//
// `appId` below is a placeholder bundle ID / package name
// (com.nashotelops.app). It must be reserved by the user in both
// Google Play Console and Apple App Store Connect during the Phase 0
// manual setup — it cannot be changed after the app is first published
// to either store, so confirm it before the first real release build.
const config: CapacitorConfig = {
  appId: 'com.nashotelops.app',
  appName: 'NAS Hotel Ops',
  webDir: 'www',
  server: {
    // Production Railway URL — kept in sync with the live deployment.
    // If the Railway domain ever changes, update this one line and cut
    // a new native release (this is a native-config change, so it does
    // require a store update, unlike ordinary content/business changes).
    url: 'https://hotel-ops-app-production.up.railway.app',
    cleartext: false,
    allowNavigation: ['hotel-ops-app-production.up.railway.app']
  },
  android: {
    allowMixedContent: false
  },
  ios: {
    contentInset: 'automatic'
  },
  plugins: {
    SplashScreen: {
      launchShowDuration: 800,
      backgroundColor: '#0f1420',
      androidScaleType: 'CENTER_CROP',
      showSpinner: false
    },
    StatusBar: {
      style: 'DARK',
      backgroundColor: '#0f1420'
    }
  }
};

export default config;
