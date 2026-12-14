import { assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { calendar } from './events.ts';
Deno.test('busy-only calendar blocks travel and includes an alarm without case details', () => {
  const input = {
    id: 'abcd',
    starts: '2027-03-10T09:00:00-07:00',
    minutes: 45,
    travel: 30,
    version: 1,
    changed: '2027-02-14T00:00:00Z',
    title: 'Private',
    service: 'Coaching',
  };
  const ics = calendar([input]);
  assertStringIncludes(ics, 'DTSTART:20270310T153000Z\r\nDTEND:20270310T164500Z');
  assertStringIncludes(ics, 'SUMMARY:Busy');
  assertStringIncludes(ics, 'TRIGGER:-PT15M');
  assertEquals(ics.includes('Private'), false);
  assertEquals(ics.includes('Coaching'), false);
  assertEquals(calendar([]).includes('VEVENT'), false);
});
