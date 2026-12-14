type Slot = { id: string; starts: string; minutes: number; travel: number; version: number; changed: string };
const stamp = (ms: number) =>
  new Date(ms)
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');
export function calendar(rows: Slot[]) {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//ReferralFit//Schedule//EN',
    'CALSCALE:GREGORIAN',
  ];
  for (const r of rows) {
    const at = Date.parse(r.starts);
    lines.push(
      'BEGIN:VEVENT',
      'UID:' + r.id + '@referralfit.com',
      'SEQUENCE:' + r.version,
      'DTSTAMP:' + stamp(Date.parse(r.changed)),
      'DTSTART:' + stamp(at - r.travel * 60000),
      'DTEND:' + stamp(at + r.minutes * 60000),
      'SUMMARY:Busy',
      'CLASS:PRIVATE',
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      'DESCRIPTION:Appointment',
      'TRIGGER:-PT15M',
      'END:VALARM',
      'END:VEVENT',
    );
  }
  return [...lines, 'END:VCALENDAR', ''].join('\r\n');
}
