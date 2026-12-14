import { assertEquals, assertThrows } from 'jsr:@std/assert@1';
import { conferenceJob, parseEvents } from './conferences.ts';
import { AssistOutputError, AssistRequestError } from './common.ts';
const url = 'https://organizer.example/2027';
const sources = [{ type: 'web_search_tool_result', content: [{ type: 'web_search_result', url }] }];
Deno.test('four quarter prompts only send the selected focus and dates', () => {
  for (const quarter of [1, 2, 3, 4]) {
    const job = conferenceJob({ year: 2027, quarter, focus: 'Family recovery', client: 'Private record' });
    assertEquals(job.prompt.includes('Private record'), false);
    assertEquals(job.prompt.includes('months ' + (3 * quarter - 2) + ' through ' + 3 * quarter), true);
  }
  assertThrows(() => conferenceJob({ year: 2027, quarter: 1, focus: 'arbitrary data' }), AssistRequestError);
});
Deno.test('discovery requires a matching web result and valid dates in the selected quarter', () => {
  const line =
    'Winter Symposium | 2027-01-31 | 2027-02-03 | Colorado Springs | ' + url + ' | What should we discuss?';
  const events = parseEvents(
    [
      line,
      line.replace('01-31', '02-30'),
      line.replace('02-03', '01-30'),
      line.replace(url, url + 'unverified'),
    ].join('\n'),
    sources,
    2027,
    1,
  );
  assertEquals(events.events.length, 1);
  assertEquals(events.events[0].url, url);
  assertEquals(parseEvents(line, sources, 2027, 2).events, []);
  assertThrows(() => parseEvents(line, [], 2027, 1), AssistOutputError);
});
