'use strict';

const { applicationId, origin } = require('./policy.cjs');

// React Native 0.86 NetworkingModule obtains its client from this factory.
// Enforce the host and suppress automatic redirects before a second request.
// This guard is not a system firewall or a guarantee about other native SDKs.
function install(source) {
  const marker = '    super.onCreate()';
  if (source.split(marker).length !== 2 || !source.includes('loadReactNative(this)') ||
      source.indexOf(marker) >= source.indexOf('loadReactNative(this)') ||
      !source.includes('package ' + applicationId + '\n') || source.includes('setOkHttpClientFactory')) {
    throw Error('Unexpected Android Application. Re-audit the networking guard.');
  }
  return source.replace(marker, () => marker + `
    check(packageName == "${applicationId}" && !BuildConfig.DEBUG)
    check((applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_TEST_ONLY) != 0)
    com.facebook.react.modules.network.OkHttpClientProvider.setOkHttpClientFactory {
      com.facebook.react.modules.network.OkHttpClientProvider.createClientBuilder()
        .proxy(java.net.Proxy.NO_PROXY)
        .followRedirects(false)
        .followSslRedirects(false)
        .addInterceptor { chain ->
          val request = chain.request()
          val url = request.url
          val path = url.encodedPath
          val allowed = (path == "/_rf_lab/v1/ready" && request.method == "GET") ||
            (path.matches(Regex("/rest/v1/(rpc/)?[a-z][a-z0-9_]*")) &&
              request.method in listOf("GET","HEAD","POST","PATCH","DELETE")) ||
            (path == "/auth/v1/token" && request.method == "POST" &&
              url.encodedQuery in listOf("grant_type=password", "grant_type=refresh_token")) ||
            (path == "/auth/v1/user" && request.method == "GET") ||
            (path == "/auth/v1/logout" && request.method == "POST")
          if (!url.toString().startsWith("${origin}/") || !allowed)
            throw java.io.IOException("Android lab destination refused")
          chain.proceed(request)
        }.build()
    }`);
}

function manifest(xml) {
  const app = xml.manifest.application;
  if (app?.length !== 1 || !app[0].$) throw Error('Unexpected lab manifest');
  Object.assign(app[0].$, {
    'android:testOnly': 'true', 'android:allowBackup': 'false', 'android:usesCleartextTraffic': 'false',
  });
  return xml;
}

function plugin(config) {
  const { withMainApplication, withAndroidManifest } = require('expo/config-plugins');
  return withMainApplication(withAndroidManifest(config, mod => {
    mod.modResults = manifest(mod.modResults);
    return mod;
  }), mod => {
    if (mod.modResults.language !== 'kt') throw Error('Expected Kotlin Application');
    mod.modResults.contents = install(mod.modResults.contents);
    return mod;
  });
}
module.exports = plugin;
module.exports.install = install;
module.exports.manifest = manifest;
