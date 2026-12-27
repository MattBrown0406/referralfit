import { AssistOutputError, AssistRequestError, record } from './common.ts';

export const topics = [
  'alignment',
  'boundaries',
  'money',
  'support',
  'home',
  'conversation',
  'continuity',
  'enabling',
  'communication',
  'preparation',
  'expectations',
  'discharge',
  'personal',
  'accountability',
];

export function checkedTopics(value: unknown, allowed = topics): string[] {
  if (
    !Array.isArray(value) ||
    !value.length ||
    value.length > topics.length ||
    new Set(value).size !== value.length ||
    value.some((k) => typeof k !== 'string' || !allowed.includes(k))
  )
    return [];
  return value;
}

export function familyStarterJob(body: unknown) {
  const candidates = checkedTopics(record(body).candidates);
  if (!candidates.length) throw new AssistRequestError('Select assessment topics first.');
  const suggestions = {
    type: 'array',
    items: {
      type: 'object',
      additionalProperties: false,
      required: ['topic', 'coaching'],
      properties: { topic: { type: 'string', enum: candidates }, coaching: { type: 'string' } },
    },
  };
  return {
    prompt: 'Compose the plan from these structured indicators only: ' + candidates.join(', '),
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['steps'],
      properties: { steps: suggestions },
    },
    check(raw: string) {
      const steps = record(JSON.parse(raw)).steps;
      if (
        !Array.isArray(steps) ||
        !checkedTopics(
          steps.map((s) => record(s).topic),
          candidates,
        ).length ||
        steps.some((s) => typeof s.coaching !== 'string' || !s.coaching.trim() || s.coaching.length > 350)
      )
        throw new AssistOutputError('Review the suggested topics manually.');
      return { steps: steps.map((s) => ({ topic: s.topic, coaching: s.coaching.trim() })) };
    },
  };
}
