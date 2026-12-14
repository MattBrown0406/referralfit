import { createClient } from 'npm:@supabase/supabase-js@2.110.8';
import { requiredEnv } from '../_shared/webhooks.ts';
import { calendar } from './events.ts';
Deno.serve(async (req) => {
  const token =
    new URL(req.url).pathname
      .split('/')
      .pop()
      ?.replace(/\.ics$/, '') || '';
  if (!['GET', 'HEAD'].includes(req.method) || !/^([0-9a-f]{64})$/.test(token))
    return new Response(null, { status: 404 });
  const db = createClient(requiredEnv('SUPABASE_URL'), requiredEnv('SUPABASE_SERVICE_ROLE_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const rows = [];
  for (let start = 0; ; start += 500) {
    const { data, error } = await db
      .rpc('calendar_slots', { p_token: token })
      .order('starts')
      .order('id')
      .range(start, start + 499);
    if (error || !data) return new Response(null, { status: 503 });
    rows.push(...data);
    if (data.length < 500) break;
  }
  return new Response(req.method === 'HEAD' ? null : calendar(rows), {
    headers: {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Cache-Control': 'private, no-store',
      'X-Robots-Tag': 'noindex',
    },
  });
});
