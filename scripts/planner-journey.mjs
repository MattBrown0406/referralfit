// Run only against the disposable practice stack on 57421. No live AI, calendar or email credentials.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createClient } from '@supabase/supabase-js';
import { chromium } from 'playwright-core';

const config = JSON.parse(
  execFileSync(
    'supabase',
    [
      'status',
      '-o',
      'json',
      ...(process.env.REFERRALFIT_TEST_WORKDIR ? ['--workdir', process.env.REFERRALFIT_TEST_WORKDIR] : []),
    ],
    { encoding: 'utf8' },
  ),
);
assert.ok(
  config.API_URL === 'http://127.0.0.1:57421',
  'Run against a disposable local referent test stack',
);
const key = config.PUBLISHABLE_KEY || config.ANON_KEY;
const auth = { persistSession: false, autoRefreshToken: false };
const admin = createClient(config.API_URL, config.SERVICE_ROLE_KEY, { auth });
const practice = createClient(config.API_URL, key, { auth });
// Metro binds the address localhost resolves to, including ::1 on Ubuntu.
const appOrigin = 'http://localhost:3320';
const servers = [];

async function start(cwd, cli, args, env, origin) {
  const server = spawn(process.execPath, [resolve(cwd, cli), ...args], {
    cwd,
    env: { ...process.env, CI: '1', BROWSER: 'none', ...env },
    stdio: 'inherit',
  });
  servers.push(server);
  for (let attempt = 0; attempt < 120; attempt++) {
    assert.equal(server.exitCode, null, `Could not start ${origin}`);
    const response = await fetch(origin, { signal: AbortSignal.timeout(3000) }).catch(() => null);
    if (response) {
      await response.body?.cancel();
      if (response.ok) return;
    }
    await sleep(500);
  }
  throw new Error(`Timed out starting ${origin}`);
}

function data(result) {
  if (result.error) throw result.error;
  return result.data;
}

const id = randomUUID();
const email = `planner-${id}@example.test`;
const password = randomUUID() + 'aA1!';

let browser;
let signedIn = false;
let page;
try {
  data(await admin.auth.admin.createUser({ email, password, email_confirm: true }));
  data(await practice.auth.signInWithPassword({ email, password }));
  signedIn = true;
  data(await practice.from('cases').insert({ title: 'Test care plan', status: 'engaged' }));
  data(
    await practice
      .from('partners')
      .insert({ name: 'Partner One', organization: 'Mock Center', types: ['Inpatient'] }),
  );
  if (!process.env.PLANNER_RUNNING)
    await start(
      '.',
      'node_modules/expo/bin/cli',
      ['start', '--web', '--localhost', '--port', '3320', '--max-workers', '2'],
      {
        EXPO_OFFLINE: '1',
        EXPO_PUBLIC_SUPABASE_URL: config.API_URL,
        EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: key,
      },
      appOrigin,
    );
  browser = await chromium.launch({ channel: 'chrome' });
  const mobile = process.env.REFERRALFIT_TEST_LAYOUT === 'phone';
  page = await browser.newPage({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 960 },
    isMobile: mobile,
    hasTouch: mobile,
  });
  const errors = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text().slice(0, 150));
  });
  page.on('pageerror', (e) => errors.push(e.message));
  const btn = (name) => page.getByRole('button', { name, exact: true }).click();
  const txt = (name) => page.getByText(name, { exact: true }).first();
  const fill = (name, value) => page.getByLabel(name, { exact: true }).fill(value);
  const fits = async () =>
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  const tab = (name) => page.getByRole('tab', { name: new RegExp('^' + name + '( tab)?$') }).click();
  await page.goto(appOrigin, { timeout: 90000 });
  await page.getByPlaceholder('you@yourpractice.com').fill(email, { timeout: 90000 });
  await page.getByPlaceholder('Your password').fill(password);
  await page.getByPlaceholder('Your password').press('Enter');
  await txt('Got it').click();
  page.setDefaultTimeout(10500);
  const uid = data(await practice.auth.getUser()).user.id;
  await page.evaluate(
    (uid) => sessionStorage.setItem('referralfit.anthropicKey.v1.' + uid, 'sk-ant-' + 'x'.repeat(40)),
    uid,
  );
  const quarters = [];
  await page.route('**/functions/v1/ai-assist', (route) => {
    const payload = route.request().postDataJSON();
    assert.deepEqual(Object.keys(payload).sort(), ['action', 'anthropicKey', 'focus', 'quarter', 'year']);
    quarters.push(payload.quarter);
    return route.fulfill({
      json: {
        result: {
          events: [
            {
              title: 'Example meeting Q' + payload.quarter,
              start: '2027-01-01',
              end: '2027-01-02',
              place: 'Example',
              url: 'https://example.test/q' + payload.quarter,
              idea: 'Fixture',
            },
          ],
        },
      },
    });
  });
  await btn('Conferences');
  await btn('Discover');
  await btn('Search all of 2027 with AI');
  await page.getByText(/All four quarters searched/).waitFor();
  assert.deepEqual(quarters, [1, 2, 3, 4]);
  await btn('My shortlist');
  await txt('Hotel Polaris · Colorado Springs, CO').waitFor();
  await btn('I’m attending');
  await txt('2027 · 1 conference').waitFor();
  await btn('2028');
  await txt('2028 · 0 conferences').waitFor();
  assert.equal(await txt('Hotel Polaris · Colorado Springs, CO').count(), 0);
  await btn('2027');
  await txt('2027 · 1 conference').waitFor();
  await btn('Open agenda');
  await btn('Add meeting, speaker or topic');
  await btn('Link a partner: No linked partner');
  await txt('Partner One · Mock Center').click();
  await btn('Referrals');
  await btn('Improve our relationship');
  await fill('Agreed follow-up', 'Ask about admissions');
  await btn('Save to agenda');
  await txt('Mark attended / discussed').waitFor();
  await btn('Add meeting, speaker or topic');
  await btn('Speaker');
  await fill('Speaker and session', 'Presenter - Family support');
  await btn('Save to agenda');
  await txt('Presenter - Family support').waitFor();
  await btn('All conferences');
  await btn('Remove from my shortlist');
  await txt('2027 · 0 conferences').waitFor();
  await btn('I’m attending');
  await btn('Close planner');
  await btn('Conferences');
  await btn('Open agenda');
  await txt('Presenter - Family support').waitFor();
  await fits();
  await btn('Close planner');
  await btn('Conferences');
  await btn('Discover');
  await btn('Q4');
  await page.getByRole('button', { name: 'I’m attending', exact: true }).first().click();
  await btn('My shortlist');
  await txt('2027 · 2 conferences').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Open agenda' }).count(), 2);
  await btn('Close planner');
  console.log('All quarters, year filters, shortlist, partner, agenda and speaker passed');
  await btn('Appointments');
  await btn('New appointment');
  await btn('Appointment case: Select a case');
  await page.getByText('Test care plan', { exact: true }).last().click();
  await btn('Offer booking link');
  await btn('Weekly');
  await fill('Total sessions', '3');
  await btn('Save appointments');
  const get = page.getByRole('button', { name: 'Get booking link' });
  await get.first().waitFor();
  assert.equal(await get.count(), 3);
  await get.first().click();
  const url = await page.getByText(/^http:\/\/localhost:3320\/#appointment=/).innerText();
  const family = await browser.newPage();
  await family.goto(url);
  await family.getByText('Book this time', { exact: true }).click({ timeout: 15000 });
  await family.getByText('Appointment confirmed', { exact: true }).waitFor();
  assert.ok(!(await family.locator('body').innerText()).includes('Test care plan'));
  await family.close();
  await page.getByRole('button', { name: 'Refresh', exact: true }).last().click();
  await page
    .getByText(/ · Confirmed$/)
    .first()
    .waitFor();
  await fits();
  await btn('Close planner');
  console.log('Recurring appointments and private booking passed');
  await tab('Cases');
  await txt('Test care plan').click();
  await btn('Set up plan');
  await btn('Enable for this case');
  await btn('Peer support check-ins');
  await btn('Add goal');
  await btn('Family');
  await btn('Family support meetings');
  await btn('Add goal');
  const record = page.getByRole('button', { name: 'Record progress' });
  await record.last().click();
  await fill('Current total', '2');
  await btn('Save progress');
  await page
    .getByText(/2 \/ 4 times/)
    .first()
    .waitFor();
  await btn('Check-ins');
  await txt('Day 7 outcome').waitFor();
  await btn('Pause case management');
  await txt('Resume case management').waitFor();
  await btn('Resume case management');
  await btn('Log additional time');
  await fill('Activity', 'Coordination');
  await btn('Save time');
  await page.getByText(/Coordination · 30 min/).waitFor();
  await fits();
  await page.getByLabel('Close case file', { exact: true }).click();
  console.log('Opt-in care, both goal types, progress, check-ins, pause and time passed');
  await tab('Referrals');
  await tab('Partners');
  await btn('Partner details for Mock Center');
  await page
    .getByText(/Ask about admissions/)
    .first()
    .waitFor();
  await btn('Plan a conversation');
  await fill('Personal and professional interests', 'Hiking');
  await btn('Save relationship');
  await txt('Hiking').waitFor();
  await tab('Home');
  await btn('Business');
  await btn('Expenses');
  await fill('Expense description', 'Conference registration');
  await fill('Amount in USD', '49.25');
  await btn('Save expense');
  await page.getByText(/Conference registration · \$49.25/).waitFor();
  await btn('Year to date');
  await btn('By case');
  await page.getByText(/Test care plan · 30 min/).waitFor();
  await fits();
  assert.deepEqual(errors, []);
  console.log('Relationship, expenses and time per case passed');
} catch (e) {
  if (page)
    console.error(
      (
        await page
          .locator('body')
          .innerText()
          .catch(() => '')
      )
        .replace(/#appointment=\w+/g, '[link]')
        .slice(-1150),
    );
  throw e;
} finally {
  await browser?.close();
  for (const child of servers) child.kill('SIGTERM');
  if (signedIn) data(await practice.rpc('delete_own_account'));
}
