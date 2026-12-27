import { SECTIONS, sectionAnswerLines, safetyFlags, type Answers, type Field } from './assessment-schema';

// Serialize only recognized form options. No free text (including names in nested lists),
// photos, dates, insurance fields, case identifiers, or contact information.
function structured(field: Field, value: unknown): unknown {
  switch (field.kind) {
    case 'choice':
      return (field.values ?? field.options).find((choice) => choice === value);
    case 'multi':
      return Array.isArray(value) ? field.options.filter((v) => value.includes(v)) : [];
    case 'yesno':
      return value === 'yes' || value === 'no' || value === true ? value : undefined;
    case 'dsm':
      return value; // sectionAnswerLines renders only fixed criterion labels.
    case 'list':
      if (!Array.isArray(value)) return [];
      return value
        .map((row) => Object.fromEntries(field.fields.map((child) => [child.id, structured(child, row?.[child.id])])));
    default:
      return undefined;
  }
}

export function reviewFacts(answers: Answers): string[] {
  const safe: Answers = {};
  const facts: string[] = [];
  if (safetyFlags(answers).includes('safety_concern'))
    facts.push('The form flagged a written safety concern. Details withheld for direct professional review.');
  for (const section of SECTIONS) {
    if (section.id === 'contact' || section.id === 'demographics') continue;
    for (const f of section.fields) safe[f.id] = structured(f, answers[f.id]);
    for (const { label, value } of sectionAnswerLines(section, safe)) {
      // Keep each structured row intact and independently citable. Never silently clip a fact.
      for (const line of value.split('\n')) {
        if (line.trim()) facts.push((label + ' · ' + line).replace(/\s+/g, ' '));
      }
    }
  }
  return facts;
}
