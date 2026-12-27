import { assessmentReviewJob } from './assessment_review.ts';
import { familyStarterJob, checkedTopics } from './family_starter.ts';
function rejects(fn: () => unknown) {
  try {
    fn();
  } catch {
    return;
  }
  throw Error('Invalid response accepted');
}
Deno.test('Review requires two complete groups and valid references', () => {
  const job = assessmentReviewJob({ facts: ['Family reports disagreement.'] });
  const group = [{ source: 1, point: 'Ask what each person can agree on.' }];
  const valid = job.check(JSON.stringify({ preparation: group, placement: group }));
  if (valid.preparation[0].source !== 1) throw Error();
  for (const placement of [[], null, [{ source: 2, point: 'Unknown' }], [{ source: 1, point: '' }]])
    rejects(() => job.check(JSON.stringify({ preparation: group, placement })));
  rejects(() => assessmentReviewJob({ facts: [] }));
  rejects(() => assessmentReviewJob({ facts: [{}] }));
});
Deno.test('Starter review accepts only a subset of fixed topics', () => {
  const job = familyStarterJob({ candidates: ['boundaries', 'support'] });
  if (job.check('{"priorities":["support"]}').priorities[0] !== 'support') throw Error();
  rejects(() => job.check('{"priorities":["money"]}'));
  for (const value of [[], ['unknown'], ['support', 'support'], [null]]) if (checkedTopics(value).length) throw Error();
});
