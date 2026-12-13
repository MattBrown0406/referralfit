// Exercise the actual handlers with controllable database replies. No network or native runtime.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate as flush } from 'node:timers/promises';
import ts from 'typescript';

function handlers(file, names, dependencies) {
  const source = readFileSync(new URL('../src/' + file, import.meta.url), 'utf8');
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const declarations = [];
  function visit(node) {
    if (ts.isFunctionDeclaration(node) && names.includes(node.name?.text)) declarations.push(node.getText(tree));
    else ts.forEachChild(node, visit);
  }
  visit(tree);
  assert.equal(declarations.length, names.length);
  const js = ts.transpileModule(declarations.join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } });
  return new Function(...Object.keys(dependencies), js.outputText + '\nreturn {' + names.join(',') + '}')(
    ...Object.values(dependencies),
  );
}

function openFixture() {
  const file = Promise.withResolvers();
  const list = Promise.withResolvers();
  const state = { Cases: [{ id: 'one', quotedAmount: 0 }] };
  const inputs = {
    activeUserId: 'user', activeUserIdRef: { current: 'user' }, activeCaseIdRef: {}, caseFileScrollRef: {},
    pendingCaseFieldsRef: {}, caseLoadGenerationRef: { current: 0 }, localChangeSerialRef: { current: 0 },
    myRoleRef: { current: 'owner' }, mutationActiveRef: { current: false },
    loadCaseFile: () => file.promise, loadCaseBenefits() {}, casesForRole: rows => rows,
    loadCaseList() {
      assert.equal(state.CasePaymentForm, null, 'clear payment editor before reading another case');
      assert.equal(state.VobAnswerForm, null, 'clear benefits editor before reading another case');
      return list.promise;
    },
  };
  for (const key of [
    'Cases', 'CaseEvents', 'CaseDocuments', 'CaseFileSource', 'AllCaseContacts', 'CaseListSource',
    'ActiveCaseId', 'DocView', 'FamilyAssessmentCaseId', 'LevelOfCareSeed', 'CaseContactForm', 'CaseEditForm',
    'CaseBusinessForm', 'CasePaymentForm', 'CaseNextStepCaseId', 'QuickNoteContact', 'BenefitsForm',
    'VobForm', 'VobAnswerForm', 'AssessmentCaseId', 'TimelineDraft', 'TimelineKind', 'DocLabel',
  ]) {
    inputs['set' + key] = (v) => { state[key] = typeof v === 'function' ? v(state[key]) : v; };
  }
  const { openCase, applyCaseEvent } = handlers('app/model/cases.ts', ['openCase', 'applyCaseEvent'], inputs);
  openCase('one');
  return { file, list, inputs, state, applyCaseEvent };
}

const recent = { id: 'new', caseId: 'one', kind: 'system', occurredAt: '2026-12-12T23:45:00Z' };
const older = { ...recent, id: 'old', occurredAt: '2026-12-13T00:30:00+02:00' };
const upload = { id: 'doc', caseId: 'one' };
for (const mode of ['slow', 'already recorded', 'unavailable', 'closed']) {
  const { file, list, inputs, state, applyCaseEvent } = openFixture();
  inputs.setCases([{ id: 'one', quotedAmount: 5000 }]);
  applyCaseEvent(recent);
  inputs.setCaseDocuments([upload]);
  if (mode === 'closed') inputs.caseLoadGenerationRef.current++;
  list.resolve({ source: 'remote', list: { cases: [{ id: 'one', quotedAmount: 0 }], contacts: [] } });
  if (mode === 'unavailable') file.reject(new Error('read failed'));
  else file.resolve({
    source: 'remote',
    file: mode === 'already recorded' ? { events: [older, recent], documents: [upload] } : { events: [older], documents: [] },
  });
  await flush();
  assert.equal(state.Cases[0].quotedAmount, 5000);
  assert.deepEqual(state.CaseDocuments, [upload]);
  assert.deepEqual(state.CaseEvents.map(e => e.id), ['closed', 'unavailable'].includes(mode) ? ['new'] : ['new', 'old']);
  assert.equal(state.CaseFileSource?.source, mode === 'closed' ? undefined : mode === 'unavailable' ? mode : 'remote');
}
for (const mode of ['busy', 'failed', 'saved', 'staff']) {
  const calls = [];
  let editor = '20';
  const { saveTarget } = handlers('lib/WorkspaceScreen.tsx', ['saveTarget', 'run'], {
    workspace: { orgId: 'practice', leadSettings: { leadResponseTargetMinutes: 10 } },
    editsPractice: mode !== 'staff', busy: mode === 'busy', editingTarget: editor, setEditingTarget(v) { editor = v; },
    setBusy() {}, load() {}, onLeadSettingsChanged() {}, Alert: { alert() {} },
    async updateLeadResponseTarget(org, minutes) {
      calls.push([org, minutes]);
      if (mode === 'failed') throw new Error('save failed');
    },
  });
  saveTarget();
  await flush();
  assert.equal(editor, mode === 'saved' ? null : '20');
  assert.deepEqual(calls, mode === 'busy' || mode === 'staff' ? [] : [['practice', 20]]);
}
console.log('Case read and practice target regression tests passed.');
