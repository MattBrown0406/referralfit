import { createClient } from 'npm:@supabase/supabase-js@2.110.8';
import { requiredEnv } from '../_shared/webhooks.ts';
import { readEpisode, type Link, type Credentials } from './episode.ts';
const headers = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-allow-headers': 'authorization, apikey, x-client-info, content-type',
  'cache-control': 'no-store',
};
const reply = (status: string, note = '') => Response.json({ status, note }, { headers });
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (req.method !== 'POST') return new Response(null, { status: 405, headers });
  try {
    const token = /^Bearer (\S+)$/i.exec(req.headers.get('authorization') || '')?.[1];
    if (!token) return reply('denied');
    const db = createClient(requiredEnv('SUPABASE_URL'), requiredEnv('SUPABASE_SERVICE_ROLE_KEY'), {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const {
      data: { user },
      error,
    } = await db.auth.getUser(token);
    if (error || !user) return reply('denied');
    const { org, id, ref, attested, approved } = await req.json();
    if (attested !== true || ![org, id, ref].every((x) => typeof x === 'string' && /^[a-f0-9-]{36}$/.test(x)))
      return reply('denied');
    const args = { p_actor: user.id, p_org: org, p_ref: ref, p_case: id };
    const { data: link, error: err } = await db.rpc('kipu_access', args);
    if (err || !link) return reply('unlinked');
    const key = org + ':' + link.partner + ':' + link.location;
    const config = JSON.parse(Deno.env.get('KIPU_CONNECTIONS') || '{}');
    const creds: Credentials = config[key];
    if (!creds?.clientId || !creds?.clientSecret) return reply('unlinked');
    const note = await readEpisode(link as Link, creds);
    if (!note) return reply('empty');
    // Never persist caller-supplied content. Re-fetch on approval and check for intervening changes.
    const importing = approved !== undefined;
    const changed = importing && approved !== note;
    const check = await db.rpc('kipu_access', {
      ...args,
      p_expected: link,
      p_note: importing && !changed ? note : null,
    });
    if (check.error || !check.data) return reply('denied');
    return reply(changed ? 'changed' : importing ? 'saved' : 'preview', note);
  } catch {
    return reply('unavailable');
  }
});
