// Creates only an Android *source* tree. Never invokes Expo, Gradle, adb,
// EAS, a package manager or a backend. Ship from the ordinary app only.
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import policy from './policy.cjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const json = x => JSON.stringify(x, null, 2) + '\n';
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const excluded = ['expo-updates','expo-dev-client','expo-dev-launcher','expo-dev-menu',
  'expo-notifications','expo-web-browser','expo-mail-composer','expo-sms','expo-clipboard',
  'expo-contacts','expo-image-picker','expo-document-picker','expo-speech-recognition','expo-share-intent'];
const stubbed = new Set(['expo-clipboard','expo-image-picker','expo-web-browser','expo-notifications']);
const specifiers = new Set(['react','react-native','expo','@expo/vector-icons','expo-status-bar',
  '@react-native-async-storage/async-storage','@supabase/supabase-js','base64-arraybuffer','fflate',
  'expo-crypto','expo-file-system/legacy','expo-secure-store','expo-share-intent',
  'expo-share-intent/build/ExpoShareIntentModule.types','expo-speech-recognition',
  'expo-speech-recognition/build/ExpoSpeechRecognitionModule.types', ...stubbed]);

function once(text, pattern, value) {
  if (text.split(pattern).length !== 2) throw Error('Re-audit source transform: ' + pattern);
  return text.replace(pattern, () => value);
}

function between(text, start, end, value) {
  if (!text.includes(start) || !text.includes(end) || text.indexOf(start) >= text.indexOf(end))
    throw Error('Expected source boundaries missing: ' + start);
  return once(text, text.slice(text.indexOf(start), text.indexOf(end)), value + '\n');
}

function transform(file, source) {
  const stub = path.posix.relative(path.posix.dirname(file),'blocked.cjs');
  const mocks = stub.startsWith('.') ? stub : './' + stub;
  const tree = ts.createSourceFile(file,source,ts.ScriptTarget.Latest,true);
  // Redirect imports rather than mutating React Native globals. Stop on
  // unfamiliar imports, aliases or namespace bindings that could evade this.
  for (const decl of tree.statements) {
    if (!ts.isImportDeclaration(decl)) continue;
    const lib = decl.moduleSpecifier.text;
    if (lib.startsWith('.') || decl.importClause?.isTypeOnly) continue;
    if (!specifiers.has(lib)) throw Error('Review new dependency in ' + file + ': ' + lib);
    const names = decl.importClause?.namedBindings;
    if (lib === 'react-native') {
      if (!names || !ts.isNamedImports(names) || decl.importClause.name) throw Error('Unexpected RN import');
      const keep = [], replacements = [];
      for (const n of names.elements) {
        const id = n.propertyName?.text ?? n.name.text;
        if (['NativeModules','TurboModuleRegistry','WebView','Clipboard'].includes(id)) throw Error('Review native access');
        if (id === 'Share' || id === 'Linking') {
          replacements.push(`const ${n.name.text}: typeof import('react-native').${id} = require('${mocks}').${id};`);
        } else keep.push(n.getText(tree));
      }
      if (replacements.length) source = once(source,decl.getText(tree),
        (keep.length ? [`import { ${keep.join(', ')} } from 'react-native';`] : []).concat(replacements).join('\n'));
    } else if (stubbed.has(lib)) {
      if (!names || !ts.isNamespaceImport(names)) throw Error('Unexpected native binding');
      const id = names.name.text;
      source = once(source,decl.getText(tree),`const ${id}: typeof import('${lib}') = require('${mocks}').${id};`);
      if (lib === 'expo-image-picker') source = source.replaceAll('ImagePicker.ImagePickerResult', "import('expo-image-picker').ImagePickerResult");
      if (lib === 'expo-notifications') source = source.replace(/Notifications\.(NotificationPermissionsStatus|NotificationRequestInput|NotificationResponse)\b/g,
        "import('expo-notifications').$1");
    }
  }
  if (file === 'src/lib/supabase.ts') {
    const released = source.match(/'sb_publishable_[^']+'/g);
    if (released?.length !== 1 || !released[0].startsWith("'sb_publishable_szOYQ5hb"))
      throw Error('Re-review release public key exclusion');
    source = between(source,'// PUBLIC client values','// SecureStore values',`
const lab = require('../../policy.cjs').settings(process.env.EXPO_PUBLIC_RF_LAB_URL, process.env.EXPO_PUBLIC_RF_LAB_KEY);
export const SUPABASE_URL: string = lab.url;
export const SUPABASE_PUBLISHABLE_KEY: string = lab.key;
`);
    source = once(source,'storage: ChunkedSecureStoreAdapter,',"storage: ChunkedSecureStoreAdapter, storageKey: 'rf-local-lab-session',");
    source = once(source,'(input, init) => fetch(input, init)',"require('../../boot.js')");
  }
  if (file === 'src/lib/LoginScreen.tsx')
    source = once(source,'    if (!email.trim() || !password) {',`    if (!/^[a-z0-9._+-]+@example[.]test$/i.test(email.trim())) {
      setError('Android lab requires a fictional @example.test account.');
      return;
    }
    if (!email.trim() || !password) {`);
  if (file === 'src/lib/fieldy.ts')
    source = source.replace(/clientId: '[^']+'/g,"clientId: ''")
      .replace(/FIELDY_WEB_CLIENT_ID = '[^']+'/, "FIELDY_WEB_CLIENT_ID = ''");
  if (file === 'src/app/model/session.ts') {
    source = between(source,'  // Membership changes can happen','  return { applyOwnRoleChange };',
      '  // Local lab omits realtime. Foreground and pull refresh still run.');
  }
  if (file === 'src/lib/auth-flows.ts')
    source = once(source,"APP_SCHEME = 'referralfit'", "APP_SCHEME = 'rf-local-lab'");
  if (file === 'src/lib/intake-link.ts')
    source = once(source,'INTAKE_LINK_ENABLED = true','INTAKE_LINK_ENABLED = false');
  if (file === 'src/lib/planner/events.ts' || file === 'src/lib/integrity.ts')
    source = source.replace(/https:\/\/[\w.-]+\.[a-z]+\//g, 'https://disabled.invalid/');
  if (file === 'src/lib/outreach-api.ts') {
    source = between(source,'function loadSms()', 'async function openUrl(',`function loadSms(): SmsModule | null { return null; }
function loadMail(): MailModule | null { return null; }
`);
  }
  if (file === 'src/lib/conversation-file.ts')
    source = between(source,'function nativePicker()', 'const picker = nativePicker();','function nativePicker(): PickerModule | null { return null; }');
  if (file === 'src/lib/web-share.ts')
    source = between(source,'export async function copyForSure(', 'let installed = false;', 'export async function copyForSure(_text: string): Promise<boolean> { return false; }');
  // Native Image loading does not go through global fetch. No remote images.
  source = source.replace(/source=\{\{ uri: (?:url|photos\.front|photos\.back|docView\.url) \}\}/g,'source={undefined}');
  source = source.replaceAll('matt@freedominterventions.com', 'support@example.test');
  source = source.replace(/(?:app\.|portal\.)?referralfit\.com|ovfafffvcpaahktvlsdm\.supabase\.co|api\.fieldy\.ai|mcp\.plaud\.ai|npiregistry\.cms\.hhs\.gov/g,'disabled.invalid')
    .replaceAll('com.mattbrown.referralfit:', 'rf-local-lab:').replaceAll('referralfit://','rf-local-lab://');
  if (/\.channel\s*\(|\b(?:XMLHttpRequest|WebSocket|EventSource)\b|source=\{\{\s*uri:|\.downloadAsync\(|\.uploadAsync\(|\.supabase\.co|\.expo\.dev|EXPO_PUBLIC_SUPABASE_|\brequire\(['"](?:expo-sms|expo-mail-composer|expo-document-picker|react-native)['"]/.test(source))
    throw Error('Re-audit transport in ' + file);
  return source;
}

export function sources() {
  const files = new Map();
  const add = (name,data) => files.set(name,Buffer.from(data));
  const pkg = JSON.parse(read('package.json'));
  add('package.json',json({ name:'referralfit-local-lab', private:true, version:'0.0.0',
    main:'index.ts', dependencies:pkg.dependencies, devDependencies:pkg.devDependencies,
    expo:{autolinking:{android:{exclude:excluded}}} }));
  add('tsconfig.json',read('tsconfig.json'));
  for (const name of ['policy.cjs','blocked.cjs','android-guard.cjs','app.config.js','boot.js'])
    add(name,fs.readFileSync(path.join(here,name)));
  add('index.ts',`import './boot';
import { registerRootComponent } from 'expo';
import { createElement } from 'react';
import { Text, View } from 'react-native';
import App from './App';

function AndroidLab() {
  return createElement(View,{style:{flex:1}},
    createElement(Text,{style:{paddingTop:32,paddingBottom:6,backgroundColor:'#772306',color:'white',textAlign:'center'}},
      'LOCAL TEST ONLY · FICTIONAL DATA'),
    createElement(App));
}
registerRootComponent(AndroidLab);
`);
  add('App.tsx',transform('App.tsx',read('App.tsx')));
  for (const asset of ['icon-referralfit','android-icon-foreground','android-icon-background','android-icon-monochrome']) {
    const name = 'assets/' + asset + '.png';
    add(name,fs.readFileSync(path.join(root,name)));
  }
  function walk(dir) {
    for (const node of fs.readdirSync(path.join(root,dir),{withFileTypes:true})) {
      const name = dir + '/' + node.name;
      if (node.isDirectory()) walk(name);
      else if (node.isFile() && /\.tsx?$/.test(name)) add(name,transform(name,read(name)));
      else if (node.name !== '.DS_Store') throw Error('Unexpected lab source: ' + name);
    }
  }
  walk('src');
  return files;
}

export function stage(files) {
  const dir = fs.mkdtempSync(path.join(tmpdir(),'rf-android-lab-'));
  try {
    for (const [name,data] of files) {
      const dest = path.join(dir,name);
      fs.mkdirSync(path.dirname(dest),{recursive:true});
      fs.writeFileSync(dest,data,{flag:'wx',mode:0o600});
    }
    return dir;
  } catch (error) {
    fs.rmSync(dir,{recursive:true,force:true});
    throw error;
  }
}

export function verify(dir) {
  if (!dir || !fs.lstatSync(dir).isDirectory()) throw Error('Expected staged source directory');
  const expected = sources();
  function visit(relative) {
    for (const node of fs.readdirSync(path.join(dir,relative),{withFileTypes:true})) {
      const name = path.join(relative,node.name);
      if (name === 'node_modules' && (node.isDirectory() || node.isSymbolicLink())) continue;
      if (node.isDirectory()) { visit(name); continue; }
      if (!node.isFile() || !expected.get(name)?.equals(fs.readFileSync(path.join(dir,name))))
        throw Error('Unexpected or changed staged file: ' + name);
      expected.delete(name);
    }
  }
  visit('');
  if (expected.size) throw Error('Missing lab files');
  policy.checkEnvironment(process.env);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === 'stage') console.log(stage(sources()));
  else if (process.argv[2] === 'verify') {
    verify(process.argv[3]);
    console.log('Source and environment only. Backend, dependencies and network controls still require verification.');
  } else throw Error('Expected stage or verify <directory>');
}
