// Offline evidence from the installed Expo CNG template and plugins. No prebuild.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
const read = file => readFileSync(file, 'utf8');
const { expo } = JSON.parse(read('app.json'));
const eas = JSON.parse(read('eas.json'));
const template = file => execFileSync('tar', ['-xzOf','node_modules/expo/template.tgz','package/android/' + file], { encoding:'utf8', timeout:5000 });
const gradle = 'node_modules/expo-modules-autolinking/android/expo-gradle-plugin/';
const plugin = (part, file) => read(gradle + 'expo-autolinking-' + part + 'plugin/src/main/kotlin/expo/modules/plugin/' + file + '.kt');
assert.ok(!existsSync('android/app/build.gradle'), 'Native project present. Review Gradle directly.');
assert.match(template('settings.gradle'), /expoAutolinking.useExpoVersionCatalog/);
assert.match(template('build.gradle'), /expo-root-project/);
assert.match(template('app/build.gradle'), /targetSdkVersion rootProject.ext.targetSdkVersion/);
const settings = plugin('settings-', 'ExpoAutolinkingSettingsExtension');
for (const pattern of ['gradle/libs.versions.toml','spec.create("expoLibs")','"android.targetSdkVersion" to "targetSdk"']) assert.ok(settings.includes(pattern));
const root = plugin('', 'ExpoRootProjectPlugin');
assert.ok(root.includes('find("expoLibs")') && root.includes('getVersionOrDefault("targetSdk"'));
const properties = join(process.env.GRADLE_USER_HOME || join(homedir(),'.gradle'),'gradle.properties');
const overrides = [template('gradle.properties'),existsSync(properties) ? read(properties) : '',Object.keys(process.env).join('\n'), JSON.stringify(expo.plugins), JSON.stringify(eas.build.production)];
for (const value of overrides) assert.doesNotMatch(value, /android\.(target|compile)SdkVersion|expo-build-properties/i, 'Check SDK overrides manually');
const catalog = read('node_modules/react-native/gradle/libs.versions.toml');
const sdk = key => Number(catalog.match(new RegExp('^'+key+' = "(\\d+)"','m'))?.[1]);
assert.ok(sdk('targetSdk') >= 36 && sdk('compileSdk') >= sdk('targetSdk'));
console.log('CNG template + installed catalog, min/compile/target', ...['minSdk','compileSdk','targetSdk'].map(sdk));
assert.equal(eas.build.production.android.buildType,'app-bundle');
assert.equal(eas.build.production.distribution,'store');
assert.equal(eas.cli.appVersionSource,'local');
assert.equal(eas.build.production.autoIncrement,false);
assert.equal(expo.android.package,'com.mattbrown.referralfit');
assert.ok(Number.isSafeInteger(expo.android.versionCode) && expo.android.versionCode > 0 && expo.android.versionCode <= 2100000000);
console.log('Android package, version and code', expo.android.package, expo.version, expo.android.versionCode);
assert.deepEqual([...expo.android.blockedPermissions].sort(),['CAMERA','READ_CONTACTS','RECORD_AUDIO','SYSTEM_ALERT_WINDOW','WRITE_CONTACTS'].map(p=>'android.permission.'+p));
// Expo's optional main overlay permission is unnecessary for the release.
// Debug source sets declare their developer overlay independently.
for (const sourceSet of ['debug', 'debugOptimized']) {
  assert.match(template('app/src/' + sourceSet + '/AndroidManifest.xml'), /android.permission.SYSTEM_ALERT_WINDOW/);
}
assert.equal(expo.android.allowBackup,undefined);
for (const [file,width,height,type] of [['icon-512.png',512,512,6],['feature-1024x500.png',1024,500,2]]) {
  const bytes = readFileSync('review/google-play/assets/'+file);
  assert.equal(bytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  assert.deepEqual([bytes.readUInt32BE(16),bytes.readUInt32BE(20),bytes[24],bytes[25]],[width,height,8,type]);
  if (type===6) assert.ok(bytes.length<=1024*1024);
  console.log(file, width, height, type===6?'RGBA8':'RGB8',bytes.length,'bytes');
}
if (!expo.android.googleServicesFile) {
  assert.match(read('src/lib/push.ts'), /androidRemotePushUnavailable = Platform.OS === 'android'/);
  console.log('No Firebase file. Remote Android push is disabled.');
}
console.log('Static checks only. Verify actual signed AAB and release manifest separately.');
