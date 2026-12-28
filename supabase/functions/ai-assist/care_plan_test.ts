import { planJob } from './care_plan.ts';

const request = { consent: true, person: 'key', at: 'current', stage: 'boundaries', candidates: ['preparation'] };
const group = { state: 'attached', aiAllowed: true, topics: ['support'] };
const person = {
  key: 'key',
  at: 'current',
  alias: 'Private alias',
  ai: true,
  need: 'money',
  confidence: 3,
  strength: 'asking',
  help: 'pause',
  obstacle: 'time',
  history: [
    { confidence: 3, need: 'money', ai: true },
    { confidence: 2, need: 'home', ai: false },
  ],
  work: [{ stage: 'money', done: null, late: true, detail: 'Secret words' }],
};
function assert(condition: unknown) {
  if (!condition) throw Error('Unexpected plan data');
}
function refuses(fn: () => unknown) {
  try {
    fn();
  } catch {
    return;
  }
  throw Error('Expected refusal');
}
Deno.test('Only the selected consenting person and authorized history can inform a personal suggestion', () => {
  const job = planJob({ ...request, notes: 'Secret notes' }, group, {
    people: [person, { ...person, key: 'other', need: 'personal' }],
  });
  const data = JSON.parse(job.prompt);
  assert(data.individual.need === 'money' && data.individual.assignments[0].overdue);
  assert(data.individual.recentNewestFirst.length === 1 && data.individual.recentNewestFirst[0].confidence === 3);
  assert(!/alias|Secret|home|other|personal|current|key/.test(job.prompt));
  const system = planJob({ ...request, person: undefined }, group, {
    people: [person, { ...person, key: 'second', ai: false }],
  });
  assert(!system.prompt.includes('individual') && !system.prompt.includes('money'));
  const shared = planJob({ ...request, person: undefined }, group, {
    people: [person, { ...person, key: 'second' }],
  });
  assert(JSON.parse(shared.prompt).sharedThemes.priorities[0] === 'money');
  assert(!shared.prompt.includes('individual') && !shared.prompt.includes('Private'));
  const good = Object.fromEntries(job.schema.required.map((k) => [k, 'Discuss a next step.']));
  assert(job.check(JSON.stringify(good)).title === good.title);
  refuses(() => job.check(JSON.stringify({ ...good, title: 'contact@somewhere.invalid' })));
  refuses(() => job.check('{}'));
});
Deno.test('Stale, unapproved or missing individual permissions cannot fall back to a different person', () => {
  for (const override of [{ key: 'other' }, { ai: false }, { ai: 'true' }, { at: 'old' }])
    refuses(() => planJob(request, group, { people: [{ ...person, ...override }] }));
  refuses(() => planJob(request, { ...group, aiAllowed: false }, { people: [person] }));
  refuses(() => planJob({ ...request, consent: false }, group, { people: [person] }));
  refuses(() => planJob(request, group, {}));
});
