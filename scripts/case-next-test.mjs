import assert from 'node:assert/strict';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
const require = createRequire(import.meta.url);
const tmp = '../node_modules/.cache/next-step/';
mkdirSync(new URL(tmp, import.meta.url), { recursive: true });
function load(name) {
  const out = new URL(tmp + name + '.cjs', import.meta.url);
  const source = readFileSync(new URL('../src/lib/' + name + '.ts', import.meta.url), 'utf8');
  writeFileSync(
    out,
    ts
      .transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } })
      .outputText.replaceAll('require("./assessment-schema")', 'require("./assessment-schema.cjs")'),
  );
  return require(fileURLToPath(out));
}
load('assessment-schema');
const { reviewFacts } = load('assessment-review');
const { caseNext, benefitsNext } = load('case-next');
const { validTopics, suggestedTopics } = load('family-starter');
// A reason repeats only what the family answered.
const fear = suggestedTopics({ limitFear: 'once', familyReadyIntervention: 'unsure' });
assert.ok(fear.boundaries);
assert.equal(fear.enabling, undefined, 'a concern about threats is not a report of enabling');
assert.match(fear.preparation, /unsure/);
assert.match(suggestedTopics({ familyEnabling: 'some' }).enabling, /enabling/);
assert.equal(suggestedTopics({ familyReadyIntervention: 'not_ready' }).preparation, undefined);
const base = { status: 'inquiry', now: Date.parse('2026-12-01'), intake: null };
const sent = { status: 'sent', expiresAt: '2026-12-05' };
const returned = { status: 'submitted', submittedAt: '2026-12-02' };
for (const [patch, want] of [
  [{}, 'intake'],
  [{ intake: sent }, 'waiting'],
  [{ intake: { ...sent, status: 'started' } }, 'started'],
  [{ intake: { ...sent, inviteFailed: true } }, 'failed'],
  [{ intake: sent, now: Date.parse(sent.expiresAt) }, 'renew'],
  [{ intake: { status: 'revoked' } }, 'renew'],
  [{ intake: returned }, 'review'],
  [{ intake: returned, assessedAt: '2026-11-01', matched: true }, 'review'],
  [{ intake: returned, assessedAt: '2026-12-03' }, 'programs'],
  [{ assessedAt: '2026-12-01' }, 'programs'],
  [{ matched: true }, 'match'],
  [{ comparing: true, matched: true }, 'compare'],
  [{ referred: true }, 'admission'],
  [{ declined: true }, 'rematch'],
  [{ admitted: true }, 'placed'],
  [{ status: 'placed' }, 'placed'],
  [{ admitted: true, status: 'aftercare' }, 'aftercare'],
  [{ status: 'closed' }, 'ended'],
  [{ status: 'lost' }, 'ended'],
])
  assert.equal(caseNext({ ...base, ...patch }), want);
assert.equal(benefitsNext(false, '', []), 'load');
assert.equal(benefitsNext(true, '', []), 'plan');
assert.equal(benefitsNext(true, 'Carrier', []), 'request');
assert.equal(benefitsNext(true, 'Carrier', ['in_network', 'pending']), 'answer');
assert.equal(benefitsNext(true, 'Carrier', ['not_accepted']), 'more');
const raw = {
  contactName: 'SECRET',
  fullName: 'SECRET',
  insuranceProvider: 'SECRET',
  dateOfBirth: 'SECRET',
  insurancePolicyNumber: 'SECRET',
  stateMedicaid: 'yes',
  primarySubstances: 'SECRET',
  familyUnityLevel: 'divided',
  supportNetwork: 'SECRET',
  priorTreatment: 'yes',
  substancesUsed: [{ substance: 'Alcohol', amount: 'SECRET' }],
  familyMembersParticipating: [{ name: 'SECRET', relationship: 'SECRET' }],
  relapseTriggers: ['SECRET'],
  mentalHealthSigns: 'yes',
  currentMentalHealthSymptoms: ['SECRET'],
  immediateSafetyConcerns: 'SECRET',
};
const facts = reviewFacts(raw).join(' ');
assert.doesNotMatch(facts, /SECRET|Medicaid/);
assert.match(facts, /Alcohol/);
assert.match(facts, /Divided/);
assert.match(facts, /safety concern/);
assert.deepEqual(Object.keys(suggestedTopics(raw)), ['alignment', 'continuity','communication','expectations','discharge','personal','accountability']);
assert.deepEqual(reviewFacts({ contactEmail: 'SECRET' }), []);
assert.ok(validTopics(['money', 'boundaries']));
for (const value of [[], ['money', 'money'], ['constructor'], ['__proto__'], ['private'], [null]])
  assert.ok(!validTopics(value));
assert.ok(!validTopics(['home'], ['money']));
console.log('Case guidance, structured intake privacy and starter selection passed.');

// Exercise the actual review buttons without a network or a saved API key.
const reviewSource = readFileSync(new URL('../src/app/components/AssessmentReview.tsx', import.meta.url), 'utf8');
const compiled = ts.transpileModule(reviewSource, {
  compilerOptions: {
    jsx: ts.JsxEmit.React,
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
  },
}).outputText;
const states = [];
let position = 0;
const react = {
  createElement: (type, props, ...children) => ({ type, props, children: children.flat() }),
  useState: (initial) => {
    const i = position++;
    if (i === states.length) states[i] = initial;
    return [
      states[i],
      (value) => {
        states[i] = value;
      },
    ];
  },
  useRef: (initial) => react.useState({ current: initial })[0],
};
let key = null;
const calls = [];
const dependencies = {
  react,
  'react-native': { Text: 'text', TouchableOpacity: 'button', View: 'panel', StyleSheet: { create: (x) => x } },
  '../../lib/ContentSafety': { SafetyMenu: 'report' },
  '../theme': { COLORS: {} },
  '../../lib/assessment-review': { reviewFacts },
  '../../lib/outreach-api': { getAnthropicKey: async (user) => (user === 'pro' ? key : null) },
  '../../lib/usage': { countUse: () => {} },
  '../../lib/ai-assist-api': {
    AssistUnavailableError: class extends Error {},
    invokeAssist: async (...args) => {
      calls.push(args);
      if (calls.length === 1) throw Error('Offline');
      return { preparation: [{ source: 1, point: 'Prepare' }], placement: [{ source: 2, point: 'Verify' }] };
    },
  },
};
const component = {};
new Function('React', 'require', 'exports', compiled)(react, (name) => dependencies[name], component);
function render() {
  position = 0;
  const tree = component.AssessmentReview({ assessment: { answers: raw }, userId: 'pro' });
  const findButtons = n => n?.type === 'button' ? [n] : (n?.children ?? []).flatMap(findButtons);
  const buttons = findButtons(tree);
  return {
    text: JSON.stringify(tree),
    press(label) {
      const button = buttons.find((n) => n.children[0].children[0].startsWith(label));
      assert.ok(button && !button.props.disabled, label);
      button.props.onPress();
    },
  };
}
const tick = () => new Promise((resolve) => setImmediate(resolve));
render().press('Review assessment');
render().press('Preview');
assert.doesNotMatch(render().text, /SECRET/);
render().press('I have permission');
await tick();
assert.equal(calls.length, 0);
assert.match(render().text, /key is unavailable/);
key = 'test-only';
const before = render();
before.press('I have permission');
before.press('I have permission');
await tick();
assert.equal(calls.length, 1);
assert.match(render().text, /try again/);
render().press('I have permission');
await tick();
assert.deepEqual(calls[1], ['assessment_review', { facts: reviewFacts(raw) }, key]);
assert.match(render().text, /Prepare for the family/);
assert.match(render().text, /"initialFeature":"assessment"/);
assert.match(render().text, /Questions for the treatment team/);
assert.doesNotMatch(render().text, /SECRET/);
render().press('Discard review');
assert.doesNotMatch(render().text, /initialFeature/);
assert.doesNotMatch(render().text, /Questions for the treatment team/);
raw.substancesUsed = Array.from({length: 121}, () => ({substance: 'Alcohol'}));
render().press('Review assessment');
assert.match(render().text, /exceed the AI review limit/);
assert.doesNotMatch(render().text, /Run AI review/);
assert.equal(calls.length, 2);
console.log('AI preview, permission, missing key, double tap, retry, oversize block and discard passed.');
