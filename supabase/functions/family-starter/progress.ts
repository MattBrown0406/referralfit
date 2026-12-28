import { createHmac } from 'node:crypto';
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.110.8';
import type { Provider } from './provider.ts';
type DB = SupabaseClient;
const valid = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);
export async function progress(
  client: DB,
  owner: string,
  input: Record<string, unknown>,
  target: string,
  secret: string,
  provider: Provider,
) {
  let action = input.progress;
  const id = input.caseId;
  if (!owner || typeof id !== 'string' || typeof action !== 'string' || !['pair', 'read', 'stop'].includes(action))
    return 400;
  const { data: record, error } = await client
    .from('cases')
    .select('id,status,org_id')
    .eq('id', id)
    .eq('is_sample', false)
    .maybeSingle();
  if (error) throw Error();
  if (!record || ['closed', 'lost'].includes(record.status)) return 403;
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const where = { case_id: id, owner_id: owner, org_id: record.org_id };
  const rows = () => admin.from('rf_progress_connections');
  const load = () => rows().select('transfer_key,expires,stopping').match(where).maybeSingle();
  const { data: link, error: loadError } = await load();
  if (loadError) throw Error();
  const retire = async (key: string) => {
    const { error } = await rows().delete().match(where).eq('transfer_key', key);
    if (error) throw Error();
    return { connected: false };
  };
  if (link && Date.parse(link.expires) <= Date.now()) return retire(link.transfer_key);
  if (action === 'pair') {
    if (!valid(input.code) || input.authorized !== true) return 400;
    if (link) return 409;
  } else {
    if (!link) return { connected: false };
    // Never resume reads after a failed disconnect. Refresh retries only the stop.
    if (link.stopping) action = 'stop';
    else if (action === 'stop') {
      const { error } = await rows().update({ stopping: true }).match(where).eq('transfer_key', link.transfer_key);
      if (error) throw Error();
    }
  }
  const token = action === 'pair' ? input.code : link?.transfer_key;
  if (!valid(token)) throw Error();
  const result = await fetch(target, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(12000),
    headers: { 'Content-Type': 'application/json', 'x-starter-secret': secret },
    body: JSON.stringify({
      version: 4,
      tag: createHmac('sha256', secret)
        .update('group/' + owner + '/' + id.toLowerCase())
        .digest('hex'),
      progress: action,
      token,
      ...provider(token),
    }),
  });
  if (result.status === 410) return link ? retire(token) : 409;
  if (!result.ok) throw Error();
  const data = await result.json();
  if (action === 'stop') {
    if (data.stopped !== true) throw Error();
    return retire(token);
  }
  if (!(Date.parse(data.expires) > Date.now())) throw Error();
  if (action === 'pair') {
    if (!valid(data.key)) throw Error();
    const { error } = await rows().insert({ ...where, transfer_key: data.key, expires: data.expires });
    if (error) throw Error();
    return { connected: true, expires: data.expires };
  }
  const { total, completed, overdue, expires, asOf } = data;
  if (
    ![total, completed, overdue].every((x) => Number.isSafeInteger(x) && x >= 0) ||
    completed + overdue > total ||
    !Number.isFinite(Date.parse(asOf))
  )
    throw Error();
  // A disconnect or case closure may have happened during the remote read.
  const { data: current, error: recheckError } = await load();
  if (recheckError || current?.stopping) throw Error();
  if (!current || current.transfer_key !== token || !(Date.parse(current.expires) > Date.now()))
    return { connected: false };
  return { connected: true, total, completed, overdue, expires, asOf };
}
