// Loaded before App and the Supabase singleton. This variant must be an
// embedded Android bundle. No development launcher, environment fallback or OTA.
const { Platform } = require('react-native');
const policy = require('./policy.cjs');
if (Platform.OS !== 'android' || typeof __DEV__ !== 'boolean' || __DEV__) {
  throw Error('Use the isolated, embedded, test-only Android application.');
}
policy.settings(process.env.EXPO_PUBLIC_RF_LAB_URL, process.env.EXPO_PUBLIC_RF_LAB_KEY);
const guardedFetch = policy.transport(globalThis.fetch.bind(globalThis));
globalThis.fetch = guardedFetch;
module.exports = guardedFetch;
