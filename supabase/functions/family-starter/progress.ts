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
  const action = input.progress;
  const id = input.caseId;
  if (!owner || typeof id !== 'string' || !['pair', 'read', 'stop'].includes(String(action))) throw Error();
  const { data: record, error } = await client
    .from('cases')
    .select('id,status,org_id')
    .eq('id', id)
    .eq('is_sample', false)
    .maybeSingle();
  if (error || !record || ['closed', 'lost'].includes(record.status)) throw Error();
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const where = { case_id: id, owner_id: owner, org_id: record.org_id };
  const rows = () => admin.from('rf_progress_connections');
  const { data: link, error: loadError } = await rows().select('transfer_key,expires').match(where).maybeSingle();
  if (loadError) throw Error();
  if (link && (action === 'stop' || Date.parse(link.expires) <= Date.now())) {
    const { error } = await rows().delete().match(where).eq('transfer_key', link.transfer_key);
    if (error) throw Error();
    if (action !== 'stop') return { connected: false };
  }
  if (action === 'pair') {
    if (link || !valid(input.code) || input.authorized !== true) throw Error();
  } else if (!link) return { connected: false };
  const token = action === 'pair' ? input.code : link?.transfer_key;
  if (!valid(token)) throw Error();
  const result = await fetch(target, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(12000),
    headers: { 'Content-Type': 'application/json', 'x-starter-secret': secret },
    body: JSON.stringify({ version: 4, progress: action, token, ...provider(token) }),
  });
  if (action === 'stop') return { connected: false };
  if (result.status === 410 && link) {
    const { error } = await rows().delete().match(where).eq('transfer_key', link.transfer_key);
    if (error) throw Error();
    return { connected: false };
  }
  if (!result.ok) throw Error();
  const data = await result.json();
  if (!Number.isFinite(Date.parse(data.expires))) throw Error();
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
  return { connected: true, total, completed, overdue, expires, asOf };
}
