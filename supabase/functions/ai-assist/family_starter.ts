import { AssistOutputError, AssistRequestError, record } from './common.ts';

export const topics = ['alignment', 'boundaries', 'money', 'support', 'home', 'conversation', 'continuity'];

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
  return {
    prompt: 'Assessment topics available for discussion: ' + candidates.join(', '),
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['priorities'],
      properties: { priorities: { type: 'array', items: { type: 'string', enum: candidates } } },
    },
    check(raw: string) {
      const priorities = checkedTopics(record(JSON.parse(raw)).priorities, candidates);
      if (!priorities.length || priorities.length > 3)
        throw new AssistOutputError('Review the suggested topics manually.');
      return { priorities };
    },
  };
}
