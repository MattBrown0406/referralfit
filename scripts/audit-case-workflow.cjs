// Local regression probes. Run from the repo root with node scripts/audit-case-workflow.cjs.
// Uses the real case component and pure logic with a synthetic React Native host and query results.
// Assertions describe the desired behavior. Failures are intentional findings on d255222.
const fs = require('node:fs'),
  ts = require('typescript'),
  assert = require('node:assert/strict');
let hook = 0,
  states = [],
  effects = [],
  row = null,
  fail = false,
  clicked = [];
const react = {
  createElement: (type, props, ...children) => ({ type, props, children: children.flat() }),
  useCallback: (f) => f,
  useEffect: (f) => effects.push(f),
  useState: (v) => {
    const i = hook++;
    if (i >= states.length) states[i] = v;
    return [
      states[i],
      (v) => {
        states[i] = v;
      },
    ];
  },
  useRef: (v) => react.useState({ current: v })[0],
};
let query = {
  select: () => query,
  eq: (field, val) => {
    assert.deepEqual([field, val], ['case_id', 'one']);
    return query;
  },
  order: () => query,
  limit: async (n) => {
    assert.equal(n, 1);
    return { data: row ? [row] : [], error: fail ? {} : null };
  },
};
let deps = {
  react,
  'react-native': {
    AppState: { addEventListener: () => ({ remove() {} }) },
    StyleSheet: { create: (x) => x },
    Text: 'text',
    View: 'view',
    TouchableOpacity: 'tap',
  },
  './AppIcon': { AppIcon: 'icon' },
  '../theme': { COLORS: {} },
  './supabase': {
    supabase: {
      from: (table) => {
        assert.equal(table, 'family_assessments');
        return query;
      },
    },
  },
  './errors': { describeError: () => '', errorCode: () => '' },
};
function load(p) {
  const mod = {};
  const code = ts.transpileModule(fs.readFileSync('src/' + p, 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.React, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  new Function('exports', 'React', 'require', code)(mod, react, (k) => deps[k]);
  return mod;
}
for (const name of ['assessment-schema', 'family-assessment', 'family-assessment-api', 'insurance', 'case-next']) {
  deps['./' + name] = deps['../../lib/' + name] = load('lib/' + name + '.ts');
}
const { CaseNextActions } = load('app/components/CaseNextActions.tsx');
let rating = null;
const record = { id: 'one', status: 'inquiry' },
  app = {
    flushPendingCaseFields() {},
    caseAssessments: { currentFor: () => rating, load() {} },
    casePlacements: new Map(),
    referrals: [],
    benefitsLoadedFor: { one: 'remote' },
    benefitsByCase: {},
    vobsByCase: {},
    loadCaseBenefits() {},
  };
for (const k of [
  'setFamilyAssessmentCaseId',
  'openBenefitsEditor',
  'openVobRequest',
  'openVobAnswer',
  'startMatchForCase',
  'openCaseNextStep',
  'openEditCaseReferral',
  'startMatchFromAssessment',
  'openCaseAnswers',
])
  app[k] = (...a) => clicked.push([k, ...a]);
function render() {
  hook = 0;
  effects = [];
  const tree = CaseNextActions({ app, record });
  const taps = (n) => (n?.type === 'tap' ? [n] : (n?.children ?? []).flatMap(taps));
  const all = taps(tree);
  const click = (label) => {
    const found = all.find((n) => JSON.stringify(n).includes(label));
    assert.ok(found, label);
    found.props.onPress();
  };
  const text = JSON.stringify(tree);
  assert.doesNotMatch(text, /FamilyBridge|Run AI review/);
  return { click, text };
}
async function check(expected = '') {
  render();
  const cleanup = effects[0]();
  await new Promise((r) => setImmediate(r));
  const ui = render();
  assert.ok(ui.text.includes(expected), expected + ' absent');
  cleanup();
  return ui;
}
const data = (deps['../data'] = load('data.ts'));
deps['./placement-requests'] = load('lib/placement-requests.ts');
deps['./matching'] = {};
const hub = (deps['./case-hub'] = load('lib/case-hub.ts'));
const { caseReferralLock } = load('lib/case-referrals.ts');
const { matchFromAssessment } = load('lib/assessment-match.ts');
const { reviewFacts } = load('lib/assessment-review.ts');
const { pruneHidden } = deps['./assessment-schema'];
const submitted = {
  id: 'assessment',
  case_id: 'one',
  status: 'submitted',
  submitted_at: '2026-12-23',
  created_at: '2026-12-20',
  urgent: [],
};
const match = {
  id: 'match',
  caseId: 'one',
  levelOfCare: 'Inpatient',
  insurance: 'Cash pay',
  state: 'ANY',
  therapies: [],
  status: 'Matching',
};
const referral = {
  id: 'r',
  partnerId: 'p',
  caseId: 'one',
  direction: 'Outbound',
  outcome: 'Pending',
  date: '2026-12-20',
  admitted: null,
};
const fromAnswers = (answers) =>
  matchFromAssessment({
    answers: pruneHidden(answers),
    ratedLevel: 'Inpatient',
    insuranceOptions: data.nationalInsuranceProviders,
    needOptions: data.therapyOptions,
  });
function setup(referrals = [], requests = [], matches = []) {
  row = { ...submitted };
  fail = false;
  states = [];
  clicked = [];
  record.status = 'engaged';
  rating = { assessedAt: '2026-12-24', chosenLevel: 'Inpatient' };
  app.referrals = referrals;
  app.placementAvailable = true;
  app.casePlacements = hub.buildCasePlacements({
    cases: [record],
    matches,
    referrals,
    requests,
    programName: () => 'Demo',
  });
}
let failures = 0;
async function probe(title, test) {
  try {
    await test();
    console.log('PASS', title);
  } catch (error) {
    if (error.code !== 'ERR_ASSERTION') throw error;
    failures++;
    console.log('FAIL', title, error.message.split('\n')[0]);
  }
}
(async () => {
  await probe('Control: first intake, flags and benefit actions', async () => {
    setup();
    row = null;
    rating = null;
    (await check('Start clinical intake')).click('Send family assessment');
    assert.equal(clicked.pop()[0], 'setFamilyAssessmentCaseId');
    row = { ...submitted, urgent: ['suicidal_thoughts'] };
    const v = await check('Clinical placement suggestions');
    assert.match(v.text, /Safety or medical flag/);
    v.click('Verify insurance');
    assert.equal(clicked.pop()[0], 'openVobRequest');
  });
  await probe('RF1: preserve the returned assessment in the primary match path', async () => {
    setup();
    const filled = fromAnswers({ age: '16', insuranceProvider: 'Aetna', treatmentPreferences: 'EMDR' });
    assert.equal(filled.population, 'Adolescent');
    assert.equal(filled.insurance, 'Aetna');
    assert.ok(filled.needs.includes('EMDR'));
    const v = await check('Find suitable programs');
    v.click('Find programs');
    const [target] = clicked.pop();
    assert.notEqual(
      target,
      'startMatchForCase',
      'The shortcut invokes the generic matcher. It only passes the case and chosen level.',
    );
  });
  await probe('RF2: placement with admission still unknown', async () => {
    setup([{ ...referral, outcome: 'Placed' }]);
    const v = await check();
    assert.match(hub.referralStateLine(app.referrals[0], String), /Waiting on the admit answer/);
    assert.ok(
      !v.text.includes('Plan the discharge'),
      'Card advises discharge while the case is still waiting for admission.',
    );
  });
  await probe('RF3: admission control can record the answer', async () => {
    setup([{ ...referral, matchProfileId: 'match', packetSentAt: '2026-12-20' }], [], [match]);
    const v = await check('Confirm admission');
    if (v.text.includes('Review referral')) {
      v.click('Review referral');
      const [fn, , r] = clicked.pop();
      assert.ok(
        fn !== 'openEditCaseReferral' || !caseReferralLock(r, []),
        'Only the note is editable on this referral.',
      );
    }
  });
  await probe('RF4: canceled request with no responses', async () => {
    setup(
      [],
      [
        {
          request: { status: 'cancelled', id: 'req', matchProfileId: 'match', createdAt: '2026-12-23' },
          recipients: [{ status: 'sent', partnerId: 'p' }],
        },
      ],
      [match],
    );
    const v = await check();
    assert.ok(
      !v.text.includes('Compare program responses'),
      'A cancelled request with zero responses is promoted for comparison.',
    );
  });
  await probe('RF5: blank treatment rows do not become prior programs', async () => {
    const result = fromAnswers({ priorTreatment: 'yes', treatmentHistory: [{}, {}] });
    assert.ok(!result.needs.includes('Chronic relapse'), 'Two blank rows added Chronic relapse.');
  });
  await probe('RF6: long structured histories are complete or omissions disclosed', async () => {
    const choices = deps['./assessment-schema']
      .fieldIndex()
      .get('substancesUsed')
      .fields.find((f) => f.id === 'substance').options;
    const entries = choices
      .filter((x) => x !== 'Fentanyl')
      .slice(0, 15)
      .map((substance) => ({
        substance,
        routeOfAdministration: 'Multiple routes',
        frequency: 'daily',
        currentlyUsing: true,
      }));
    entries.push({ substance: 'Fentanyl', frequency: 'daily', currentlyUsing: true });
    const f = reviewFacts({ substancesUsed: entries }).join(' ');
    assert.ok(
      f.includes('Fentanyl') || /truncated|omitted|withheld/i.test(f),
      'A selected substance disappears with no indication of truncation at ' + f.length + ' characters.',
    );
  });
  await probe('RF7: later-stage follow-up survives an unrelated intake failure', async () => {
    setup();
    record.status = 'aftercare';
    fail = true;
    const v = await check();
    assert.ok(v.text.includes('Schedule follow-up'), 'The failed intake query replaces the entire aftercare card.');
  });
  await probe('RF8: a replacement carrier requires fresh verification', async () => {
    setup();
    app.benefitsByCase.one = { carrier: 'Aetna', updatedAt: '2026-12-20' };
    const requests = (app.vobsByCase.one = [
      {
        partnerId: 'p',
        programName: 'Demo',
        status: 'in_network',
        requestedAt: '2026-12-20',
        answeredAt: '2026-12-21',
      },
    ]);
    await check('in-network');
    app.benefitsByCase.one = { carrier: 'Cigna', updatedAt: '2026-12-26' };
    const card = await check();
    const label = deps['./insurance'].planStatusLine('unknown', requests, 'p');
    assert.ok(
      !label.confirmed && !card.text.includes('in-network'),
      'New carrier still shows ' +
        label.text +
        ' from the old plan. Card shows in-network: ' +
        card.text.includes('in-network'),
    );
  });
  console.log(failures + ' findings');
  process.exitCode = failures ? 1 : 0;
})().catch((e) => {
  console.error(e);
  process.exitCode = 2;
});
