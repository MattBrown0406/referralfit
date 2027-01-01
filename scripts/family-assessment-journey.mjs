// Called only from intake-journey with the disposable Supabase project and a signed-in test practice.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export async function assessmentJourney({ practice, browser, start, api, key, appOrigin, email, password, viewport }) {
  const origin = 'http://127.0.0.1:3330';
  await start('portal', 'node_modules/vite/bin/vite.js', ['--host', '127.0.0.1', '--port', '3330', '--strictPort'],
    { VITE_SUPABASE_URL: api, VITE_SUPABASE_PUBLISHABLE_KEY: key }, origin);
  for (const score of ['6', '7']) {
    const skip = score === '7';
    const caseId = randomUUID();
    await practice.from('cases').insert({ id: caseId, title: 'Assessment journey ' + score }).throwOnError();
    const { data: link } = await practice.rpc('family_assessment_send', {
      p_case_id: caseId, p_name: 'Test Parent', p_email: '', p_send_email: false,
    }).throwOnError();
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('**/*', (route) => [origin, api].includes(new URL(route.request().url()).origin)
      ? route.continue() : route.abort());
    const button = (name) => page.getByRole('button', { name, exact: true }).click();
    const field = (id) => page.locator('#fa-' + id);
    const next = () => button('Next');
    await page.goto(origin + '/f#' + link.token);
    await button('Start');
    await field('contactName').fill('Test Parent');
    await field('contactRelationship').selectOption('parent');
    await field('contactPhone').fill('2025550146');
    await field('contactEmail').fill('test@example.test');
    await next();
    await field('fullName').fill('Test Client');
    await field('age').fill('31');
    await next();
    await next();
    await page.getByText('Add at least one substance to continue.').waitFor();
    assert.equal(await page.locator('#fa-primarySubstances,#fa-ageFirstUsed').count(), 0);
    await button('Add substance');
    await field('substancesUsed-0-substance').selectOption('Alcohol');
    await field('substancesUsed-0-ageFirstUsed').fill('19');
    for (let i = 3; i < 7; i++) await next();
    const participants = page.getByRole('button', { name: 'Add member', exact: true });
    if (skip) {
      // Answers typed before a change hides their question must never be sent
      // (the submitted row below has no participants).
      await field('willingnessToChange').selectOption('6');
      for (let i = 7; i <= 9; i++) await next();
      await page.getByRole('group', { name: /considering a DIY/ }).getByLabel('Yes', { exact: true }).check();
      await participants.click();
      await field('familyMembersParticipating-0-name').fill('Hidden Member');
      for (let i = 7; i <= 9; i++) await button('Back');
    }
    await field('willingnessToChange').selectOption(score);
    for (let i = 7; i <= 9; i++) await next();
    if (!skip) {
      const gate = page.getByRole('group', { name: /considering a DIY/ });
      await gate.waitFor();
      assert.equal(await participants.count(), 0);
      await gate.getByLabel('Yes', { exact: true }).check();
      await participants.click();
      await field('familyMembersParticipating-0-name').fill('Kept');
      await gate.getByLabel('No', { exact: true }).check();
      assert.equal(await participants.count(), 0);
      await gate.getByLabel('Yes', { exact: true }).check();
      // Choosing No by mistake and going back to Yes keeps what was typed.
      assert.equal(await field('familyMembersParticipating-0-name').inputValue(), 'Kept');
      await field('familyMembersParticipating-0-name').fill('Test Parent');
      await field('familyMembersParticipating-0-phone').fill('2025550125');
      await field('familyMembersParticipating-0-email').fill('parent@example.test');
      await field('familyMembersParticipating-0-relationship').fill('Mother');
      await participants.click();
      await field('familyMembersParticipating-1-name').fill('Test Sibling');
      await next();
    }
    const history = page.getByRole('heading', { name: 'Family Addiction & Mental Health History' });
    await history.waitFor();
    await button('Back');
    await page.getByRole('heading', { name: skip ? /Recovery Environment/ : 'Family System Dynamics' }).waitFor();
    await next();
    await history.waitFor();
    await next();
    await page.getByLabel('Family', { exact: true }).check();
    await page.getByLabel('Money', { exact: true }).check();
    await page.getByLabel('Family program', { exact: true }).check();
    await field('whatMotivatesIndividual').fill('Music, art');
    await field('treatmentPreferences').fill('Accessible rooms');
    assert.equal(await page.locator('[name="fa-familyReadyIntervention"]').count() > 0, !skip);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await next();
    await field('sign').fill('Test Parent');
    await page.getByLabel('I have read this and I agree.').check();
    if (!skip) await page.getByText(/I approve sharing for these two purposes/).click();
    await page.getByRole('button', { name: /Sign and send/ }).click();
    await page.getByRole('heading', { name: /Thank you. Your assessment was sent/ }).waitFor();
    const { data: row } = await practice.from('family_assessments').select('id,status,answers,program_permission,consent_at')
      .eq('case_id', caseId).single().throwOnError();
    assert.equal(row.id, link.id);
    assert.equal(row.status, 'submitted');
    assert.ok(row.consent_at);
    assert.equal(row.program_permission, !skip);
    assert.deepEqual(row.answers.substancesUsed, [{ substance: 'Alcohol', ageFirstUsed: '19' }]);
    assert.equal(row.answers.primarySubstances, undefined);
    assert.equal(row.answers.ageFirstUsed, undefined);
    assert.equal(row.answers.familyMembersParticipating?.[0]?.name, skip ? undefined : 'Test Parent');
    assert.equal(row.answers.whatMotivatesIndividual, 'Family, Money\nOther: Music, art');
    assert.equal(row.answers.treatmentPreferences, 'Family program\nOther: Accessible rooms');
    if (!skip) {
      const importContacts = () => practice.rpc('import_intervention_contacts', {p_case: caseId, p_assessment: row.id}).throwOnError();
      assert.deepEqual((await importContacts()).data, {added: 2, skipped: 0});
      assert.deepEqual((await importContacts()).data, {added: 0, skipped: 2});
      const {data: contact} = await practice.from('case_contacts').select('name,relationship,email,phone,is_primary,note')
        .eq('case_id',caseId).eq('email','parent@example.test').single().throwOnError();
      assert.deepEqual(contact, {name:'Test Parent',relationship:'Mother',phone:'2025550125',email:'parent@example.test',is_primary:true,note:''});
      const {data: sibling} = await practice.from('case_contacts').select('is_primary').eq('case_id',caseId)
        .eq('name','Test Sibling').single().throwOnError();
      assert.equal(sibling.is_primary,false);
      const wrong = await practice.rpc('import_intervention_contacts',{p_case:randomUUID(),p_assessment:row.id});
      assert.ok(wrong.error);
    }
    await page.reload();
    await page.getByRole('heading', { name: /already sent/i }).waitFor();
    assert.equal(await field('fullName').count(), 0);
    assert.deepEqual(errors, []);
    await page.close();
    if (skip) {
      // The email URL should also work in a fresh browser without an app or a session.
      const review = await browser.newPage({ viewport });
      review.setDefaultTimeout(45_000);
      review.on('pageerror', error => errors.push(error.message));
      const opened = [];
      review.on('request', request => {
        if (request.url().endsWith('/rpc/open_assessment_notice')) opened.push(request.postDataJSON().p_assessment);
      });
      await review.goto(appOrigin + '/open/assessment#' + row.id);
      await review.getByPlaceholder('you@yourpractice.com').fill(email);
      assert.equal(review.url(), appOrigin + '/');
      assert.deepEqual(opened, []);
      await review.getByPlaceholder('Your password').fill(password);
      await review.getByPlaceholder('Your password').press('Enter');
      await review.getByRole('button', { name: 'I agree to the sharing rules', exact: true }).click();
      await review.getByText('Got it', { exact: true }).click();
      await review.getByRole('heading', { name: 'Family assessment', exact: true }).first().waitFor();
      if (!opened.length) await review.waitForRequest(request => request.url().endsWith('/rpc/open_assessment_notice'));
      assert.deepEqual([...new Set(opened)], [row.id]);
      assert.deepEqual(errors, []);
      await review.close();
      console.log('Signed-out email link opened only the submitted assessment after practice sign-in.');
    }
    console.log('Assessment link, conditional steps, consent, case receipt and closed link passed for willingness ' + score);
  }
}
