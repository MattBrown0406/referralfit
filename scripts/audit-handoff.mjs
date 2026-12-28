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
const { pgcrypto } = require('@electric-sql/pglite/contrib/pgcrypto');
let db = new PGlite({ extensions: { pgcrypto } });
const rfDb = new PGlite();
try {
  await db.exec(`create role anon; create role authenticated; create role service_role;
create schema extensions;create extension pgcrypto with schema extensions;create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select current_setting('request.jwt.claim.sub')::uuid $$;
create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,deleted_at timestamptz,banned_until timestamptz,is_anonymous boolean);create table organizations(id uuid,name text,kind text,plan text,plan_until timestamptz);create table families(id uuid,name text);create table family_links(id uuid primary key, family_id uuid default gen_random_uuid(), org_id uuid, kind text default 'ongoing',status text default 'active',expires_at timestamptz, connected_at timestamptz default now(),scopes jsonb default '{"plan":true}');
create table org_staff(name text,role text,id uuid primary key, org_id uuid, user_id uuid,status text default 'active');`);
  await db.exec(fs.readFileSync('FamilyBridge/supabase/migrations/20270101000000_referralfit_starter.sql', 'utf8'));
  await db.exec(
    'create table care_tasks(family_id uuid,org_id uuid,created_by_staff_id uuid,created_at timestamptz default now(),done_at timestamptz,due_day date,title text)',
  );
  await db.exec(fs.readFileSync('FamilyBridge/supabase/migrations/20270101010000_plan_progress.sql', 'utf8'));
  const policy = fs.readFileSync('FamilyBridge/supabase/migrations/20261125000000_practice_rules.sql', 'utf8');
  await db.exec(
    policy.slice(
      policy.indexOf('create or replace function public.org_plan_active'),
      policy.indexOf('create or replace function public.org_family_limit'),
    ),
  );
  await db.exec(fs.readFileSync('FamilyBridge/supabase/migrations/20270101020000_verified_provider.sql', 'utf8'));
  await db.exec("alter table organizations add column connect_code text default 'BRIDGE01'; create function org_at_capacity(oid uuid) returns boolean language sql as $$ select false $$;");
  await db.exec(fs.readFileSync('FamilyBridge/supabase/migrations/20270101030000_connected_care.sql', 'utf8'));
  await db.exec('alter table org_staff add column digest boolean');
  await db.exec(fs.readFileSync('FamilyBridge/supabase/migrations/20270101050000_progress_token_scope.sql', 'utf8'));
  await db.exec(fs.readFileSync('FamilyBridge/supabase/migrations/20270101060000_intervention_groups.sql','utf8'));
  await db.exec(`
    alter table public.families add column invite_code text default 'FAMILY01';
    alter table family_links add column ai_allowed boolean default false;
    alter table care_tasks add column id uuid primary key default gen_random_uuid(), add column detail text, add column assigned_member_id uuid,add column done_by_member_id uuid;
    create table public.family_members(id uuid primary key default gen_random_uuid(),family_id uuid,user_id uuid,name text,role text,relation text,status text default 'active',unique(family_id,user_id));
    create function public.is_family_approver(fid uuid) returns boolean language sql as $$ select exists(select from public.family_members where family_id=fid and status='active' and user_id=auth.uid() and role='parent') $$;
    create function public.assert_code_tries() returns void language plpgsql as $$ begin return;end $$;
  `);
  await db.exec("create function public.my_member_id(fid uuid) returns uuid language sql stable as $$ select id from public.family_members where family_id=fid and user_id=auth.uid() and status='active' limit 1 $$;");
  // Exercise the same approval and sharing actions as the phone in the embedded database.
  for (const [file, action] of [
    ['20261012000000_third_audit.sql', 'approve_member'],
    ['20261102000000_year_end_audit.sql', 'set_link_ai'],
  ]) {
    const source = fs.readFileSync('FamilyBridge/supabase/migrations/' + file, 'utf8');
    const start = source.indexOf('create or replace function public.' + action + '(');
    const end = source.indexOf('end $$;', start);
    assert.ok(start >= 0 && end > start);
    await db.exec(source.slice(start, end + 'end $$;'.length));
  }
  const joinSource=fs.readFileSync('FamilyBridge/supabase/migrations/20261202000000_invite_pro_hardening.sql','utf8');
  await db.exec(joinSource.slice(joinSource.indexOf('create or replace function public.join_family('),joinSource.indexOf('create or replace function public.join_org(')));
  await db.exec(fs.readFileSync('FamilyBridge/supabase/migrations/20270101070000_family_care.sql','utf8'));
  await db.exec('alter table families add unique(id); create table family_subscriptions(family_id uuid primary key,subscriber_user_id uuid,active_until timestamptz, product_id text);');
  // Use the real create_family checks for the code-entered but not connected state.
  const onboarding = fs.readFileSync('FamilyBridge/supabase/migrations/20261120000000_audit_fixes.sql','utf8');
  const definition = onboarding.split('create or replace function public.create_family(')[1].split('end $$;')[0];
  await db.exec(`alter table families alter column id set default gen_random_uuid();
    alter table families add column stage text;
    create or replace function public.create_family(${definition}end $$;`);
  await db.exec(fs.readFileSync('FamilyBridge/supabase/migrations/20270101080000_private_preparation.sql','utf8'));
  await db.exec(fs.readFileSync('FamilyBridge/supabase/tests/starter/intervention.test.sql','utf8'));
  await db.exec(fs.readFileSync('FamilyBridge/supabase/tests/starter/referralfit.test.sql', 'utf8'));
  await db.exec(fs.readFileSync('FamilyBridge/supabase/tests/starter/family_care.test.sql','utf8'));
  await db.exec(fs.readFileSync('FamilyBridge/supabase/tests/starter/preparation.test.sql','utf8'));
  console.log('Private preparation, direct subscriptions and access checks passed.');
  console.log('Attached plan, participant approval, limited reports, opt-in history and withdrawal passed.');
  const env = {
    RESEND_API_KEY: 'synthetic',
    STARTER_TRANSFER_SECRET: 'a'.repeat(48),
    FAMILYBRIDGE_STARTER_URL: 'https://test.supabase.co/functions/v1/referralfit-starter',
  };
  const id = crypto.randomUUID(),
    assessmentId = crypto.randomUUID(),
    staff = crypto.randomUUID(),
    org = crypto.randomUUID(),
    u = crypto.randomUUID();
  await db.exec(`select set_config('request.jwt.claim.sub','${u}',false);
insert into auth.users(id,email,email_confirmed_at) values('${u}','Provider@example.invalid',now());
insert into organizations(id,plan,plan_until) values('${org}','solo',now()+interval '7 days');
insert into families(id,name) values('${id}','Fixture');
insert into family_links(id,org_id,family_id) values('${id}','${org}','${id}');
insert into org_staff(id,org_id,user_id) values('${staff}','${org}','${u}');`);
  let code = (await db.query("select public.family_starter($1,'issue')->>'code' code", [id])).rows[0].code;
  const caseId = crypto.randomUUID(), contactId = crypto.randomUUID();
  const rfUser = crypto.randomUUID(),
    rfOrg = crypto.randomUUID();
  await rfDb.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth; create schema rf_exchange;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,deleted_at timestamptz,banned_until timestamptz,is_anonymous boolean);
    create table orgs(id uuid primary key);
    create table org_members(user_id uuid primary key, org_id uuid);
    insert into org_members values('${rfUser}','${rfOrg}');
    create table cases(id uuid primary key,org_id uuid,status text,is_sample boolean default false);
    insert into auth.users values('${rfUser}','provider@example.invalid',now());insert into orgs values('${rfOrg}');
    insert into cases values('${caseId}','${rfOrg}','engaged',false);
  `);
  await rfDb.exec(fs.readFileSync('referralfit/supabase/migrations/20261227150000_progress_connections.sql', 'utf8'));
  await rfDb.exec(fs.readFileSync('referralfit/supabase/migrations/20261227160000_provider_mailbox.sql', 'utf8'));
  function connection() {
    let where,
      remove = false,
      stopping = false;
    return {
      select() {
        return this;
      },
      match(w) {
        where = w;
        return this;
      },
      update(values) {
        assert.deepEqual(values, { stopping: true });
        stopping = true;
        return this;
      },
      delete() {
        remove = true;
        return this;
      },
      async maybeSingle() {
        return {
          data: (
            await rfDb.query(
              'select transfer_key,expires,stopping from rf_progress_connections where case_id=$1 and org_id=$2 and owner_id=$3',
              [where.case_id, where.org_id, where.owner_id],
            )
          ).rows[0],
        };
      },
      async insert(v) {
        await rfDb.query(
          'insert into rf_progress_connections(case_id,owner_id,org_id,transfer_key,expires) values($1,$2,$3,$4,$5)',
          [v.case_id, v.owner_id, v.org_id, v.transfer_key, v.expires],
        );
        return {};
      },
      async eq(field, key) {
        assert.ok((remove || stopping) && field === 'transfer_key');
        await rfDb.query(
          (remove ? 'delete from rf_progress_connections' : 'update rf_progress_connections set stopping=true') +
            ' where case_id=$1 and org_id=$2 and owner_id=$3 and transfer_key=$4',
          [where.case_id, where.org_id, where.owner_id, key],
        );
        return {};
      },
    };
  }
  let record = { id: caseId, org_id: rfOrg, status: 'inquiry', is_sample: false },
    latest = { id: assessmentId, status: 'submitted', case_id: caseId };
  const account = { id: rfUser, email: 'provider@EXAMPLE.invalid', email_confirmed_at: new Date().toISOString() };
  let rf = {
    async rpc(name, p) {
      if (name === 'intervention_desk') {
        assert.deepEqual(p,{p_action:'read',p_case:caseId});
        return {data:{submitted:'2026-12-01',facts:{limitTrust:'repeated',limitFear:'never',limitKept:'once',name:'Private'},
          checks:{alignment:'confirmed'},history:[{event:'delayed'}]}};
      }
      if (name === 'assessment_care_stage') return {data:p.p_assessment===assessmentId ? 'transition' : null};
      assert.equal(name, 'rf_provider_mailbox');
      return {
        data: (
          await rfDb.query('select rf_provider_mailbox($1,$2,$3,$4) result', [p.p_user, p.p_email, p.p_action, p.p_tag])
        ).rows[0].result,
      };
    },
    auth: { getUser: async (token) => ({ data: { user: token === 'ok' ? { ...account } : null } }) },
    from: (name) => {
      if (name === 'case_contacts') {
        const filters = {};
        return { select(cols) {assert.equal(cols,'id'); return this;},
          eq(k,v) { filters[k]=v; if(k==='org_id') {assert.deepEqual(filters,{case_id:caseId,org_id:rfOrg}); return {data:[{id:contactId}]};} return this; } };
      }
      if (name === 'rf_progress_connections') return connection();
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
      if (name === 'start_rf_group') return {data:(await db.query('select start_rf_group($1,$2,$3,$4,$5,$6) result',
        [params.p_nonce,params.p_subject,params.p_proof,params.p_practice,params.p_tag,params.p_topics])).rows[0].result};
      if (name === 'rf_invitation') return {data:(await db.query('select rf_invitation($1,$2,$3,$4) result',
        [params.p_nonce,params.p_subject,params.p_proof,params.p_practice])).rows[0].result};
      if (name === 'rf_care') return {data:(await db.query('select rf_care($1,$2,$3,$4,$5,$6) result',
        [params.p_nonce,params.p_subject,params.p_proof,params.p_tag,params.p_action,JSON.stringify(params.p_input)])).rows[0].result};
      if (name === 'rf_bound_progress')
        return {
          data: (
            await db.query('select rf_bound_progress($1,$2,$3,$4,$5) result', [
              params.p_action,
              params.p_token,
              params.p_subject,
              params.p_proof,
              params.p_tag,
            ])
          ).rows[0].result,
        };
      assert.equal(name, 'receive_family_starter');
      return {
        data: (
          await db.query('select receive_family_starter($1,$2,$3,$4) result', [
            params.p_code,
            params.p_topics,
            params.p_subject,
            params.p_proof,
          ])
        ).rows[0].result,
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
  let interruptStop = false, stopDuringRead = false;
  let payloads = [],
    inbox = [];
  const send = handler('referralfit/supabase/functions/family-starter/index.ts', rf, (url, o) => {
    if (url === 'https://api.resend.com/emails') {
      const mail = JSON.parse(o.body);
      assert.deepEqual(mail.to, ['provider@example.invalid']);
      assert.ok(!o.body.includes('PRIVATE'));
      inbox.push(mail.text.match(/[0-9]{8}/)[0]);
      return new Response('{}');
    }
    payloads.push(JSON.parse(o.body));
    if (interruptStop && payloads.at(-1).progress === 'stop') return new Response('{}', { status: 503 });
    const response = receive(new Request(url, o));
    if (stopDuringRead && payloads.at(-1).progress === 'read') {
      return response.then(async (result) => {
        await rfDb.exec('update rf_progress_connections set stopping=true');
        return result;
      });
    }
    return response;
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
  const verifyMail = async (mailbox, verificationCode) => {
    const res = await send(
      new Request('https://sender.local', {
        method: 'POST',
        headers: { authorization: 'Bearer ok' },
        body: JSON.stringify({
          mailbox,
          verificationCode,
          email: 'ignored@example.invalid',
          p_user: crypto.randomUUID(),
        }),
      }),
    );
    assert.equal(res.status, 200);
    return (await res.json()).status;
  };
  assert.equal(await call(), 403);
  assert.equal(await verifyMail('status'), 'required');
  assert.equal(inbox.length, 0);
  assert.equal(await verifyMail('request'), 'sent');
  assert.equal(await verifyMail('request'), 'limited');
  for (let i = 0; i < 5; i++) assert.equal(await verifyMail('verify', '00000000'), 'invalid');
  assert.equal(await verifyMail('verify', inbox[0]), 'invalid');
  await rfDb.exec("update rf_exchange.provider_mailbox set sent_at=now()-interval '2 minutes'");
  assert.equal(await verifyMail('request'), 'sent');
  await rfDb.exec("update rf_exchange.provider_mailbox set sent_at=now()-interval '11 minutes'");
  assert.equal(await verifyMail('verify', inbox[1]), 'invalid');
  assert.equal(await verifyMail('request'), 'sent');
  assert.equal(await verifyMail('verify', inbox[2]), 'verified');
  assert.equal(await verifyMail('status'), 'verified');
  assert.equal((await rfDb.query('select code_tag from rf_exchange.provider_mailbox')).rows[0].code_tag, null);
  console.log('Simulated mailbox passed. Wrong codes, expiry, resend limits, address and login checks enforced.');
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
  const legacy = await receive(
    new Request('https://example.com', {
      method: 'POST',
      headers: { 'x-starter-secret': env.STARTER_TRANSFER_SECRET },
      body: JSON.stringify({ version: 1, code, topics: ['money'] }),
    }),
  );
  assert.equal(legacy.status, 403);
  const confirmed = account.email_confirmed_at;
  const email = account.email;
  account.email_confirmed_at = null;
  assert.equal(await call(), 403);
  account.email_confirmed_at = confirmed;
  account.email = 'wrong@example.invalid';
  assert.equal(await call({ email, subject: rfUser, proof: 'f'.repeat(64) }), 403);
  account.email = email;
  await db.exec("update auth.users set email='other@example.invalid'");
  assert.equal(await call({ email, subject: rfUser, proof: 'f'.repeat(64) }), 409);
  await db.exec("update auth.users set email='provider@example.invalid'");
  await db.exec("update organizations set plan='none'");
  assert.equal(await call({invite:true}),403);
  assert.equal(await call(), 409);
  await assert.rejects(db.query("select family_starter($1,'issue')", [id]), /Provider plan/);
  await db.exec("update organizations set plan='solo',plan_until=now()-interval '1 day'");
  assert.equal(await call(), 200);
  const assertPayload = (packet, expectedCode) => {
    const { subject, proof, ...data } = packet;
    assert.match(subject, /^[0-9a-f]{64}$/);
    assert.match(proof, /^[0-9a-f]{64}$/);
    assert.deepEqual(data, { version: 3, code: expectedCode, topics: ['money', 'support'] });
    assert.ok(!JSON.stringify(packet).includes('@') && !JSON.stringify(packet).includes(rfUser));
  };
  assertPayload(payloads.at(-1), code);
  await db.exec("update organizations set plan_until=now()+interval '7 days'");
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
  assert.equal(await call({invite:true}),200);
  assert.deepEqual(Object.keys(payloads.at(-1)).sort(),['nonce','practice','proof','subject','version']);
  assert.equal(await call({invite:true,practice:'OTHER001'}),403);
  assert.equal(await call({invite:true,practice:'BRIDGE01'}),200);
  const early={group:true,assessmentId:undefined,code:undefined,topics:['preparation']};
  assert.equal(await call({...early,authorized:false}),400);
  assert.equal(await call({...early,topics:['home']}),400);
  assert.equal(await call({...early,practice:'OTHER001'}),403);
  assert.equal(await call(early),200);
  assert.deepEqual(Object.keys(payloads.at(-1)).sort(),['nonce','practice','proof','subject','tag','topics','version']);
  assert.ok(!JSON.stringify(payloads.at(-1)).includes(caseId));
  assert.equal(await call(early),200);
  const boundTag=payloads.at(-1).tag;
  assert.equal(await call({care:'status'}),200);
  assert.equal(payloads.at(-1).tag,boundTag);
  assert.deepEqual(payloads.at(-1).payload,{});
  assert.equal(await call({care:'shared',authorized:false}),400);
  assert.equal(await call({care:'shared'}),200);
  assert.equal(await call({care:'invite',contact:crypto.randomUUID(),job:'support'}),403);
  assert.equal(await call({care:'report'}),403);
  const groups=(await db.query("select rf_groups($1,'list') items",[org])).rows[0].items;
  assert.equal(groups.length,1);
  assert.deepEqual(groups[0].topics,['preparation']);
  assert.equal((await db.query("select rf_groups($1,'discard',$2)->>'ok' ok",[org,groups[0].id])).rows[0].ok,'true');
  console.log('Early intervention group, verification, privacy, idempotent creation and discard passed');
  const nextCode=(await db.query("select family_starter($1,'issue')->>'code' code",[id])).rows[0].code;
  assert.equal(await call({code:nextCode,stage:'acceptance',topics:[]}),409);
  assert.equal(await call({code:nextCode,stage:'transition',topics:['private']}),400);
  assert.equal(await call({code:nextCode,stage:'transition',topics:[]}),200);
  assert.deepEqual(payloads.at(-1).topics,['transition']);
  assert.deepEqual((await db.query("select family_starter($1,'read')->'topics' topics",[id])).rows[0].topics,['transition']);
  assert.equal(await call({code:nextCode,stage:'transition',topics:[]}),409);
  await db.query("select family_starter($1,'clear')",[id]);
  console.log('Provider practice verification, minimal invitation, stale stage refusal and one-use discharge task passed.');
  const en = JSON.parse(fs.readFileSync('FamilyBridge/src/locales/en/pro.json', 'utf8'));
  const t = (key) => key.split('.').reduce((obj, k) => obj[k], en);
  const shares = [];
  function mount(path, name, props, modules) {
    let runEffect;
    const states = new Map();
    let owner = name;
    let cursor = 0;
    const react = {
      useCallback(fn) { return fn; },
      useState(v) {
        if (!states.has(owner)) states.set(owner, []);
        const state = states.get(owner);
        const i = cursor++;
        if (i >= state.length) state.push(typeof v === 'function' ? v() : v);
        return [state[i], (next) => (state[i] = typeof next === 'function' ? next(state[i]) : next)];
      },
      useRef(v) {
        return react.useState({ current: v })[0];
      },
      useEffect(effect) {
        if (name === 'AssessmentInbox' || (owner === 'CareWorkspace' && !runEffect)) runEffect = effect;
      },
      createElement(type, props, ...children) {
        if (typeof type === 'function') {
          const parent = owner,
            next = cursor;
          owner = type;
          cursor = 0;
          try {
            return type(props);
          } finally {
            owner = parent;
            cursor = next;
          }
        }
        return { type, props, children: children.flat() };
      },
    };
    function component(file) {
      const js = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
        compilerOptions: { jsx: ts.JsxEmit.React, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
      }).outputText;
      const result = {};
      new Function('React', 'require', 'exports', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', js)(
        react,
        (s) => {
          if (s === './CareWorkspace') return {CareWorkspace:'careWorkspace'};
          if (s === '@/components/pro/InterventionGroups') return {InterventionGroups:'interventionGroups'};
          if (s === 'react') return react;
          if (s === 'expo-router' && name === 'Preparation') return {useFocusEffect: (fn) => {runEffect=fn;}};
          if (s === '@/lib/intervention') return component('FamilyBridge/src/lib/intervention.ts');
          if (s === 'react-native')
            return {
              Platform: { OS: 'ios' },
              Share: { share: async ({ message }) => shares.push(message) },
              AppState: { addEventListener: () => ({ remove() {} }) },
              Text: 'text',
              TextInput: 'input',
              View: 'view',
              TouchableOpacity: 'tap',
              StyleSheet: { create: (x) => x },
            };
          if (s === '../../lib/care-plan') return component('referralfit/src/lib/care-plan.ts');
          if (s === './family-starter') return component('referralfit/src/lib/family-starter.ts');
          if (s === '../../lib/family-starter') return component('referralfit/src/lib/family-starter.ts');
          if (s === '@/lib/starterTopics') return component('FamilyBridge/src/lib/starterTopics.ts');
          if (!(s in modules)) throw Error(s);
          return modules[s];
        },
        result,
        () => 1,
        () => {},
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
      effect: () => runEffect(),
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
  {
    const submitted=[];
    const mountIntake=(code,initial)=>mount('FamilyBridge/src/components/care/Preparation.tsx','Preparation',{},{
      '@/lib/pendingConnect':{readPendingConnect:async()=>code},
      '@/lib/coach':{askCoach:async()=>assert.fail('no AI without an explicit request')},
      '@/theme':{colors:{ink:'black'}},
      '@/lib/supabase':{supabase:{rpc:async(name,{p_action,p_input})=>{
        assert.equal(name,'preparation_room');
        assert.ok(!code);
        if(p_action==='read')return {data:initial};
        assert.equal(p_action,'baseline');
        submitted.push(p_input.answers);
        return {data:{mode:'self',answers:p_input.answers,started:new Date().toISOString(),history:[],checks:{},program:{},team:[]}};
      }}}
    });
    for(const [code,initial] of [['pending',{needIntake:true}],[null,null],[null,{mode:'guided'}]]){
      const blocked=mountIntake(code,initial);
      blocked.nodes();blocked.effect();await sync();
      assert.ok(!JSON.stringify(blocked.nodes()).includes('One response per family'));
    }
    const intake=mountIntake(null,{mode:'self',needIntake:true});
    intake.nodes();intake.effect();await sync();
    intake.press('More than once');
    assert.match(JSON.stringify(intake.nodes()),/Seek a professional interventionist/);
    for(let i=1;i<11;i++)intake.press('Never');
    intake.press('Submit once and see my plan');
    await sync();
    assert.equal(submitted.length,1);
    assert.equal(Object.keys(submitted[0]).length,11);
    assert.equal(submitted[0].limitTrust,'repeated');
    assert.match(JSON.stringify(intake.nodes()),/Seek a professional interventionist/);
    assert.ok(!JSON.stringify(intake.nodes()).includes('Submit once and see my plan'));
    assert.equal(fs.readFileSync('FamilyBridge/src/lib/intervention.ts','utf8'),fs.readFileSync('referralfit/src/lib/intervention.ts','utf8'));
    console.log('Mirrored questions, onboarding gates, eleven responses, recommendation and one-time intake UI passed.');
  }
  const submissions=[];
  const at='2026-12-20T19:30:00Z';
  const person={at,key:'f'.repeat(64),alias:'Helper',need:'money',strength:'asking',obstacle:'pressure',help:'pause',confidence:2,ai:false,
    history:[{at,need:'money',confidence:2,obstacle:'pressure',strength:'asking',help:'pause'},
      {at,need:'home',confidence:1,obstacle:'pressure',strength:'asking',help:'partner'},
      {at,need:'money',confidence:4,obstacle:'time',strength:'asking',help:'pause'}],
    work:[{stage:'money',due:'2026-12-19',done:null,late:true}]};
  const status={state:'attached',reference:'SAMPLE',aiAllowed:true,active:true,milestones:[{stage:'scheduled',at}]};
  const snapshot={asOf:at,since:at,expires:new Date(Date.now()+86400000).toISOString(),
    stages:[{stage:'money',done:1,total:2,late:1,due:'2026-12-19'}],people:[person,{...person,key:'b'.repeat(64),alias:'Other'}]};
  const workspace=mount('referralfit/src/app/components/CareWorkspace.tsx','CareWorkspace',
    {caseId,userId:rfUser,revision:1,onAttached:()=>{}},{
      '../theme':{COLORS:{}},'expo-crypto':{randomUUID:()=>crypto.randomUUID()},
      '../../lib/outreach-api':{},'../../lib/ai-assist-api':{},'../../lib/usage':{},'../../lib/ContentSafety':{},'../../lib/family-assessment':{},
      '../../lib/supabase':{supabase:{functions:{invoke:async(_,opts)=>{
        const body=opts.body;
        if(body.care==='propose') submissions.push(body);
        return {data:body.care==='status'?status:body.care==='report'?snapshot:{ok:true}};
      }}}}
    });
  workspace.nodes();
  const dispose=workspace.effect();
  await sync();
  workspace.press('Progress report');
  await sync();
  const reportText=JSON.stringify(workspace.nodes());
  assert.ok(reportText.indexOf('Family system')>=0 && reportText.indexOf('Individual support')>reportText.indexOf('Family system'));
  for(const label of ['Shared barrier','Priority shifted','Previously 4/5','same barrier','Support preference changed','Financial decisions']) assert.ok(reportText.includes(label),label);
  workspace.press('Plan support for Helper');
  const coaching=JSON.stringify(workspace.nodes());
  for(const label of ['Day 1','Day 3','Day 7','Manual planning only']) assert.ok(coaching.includes(label),label);
  assert.ok(!coaching.includes('Generate detailed coaching plan'));
  assert.equal(workspace.find('Send for private review').disabled,true);
  workspace.press('I confirm this focus');
  workspace.press('Send for private review');
  await sync();
  assert.equal(submissions.length,1);
  assert.equal(submissions[0].at,at);
  assert.equal(submissions[0].person,person.key);
  assert.ok(!/Helper|pressure|confidence|Previously|barrier/.test(JSON.stringify(submissions)));
  dispose();
  console.log('System before individuals, same-priority comparisons, private coaching, consent and current recipient passed.');
  const notices = [
    { error: { code: 'network' } },
    { data: [{ case_id: caseId, assessment_id: assessmentId, urgent: true, submitted_at: new Date().toISOString() }] },
    { error: { code: 'PGRST202' } },
  ];
  const dashboard = mount(
    'referralfit/src/app/components/AssessmentInbox.tsx',
    'AssessmentInbox',
    { app: { activeUserId: 'professional', cases: [] } },
    {
      '../theme': { COLORS: {} },
      '../../lib/supabase': { supabase: { rpc: async () => notices.shift() } },
    },
  );
  dashboard.nodes();
  let cleanup = dashboard.effect();
  await sync();
  dashboard.press('Tap to retry');
  cleanup();
  dashboard.nodes();
  cleanup = dashboard.effect();
  await sync();
  assert.match(JSON.stringify(dashboard.nodes()), /Priority review requested/);
  cleanup();
  cleanup = dashboard.effect();
  await sync();
  assert.deepEqual(dashboard.nodes(), []);
  cleanup();
  console.log('Inbox failure, retry, priority notice and standalone fallback passed.');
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
              if (method === 'unlink_referralfit') return { error: { message: 'offline' } };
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
      '../../lib/ContentSafety': { SafetyMenu: 'menu' },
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
  assert.ok(!JSON.stringify(transfer.nodes()).includes('Draft family recovery plan with AI'));
  await rfDb.exec(
    "update rf_exchange.provider_mailbox set verified_at=null,sent_at=null,window_start=now()-interval '2 hours'",
  );
  assert.ok(!JSON.stringify(transfer.nodes()).includes('Review FamilyBridge progress'));
  transfer.press('Disconnect progress');
  transfer.press('Confirm disconnect for this case');
  await sync();
  assert.match(JSON.stringify(transfer.nodes()), /Progress disconnected/);
  transfer.press('Check email verification');
  await sync();
  transfer.press('Email me a verification code');
  await sync();
  const entry = transfer.nodes().find((n) => n.props?.accessibilityLabel === 'Email verification code');
  assert.ok(entry);
  entry.props.onChangeText(inbox.at(-1));
  transfer.press('Verify email');
  await sync();
  assert.ok(!transfer.nodes().some((n) => n.props?.accessibilityLabel === 'Email verification code'));
  transfer.press('I have permission to prepare');
  transfer.press('Create or find FamilyBridge group');
  await sync();
  assert.equal(shares.length, 0);
  const tapShare = transfer.find('Share invitation').onPress;
  tapShare();
  tapShare();
  assert.ok(transfer.find('Hide invitation').disabled);
  await sync();
  assert.equal(shares.length, 1);
  assert.ok(shares[0].endsWith('https://familybridgeapp.com/connect/BRIDGE01'));
  assert.ok(![caseId, assessmentId, 'PRIVATE', issued].some((value) => shares[0].includes(value)));
  transfer.press('Hide invitation');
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
  assertPayload(payloads.at(-1), issued);
  assert.match(JSON.stringify(transfer.nodes()), /Draft delivered/);
  provider.press(t('starter.refresh'));
  await sync();
  assert.deepEqual(filled, []);
  provider.press(t('starter.tasks.money'));
  await sync();
  assert.deepEqual(filled, [t('starter.tasks.money')]);
  assert.deepEqual(actions, ['read', 'issue', 'read', 'read']);
  provider.press(t('starter.unlink'));
  provider.press(t('starter.unlinkConfirm'));
  await sync();
  assert.ok(!provider.nodes().some((node) => node.props?.title === t('starter.tasks.money')));
  assert.ok(provider.nodes().some((node) => node.children.includes(t('starter.error'))));
  provider.press(t('starter.refresh'));
  await sync();
  assert.ok(provider.find(t('starter.tasks.money')));
  provider.press(t('starter.clear'));
  await sync();
  assert.equal((await db.query('select count(*) n from fb_starter.drafts')).rows[0].n, 0);
  console.log(
    'Manual UI transfer without an AI key passed. Permission reset, one send, review, fill and clear verified.',
  );
  let counted = 0;
  const ai = mount(
    'referralfit/src/app/components/FamilyStarter.tsx',
    'FamilyStarter',
    {
      hasKey: true,
      userId: u,
      assessment: { id: assessmentId, caseId, answers: { contactName: 'PRIVATE', familyEnabling: 'yes' } },
    },
    {
      '../../lib/ContentSafety': { SafetyMenu: 'menu' },
      '../../lib/usage': {
        countUse(event) {
          assert.equal(event, 'ai_draft');
          counted++;
        },
      },
      '../../lib/outreach-api': { getAnthropicKey: async () => 'synthetic' },
      '../../lib/ai-assist-api': {
        invokeAssist: async (action, payload) => {
          assert.equal(action, 'family_starter');
          assert.deepEqual(payload, { candidates: ['boundaries', 'enabling', 'accountability'] });
          return { steps: [{ topic: 'boundaries', coaching: 'Question.' }] };
        },
      },
      '../../lib/family-assessment': { assessmentAlerts: () => [] },
      '../theme': { COLORS: {} },
      '../../lib/supabase': { supabase: {} },
    },
  );
  ai.press('Open FamilyBridge handoff');
  assert.equal(counted, 0);
  ai.press('Draft family recovery plan with AI');
  await sync();
  assert.equal(counted, 1);
  assert.match(JSON.stringify(ai.nodes()), /Question/);
  assert.ok(ai.find('Send draft').disabled);
  ai.press('Discard AI suggestions');
  assert.doesNotMatch(JSON.stringify(ai.nodes()), /Question/);
  const planCode = (await db.query("select family_starter($1,'issue')->>'code' code", [id])).rows[0].code;
  const topics = ['enabling', 'preparation', 'discharge', 'personal', 'accountability'];
  account.id = crypto.randomUUID();
  await rfDb.query("insert into auth.users values ($1,'provider@example.invalid',now())", [account.id]);
  assert.equal(await verifyMail('request'), 'sent');
  assert.equal(await verifyMail('verify', inbox.at(-1)), 'verified');
  assert.equal(await call({ code: planCode, topics }), 409);
  account.id = rfUser;
  assert.equal(await call({ code: planCode, topics }), 200);
  const plan = (await db.query("select family_starter($1,'read') result", [id])).rows[0].result;
  const removed = (await db.query("select dismiss_rf_task($1,'preparation',$2) result", [id, plan.expires])).rows[0]
    .result;
  assert.deepEqual(
    removed.topics,
    topics.filter((t) => t !== 'preparation'),
  );
  console.log('Optional AI review, usage, manual selection, discard, new topics and draft editing passed.');
  const issue = async (authorized = true) =>
    (await db.query("select manage_rf_progress($1,'issue',$2) result", [id, authorized])).rows[0].result.code;
  await assert.rejects(issue(false));
  const ask = async (progress, code, authorized = true) => {
    const res = await send(
      new Request('https://sender.local', {
        method: 'POST',
        headers: { authorization: 'Bearer ok' },
        body: JSON.stringify({ caseId, progress, code, authorized }),
      }),
    );
    const value = await res.json();
    assert.ok(!JSON.stringify(value).includes('PRIVATE'));
    assert.ok(!value.key);
    return { value, status: res.status };
  };
  // Reproduce the preview failure with two active practitioners in the same organization.
  const secondProvider = crypto.randomUUID(),
    secondStaff = crypto.randomUUID();
  await db.query("insert into auth.users(id,email,email_confirmed_at) values($1,'second@example.invalid',now())", [
    secondProvider,
  ]);
  await db.query('insert into org_staff(id,org_id,user_id) values($1,$2,$3)', [secondStaff, org, secondProvider]);
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [secondProvider]);
  const wrongDraft = (await db.query("select family_starter($1,'issue')->>'code' code", [id])).rows[0].code;
  const wrongProgress = await issue();
  assert.equal(await call({ code: wrongDraft }), 409);
  assert.notEqual((await ask('pair', wrongProgress)).value.connected, true);
  assert.equal(
    (await db.query('select count(*) as n from fb_starter.drafts where staff_id=$1 and topics is null', [secondStaff]))
      .rows[0].n,
    1,
  );
  assert.equal(
    (
      await db.query('select count(*) as n from fb_starter.progress where staff_id=$1 and paired_at is null', [
        secondStaff,
      ])
    ).rows[0].n,
    1,
  );
  await db.query('select unlink_referralfit()');
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [u]);
  assert.equal((await db.query('select count(*) as n from fb_starter.accounts where user_id=$1', [u])).rows[0].n, 1);
  console.log('Second active practitioner could not redirect a draft or progress grant. Codes stayed unused.');
  const grant = await issue();
  assert.equal((await ask('pair', grant, false)).status, 400);
  assert.equal((await ask(['read'])).status, 400);
  account.email = 'unrelated@example.invalid';
  assert.notEqual((await ask('pair', grant)).value.connected, true);
  account.email = email;
  await db.exec("update organizations set plan_until=now()-interval '5 days'");
  await assert.rejects(issue(), /Provider plan/);
  await assert.rejects(db.query("select dismiss_rf_task($1,'discharge',$2)", [id, plan.expires]), /Provider plan/);
  await assert.rejects(db.query("select family_starter($1,'read')", [id]), /Provider plan/);
  assert.notEqual((await ask('pair', grant)).value.connected, true);
  await db.exec("update organizations set plan_until=now()+interval '7 days'");
  assert.equal((await ask('pair', grant)).value.connected, true);
  const sentPair = payloads.at(-1);
  assert.equal(
    (await db.query("select exchange_rf_progress('pair',$1,$2,$3) v", [grant, sentPair.subject, sentPair.proof]))
      .rows[0].v,
    null,
  );
  assert.deepEqual(Object.keys(sentPair).sort(), ['progress', 'proof', 'subject', 'tag', 'token', 'version']);
  assert.equal(sentPair.version, 4);
  const addTask = (member, done, due) =>
    db.query(
      "insert into care_tasks(family_id,org_id,created_by_staff_id,title,done_at,due_day) select family_id,org_id,$2,'PRIVATE',$3,current_date+$4::int from family_links where id=$1",
      [id, member, done, due],
    );
  await addTask(staff, null, -1);
  await addTask(staff, new Date(), -1);
  await addTask(crypto.randomUUID(), null, -2);
  let summary = (await ask('read')).value;
  assert.deepEqual([summary.total, summary.completed, summary.overdue], [2, 1, 1]);
  assert.deepEqual(Object.keys(summary).sort(), ['asOf', 'completed', 'connected', 'expires', 'overdue', 'total']);
  const legitimate = payloads.at(-1);
  assert.equal(
    (
      await db.query("select exchange_rf_progress('read',$1,$2,$3) v", [
        legitimate.token,
        '0'.repeat(64),
        legitimate.proof,
      ])
    ).rows[0].v,
    null,
  );
  await db.exec('update care_tasks set done_at=now()');
  assert.equal((await ask('read')).value.completed, 2);
  await db.query("select manage_rf_progress($1,'stop',false)", [id]);
  assert.equal((await ask('read')).value.connected, false);
  assert.ok((await ask('pair', await issue())).value.connected);
  stopDuringRead = true;
  const interrupted = await ask('read');
  assert.equal(interrupted.status, 503);
  assert.ok(!('total' in interrupted.value));
  stopDuringRead = false;
  assert.deepEqual((await ask('read')).value, { connected: false });
  assert.ok((await ask('pair', await issue())).value.connected);
  interruptStop = true;
  assert.equal((await ask('stop')).status, 503);
  assert.equal((await ask('read')).status, 503);
  assert.equal(payloads.at(-1).progress, 'stop');
  interruptStop = false;
  assert.deepEqual((await ask('read')).value, { connected: false });
  assert.equal(payloads.at(-1).progress, 'stop');
  assert.equal((await ask('stop')).value.connected, false);
  assert.equal((await db.query('select count(*) n from fb_starter.progress')).rows[0].n, 0);
  assert.ok((await ask('pair', await issue())).value.connected);
  await db.exec("update family_links set scopes='{}'");
  assert.equal((await ask('read')).value.connected, false);
  await db.exec(`update family_links set scopes='{"plan":true}'`);
  assert.ok((await ask('pair', await issue())).value.connected);
  await db.exec("update organizations set plan_until=now()-interval '4 days'");
  assert.deepEqual((await ask('read')).value, { connected: false });
  await db.query("select manage_rf_progress($1,'stop',false)", [id]);
  await db.exec("update organizations set plan_until=now()+interval '7 days'");
  assert.ok((await ask('pair', await issue())).value.connected);
  await db.exec('update auth.users set email_confirmed_at=null');
  assert.deepEqual((await ask('read')).value, { connected: false });
  await assert.rejects(issue(), /Verify your email/);
  await db.exec('update auth.users set email_confirmed_at=now()');
  assert.ok((await ask('pair', await issue())).value.connected);
  await db.exec("update org_staff set status='pending'");
  assert.deepEqual((await ask('read')).value, { connected: false });
  await db.exec("update org_staff set status='active'");
  assert.ok((await ask('pair', await issue())).value.connected);
  await db.exec('select unlink_referralfit()');
  assert.deepEqual((await ask('read')).value, { connected: false });
  assert.equal((await db.query('select count(*) n from fb_starter.accounts')).rows[0].n, 0);
  assert.ok((await ask('pair', await issue())).value.connected);
  console.log('Verified email, account pinning, legacy rejection, grace, expiry, removal, unlink and re-pair passed.');
  // Exercise both production request handlers and both SQL stores, without a live provider or family.
  assert.equal(await call(early),200);
  const linked=(await db.query("select rf_groups($1,'list')->0->>'id' g",[org])).rows[0].g;
  assert.ok(linked);
  assert.ok((await db.query("select rf_groups($1,'attach',$2,$3) r",[org,linked,id])).rows[0].r?.ok);
  const providerCall=async(care,fields={})=>{
    const res=await send(new Request('https://sender.local',{method:'POST',headers:{authorization:'Bearer ok'},
      body:JSON.stringify({caseId,care,authorized:true,...fields})}));
    assert.equal(res.status,200,care);
    return res.json();
  };
  assert.equal(await call({care:'prepare',authorized:false}),400);
  assert.equal((await providerCall('prepare',{answers:{name:'Private'},checks:{letters:'confirmed'}})).state,'saved');
  const prepSnapshot=(await db.query("select preparation_room('read',$1)#>'{transfer,summary}' summary",[id])).rows[0].summary;
  assert.deepEqual(prepSnapshot,{safety:false,credibility:true,unknown:false,alignment:false,checks:{alignment:'confirmed'},event:'delayed'});
  const familyUser=crypto.randomUUID();
  await db.query("insert into family_members(family_id,user_id,name,role) select family_id,$1,'Fictional','parent' from family_links where id=$2",[familyUser,id]);
  await db.query("select set_config('request.jwt.claim.sub',$1,false)",[familyUser]);
  assert.ok((await db.query("select rf_member_plan($1,'allow',$2) r",[id,linked])).rows[0].r.ok);
  const ticket=await providerCall('invite',{contact:contactId,job:'transport'});
  assert.ok(!JSON.stringify(payloads.at(-1)).includes(contactId));
  const pendingTicket=(await providerCall('status')).invitations[0];
  assert.equal(pendingTicket.revision,ticket.revision);
  assert.ok(!JSON.stringify(pendingTicket).includes(ticket.code));
  assert.ok((await providerCall('sent',{contact:contactId,revision:pendingTicket.revision})).ok);
  const state=await providerCall('status');
  assert.equal(state.invitations[0].contact,contactId);
  assert.equal(state.invitations[0].state,'sent');
  assert.equal(state.invitations[0].slot,undefined);
  assert.ok((await providerCall('cancel',{contact:contactId,revision:ticket.revision})).ok);
  const reflection={consent:true,alias:'Contributor',need:'support',obstacle:'pressure',strength:'asking',help:'written',confidence:2};
  assert.ok((await db.query("select rf_member_plan($1,'checkin',$2,$3) r",[id,linked,JSON.stringify(reflection)])).rows[0].r.ok);
  const fresh=await providerCall('report');
  assert.equal(fresh.people.length,1);
  assert.equal(fresh.stages.length,0);
  const step={stage:'support',days:3,person:fresh.people[0].key,at:fresh.people[0].at,request:crypto.randomUUID(),
    title:'Check in',detail:'Choose one time to talk.'};
  assert.ok((await providerCall('propose',step)).ok);
  await db.query("select set_config('request.jwt.claim.sub',$1,false)",[u]);
  assert.equal((await db.query('select rf_plan_notices($1) n',[org])).rows[0].n[0].waiting,1);
  assert.ok((await db.query("select rf_plan_review($1,'approve',$2,$3) r",[id,step.request,JSON.stringify({...step,confirmed:true})])).rows[0].r.ok);
  const finalReport=await providerCall('report');
  assert.equal(finalReport.people[0].work[0].stage,'support');
  assert.equal(finalReport.stages[0].total,1);
  assert.ok(!JSON.stringify(finalReport).includes(step.detail));
  assert.equal((await ask('read')).value.total,1);
  console.log('Linked plan across both handlers passed. Invitation, participant feedback, provider confirmation and scoped report verified.');
  await rfDb.exec('delete from org_members');
  assert.equal((await rfDb.query('select count(*) n from rf_progress_connections')).rows[0].n, 0);
  const lateInsert = () =>
    rfDb.query(
      "insert into rf_progress_connections(case_id,owner_id,org_id,expires,transfer_key) values($1,$2,$3,now()+interval '1 day','late')",
      [caseId, rfUser, rfOrg],
    );
  await assert.rejects(lateInsert(), /Case access changed/);
  await rfDb.query('insert into org_members values($1,$2)', [rfUser, rfOrg]);
  assert.ok((await ask('pair', await issue())).value.connected);
  await rfDb.exec("update cases set status='closed'");
  await assert.rejects(lateInsert(), /Case access changed/);
  assert.equal((await rfDb.query('select count(*) n from rf_progress_connections')).rows[0].n, 0);
  console.log(
    'Separate databases passed: permission, pairing, replay, private counts, updates, revocation on both sides, scope changes and closed cases.',
  );
} catch (e) {
  console.log(e.stack, e.where, e.detail);
  process.exitCode = 1;
} finally {
  await rfDb.close();
  await db.close();
}
