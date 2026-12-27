// Run from the ReferralFit root with FamilyBridge beside it. Uses local fakes
// for authentication, network and React Native. No credentials or live services.
import { createRequire } from 'node:module';
import { resolve, dirname } from 'node:path';
const require = createRequire(import.meta.url);
const { PGlite } = require('@electric-sql/pglite');
const ts = require('typescript');
process.chdir(resolve(import.meta.dirname, '../..'));
import fs from 'node:fs';
import assert from 'node:assert/strict';
let db = new PGlite();
try {
  await db.exec(`create role anon; create role authenticated; create role service_role;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select current_setting('request.jwt.claim.sub')::uuid $$;
create table auth.users(id uuid);create table organizations(id uuid,name text,kind text);create table families(id uuid,name text);create table family_links(id uuid primary key, family_id uuid default gen_random_uuid(), org_id uuid, kind text default 'ongoing',status text default 'active',expires_at timestamptz, connected_at timestamptz default now(),scopes jsonb default '{"plan":true}');
create table org_staff(name text,role text,id uuid primary key, org_id uuid, user_id uuid,status text default 'active');`);
  await db.exec(fs.readFileSync('FamilyBridge/supabase/migrations/20270101000000_referralfit_starter.sql', 'utf8'));
  await db.exec(fs.readFileSync('FamilyBridge/supabase/tests/starter/referralfit.test.sql', 'utf8'));
  const env = {
    STARTER_TRANSFER_SECRET: 'a'.repeat(48),
    FAMILYBRIDGE_STARTER_URL: 'https://test.supabase.co/functions/v1/referralfit-starter',
  };
  const id = crypto.randomUUID(),
    assessmentId = crypto.randomUUID(),
    staff = crypto.randomUUID(),
    org = crypto.randomUUID(),
    u = crypto.randomUUID();
  await db.exec(`select set_config('request.jwt.claim.sub','${u}',false);
insert into family_links(id,org_id) values('${id}','${org}');
insert into org_staff(id,org_id,user_id) values('${staff}','${org}','${u}');`);
  let code = (await db.query("select public.family_starter($1,'issue')->>'code' code", [id])).rows[0].code;
  const caseId = crypto.randomUUID();
  let record = { id: caseId, status: 'inquiry', is_sample: false },
    latest = { id: assessmentId, status: 'submitted', case_id: caseId };
  let rf = {
    auth: { getUser: async (token) => ({ data: { user: token === 'ok' ? {} : null } }) },
    from: (name) => {
      let r = name === 'cases' ? record : latest;
      return {
        select() {
          return this;
        },
        eq(field, value) {
          if (r?.[field] !== value) r = null;
          return this;
        },
        order() {
          return this;
        },
        limit() {
          return this;
        },
        maybeSingle() {
          return { data: r };
        },
      };
    },
  };
  let fb = {
    rpc: async (name, params) => {
      assert.equal(name, 'receive_family_starter');
      return {
        data: (await db.query('select receive_family_starter($1,$2) result', [params.p_code, params.p_topics])).rows[0]
          .result,
      };
    },
  };
  function handler(file, client, fetcher) {
    let fn;
    const Deno = {
      env: { get: (k) => env[k] },
      serve: (f) => {
        fn = f;
      },
    };
    function mod(path) {
      let js = ts.transpileModule(fs.readFileSync(path, 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
      }).outputText;
      const exp = {};
      new Function('require', 'exports', 'Deno', 'fetch', js)(
        (s) =>
          s.startsWith('npm:')
            ? { createClient: () => client }
            : s.startsWith('node:')
              ? require(s)
              : mod(resolve(dirname(path), s)),
        exp,
        Deno,
        fetcher,
      );
      return exp;
    }
    mod(file);
    return fn;
  }
  const receive = handler('FamilyBridge/supabase/functions/referralfit-starter/index.ts', fb);
  let payloads = [];
  const send = handler('referralfit/supabase/functions/family-starter/index.ts', rf, (url, o) => {
    payloads.push(JSON.parse(o.body));
    return receive(new Request(url, o));
  });
  const call = async (p = {}, token = 'ok') =>
    (
      await send(
        new Request('https://sender.local', {
          method: 'POST',
          headers: { authorization: 'Bearer ' + token },
          body: JSON.stringify({
            caseId,
            assessmentId,
            authorized: true,
            code,
            topics: ['money', 'support'],
            extra: 'discard',
            ...p,
          }),
        }),
      )
    ).status;
  assert.equal((await receive(new Request('https://example.com', { method: 'POST' }))).status, 403);
  assert.equal(await call({}, 'bad'), 401);
  assert.equal(await call({ authorized: false }), 400);
  assert.equal(await call({ topics: ['SECRET'] }), 400);
  assert.equal(await call({ assessmentId: crypto.randomUUID() }), 403);
  assert.equal(await call({ caseId: crypto.randomUUID() }), 403);
  record.is_sample = true;
  assert.equal(await call(), 403);
  record.is_sample = false;
  record.status = 'closed';
  assert.equal(await call(), 403);
  record.status = 'inquiry';
  latest.status = 'sent';
  assert.equal(await call(), 403);
  latest.status = 'submitted';
  assert.equal(payloads.length, 0);
  assert.equal(await call(), 200);
  assert.deepEqual(payloads, [{ version: 1, code, topics: ['money', 'support'] }]);
  assert.equal(await call(), 409);
  assert.deepEqual((await db.query("select family_starter($1,'read')->'topics' topics", [id])).rows[0].topics, [
    'money',
    'support',
  ]);
  console.log(
    'Synthetic sender → receiver → embedded Postgres → private read passed, including denials, minimal payload and replay',
  );

  // Simulate the professional's manual path through both real React components.
  await db.query("select family_starter($1,'clear')", [id]);
  const en = JSON.parse(fs.readFileSync('FamilyBridge/src/locales/en/pro.json', 'utf8'));
  const t = (key) => key.split('.').reduce((obj, k) => obj[k], en);
  function mount(path, name, props, modules) {
    const state = [];
    let cursor = 0;
    const react = {
      useState(v) {
        const i = cursor++;
        if (i >= state.length) state.push(v);
        return [state[i], (next) => (state[i] = next)];
      },
      useRef(v) {
        return react.useState({ current: v })[0];
      },
      useEffect() {},
      createElement(type, props, ...children) {
        if (typeof type === 'function') return type(props);
        return { type, props, children: children.flat() };
      },
    };
    function component(file) {
      const js = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
        compilerOptions: { jsx: ts.JsxEmit.React, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
      }).outputText;
      const result = {};
      new Function('React', 'require', 'exports', 'setTimeout', 'clearTimeout', js)(
        react,
        (s) => {
          if (s === 'react') return react;
          if (s === 'react-native')
            return {
              Text: 'text',
              TextInput: 'input',
              View: 'view',
              TouchableOpacity: 'tap',
              StyleSheet: { create: (x) => x },
            };
          if (s === '../../lib/family-starter') return component('referralfit/src/lib/family-starter.ts');
          if (s === '@/lib/starterTopics') return component('FamilyBridge/src/lib/starterTopics.ts');
          if (!(s in modules)) throw Error(s);
          return modules[s];
        },
        result,
        () => 1,
        () => {},
      );
      return result;
    }
    const render = component(path)[name];
    function nodes() {
      cursor = 0;
      const all = (n) => (n && typeof n === 'object' ? [n, ...n.children.flatMap(all)] : []);
      return all(render(props));
    }
    function find(label) {
      const match = nodes().find((n) =>
        n.type === 'button' ? n.props.title === label : n.type === 'tap' && JSON.stringify(n.children).includes(label),
      );
      assert.ok(match, 'Missing ' + label);
      return match.props;
    }
    return {
      nodes,
      find,
      press(label) {
        const button = find(label);
        assert.ok(!button.disabled, label);
        button.onPress();
      },
    };
  }
  let inflight = Promise.resolve();
  const sync = async () => {
    await inflight;
    await new Promise((r) => setImmediate(r));
  };
  let filled = [],
    actions = [];
  const provider = mount(
    'FamilyBridge/src/components/pro/ReferralFitDraft.tsx',
    'ReferralFitDraft',
    { link: id, hasDraft: false, fill: (value) => filled.push(value) },
    {
      'react-i18next': { useTranslation: () => ({ t }) },
      '@/components/ui': { Button: 'button', Small: 'small', Card: 'card' },
      '@/theme': { colors: {}, space: (x) => x },
      '@/lib/supabase': {
        supabase: {
          rpc: (method, args) =>
            (inflight = (async () => {
              assert.equal(method, 'family_starter');
              actions.push(args.p_action);
              return {
                data: (await db.query('select family_starter($1,$2) result', [args.p_link, args.p_action])).rows[0]
                  .result,
              };
            })()),
        },
      },
    },
  );
  const transfer = mount(
    'referralfit/src/app/components/FamilyStarter.tsx',
    'FamilyStarter',
    {
      userId: u,
      hasKey: false,
      assessment: {
        id: assessmentId,
        caseId,
        answers: { fullName: 'PRIVATE', financialImpact: 'severe', supportNetwork: 'weak' },
      },
    },
    {
      '../../lib/usage': {},
      '../../lib/outreach-api': {},
      '../../lib/ai-assist-api': {},
      '../../lib/family-assessment': { assessmentAlerts: () => [] },
      '../theme': { COLORS: {} },
      '../../lib/supabase': {
        supabase: {
          functions: {
            invoke: (method, { body }) =>
              (inflight = (async () => {
                assert.equal(method, 'family-starter');
                assert.equal(JSON.stringify(body).includes('PRIVATE'), false);
                const response = await send(
                  new Request('https://sender.local', {
                    method: 'POST',
                    headers: { authorization: 'Bearer ok' },
                    body: JSON.stringify(body),
                  }),
                );
                assert.equal(response.status, 200);
                return { data: await response.json() };
              })()),
          },
        },
      },
    },
  );
  assert.equal(transfer.nodes().filter((n) => n.type === 'tap').length, 1);
  assert.equal(provider.nodes().filter((n) => n.type === 'button').length, 1);
  assert.deepEqual(actions, []);
  provider.press(t('starter.open'));
  await sync();
  provider.press(t('starter.issue'));
  await sync();
  const issued = provider.nodes().find((n) => n.type === 'text' && /^[a-f0-9]{32}$/.test(n.children[0])).children[0];
  transfer.press('Open FamilyBridge handoff');
  assert.ok(!JSON.stringify(transfer.nodes()).includes('Prioritize topics with AI'));
  transfer.press('Agree on what financial');
  transfer
    .nodes()
    .find((n) => n.type === 'input')
    .props.onChangeText(issued);
  assert.ok(transfer.find('Send draft').disabled);
  transfer.press('I verified');
  transfer.press('Choose a support person');
  assert.ok(transfer.find('Send draft').disabled);
  transfer.press('I verified');
  const before = payloads.length;
  transfer.press('Send draft');
  await sync();
  assert.equal(payloads.length, before + 1);
  assert.deepEqual(payloads.at(-1), { version: 1, topics: ['money', 'support'], code: issued });
  assert.match(JSON.stringify(transfer.nodes()), /Draft delivered/);
  provider.press(t('starter.refresh'));
  await sync();
  assert.deepEqual(filled, []);
  provider.press(t('starter.tasks.money'));
  await sync();
  assert.deepEqual(filled, [t('starter.tasks.money')]);
  assert.deepEqual(actions, ['read', 'issue', 'read', 'read']);
  provider.press(t('starter.clear'));
  await sync();
  assert.equal((await db.query('select count(*) n from fb_starter.drafts')).rows[0].n, 0);
  console.log(
    'Manual UI transfer without an AI key passed. Permission reset, one send, review, fill and clear verified.',
  );
} catch (e) {
  console.log(e.stack, e.where, e.detail);
  process.exitCode = 1;
} finally {
  await db.close();
}
