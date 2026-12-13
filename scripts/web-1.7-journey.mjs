// Release 1.7 in the browser: the web app (the same Expo code as the iPhone
// app, exported for the web) at the desktop layout, against the local
// Supabase stack. Covers practice roles, releases, the shared case team,
// discharge handoffs, outcome reports, case referrals, Find programs'
// "Search in", and payments vs. the Staff quote.
//
//   node scripts/web-1.7-journey.mjs
//
// Takes the shared local-DB lock (/tmp/rf-localdb.lock, as ~/repos/rf-dbtest.sh
// does), starts
// `expo start --web` on port 3320 (or reuses one already there), seeds what
// each feature needs with the service role, and drives Chromium at 1440x960.
// Fails on uncaught page errors and React "same key" errors.
// REFERRALFIT_TEST_WORKDIR selects a disposable stack. Reset only with REFERRALFIT_JOURNEY_RESET=1.
// REFERRALFIT_JOURNEY_ONLY=roles,releases,... runs only those sections.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createClient } from '@supabase/supabase-js';
import { chromium } from 'playwright-core';

// ─── The shared local database ──────────────────────────────────────────────
const workdir = process.env.REFERRALFIT_TEST_WORKDIR;
const stack = workdir ? ['--workdir', workdir] : [];
const LOCK = '/tmp/rf-localdb.lock';
let lockHeld = false;
async function takeLock() {
  for (let attempt = 0; attempt < 360; attempt++) {
    try {
      mkdirSync(LOCK);
      writeFileSync(`${LOCK}/owner`, `${process.cwd()} web-1.7-journey ${process.pid}\n`);
      lockHeld = true;
      return;
    } catch {
      if (attempt === 0) {
        let owner = '';
        try { owner = readFileSync(`${LOCK}/owner`, 'utf8').trim(); } catch { /* gone meanwhile */ }
        console.log(`waiting for local DB lock held by: ${owner}`);
      }
      await sleep(5000);
    }
  }
  throw new Error('Timed out waiting for the local DB lock');
}
function releaseLock() {
  if (lockHeld) rmSync(LOCK, { recursive: true, force: true });
  lockHeld = false;
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { releaseLock(); process.exit(130); });

await takeLock();
const servers = [];
let browser;
try {
  if (process.env.REFERRALFIT_JOURNEY_RESET === '1' && process.env.REFERRALFIT_JOURNEY_NO_RESET !== '1') {
    console.log('Resetting the local database to this checkout\'s migrations...');
    execFileSync('supabase', ['db', 'reset', '--local', ...stack], { stdio: ['ignore', 'ignore', 'inherit'] });
  }
  await journey();
} finally {
  await browser?.close().catch(() => undefined);
  for (const server of servers) server.kill('SIGTERM');
  releaseLock();
}

async function journey() {
  const config = JSON.parse(execFileSync('supabase', ['status', '-o', 'json', ...stack], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
  assert.ok(['http://127.0.0.1:55421', 'http://127.0.0.1:57421'].includes(config.API_URL), 'Run against a disposable local stack');
  const key = config.PUBLISHABLE_KEY || config.ANON_KEY;
  const auth = { persistSession: false, autoRefreshToken: false };
  const admin = createClient(config.API_URL, config.SERVICE_ROLE_KEY, { auth });
  const appOrigin = 'http://localhost:3320';
  const only = new Set((process.env.REFERRALFIT_JOURNEY_ONLY || '').split(',').map((item) => item.trim()).filter(Boolean));
  const runs = (section) => !only.size || only.has(section);
  const results = [];

  function data(result) {
    if (result.error) throw result.error;
    return result.data;
  }
  const dayOffset = (days) => {
    const date = new Date();
    date.setDate(date.getDate() + days);
    return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
  };
  const run = randomUUID().slice(0, 8);

  async function makeUser(tag, displayName, orgName) {
    const email = `web17-${tag}-${run}@example.test`;
    const password = randomUUID() + 'aA1!';
    const { user } = data(await admin.auth.admin.createUser({ email, password, email_confirm: true }));
    const client = createClient(config.API_URL, key, { auth });
    data(await client.auth.signInWithPassword({ email, password }));
    const member = data(await admin.from('org_members').select('org_id').eq('user_id', user.id).single());
    data(await admin.from('org_members').update({ display_name: displayName }).eq('user_id', user.id));
    if (orgName) data(await admin.from('orgs').update({ name: orgName }).eq('id', member.org_id));
    return { id: user.id, email, password, client, orgId: member.org_id, name: displayName };
  }

  // ─── Seed ─────────────────────────────────────────────────────────────────
  const owner = await makeUser('owner', 'Hal Owner', 'Harbor Interventions');
  const teammate = await makeUser('staff', 'Sam Teammate', null);
  // Directory entries are shared across test workspaces, including earlier runs.
  const birchName = 'Birch Therapy ' + run;
  const birch = await makeUser('birch', 'Ben Birch', birchName);
  const director = await makeUser('director', 'Dana Director', null);

  const listing = { cedar: randomUUID(), birch: randomUUID() };
  data(await admin.from('global_partners').insert([
    { id: listing.cedar, name: 'Admissions', organization: 'Cedar House', types: ['Inpatient'], city: 'Bend', state: 'OR', status: 'active', verified_at: new Date().toISOString() },
    { id: listing.birch, name: 'Ben Birch', organization: birchName, types: ['Therapist'], city: 'Salem', state: 'OR', status: 'active', verified_at: new Date().toISOString(), owner_org_id: birch.orgId },
  ]));
  data(await admin.from('center_members').insert({ user_id: director.id, global_partner_id: listing.cedar, role: 'director', joined_via: 'claim' }));

  const partner = { cedar: randomUUID(), lonestar: randomUUID(), summit: randomUUID() };
  const ownedBy = { owner_id: owner.id, org_id: owner.orgId };
  data(await admin.from('partners').insert([
    { id: partner.cedar, ...ownedBy, name: 'Admissions', organization: 'Cedar House', types: ['Inpatient'], city: 'Bend', state: 'OR', global_partner_id: listing.cedar },
    { id: partner.lonestar, ...ownedBy, name: 'Intake', organization: 'Lone Star Recovery', types: ['Inpatient'], city: 'Austin', state: 'TX' },
    { id: partner.summit, ...ownedBy, name: 'Dana Fox', organization: 'Summit EAP', types: ['Therapist'], city: 'Portland', state: 'OR' },
  ]));

  const kase = { rivera: randomUUID(), kim: randomUUID(), lopez: randomUUID(), nguyen: randomUUID(), patel: randomUUID(), ortiz: randomUUID() };
  const titles = { rivera: 'Rivera family', kim: 'Kim family', lopez: 'Lopez family', nguyen: 'Nguyen family', patel: 'Patel family', ortiz: 'Ortiz family' };
  data(await admin.from('cases').insert(Object.entries(kase).map(([name, id]) => ({
    id, ...ownedBy, title: titles[name], status: name === 'rivera' ? 'consult' : name === 'ortiz' ? 'intervention' : 'placed',
  }))));
  const contact = { jordan: randomUUID(), maria: randomUUID() };
  data(await admin.from('case_contacts').insert([
    { id: contact.jordan, ...ownedBy, case_id: kase.rivera, name: 'Jordan Rivera', relationship: 'self', phone: '5035550101', is_primary: false },
    { id: contact.maria, ...ownedBy, case_id: kase.rivera, name: 'Maria Rivera', relationship: 'mother', phone: '5035550102', is_primary: true },
  ]));
  const referral = { kim: randomUUID(), lopez: randomUUID(), nguyen: randomUUID(), patel: randomUUID(), ortiz: randomUUID() };
  const placed = (name, extra) => ({
    id: referral[name], ...ownedBy, partner_id: partner.cedar, direction: 'outbound', referred_on: dayOffset(-40), client_label: titles[name].slice(0, 1) + 'F',
    outcome: 'Placed', admitted: true, admitted_on: dayOffset(-35), case_id: kase[name], ...extra,
  });
  data(await admin.from('referrals').insert([
    placed('kim'), placed('lopez'), placed('nguyen'), placed('patel'),
    placed('ortiz', { admitted: null, admitted_on: null, referred_on: dayOffset(-3) }),
  ]));

  // The program (Cedar House's Director) sends three handoffs and plans one discharge.
  const handoff = (type) => ({
    id: randomUUID(),
    discharged_on: dayOffset(-1),
    discharge_type: type,
    next_level_of_care: 'Sober living',
    next_provider: 'Harbor Sober Living, Bend',
    aftercare_plan: `Aftercare for ${type}: IOP three evenings a week, weekly therapy.`,
    appointments: [{ on: dayOffset(3), with: 'Dr. Lee, outpatient psychiatry' }],
    family_recommendations: 'Join the family group on Thursdays.',
    contact_name: 'Dana, Admissions',
    contact_phone: '(541) 555-0100',
    release_attested: true,
  });
  data(await director.client.rpc('send_discharge_handoff', { p_referral_id: referral.kim, p_handoff: handoff('completed') }));
  data(await director.client.rpc('send_discharge_handoff', { p_referral_id: referral.lopez, p_handoff: handoff('ama') }));
  data(await director.client.rpc('send_discharge_handoff', { p_referral_id: referral.nguyen, p_handoff: handoff('administrative') }));
  data(await director.client.rpc('set_planned_discharge', { p_referral_id: referral.patel, p_planned_on: dayOffset(2) }));
  console.log('Seeded: practice, partners, six cases, three discharge handoffs, one planned discharge.');

  // ─── The web app ──────────────────────────────────────────────────────────
  const reuse = await fetch(appOrigin, { signal: AbortSignal.timeout(3000) }).then((response) => { void response.body?.cancel(); return response.ok; }).catch(() => false);
  if (!reuse) {
    const server = spawn(process.execPath, [resolve('node_modules/expo/bin/cli'), 'start', '--web', '--localhost', '--port', '3320', '--max-workers', '2'], {
      env: { ...process.env, CI: '1', BROWSER: 'none', EXPO_OFFLINE: '1', EXPO_PUBLIC_SUPABASE_URL: config.API_URL, EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: key },
      stdio: 'inherit',
    });
    servers.push(server);
    for (let attempt = 0; ; attempt++) {
      assert.equal(server.exitCode, null, 'Could not start the Expo web server');
      assert.ok(attempt < 360, 'Timed out starting the Expo web server');
      const response = await fetch(appOrigin, { signal: AbortSignal.timeout(3000) }).catch(() => null);
      if (response) { await response.body?.cancel(); if (response.ok) break; }
      await sleep(500);
    }
  }

  browser = await chromium.launch(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : { channel: 'chrome' });
  const viewport = { width: 1440, height: 960 };
  const pageErrors = [];
  const openPages = [];

  async function openApp(user, label) {
    const context = await browser.newContext({ viewport });
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: appOrigin });
    // No browser share sheet: Share falls back to a copy, the same on every machine.
    await context.addInitScript(() => { try { Object.defineProperty(Navigator.prototype, 'share', { value: undefined, configurable: true }); } catch { /* ignore */ } });
    const page = await context.newPage();
    openPages.push({ page, label });
    page.setDefaultTimeout(45_000);
    page.on('pageerror', (error) => pageErrors.push(`${label}: ${error.message}`));
    page.on('console', (message) => {
      if (message.type() !== 'error') return;
      const text = message.text();
      if (text.includes('two children with the same key')) pageErrors.push(`${label}: Duplicate list key: ${text.slice(0, 200)}`);
      if (process.env.REFERRALFIT_JOURNEY_VERBOSE === '1') console.error(`${label} console:`, text.replace(/eyJ[A-Za-z0-9._-]+/g, '[token]').slice(0, 300));
    });
    // Nothing leaves the machine.
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      return ['127.0.0.1', 'localhost'].includes(url.hostname) || url.protocol === 'data:' || url.protocol === 'blob:' ? route.continue() : route.abort();
    });
    await page.goto(appOrigin);
    await page.getByPlaceholder('you@yourpractice.com').fill(user.email);
    await page.getByPlaceholder('Your password').fill(user.password);
    await page.getByPlaceholder('Your password').press('Enter');
    await page.getByText('Got it', { exact: true }).click();
    return page;
  }

  const text = (page, value) => page.getByText(value, { exact: true });
  const button = (page, name) => page.getByRole('button', { name, exact: true });
  const dialog = (page, title) => page.getByRole('alert', { name: title, exact: true });
  async function answer(page, title, choice) {
    const box = dialog(page, title);
    await box.waitFor();
    await box.getByRole('button', { name: choice, exact: true }).click();
    await box.waitFor({ state: 'detached' });
  }
  async function until(what, check, tries = 60) {
    for (let attempt = 0; attempt < tries; attempt++) {
      if (await check()) return;
      await sleep(250);
    }
    assert.fail(`Timed out waiting for: ${what}`);
  }
  async function tab(page, name) {
    await page.getByRole('tab', { name, exact: true }).click();
  }
  async function openCase(page, title) {
    await tab(page, 'Cases');
    // Wait for the initial timeline before checking existing entries.
    const timelineRead = page.waitForResponse((response) => response.url().includes('/rest/v1/case_events?') && response.request().method() === 'GET', { timeout: 30_000 }).catch(() => null);
    await text(page, title).first().click();
    await text(page, 'Case file').waitFor();
    await timelineRead;
    await sleep(300);
  }
  async function closeCase(page) {
    await page.getByLabel('Close case file', { exact: true }).click();
    await text(page, 'Case file').waitFor({ state: 'detached' });
  }
  async function openSettings(page) {
    await button(page, 'Workspace and settings').first().click();
    await text(page, 'Members').waitFor();
  }
  async function closeSettings(page) {
    await button(page, 'Close workspace').click();
    await text(page, 'Members').waitFor({ state: 'detached' });
  }
  async function noOverflow(page, where) {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `No horizontal overflow: ${where}`);
  }
  async function section(name, body) {
    if (!runs(name)) return;
    console.log(`\n── ${name}`);
    try {
      await body();
      results.push(`PASS ${name}`);
      console.log(`PASS ${name}`);
    } catch (error) {
      results.push(`FAIL ${name}: ${(error && error.message) || error}`);
      console.error(`FAIL ${name}:`, error);
      for (const { page, label } of openPages) {
        if (page.isClosed()) continue;
        const alerts = await page.getByRole('alert').allInnerTexts().catch(() => []);
        if (alerts.length) console.error(`${label} dialogs:`, alerts.join(' | '));
        if (process.env.REFERRALFIT_JOURNEY_SHOTS) await page.screenshot({ path: `${process.env.REFERRALFIT_JOURNEY_SHOTS}/${name}-${label}.png` }).catch(() => undefined);
      }
      throw error;
    }
  }

  const ownerPage = await openApp(owner, 'owner');
  let teamPage = null;

  // ─── 1. Practice roles ──────────────────────────────────────────────────
  await section('roles', async () => {
    // Owner: invite code (the browser has no share sheet: it is copied).
    await openSettings(ownerPage);
    await text(ownerPage, 'Owner · Everything, including billing and ownership').waitFor();
    await button(ownerPage, 'Create invite code').click();
    await answer(ownerPage, 'Copied', 'OK');
    const invite = data(await admin.from('org_invites').select('code').eq('org_id', owner.orgId).is('accepted_by', null).single());
    await text(ownerPage, invite.code).waitFor();
    assert.match(await ownerPage.evaluate(() => navigator.clipboard.readText()), new RegExp(invite.code));

    // The teammate joins with the code (Staff).
    teamPage = await openApp(teammate, 'teammate');
    await openSettings(teamPage);
    await teamPage.getByPlaceholder('Invite code').fill(invite.code);
    await button(teamPage, 'Join').click();
    await answer(teamPage, 'Join this practice?', 'Join');
    await until('teammate joined as Staff', async () => {
      const row = data(await admin.from('org_members').select('org_id,role').eq('user_id', teammate.id).single());
      return row.org_id === owner.orgId && row.role === 'member';
    });
    teammate.orgId = owner.orgId;

    // Owner: the team list shows the new Staff member; make them an admin.
    await closeSettings(ownerPage);
    await openSettings(ownerPage);
    await text(ownerPage, 'Staff · Cases, leads and quotes; no payments').waitFor();
    await button(ownerPage, 'Change Sam Teammate').click();
    await answer(ownerPage, 'Sam Teammate', 'Make admin');
    await until('teammate is admin', async () => data(await admin.from('org_members').select('role').eq('user_id', teammate.id).single()).role === 'admin');
    await text(ownerPage, 'Admin · Cases, payments and the team').waitFor();

    // Owner: a second code, cancelled (revoke_org_invite).
    await button(ownerPage, 'Create invite code').click();
    await answer(ownerPage, 'Copied', 'OK');
    const spare = data(await admin.from('org_invites').select('id,code').eq('org_id', owner.orgId).is('accepted_by', null).gt('expires_at', new Date().toISOString()).single());
    await button(ownerPage, `Cancel invite code ${spare.code}`).click();
    await answer(ownerPage, 'Cancel this invite code?', 'Cancel code');
    await until('invite cancelled', async () => new Date(data(await admin.from('org_invites').select('expires_at').eq('id', spare.id).single()).expires_at) <= new Date());
    await text(ownerPage, spare.code).waitFor({ state: 'detached' });

    // Owner: the per-person view.
    await ownerPage.getByRole('switch', { name: 'Show work by person' }).click();
    await until('per-person view on', async () => data(await admin.from('orgs').select('per_person_view').eq('id', owner.orgId).single()).per_person_view === true);
    await text(ownerPage, 'Work by person').waitFor();
    await ownerPage.getByRole('radio', { name: 'Last 7 days' }).click();
    await text(ownerPage, 'Sam Teammate').last().waitFor();
    await closeSettings(ownerPage);

    // Admin: renames the practice and sets the first-call target.
    await teamPage.reload();
    await openSettings(teamPage);
    await text(teamPage, 'Admin · Cases, payments and the team').first().waitFor();
    await button(teamPage, 'Rename').click();
    await teamPage.locator('input[maxlength="120"]').fill('Harbor Interventions West');
    await button(teamPage, 'Save').first().click();
    await until('practice renamed by the admin', async () => data(await admin.from('orgs').select('name').eq('id', owner.orgId).single()).name === 'Harbor Interventions West');
    // The target button stays disabled until the rename finishes.
    await text(teamPage, 'Harbor Interventions West').waitFor();
    await until('workspace screen idle', () => button(teamPage, 'Create invite code').isEnabled());
    await teamPage.getByRole('button', { name: /^First-call target \d+ minutes$/ }).click();
    await teamPage.getByLabel('First-call target in minutes', { exact: true }).fill('20');
    await button(teamPage, 'Save').first().click();
    await until('target saved by the admin', async () => data(await admin.from('orgs').select('lead_response_target_minutes').eq('id', owner.orgId).single()).lead_response_target_minutes === 20);
    await text(teamPage, 'Work by person').waitFor();
    await closeSettings(teamPage);
    await tab(teamPage, 'Cases');
    await button(teamPage, 'Open business dashboard').waitFor();

    // Owner: back to Staff.
    await openSettings(ownerPage);
    await button(ownerPage, 'Change Sam Teammate').click();
    await answer(ownerPage, 'Sam Teammate', 'Make staff');
    await until('teammate is staff', async () => data(await admin.from('org_members').select('role').eq('user_id', teammate.id).single()).role === 'member');
    await closeSettings(ownerPage);

    // Staff: no Business, no payments; sees and edits the quote.
    await teamPage.reload();
    await tab(teamPage, 'Cases');
    await text(teamPage, titles.rivera).first().waitFor();
    assert.equal(await button(teamPage, 'Open business dashboard').count(), 0, 'Staff: no Business button');
    await openCase(teamPage, titles.rivera);
    await text(teamPage, 'Fee quote').waitFor();
    assert.equal(await text(teamPage, 'Record another payment').count(), 0, 'Staff: no Record another payment');
    assert.equal(await button(teamPage, 'Add another payment').count(), 0, 'Staff: no Add payment');
    const quote = teamPage.getByPlaceholder('$0');
    assert.equal(await quote.count(), 1, 'Staff: the quote field only (no Paid field)');
    await quote.fill('5000');
    await quote.press('Tab');
    await until('Staff quote saved', async () => data(await admin.from('cases').select('quoted_amount').eq('id', kase.rivera).single()).quoted_amount === 5000);
    await text(teamPage, 'Fee quote: $5,000').waitFor();
    await closeCase(teamPage);
    await text(teamPage, '$5,000 quoted').first().waitFor();
    await openSettings(teamPage);
    await text(teamPage, 'Staff · Cases, leads and quotes; no payments').first().waitFor();
    assert.equal(await button(teamPage, 'Rename').count(), 0, 'Staff: no Rename');
    assert.equal(await text(teamPage, 'Create invite code').count(), 0, 'Staff: no invite');
    assert.equal(await text(teamPage, 'Work by person').count(), 0, 'Staff: no per-person view');
    await closeSettings(teamPage);
    await noOverflow(teamPage, 'Staff cases');
  });

  // ─── 8. Payments as the owner (and the Staff view of them) ─────────────
  await section('payments', async () => {
    await ownerPage.reload();
    await openCase(ownerPage, titles.rivera);
    await text(ownerPage, 'Payments').waitFor();
    await button(ownerPage, 'Add another payment').click();
    await ownerPage.getByLabel('PAYMENT AMOUNT *', { exact: true }).fill('1500');
    await ownerPage.getByLabel('WHAT WAS THIS FOR? (OPTIONAL)', { exact: true }).fill('Deposit');
    await text(ownerPage, 'Add $1,500').click();
    await until('payment recorded', async () => data(await admin.from('case_payments').select('paid_amount').eq('case_id', kase.rivera).maybeSingle())?.paid_amount === 1500);
    // The Paid field (save_case_payment).
    const paid = ownerPage.getByPlaceholder('$0').nth(1);
    await paid.waitFor();
    assert.equal(await paid.inputValue(), '1500');
    await paid.fill('2000');
    await paid.press('Tab');
    await until('paid saved', async () => data(await admin.from('case_payments').select('paid_amount').eq('case_id', kase.rivera).single()).paid_amount === 2000);
    // The status picker: a list of choices in the browser dialog.
    await ownerPage.getByText('partial', { exact: true }).or(ownerPage.getByText('quoted', { exact: true })).first().click();
    await answer(ownerPage, 'Payment status', 'deposit');
    await until('status saved', async () => data(await admin.from('case_payments').select('payment_status').eq('case_id', kase.rivera).single()).payment_status === 'deposit');
    await closeCase(ownerPage);
    await text(ownerPage, '$2,000 paid').first().waitFor();
    // Staff never see the payment.
    if (teamPage) {
      await teamPage.reload();
      await openCase(teamPage, titles.rivera);
      await text(teamPage, 'Fee quote').waitFor();
      assert.equal(await teamPage.getByText(/\$1,500|\$2,000/).count(), 0, 'Staff: no paid amounts on the case file');
      await closeCase(teamPage);
    }
  });

  // ─── 2. Releases of information ─────────────────────────────────────────
  await section('releases', async () => {
    await openCase(ownerPage, titles.rivera);
    await text(ownerPage, 'No releases recorded. Add one when the client or a family member signs a release of information.').waitFor();
    // The client's release to Birch Therapy's Directory listing.
    await button(ownerPage, 'Add a release').click();
    await text(ownerPage, 'New release').waitFor();
    await button(ownerPage, 'Jordan Rivera (self)').click();
    assert.equal(await ownerPage.getByRole('switch', { name: 'The client signed this release' }).isChecked(), true, 'picking the client turns client-signed on');
    await button(ownerPage, 'Directory').click();
    await ownerPage.getByLabel('Search the Directory', { exact: true }).fill(birchName);
    await button(ownerPage, birchName + ' · Salem, OR').click();
    await text(ownerPage, 'Picked: ' + birchName).waitFor();
    await button(ownerPage, 'Attendance and participation').click();
    await button(ownerPage, 'Progress').click();
    await ownerPage.getByLabel('PURPOSE', { exact: true }).fill('Coordinate care with the family therapist');
    await ownerPage.getByLabel('EXPIRES ON (YYYY-MM-DD)', { exact: true }).fill(dayOffset(180));
    await button(ownerPage, 'On paper').click();
    await text(ownerPage, 'Save release').click();
    await text(ownerPage, birchName).first().waitFor();
    await text(ownerPage, 'Active').first().waitFor();
    await text(ownerPage, 'Purpose: Coordinate care with the family therapist').waitFor();
    const saved = data(await admin.from('case_releases').select('id,client_signed,recipient_listing_id,share_attendance,share_progress,expires_on').eq('case_id', kase.rivera));
    assert.equal(saved.length, 1);
    assert.equal(saved[0].client_signed, true);
    assert.equal(saved[0].recipient_listing_id, listing.birch);
    assert.equal(saved[0].expires_on, dayOffset(180));
    // Edit it.
    await button(ownerPage, 'Edit the release for ' + birchName).click();
    await text(ownerPage, 'Edit release').waitFor();
    await ownerPage.getByLabel('PURPOSE', { exact: true }).fill('Coordinate care during treatment');
    await text(ownerPage, 'Save changes').click();
    await text(ownerPage, 'Purpose: Coordinate care during treatment').waitFor();
    // A mother's release to someone else, then revoked.
    await button(ownerPage, 'Add a release').click();
    await button(ownerPage, 'Maria Rivera (mother)').click();
    await button(ownerPage, 'Someone else').last().click();
    await ownerPage.getByLabel('NAME OR ORGANIZATION', { exact: true }).fill('Dr. Lee, Riverside Counseling');
    await button(ownerPage, 'Progress').click();
    await ownerPage.getByLabel('PURPOSE', { exact: true }).fill('Family sessions');
    await ownerPage.getByLabel('OR ENDS WHEN (EVENT OR CONDITION)', { exact: true }).fill('Discharge from treatment');
    await button(ownerPage, 'E-signature').click();
    await text(ownerPage, 'Save release').click();
    await text(ownerPage, 'Dr. Lee, Riverside Counseling').waitFor();
    await text(ownerPage, "Signed by a family member, not the client. The client's own release is needed to share the client's treatment information.").waitFor();
    await button(ownerPage, 'Revoke the release for Dr. Lee, Riverside Counseling').click();
    await ownerPage.getByLabel('HOW AND WHEN WAS IT REVOKED? (OPTIONAL)', { exact: true }).fill('Called and asked us to stop');
    await text(ownerPage, 'Revoke release').click();
    await answer(ownerPage, 'Revoke this release?', 'Revoke');
    await text(ownerPage, 'Revoked').first().waitFor();
    await ownerPage.getByText(/Revoked .* by you: Called and asked us to stop/).waitFor();
    await until('revocation saved', async () => data(await admin.from('case_releases').select('revoked_at').eq('case_id', kase.rivera).not('revoked_at', 'is', null)).length === 1);
    // The timeline has the entries.
    await ownerPage.getByText(/^Release on file: Jordan Rivera/).first().waitFor();
    await closeCase(ownerPage);
  });

  // ─── 3. Shared case team ────────────────────────────────────────────────
  await section('case-team', async () => {
    await openCase(ownerPage, titles.rivera);
    await text(ownerPage, 'Case team').waitFor();
    await button(ownerPage, 'Invite a practice to the case team').click();
    await button(ownerPage, 'Invite ' + birchName).click();
    await text(ownerPage, 'Invited').first().waitFor();
    await ownerPage.getByText(/^The team sees this case as:/).waitFor();
    await closeCase(ownerPage);

    // Birch Therapy's owner accepts and posts.
    const birchPage = await openApp(birch, 'birch');
    await tab(birchPage, 'Cases');
    await text(birchPage, 'SHARED WITH ME').waitFor();
    await birchPage.getByText(/Invited to the case team/).click();
    await text(birchPage, 'Join the case team').click();
    await text(birchPage, 'Harbor Interventions West (home practice)').or(text(birchPage, 'Harbor Interventions (home practice)')).first().waitFor();
    await button(birchPage, 'Attendance').click();
    await birchPage.getByRole('textbox', { name: /^Update for / }).fill('Attended both sessions this week.');
    await birchPage.getByText(/^Post to Harbor Interventions/).click();
    await text(birchPage, 'Attended both sessions this week.').waitFor();
    await birchPage.getByLabel('Close shared case', { exact: true }).click();
    await noOverflow(birchPage, 'Birch cases');

    // Home practice: On the team, the team's post in the timeline, a post back.
    await ownerPage.reload();
    await openCase(ownerPage, titles.rivera);
    await text(ownerPage, 'On the team').waitFor();
    await text(ownerPage, 'From ' + birchName + ' · Attendance').waitFor();
    await text(ownerPage, 'Attended both sessions this week.').waitFor();
    await button(ownerPage, 'Progress').last().click();
    await ownerPage.getByLabel('Update for the case team', { exact: true }).fill('Family meeting set for Friday.');
    await text(ownerPage, 'Post to the team').click();
    await text(ownerPage, 'To the case team · Progress').waitFor();
    const posts = data(await admin.from('case_team_posts').select('body').eq('case_id', kase.rivera));
    assert.deepEqual(posts.map((row) => row.body).sort(), ['Attended both sessions this week.', 'Family meeting set for Friday.']);
    await closeCase(ownerPage);
    await birchPage.context().close();
  });

  // ─── 6. Case referrals ──────────────────────────────────────────────────
  await section('case-referrals', async () => {
    await openCase(ownerPage, titles.rivera);
    await button(ownerPage, `Add a referral partner to ${titles.rivera}`).click();
    await ownerPage.getByRole('radio', { name: 'Partner: Summit EAP' }).click();
    await ownerPage.getByRole('radio', { name: /^Referred by this partner\./ }).click();
    await text(ownerPage, 'Add referral partner').click();
    await text(ownerPage, 'Referred by Summit EAP').first().waitFor();
    const linked = () => admin.from('referrals').select('id,direction,outcome').eq('case_id', kase.rivera).eq('partner_id', partner.summit);
    await until('referred-by saved', async () => data(await linked()).length === 1);
    assert.equal(data(await linked())[0].direction, 'inbound');
    // Edit: the direction stays; change the outcome.
    await ownerPage.getByRole('button', { name: /^Referred by Summit EAP, .* Tap to edit or remove\.$/ }).click();
    await text(ownerPage, 'Stays "Referred by". If you also referred the family to this partner, add that as its own referral partner.').waitFor();
    await button(ownerPage, 'Consulted').click();
    await text(ownerPage, 'Save changes').click();
    await until('outcome saved', async () => data(await linked())[0]?.outcome === 'Consulted');
    // Remove it.
    await ownerPage.getByRole('button', { name: /^Referred by Summit EAP, .* Tap to edit or remove\.$/ }).click();
    await button(ownerPage, 'Remove Referred by Summit EAP from this case').click();
    await answer(ownerPage, 'Remove this referral?', 'Remove');
    await until('referral removed', async () => data(await linked()).length === 0);
    await ownerPage.getByText(/^Removed: Referred by Summit EAP/).first().waitFor();
    // Referred to: Lone Star Recovery.
    await button(ownerPage, `Add a referral partner to ${titles.rivera}`).click();
    await ownerPage.getByLabel('Search your partners', { exact: true }).fill('Lone');
    await ownerPage.getByRole('radio', { name: 'Partner: Lone Star Recovery' }).click();
    await ownerPage.getByRole('radio', { name: /^Referred to this partner\./ }).click();
    await text(ownerPage, 'Add referral partner').click();
    await text(ownerPage, 'Referred to Lone Star Recovery').first().waitFor();
    await closeCase(ownerPage);
    // The lock messages: an admit answer, and a placement the program sees.
    await openCase(ownerPage, titles.kim);
    await ownerPage.getByRole('button', { name: /^Referred to Cedar House, .* Tap to see or add a note\.$/ }).click();
    await text(ownerPage, "It has an admit answer, so it stays on this case as it is: a program's discharge plan may be tied to it. The admit answer is recorded from Today. You can still add a note.").waitFor();
    await button(ownerPage, 'Back to case file').click();
    await closeCase(ownerPage);
    await openCase(ownerPage, titles.ortiz);
    await ownerPage.getByRole('button', { name: /^Referred to Cedar House, .* Tap to edit or remove\.$/ }).click();
    await text(ownerPage, 'The program sees this placement in ReferralFit, so it stays on this case. Change its outcome first if it was not a placement.').waitFor();
    await button(ownerPage, 'Back to case file').click();
    await closeCase(ownerPage);
  });

  // ─── 4. Discharge handoffs ──────────────────────────────────────────────
  await section('discharges', async () => {
    await tab(ownerPage, 'Home');
    await text(ownerPage, '🗓️ PLANNED DISCHARGES').waitFor();
    await ownerPage.getByRole('button', { name: new RegExp(`^${titles.patel}\\. Cedar House plans to discharge`) }).click();
    await text(ownerPage, 'Case file').waitFor();
    await ownerPage.getByText(/^Planned discharge: /).waitFor();
    await closeCase(ownerPage);
    const labels = { kim: 'Successful completion', lopez: 'AMA (left against medical advice)', nguyen: 'Administrative discharge' };
    for (const [name, label] of Object.entries(labels)) {
      await openCase(ownerPage, titles[name]);
      const card = ownerPage.getByLabel('Discharge', { exact: true });
      await card.getByText(new RegExp(`^${label.replace(/[()]/g, '\\$&')} · `)).waitFor();
      await card.getByText('Aftercare plan', { exact: true }).waitFor();
      await card.getByText('Dana, Admissions · (541) 555-0100', { exact: true }).waitFor();
      if (name === 'kim') {
        await card.getByText('Mark received', { exact: true }).click();
        await card.getByText(/^Received by you · /).waitFor();
        await until('handoff acknowledged', async () => Boolean(data(await admin.from('discharge_handoffs').select('received_at').eq('referral_id', referral.kim).single()).received_at));
      }
      await closeCase(ownerPage);
    }
  });

  // ─── 5. Outcome reports ─────────────────────────────────────────────────
  await section('outcomes', async () => {
    await tab(ownerPage, 'Referrals');
    await tab(ownerPage, 'Ledger');
    await button(ownerPage, 'Outcomes by program: where the people you referred ended up').click();
    await text(ownerPage, 'Where the people you referred ended up').waitFor();
    await text(ownerPage, 'Cedar House').first().waitFor();
    await ownerPage.getByText(/^\d+ sent · \d+.* admitted$/).first().waitFor();
    await text(ownerPage, 'Successful completion').first().waitFor();
    await text(ownerPage, 'Left early (AMA or administrative discharge)').first().waitFor();
    await button(ownerPage, 'All time').click();
    await button(ownerPage, 'Share these counts with Cedar House').click();
    await answer(ownerPage, 'Copied', 'OK');
    const shared = await ownerPage.evaluate(() => navigator.clipboard.readText());
    assert.match(shared, /Cedar House/);
    assert.doesNotMatch(shared, /Kim|Lopez|Nguyen|Patel|Ortiz/, 'no client names in the shared counts');
    await noOverflow(ownerPage, 'Outcomes by program');
    await button(ownerPage, 'Close outcomes by program').click();
    // The partner's own card.
    await tab(ownerPage, 'Directory');
    await text(ownerPage, 'Cedar House').first().click();
    const card = ownerPage.getByLabel('Placement outcomes', { exact: true });
    await card.getByText(/^\d+ sent · /).waitFor();
    await card.getByText('Left early (AMA or administrative discharge)', { exact: true }).waitFor();
    await ownerPage.getByLabel('Close partner profile', { exact: true }).click();
  });

  // ─── 7. Find programs: Search in ────────────────────────────────────────
  await section('search-in', async () => {
    await openCase(ownerPage, titles.rivera);
    await ownerPage.getByRole('button', { name: new RegExp(`^Find programs(: open the saved match)? for ${titles.rivera}$`) }).click();
    await button(ownerPage, 'SEARCH IN: All states').click();
    await text(ownerPage, 'Oregon').click();
    await text(ownerPage, 'Only programs in Oregon are shown.').waitFor();
    await text(ownerPage, 'Cedar House').first().waitFor();
    assert.equal(await text(ownerPage, 'Lone Star Recovery').count(), 0, 'Oregon hides the Texas program');
    await button(ownerPage, 'SEARCH IN: Oregon').click();
    await text(ownerPage, 'Texas').click();
    await text(ownerPage, 'Lone Star Recovery').first().waitFor();
    assert.equal(await ownerPage.locator('text="Cedar House"').count(), 0, 'Texas hides the Oregon program');
    await button(ownerPage, 'SEARCH IN: Texas').click();
    await text(ownerPage, 'All states').click();
    await text(ownerPage, 'Programs in every state are shown.').waitFor();
    await text(ownerPage, 'Cedar House').first().waitFor();
    await text(ownerPage, 'Lone Star Recovery').first().waitFor();
    await noOverflow(ownerPage, 'Find programs');
  });

  await noOverflow(ownerPage, 'owner, at the end');
  assert.deepEqual(pageErrors, [], 'No uncaught browser errors or duplicate list keys');
  console.log('\n' + results.join('\n'));
}
