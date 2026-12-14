import { assertEquals, assertRejects } from 'jsr:@std/assert@1';
import { readEpisode } from './episode.ts';
const link = {
  partner: 'partner',
  release: 'test',
  episode: 3,
  location: 42,
  master: 'master',
  assessment: true,
};
const creds = { clientId: 'client', clientSecret: 'dummy', assessmentTemplate: 9, dischargeTemplate: 8 };
const example = {
  casefile_id: '3:master',
  location_id: 42,
  first_name: 'Sensitive',
  diagnosis_codes: 'Sensitive',
  admission_date: '2026-09-01',
  anticipated_discharge_date: '2026-10-10',
  next_level_of_care: 'Outpatient',
};
function fake(episode = example, other = false) {
  const calls: string[] = [];
  const send: typeof fetch = async (input, opts) => {
    const url = new URL(String(input));
    calls.push(url.pathname);
    assertEquals(url.origin, 'https://api.kipuworks.com');
    assertEquals(opts?.redirect, 'error');
    if (url.pathname === '/auth/oauth/token') {
      assertEquals(opts?.method, 'POST');
      assertEquals((opts?.body as URLSearchParams).get('grant_type'), 'client_credentials');
      return Response.json({ access_token: 'token' });
    }
    assertEquals(new Headers(opts?.headers).get('Authorization'), 'Bearer token');
    assertEquals(url.searchParams.get('patient_master_id'), 'master');
    if (url.pathname.endsWith('patient_evaluations')) {
      assertEquals(url.searchParams.get('completed_only'), 'true');
      return Response.json({
        episode_evaluations: [
          {
            casefile_id: other ? '4:other' : '3:master',
            status: 'Completed',
            evaluation_id: Number(url.searchParams.get('evaluation_id')),
            created_by: 'Sensitive',
          },
        ],
      });
    }
    assertEquals(url.pathname, '/api/episodes/3');
    assertEquals(url.searchParams.get('phi_level'), 'low');
    return Response.json({ episode });
  };
  return { send, calls };
}
Deno.test('minimum episode view filters names, codes, chart content and metadata', async () => {
  const { send } = fake();
  assertEquals(
    await readEpisode(link, creds, send),
    'Admission date · 2026-09-01\nAnticipated discharge · 2026-10-10\nNext level of care · Outpatient\nAssessment · completed\nDischarge document · completed',
  );
});
Deno.test('no assessment lookup without the specific scope', async () => {
  const { send, calls } = fake();
  const note = await readEpisode({ ...link, assessment: false }, creds, send);
  assertEquals(note.includes('Assessment'), false);
  assertEquals(calls.length, 3);
});
Deno.test('wrong episode, program, evaluation and invalid date fail closed', async () => {
  for (const change of [{ casefile_id: '9:master' }, { location_id: 41 }, { admission_date: '2026-02-31' }])
    await assertRejects(() => readEpisode(link, creds, fake({ ...example, ...change }).send));
  await assertRejects(() => readEpisode(link, creds, fake(example, true).send));
});
