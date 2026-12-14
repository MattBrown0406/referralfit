// Public organizer listings checked December 14, 2026. Questions are our own.
export type EventIdea = {
  title: string;
  start: string;
  end: string;
  place: string;
  url: string;
  idea: string;
};
export const events: EventIdea[] = [
  [
    '52nd Annual Winter Symposium on Addiction and Mental Health',
    '01-31',
    '02-03',
    'Hotel Polaris · Colorado Springs, CO',
    'https://addictionandmentalhealth.org/',
    'Which programs can involve family members early in the handoff?',
  ],
  [
    'ADAA Conference',
    '04-01',
    '04-03',
    'Atlanta, GA',
    'https://adaa.org/adaa-conference',
    'Who accepts referrals for anxiety alongside substance use concerns?',
  ],
  [
    'ASAM 58th Annual Conference',
    '04-08',
    '04-11',
    'Minneapolis, MN',
    'https://annualconference.asam.org/aaStatic.asp?SFP=VUpZTVBUVEhAMjcwNzNAQWJvdXQgQVNBTSA1OHRoIEFubnVhbCBDb25mZXJlbmNl',
    'Ask addiction medicine teams about continuity after discharge.',
  ],
  [
    'NatCon 2027',
    '04-12',
    '04-14',
    'New Orleans, LA',
    'https://natcon.thenationalcouncil.org/faq/',
    'Meet community behavioral health partners who handle urgent referrals.',
  ],
  [
    'NAATP National',
    '05-23',
    '05-25',
    'Crystal Gateway Marriott · DC area',
    'https://www.naatp.org/training/upcoming/naatp-national-2027',
    'Compare intake hours and ask who can resolve a stalled referral.',
  ],
  [
    'CPDD Annual Scientific Meeting',
    '06-26',
    '06-30',
    'Toronto, Canada',
    'https://cpdd.org/',
    'Find researchers measuring engagement after treatment.',
  ],
  [
    'APA Convention',
    '08-12',
    '08-14',
    'San Francisco, CA + virtual',
    'https://www.apa.org/convention/',
    'Meet psychologists who offer family support after placement.',
  ],
  [
    'NAADAC IMPACT and Hill Day',
    '08-14',
    '08-17',
    'Washington, DC',
    'https://www.naadac.org/annualconference',
    'Identify recovery support partners for clients returning home.',
  ],
  [
    'AACAP Annual Meeting',
    '10-25',
    '10-30',
    'New York, NY',
    'https://www.aacap.org/AACAP/AACAP/CME_and_Meetings/Annual_Meeting/AM27.aspx',
    'Ask about adolescent referrals and caregiver involvement.',
  ],
  [
    'AAAP Annual Meeting',
    '11-11',
    '11-14',
    'Washington, DC',
    'https://www.aaap.org/training-events/annual-meeting/2026-annual-meeting-and-scientific-symposium/',
    'Ask addiction psychiatrists how they coordinate with outside practices.',
  ],
  [
    'ABCT Annual Convention',
    '11-18',
    '11-21',
    'New Orleans, LA',
    'https://www.abct.org/convention-ce/annual-conventions/',
    'Discuss outpatient transition plans with behavioral therapists.',
  ],
].map(([title, start, end, place, url, idea]) => ({
  title,
  start: '2027-' + start,
  end: '2027-' + end,
  place,
  url,
  idea,
}));
export function dedupe(list: EventIdea[]) {
  const seen = new Set<string>();
  return list
    .filter((e) => {
      const key = e.start + '|' + e.title.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (seen.has(key) || seen.has(e.start + e.url)) return false;
      seen.add(key);
      seen.add(e.start + e.url);
      return true;
    })
    .sort((a, b) => a.start.localeCompare(b.start));
}
