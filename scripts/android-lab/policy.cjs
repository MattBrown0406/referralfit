'use strict';

// Shared by the isolated Expo config and the isolated JS runtime. Never import
// from the shipping app. This is one exact TLS loopback origin, no URL joining
// or normalization of operator input. No production credentials in this file.
const origin = 'https://127.0.0.1:54321';
const applicationId = 'invalid.referralfit.lab';
const scheme = 'rf-local-lab';

function settings(url, key) {
  if (url !== origin || typeof key !== 'string' ||
      !/^sb_publishable_[A-Za-z0-9_-]{24,100}$/.test(key) ||
      key.startsWith('sb_publishable_szOYQ5hb')) {
    throw Error('Android lab requires the exact isolated endpoint and a separate local publishable key.');
  }
  return Object.freeze({ url, key });
}

function checkEnvironment(env) {
  if (env.EXPO_NO_DOTENV !== '1' || env.EXPO_OFFLINE !== '1' || env.EXPO_NO_TELEMETRY !== '1' ||
      Object.keys(env).some(k => k.startsWith('EAS_') ||
        (k.startsWith('EXPO_PUBLIC_') && !['EXPO_PUBLIC_RF_LAB_URL','EXPO_PUBLIC_RF_LAB_KEY'].includes(k)))) {
    throw Error('Use an isolated, offline process with no other Expo public settings or EAS configuration.');
  }
  return settings(env.EXPO_PUBLIC_RF_LAB_URL, env.EXPO_PUBLIC_RF_LAB_KEY);
}

// Only password sign-in, refresh, user lookup, logout and local PostgREST.
// No external messages, recovery, storage, realtime or Edge Function traffic.
// The gateway MUST independently enforce these routes and reject redirects.
function permit(input, init) {
  const url = typeof input === 'string' ? input : input?.url ?? input?.href;
  if (typeof url !== 'string' || !url.startsWith(origin + '/') || /[\s\\#\x00-\x1f]/.test(url)) return false;
  const suffix = url.slice(origin.length);
  const path = suffix.split('?')[0];
  const method = (init?.method ?? input?.method ?? 'GET').toUpperCase();
  if (path === '/auth/v1/token') return method === 'POST' &&
    /^\/auth\/v1\/token\?grant_type=(password|refresh_token)$/.test(suffix);
  if (path === '/auth/v1/user') return method === 'GET' && path === suffix;
  if (path === '/auth/v1/logout') return method === 'POST' &&
    /^\/auth\/v1\/logout(?:\?scope=(local|global|others))?$/.test(suffix);
  return ['GET','HEAD','POST','PATCH','DELETE'].includes(method) &&
    /^\/rest\/v1\/(?:rpc\/)?[a-z][a-z0-9_]*$/.test(path);
}

// A local port could be forwarded to the wrong server. Require an uncached
// synthetic-gateway signal before *each* send. No session, API key, request
// body or target path travels in the probe. This is a misrouting check, not
// proof that the gateway's upstream or its outboxes are safe.
const probe = origin + '/_rf_lab/v1/ready';
async function checkGateway(send) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const marker = await send(probe, {
      method: 'GET', credentials: 'omit', redirect: 'error', signal: controller.signal,
      headers: { 'Cache-Control': 'no-store' },
    });
    if (marker.status !== 204 || marker.redirected || marker.url !== probe ||
        marker.headers?.get('x-rf-lab') !== 'synthetic-only-v1') {
      throw Error('Android lab gateway did not confirm isolation.');
    }
  } finally {
    clearTimeout(timer);
  }
}

function transport(send) {
  return async (input, init) => {
    if (!permit(input, init)) throw Error('Request disabled in Android lab.');
    await checkGateway(send);
    if (init?.signal?.aborted || !permit(input, init)) throw Error('Android lab request cancelled.');
    const response = await send(input, { ...init, credentials: 'omit', redirect: 'error' });
    if (response.redirected || (response.status >= 300 && response.status < 400) ||
        (response.url && response.url !== (typeof input === 'string' ? input : input.url ?? input.href))) {
      throw Error('Redirect or destination change refused in Android lab.');
    }
    return response;
  };
}

module.exports = { settings, checkEnvironment, permit, transport, origin, scheme, applicationId, probe };
