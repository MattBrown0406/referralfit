// Directory-submission completeness rule — runs the real
// src/lib/directory-submission.ts in plain node (transpiled on the fly with
// the repo's typescript package, same pattern as scripts/phone-test.mjs).
//
// The rule lives twice: in SQL (the authority, enforced by
// suggest_global_listing) and in TypeScript (what the app shows). The
// fixtures below are the same cases supabase/tests/directory_submissions_test.sql
// asserts, and the last section reads the migration itself so the two
// key/label lists cannot drift apart silently.

import { readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmpDir = path.join(repoRoot, 'node_modules', '.cache', 'directory-submission-test');
const require = createRequire(import.meta.url);
const ts = require(path.join(repoRoot, 'node_modules', 'typescript'));

const source = readFileSync(path.join(repoRoot, 'src/lib/directory-submission.ts'), 'utf8');
const js = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
}).outputText;
mkdirSync(tmpDir, { recursive: true });
writeFileSync(path.join(tmpDir, 'directory-submission.js'), js);

const {
  DIRECTORY_LISTABLE_TYPES,
  DIRECTORY_SUBMISSION_FIELDS,
  PRIVATE_PAY_ONLY,
  directoryMissingFields,
  directoryMissingFieldsMessage,
  directoryCostLabel,
  directoryTextIsBlank,
  hasDirectoryType,
  isIndividualProfessional,
  STAY_LENGTHS,
  stayLengthLabel,
  stayPriceMonthly,
  listedPrice,
  programPriceText,
  priceFromForm,
  priceForForm,
  fixedStayDays,
  stayPriceProblem,
  stayPriceFromRow,
  partnerEditFields,
} = require(path.join(tmpDir, 'directory-submission.js'));

let failures = 0;
function check(label, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  const pass = a === e;
  if (!pass) failures += 1;
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${label}  → ${a}${pass ? '' : ` (expected ${e})`}`);
}
const keys = (input) => directoryMissingFields(input).map((field) => field.key);

const complete = {
  organization: 'Cedar Ridge Recovery',
  name: 'Dana Whitfield',
  types: ['Inpatient'],
  city: 'Bend',
  state: 'OR',
  phone: '(541) 555-0142',
  email: 'dana@cedarridge.example',
  website: 'https://cedarridge.example',
  monthlyCost: 32000,
  insurance: ['Aetna'],
  insuranceNetworks: { Aetna: ['In-network'] },
};

console.log('— directoryMissingFields (mirrors public.directory_missing_fields) —');
check('empty program is missing everything, in display order', keys({}),
  ['organization', 'name', 'types', 'city', 'state', 'phone', 'email', 'website', 'monthly_cost', 'insurance']);
check('null values behave like missing ones', keys({
  organization: null, name: null, types: null, city: null, state: null, phone: null,
  email: null, website: null, monthlyCost: null, insurance: null, insuranceNetworks: null,
}).length, 10);
check('fully populated program is directory-ready', keys(complete), []);
check('placeholder dashes, short phone, malformed email', keys({
  ...complete, city: '—', state: ' - ', phone: '555-0142', email: 'dana-at-cedarridge', insuranceNetworks: {},
}), ['city', 'state', 'phone', 'email']);
check('private pay answers the insurance question', keys({
  ...complete, types: ['Detox'], insurance: [PRIVATE_PAY_ONLY], insuranceNetworks: {},
}), []);
check('a network entry alone answers the insurance question', keys({
  ...complete, insurance: [], insuranceNetworks: { Cigna: ['Out-of-network'] },
}), []);
check('a blank insurance entry does not', keys({ ...complete, insurance: [' '], insuranceNetworks: {} }), ['insurance']);
check('no insurance answer at all', keys({ ...complete, insurance: [], insuranceNetworks: {} }), ['insurance']);
check('a complete Interventionist is directory-ready', keys({ ...complete, types: ['Interventionist'], insurance: [PRIVATE_PAY_ONLY], insuranceNetworks: {} }), []);
check('a complete Therapist is directory-ready', keys({ ...complete, types: ['Therapist'] }), []);
check('untyped partner → partner type missing', keys({ ...complete, types: [] }), ['types']);
check('unrecognised type → partner type missing', keys({ ...complete, types: ['Wizard'] }), ['types']);
check('mixed types with one program type are fine', keys({ ...complete, types: ['Therapist', 'Sober Living'] }), []);
check('monthly cost must be greater than zero', keys({ ...complete, monthlyCost: 0 }), ['monthly_cost']);
check('phone with country code and punctuation', keys({ ...complete, phone: '+1 (541) 555-0142' }), []);
check('email is trimmed before the check', keys({ ...complete, email: '  dana@cedarridge.example ' }), []);
check('email with a space inside is refused', keys({ ...complete, email: 'dana @cedarridge.example' }), ['email']);
check('email needs a dot in the domain', keys({ ...complete, email: 'dana@cedarridge' }), ['email']);
check('whitespace-only website', keys({ ...complete, website: '   ' }), ['website']);

console.log('\n— helpers —');
check("directoryTextIsBlank('—')", directoryTextIsBlank('—'), true);
check("directoryTextIsBlank(' - ')", directoryTextIsBlank(' - '), true);
check("directoryTextIsBlank('Winston-Salem')", directoryTextIsBlank('Winston-Salem'), false);
check('directoryTextIsBlank(undefined)', directoryTextIsBlank(undefined), true);
check("hasDirectoryType(['IOP / PHP'])", hasDirectoryType(['IOP / PHP']), true);
check("hasDirectoryType(['Therapist'])", hasDirectoryType(['Therapist']), true);
check('hasDirectoryType(undefined)', hasDirectoryType(undefined), false);
check("isIndividualProfessional(['Interventionist', 'Therapist'])", isIndividualProfessional(['Interventionist', 'Therapist']), true);
check("isIndividualProfessional(['Therapist', 'Sober Living'])", isIndividualProfessional(['Therapist', 'Sober Living']), false);
check('isIndividualProfessional([])', isIndividualProfessional([]), false);
check("directoryCostLabel(['Interventionist'])", directoryCostLabel(['Interventionist']), 'Typical fee');
check("directoryCostLabel(['Inpatient'])", directoryCostLabel(['Inpatient']), 'Cash price');
check("directoryCostLabel(['Therapist', 'IOP / PHP'])", directoryCostLabel(['Therapist', 'IOP / PHP']), 'Cash price');

console.log('\n— directoryMissingFieldsMessage (mirrors public.directory_missing_fields_message) —');
const pick = (...wanted) => DIRECTORY_SUBMISSION_FIELDS.filter((field) => wanted.includes(field.key));
check('nothing missing', directoryMissingFieldsMessage([]), '');
check('one field', directoryMissingFieldsMessage(pick('types')),
  'Add partner type to submit this partner to the shared directory.');
check('two fields', directoryMissingFieldsMessage(pick('email', 'monthly_cost')),
  'Add email and cost to submit this partner to the shared directory.');
check('three fields', directoryMissingFieldsMessage(pick('city', 'state', 'website')),
  'Add city, state, and website to submit this partner to the shared directory.');
check('the sparse-program sentence the server raises',
  directoryMissingFieldsMessage(directoryMissingFields({
    organization: 'Halfway There House', name: 'Front Desk', types: ['Sober Living'], phone: '(541) 555-0101',
  })),
  'Add city, state, email, website, cost, and insurance or private pay to submit this partner to the shared directory.');

console.log('\n— lockstep with the SQL definition —');
// Latest migration that defines directory_submission_field_labels().
const migrationsDir = path.join(repoRoot, 'supabase', 'migrations');
const marker = 'CREATE OR REPLACE FUNCTION public.directory_submission_field_labels()';
const defining = readdirSync(migrationsDir).filter((file) => file.endsWith('.sql')).sort()
  .filter((file) => readFileSync(path.join(migrationsDir, file), 'utf8').includes(marker));
check('a migration defines directory_submission_field_labels()', defining.length > 0, true);
if (defining.length > 0) {
  const sql = readFileSync(path.join(migrationsDir, defining[defining.length - 1]), 'utf8');
  const start = sql.lastIndexOf(marker);
  const body = sql.slice(start, sql.indexOf('$$;', start));
  const sqlFields = [...body.matchAll(/\('([a-z_]+)',\s*'([^']+)'\)/g)].map((match) => ({ key: match[1], label: match[2] }));
  check(`keys and labels match ${defining[defining.length - 1]}`, sqlFields, DIRECTORY_SUBMISSION_FIELDS);
  const typeList = `ARRAY[${DIRECTORY_LISTABLE_TYPES.map((type) => `'${type}'`).join(', ')}]::text[]`;
  check('the SQL type list matches DIRECTORY_LISTABLE_TYPES', sql.includes(typeList), true);
}

// ─── A program's price for its usual stay ──────────────────────────────────
// Same figures as supabase/tests/stay_length_price_test.sql.
check('stay choices', [...STAY_LENGTHS], [7, 14, 30, 60, 90]);
check('stay labels', STAY_LENGTHS.map(stayLengthLabel), ['1 week', '2 weeks', '30 days', '60 days', '90 days']);
check('90-day price → 30-day figure', stayPriceMonthly(45000, 90), 15000);
check('weekly rent → 30-day figure', stayPriceMonthly(1500, 7), 6429);
check('two-week price → 30-day figure', stayPriceMonthly(20000, 14), 42857);
check('listed price prefers the stay', listedPrice({ monthlyCost: 15000, stayCost: 45000, stayDays: 90 }), { price: 45000, days: 90 });
check('no stay → monthly for 30 days', listedPrice({ monthlyCost: 9000 }), { price: 9000, days: 30 });
check('an odd stay is ignored', listedPrice({ monthlyCost: 9000, stayCost: 30000, stayDays: 45 }), { price: 9000, days: 30 });
check('nothing on file', listedPrice({ monthlyCost: 0 }), null);
check('90-day text', programPriceText({ monthlyCost: 15000, stayCost: 45000, stayDays: 90, types: ['Inpatient'] }), '$45,000 for the full 90-day stay (about $15,000 per 30 days)');
check('2-week text', programPriceText({ monthlyCost: 42857, stayCost: 20000, stayDays: 14, types: ['Detox'] }), '$20,000 for 2 weeks (about $42,857 per 30 days)');
check('weekly text', programPriceText({ monthlyCost: 6429, stayCost: 1500, stayDays: 7, types: ['Sober Living'] }), '$1,500 per week (about $6,429 per 30 days)');
check('30-day text', programPriceText({ monthlyCost: 15000, types: ['IOP / PHP'] }), '$15,000 per 30 days');
check('short 90-day text', programPriceText({ monthlyCost: 15000, stayCost: 45000, stayDays: 90 }, { short: true }), '$45,000 for 90 days (~$15,000/mo)');
check('short weekly text', programPriceText({ monthlyCost: 6429, stayCost: 1500, stayDays: 7 }, { short: true }), '$1,500/week (~$6,429/mo)');
check('60 and 90 days are set stays', [7, 14, 30, 60, 90].map((stayDays) => fixedStayDays({ monthlyCost: 1, stayCost: 9000, stayDays })), [null, null, null, 60, 90]);
check('a monthly price is no set stay', fixedStayDays({ monthlyCost: 9000 }), null);
check('a stay price over $10M is refused', stayPriceProblem(12000000, 90, ['Inpatient']), 'A price for a stay can be at most $10,000,000.');
check('a 30-day price has no cap here', stayPriceProblem(12000000, 30, ['Inpatient']), null);
check('$10M is allowed', stayPriceProblem(10000000, 90, ['Inpatient']), null);
check('a row with no stay clears both keys', stayPriceFromRow({ stay_cost: null, stay_days: null }), { stayCost: undefined, stayDays: undefined });
check('a professional has no set stay', fixedStayDays({ monthlyCost: 2500, stayCost: 9000, stayDays: 90, types: ['Interventionist'] }), null);
check('short 30-day text', programPriceText({ monthlyCost: 15000 }, { short: true }), '$15,000/mo');
check('professional fee ignores any stay', programPriceText({ monthlyCost: 2500, stayCost: 9000, stayDays: 90, types: ['Interventionist'] }), '$2,500 typical fee');
check('no price → null', programPriceText({ monthlyCost: 0, types: ['Detox'] }), null);
check('form: a 90-day price saves its stay', priceFromForm(45000, 90, ['Inpatient']), { monthlyCost: 15000, stayCost: 45000, stayDays: 90 });
check('form: a 30-day price saves no stay', priceFromForm(15000, 30, ['Inpatient']), { monthlyCost: 15000, stayCost: undefined, stayDays: undefined });
check('form: a professional fee saves no stay', priceFromForm(2500, 90, ['Interventionist']), { monthlyCost: 2500, stayCost: undefined, stayDays: undefined });
check('form: blank', priceFromForm(null, 90, ['Inpatient']), { monthlyCost: 0, stayCost: undefined, stayDays: undefined });
check('form loads the stay price', priceForForm({ monthlyCost: 15000, stayCost: 45000, stayDays: 90, types: ['Inpatient'] }), { price: '45000', stayDays: 90 });
check('form loads a monthly price as 30 days', priceForForm({ monthlyCost: 9000, types: ['Inpatient'] }), { price: '9000', stayDays: 30 });
check('form loads a professional fee', priceForForm({ monthlyCost: 2500, stayCost: 9000, stayDays: 90, types: ['Therapist'] }), { price: '2500', stayDays: 30 });
// Editing a directory-linked partner keeps what the form does not show
// (audit D6): its levels while the types are unchanged, and 'Cash pay'
// next to plans.
{
  const linked = { types: ['Inpatient', 'Detox'], levels: ['Inpatient', 'Detox', 'Residential'], insurance: ['Aetna', 'Cash pay'] };
  check('edit: same types keep the listing levels', partnerEditFields({ types: ['Detox', 'Inpatient'], insurance: ['Aetna'], privatePayOnly: false }, linked).levels, ['Inpatient', 'Detox', 'Residential']);
  check('edit: Cash pay next to plans is kept', partnerEditFields({ types: ['Inpatient', 'Detox'], insurance: ['Aetna'], privatePayOnly: false }, linked).insurance, ['Aetna', 'Cash pay']);
  check('edit: a plan added still keeps Cash pay', partnerEditFields({ types: ['Inpatient', 'Detox'], insurance: ['Aetna', 'Cigna'], privatePayOnly: false }, linked).insurance, ['Aetna', 'Cigna', 'Cash pay']);
  check('edit: new types replace the levels', partnerEditFields({ types: ['Inpatient'], insurance: ['Aetna'], privatePayOnly: false }, linked).levels, ['Inpatient']);
  check('edit: all plans removed follows the private-pay box', partnerEditFields({ types: ['Inpatient'], insurance: [], privatePayOnly: true }, linked).insurance, ['Cash pay']);
  check('edit: no Cash pay before, none added', partnerEditFields({ types: ['Inpatient'], insurance: ['Aetna'], privatePayOnly: false }, { types: ['Inpatient'], levels: ['Inpatient'], insurance: ['Aetna'] }).insurance, ['Aetna']);
  check('new partner: levels are the types', partnerEditFields({ types: ['Detox'], insurance: [], privatePayOnly: false }, null), { levels: ['Detox'], insurance: [] });
  check('edit: no stored levels fall back to the types', partnerEditFields({ types: ['Detox'], insurance: [], privatePayOnly: false }, { types: ['Detox'], levels: [], insurance: [] }).levels, ['Detox']);
}
{
  const stayMigration = readFileSync(path.join(repoRoot, 'supabase/migrations/20261206100000_stay_length_price.sql'), 'utf8');
  check('the SQL stay list matches STAY_LENGTHS', /stay_days IN \(7, 14, 30, 60, 90\)/.test(stayMigration), true);
}

console.log(failures === 0 ? '\nAll directory-submission checks passed.' : `\n${failures} directory-submission check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
