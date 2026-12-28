import { createHmac } from 'node:crypto';
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.110.8';
import type { Provider } from './provider.ts';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export async function care(
  client: SupabaseClient,
  owner: string,
  input: Record<string, unknown>,
  url: string,
  secret: string,
  provider: Provider,
) {
  const id = input.caseId,
    action = input.care;
  if (
    typeof id !== 'string' ||
    !uuid.test(id) ||
    typeof action !== 'string' ||
    !['status', 'shared', 'invite', 'sent', 'cancel', 'propose', 'report', 'prepare'].includes(action) ||
    (action !== 'status' && input.authorized !== true)
  )
    return 400;
  const loadCase = () =>
    client.from('cases').select('id,org_id,status').eq('id', id).eq('is_sample', false).maybeSingle();
  const { data: c, error } = await loadCase();
  if (error || !c || ['closed', 'lost'].includes(c.status)) return 403;
  const mac = (text: string) => createHmac('sha256', secret).update(text).digest('hex');
  const tag = mac('group/' + owner + '/' + id.toLowerCase());
  const nonce = crypto.randomUUID().replaceAll('-', '');
  const payload: Record<string, unknown> = {};
  const contacts = new Map<string, string>();
  if (['status', 'invite', 'sent', 'cancel'].includes(action)) {
    const { data: rows, error: err } = await client
      .from('case_contacts')
      .select('id')
      .eq('case_id', id)
      .eq('org_id', c.org_id);
    if (err || !rows) return 403;
    for (const row of rows) contacts.set(mac('invite/' + tag + '/' + row.id), row.id);
    if (action !== 'status') {
      if (typeof input.contact !== 'string' || !uuid.test(input.contact)) return 400;
      const key = mac('invite/' + tag + '/' + input.contact);
      if (!contacts.has(key)) return 403;
      payload.slot = key;
      if (action === 'invite') {
        if (
          typeof input.job !== 'string' ||
          !['transport', 'support', 'coordinator', 'boundaries', 'participant'].includes(input.job)
        )
          return 400;
        payload.job = input.job;
      }
      if (action !== 'invite' || input.revision != null) {
        if (typeof input.revision !== 'string' || !uuid.test(input.revision)) return 400;
        payload.revision = input.revision;
      }
    }
  }
  if (action === 'prepare') {
    const { data: desk, error } = await client.rpc('intervention_desk', { p_action: 'read', p_case: id });
    if (error || !desk?.submitted) return 409;
    const a = desk.facts;
    Object.assign(payload, {
      safety:
        a.urgent === true ||
        !!a.immediateSafetyConcerns ||
        ['once', 'repeated'].includes(a.limitFear) ||
        [a.violenceHistory, a.suicideIdeation, a.homicidalIdeation, a.suicideAttemptsHistory].includes('yes'),
      credibility:
        a.limitTrust === 'repeated' ||
        a.limitKept === 'repeated' ||
        (a.limitTrust === 'once' && a.limitKept === 'once'),
      alignment: a.limitSplit === 'repeated' || ['divided', 'conflicted'].includes(a.familyUnityLevel),
      unknown: [a.limitTrust, a.limitKept, a.limitFear].some((v) => !['once', 'never', 'repeated'].includes(v)),
      checks: desk.checks,
      event: desk.history?.[0]?.event ?? '',
    });
  }
  if (action === 'propose') {
    if (
      typeof input.request !== 'string' ||
      !uuid.test(input.request) ||
      typeof input.title !== 'string' ||
      typeof input.detail !== 'string' ||
      typeof input.stage !== 'string' ||
      !input.title.trim() ||
      input.title.length > 100 ||
      !input.detail.trim() ||
      input.detail.length > 800 ||
      typeof input.days !== 'number' ||
      ![1, 3, 7, 14].includes(input.days) ||
      (input.person != null && (typeof input.at !== 'string' || !Number.isFinite(Date.parse(input.at)))) ||
      (input.person != null && (typeof input.person !== 'string' || !/^[a-f0-9]{64}$/.test(input.person)))
    )
      return 400;
    if (input.confirmedStage === true) {
      if (typeof input.assessmentId !== 'string' || !uuid.test(input.assessmentId)) return 400;
      const { data: latest, error: err } = await client
        .from('family_assessments')
        .select('id,status')
        .eq('case_id', id)
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (err || latest?.id !== input.assessmentId || latest.status !== 'submitted') return 409;
      const check = await client.rpc('assessment_care_stage', { p_assessment: input.assessmentId });
      if (check.error || check.data !== input.stage) return 409;
    }
    Object.assign(payload, {
      title: input.title,
      detail: input.detail,
      days: input.days,
      request: input.request,
      stage: input.stage,
      person: input.person ?? null,
      at: input.person ? input.at : undefined,
    });
  }
  const sensitive = action === 'report' || !!payload.person;
  const loadGrant = async () => {
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const r = await admin
      .from('rf_progress_connections')
      .select('transfer_key,expires,stopping')
      .match({ case_id: id, owner_id: owner, org_id: c.org_id })
      .maybeSingle();
    return !r.error && r.data && !r.data.stopping && Date.parse(r.data.expires) > Date.now()
      ? r.data.transfer_key
      : null;
  };
  if (sensitive) {
    payload.token = await loadGrant();
    if (!payload.token) return 403;
  }
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-starter-secret': secret },
    redirect: 'error',
    signal: AbortSignal.timeout(12000),
    body: JSON.stringify({ version: 7, nonce, tag, ...provider(nonce), action, payload }),
  });
  if (!response.ok) return response.status === 403 ? 403 : 503;
  const data = await response.json();
  const current = await loadCase();
  if (
    current.error ||
    !current.data ||
    current.data.org_id !== c.org_id ||
    ['closed', 'lost'].includes(current.data.status) ||
    (sensitive && (await loadGrant()) !== payload.token)
  )
    return 403;
  if (action === 'status' && data.invitations) {
    data.invitations = data.invitations.flatMap(
      (i: { slot: string; revision: string; job: string; state: string; expires: string; sent?: string }) =>
        contacts.has(i.slot)
          ? [
              {
                contact: contacts.get(i.slot),
                revision: i.revision,
                job: i.job,
                state: i.state,
                expires: i.expires,
                sent: i.sent,
              },
            ]
          : [],
    );
  }
  return data;
}
