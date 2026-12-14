import { assertEquals, assertThrows } from 'jsr:@std/assert@1';
import { documentationJob } from './documentation.ts';
import { AssistOutputError, AssistRequestError } from './common.ts';
const source = 'We attended 2 family support meetings and agreed to call tomorrow.';
const draft = {
  kind: 'Case note',
  quote: 'attended 2 family support meetings',
  text: 'Reported attending 2 meetings.',
};
Deno.test('drafts omit unrelated context and reject unsupported source material', () => {
  const job = documentationJob({ source, case: 'Sensitive' });
  assertEquals(job.prompt.includes('Sensitive'), false);
  assertEquals(
    job.check(
      JSON.stringify({
        drafts: [
          draft,
          draft,
          { ...draft, kind: 'Goals and milestones', text: 'Attended 7 meetings' },
          { ...draft, kind: 'Family summary', quote: 'A fabricated quote' },
          { ...draft, kind: 'Send email' },
        ],
      }),
    ),
    { drafts: [draft] },
  );
  assertThrows(() => job.check('{"drafts":[]}'), AssistOutputError);
  assertThrows(() => documentationJob({ source: 'tiny' }), AssistRequestError);
  assertThrows(() => documentationJob({ source: 'x'.repeat(24001) }), AssistRequestError);
});
