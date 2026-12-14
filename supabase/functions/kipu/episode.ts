// Kipu v4. Accept one provisioned casefile only. No census, names, chart searches or writes.
export type Link = {
  partner: string;
  master: string;
  episode: number;
  location: number;
  release: string;
  assessment: boolean;
};
export type Credentials = {
  clientId: string;
  clientSecret: string;
  assessmentTemplate?: number;
  dischargeTemplate?: number;
};
const root = 'https://api.kipuworks.com';
const invalid = () => {
  throw new Error('Cannot verify program response');
};
function day(value: unknown) {
  if (!value) return '';
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d(?:$|[T ])/.test(value)) return invalid();
  const d = value.slice(0, 10);
  if (!Number.isFinite(Date.parse(d)) || new Date(d).toISOString().slice(0, 10) !== d) return invalid();
  return d;
}
function label(value: unknown) {
  if (value == null) return '';
  if (typeof value !== 'string' || value.length > 150 || /[\x00-\x1f]/.test(value)) return invalid();
  return value.trim();
}
export async function readEpisode(link: Link, creds: Credentials, send: typeof fetch = fetch) {
  const signal = AbortSignal.timeout(25000);
  async function request(path: string, opts: RequestInit) {
    const response = await send(root + path, { ...opts, redirect: 'error', signal });
    if (!response.ok) return invalid();
    return await response.json();
  }
  const auth = await request('/auth/oauth/token', {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      scope: 'openid',
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
    }),
  });
  if (typeof auth?.access_token !== 'string' || !auth.access_token) return invalid();
  const headers = {
    Authorization: 'Bearer ' + auth.access_token,
    Accept: 'application/vnd.kipusystems+json; version=4',
  };
  const base = '/api/episodes/' + link.episode,
    query = 'patient_master_id=' + encodeURIComponent(link.master);
  const file = link.episode + ':' + link.master;
  const { episode: e } = await request(base + '?phi_level=low&' + query, { headers });
  if (e?.casefile_id !== file || e.location_id !== link.location) return invalid();
  const values = [
    ['Pre-admission status', label(e.pre_admission_status)],
    ['Admission date', day(e.admission_date)],
    ['Anticipated discharge', day(e.anticipated_discharge_date)],
    ['Discharge date', day(e.discharge_date)],
    ['Next level of care', label(e.next_level_of_care)],
    ['Next care date', day(e.next_level_of_care_date)],
  ];
  const results = values.filter((v) => v[1]).map((v) => v.join(' · '));
  async function completed(template: number | undefined, title: string) {
    if (!template) return;
    if (!Number.isSafeInteger(template) || template < 1) return invalid();
    const data = await request(
      base + '/patient_evaluations?' + query + '&completed_only=true&per=1&evaluation_id=' + template,
      { headers },
    );
    if (!Array.isArray(data?.episode_evaluations)) return invalid();
    for (const row of data.episode_evaluations) {
      if (row.casefile_id !== file || row.evaluation_id !== template || !/^completed?$/i.test(row.status))
        return invalid();
      results.push(title);
      break;
    }
  }
  if (link.assessment) await completed(creds.assessmentTemplate, 'Assessment · completed');
  await completed(creds.dischargeTemplate, 'Discharge document · completed');
  return results.join('\n');
}
