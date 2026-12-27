// Local regression probes. Run from the repo root with node scripts/audit-case-workflow.cjs.
// Uses the real case component and pure logic with a synthetic React Native host and query results.
// Assertions describe the desired behavior. Keep these checks green after the pre-integration audit.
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
  useMemo: (f) => f(),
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
  select: (columns) => {
    query.columns = columns;
    return query;
  },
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
  './PlacementComparison': { PlacementComparison: 'comparison' },
  './AppIcon': { AppIcon: 'icon' },
  '../constants': { LIST_ROWS_SHOWN: 10 },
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
const data = (deps['../data'] = load('data.ts'));
deps['../../lib/placement-requests'] = deps['./placement-requests'] = load('lib/placement-requests.ts');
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
  'openAdmissionOutcome',
  'findProgramsForCase',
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
    assert.deepEqual(clicked.pop(), ['findProgramsForCase', record, 'Inpatient', submitted.id]);
    assert.notEqual(query.columns, '*');
    const answers = { age: '16', insuranceProvider: 'Aetna', treatmentPreferences: 'EMDR' };
    row = { ...submitted, answers };
    // Exercise the same async loader that the case and rating buttons invoke.
    const source = fs.readFileSync('src/app/model/match.ts', 'utf8');
    const js = ts.transpileModule(
      source.slice(
        source.indexOf('  async function findProgramsForCase('),
        source.indexOf('  // "See matches from these answers"'),
      ),
      { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
    ).outputText;
    const env = {
      listFamilyAssessments: deps['./family-assessment-api'].listFamilyAssessments,
      matchRead: { current: 0 },
      caseState: { caseLoadGenerationRef: { current: 1 }, activeCaseIdRef: { current: record.id } },
      sessionState: { activeUserIdRef: { current: 'pro' } },
      activeUserId: 'pro',
      latestRef: { current: app },
      Alert: { alert: (title) => clicked.push([title]) },
    };
    const find = new Function(...Object.keys(env), js + '; return findProgramsForCase;')(...Object.values(env));
    await find(record, 'Inpatient', submitted.id);
    assert.equal(query.columns, '*');
    assert.deepEqual(clicked.pop(), ['startMatchFromAssessment', record, answers, 'Inpatient']);
    await find(record, 'Inpatient', 'replaced');
    assert.deepEqual(clicked.pop(), ['Assessment changed']);
    const pending = find(record, 'Inpatient', submitted.id);
    env.caseState.activeCaseIdRef.current = 'another';
    await pending;
    assert.equal(clicked.length, 0);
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
    assert.ok(caseReferralLock(app.referrals[0], []));
    v.click('Record admission outcome');
    assert.deepEqual(clicked.pop(), ['openAdmissionOutcome', app.referrals[0]]);
    const noop = () => {};
    const writes = [];
    deps['../../lib/store'] = { recordPlacementOutcome: (...args) => writes.push(args) };
    deps['../helpers/dates'] = { localDateStamp: () => '2026-12-27' };
    const { useOutcomeActions } = load('app/model/referrals.ts');
    for (const answer of ['yes', 'no']) {
      const reminder = { id: 'reminder', status: 'open', referralId: 'r', caseId: 'one' };
      const network = {
        referrals: app.referrals,
        followUps: answer === 'yes' ? [reminder] : [],
        setReferrals: noop,
        setFollowUps: noop,
      };
      const form = { outcomeNote: '', outcomeStars: 0 };
      for (const name of [
        'OutcomeFollowUp',
        'DirectAdmissionId',
        'OutcomeAnswer',
        'OutcomeAdmittedOn',
        'OutcomeStars',
        'OutcomeNote',
        'OutcomeStatus',
      ]) {
        form['set' + name] = (v) => (form[name[0].toLowerCase() + name.slice(1)] = v);
      }
      const model = () =>
        useOutcomeActions(
          { activeUserId: 'pro', afterSheetCloses: (f) => f() },
          network,
          { cases: [record] },
          form,
          {
            mutationSlotAvailable: () => true,
            settleOptimisticWrite: async (write) => {
              await write();
              return false;
            },
          },
          { closeCase: noop },
          {},
          {},
        );
      model().openAdmissionOutcome(app.referrals[0]);
      form.setOutcomeAnswer(answer);
      model().saveOutcome();
      const [id, patch, completed] = writes.pop();
      assert.equal(id, 'r');
      assert.equal(patch.admitted, answer === 'yes');
      if (answer === 'yes') assert.equal(completed.id, 'reminder');
      else assert.equal(completed, null);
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
  await probe('RF4: waiting, expired and answered requests', async () => {
    for (const [respondBy, status, expected] of [
      ['2099-01-01', 'sent', 'Waiting for program responses'],
      ['2000-01-01', 'sent', 'Response deadline passed'],
      ['2099-01-01', 'responded', 'Compare program responses'],
    ]) {
      setup(
        [],
        [
          {
            request: { status: 'open', id: 'req', matchProfileId: 'match', respondBy, createdAt: '2026-12-23' },
            recipients: [{ status, partnerId: 'p' }],
          },
        ],
        [match],
      );
      await check(expected);
    }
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
      f.includes('Fentanyl') && f.length > 1000 && reviewFacts({ substancesUsed: entries }).length === entries.length,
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
    app.benefitsByCase.one = { planRevision: 'first', carrier: 'Aetna', updatedAt: '2026-12-20' };
    const requests = [
      {
        partnerId: 'p',
        planRevision: 'first',
        programName: 'Demo',
        status: 'in_network',
        requestedAt: '2026-12-20',
        answeredAt: '2026-12-21',
      },
    ];
    const { useBenefitsState } = load('app/model/benefits.ts');
    const recalculate = () => {
      states = [];
      hook = 0;
      const model = useBenefitsState({});
      model.setBenefitsByCase(app.benefitsByCase);
      model.setVobsByCase({ one: requests });
      hook = 0;
      const updated = useBenefitsState({});
      assert.equal(updated.allVobsByCase.one.length, 1);
      app.vobsByCase = updated.vobsByCase;
      states = [];
    };
    recalculate();
    await check('in-network');
    app.benefitsByCase.one = { planRevision: 'second', carrier: 'Cigna', updatedAt: '2026-12-26' };
    recalculate();
    const card = await check();
    const label = deps['./insurance'].planStatusLine('unknown', app.vobsByCase.one, 'p');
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

// A request to recheck benefits must never reuse older plan results, including $0 estimates.
{
  const {groupResponses,questions,canReview}=load('lib/placement-comparison.ts');
  const now=Date.now(), row={id:'old',listing:'one', program:'Example', purpose:'both',active:true,
    sent:new Date(now-5000).toISOString(),ends:new Date(now+60000).toISOString(),
    reply:{clinical:'accepted',benefits:'in_network',estimate:0}};
  const pending={...row,purpose:'insurance',reply:null,sent:new Date(now).toISOString()};
  const list=groupResponses([row,pending,{...row,listing:'two',active:false},{...row,listing:'three',ends:row.sent}],now);
  assert.equal(list.length,1);
  assert.equal(list[0].clinical.reply.clinical,'accepted');
  assert.equal(list[0].insurance.reply,null);
  assert.equal(groupResponses([row],now)[0].insurance.reply.estimate,0);
  const info={...row,reply:{clinical:'info',benefits:'info',request:'Missing plan'}};
  assert.deepEqual(questions(groupResponses([info],now)[0]),['Missing plan']);
  assert.equal(groupResponses([row],now+65000).length,0);
  const original=groupResponses([row],now)[0];
  for(const ended of [{active:false},{ends:new Date(now).toISOString()}]){
    const latest={...pending,id:'recheck',...ended};
    const [updated]=groupResponses([row,latest],now);
    assert.equal(updated.insurance,undefined);
    assert.equal(updated.clinical.id,'old');
    assert.equal(canReview(original,updated),false);
    assert.deepEqual(groupResponses([row,{...latest,purpose:'both'}],now),[]);
  }
  assert.equal(canReview(original,original),true);
  assert.equal(canReview(original,undefined),false);
  assert.equal(canReview(original,{...original,clinical:{...row,id:'new'}}),false);
  assert.equal(canReview(original,{...original,clinical:{...row,reply:{...row.reply,revision:2}}}),false);
  assert.equal(canReview(original,{...original,clinical:{...row,reply:{clinical:'declined'}}}),false);
}
