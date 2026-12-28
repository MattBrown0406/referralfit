// Manual draft transfer and separately authorized progress counts. Case details stay local.
import { createHmac } from 'node:crypto';
import { mailbox } from './mailbox.ts';
import { providerFor } from './provider.ts';
import { care } from './care.ts';
import { progress } from './progress.ts';
import { createClient } from 'npm:@supabase/supabase-js@2.110.8';
import { checkedTopics } from '../ai-assist/family_starter.ts';

const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Cache-Control': 'no-store',
};
const reply = (status: number) => Response.json({ received: status === 200 }, { status, headers });
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (req.method !== 'POST') return reply(405);
  const secret = Deno.env.get('STARTER_TRANSFER_SECRET');
  const target = Deno.env.get('FAMILYBRIDGE_STARTER_URL');
  if (
    !secret ||
    secret.length < 32 ||
    !target ||
    !/^https:\/\/[a-z0-9]+\.supabase\.co\/functions\/v1\/referralfit-starter$/.test(target)
  )
    return reply(503);
  const auth = req.headers.get('authorization') || '';
  if (!auth.startsWith('Bearer ')) return reply(401);
  try {
    const client = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
      global: { headers: { Authorization: auth } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const user = await client.auth.getUser(auth.slice(7));
    if (!user.data.user || user.error) return reply(401);
    const provider = providerFor(user.data.user);
    if (!provider) return reply(403);
    if (Number(req.headers.get('content-length')) > 8192) return reply(413);
    const input = await req.json();
    if (input?.mailbox !== undefined) {
      const status = await mailbox(user.data.user, secret, input.mailbox, input.verificationCode);
      return Response.json({ status }, { headers });
    }
    if (input?.group !== undefined && (input.group !== true || input.invite !== undefined ||
        input.progress !== undefined || input.stage !== undefined || input.code !== undefined)) return reply(400);
    if (input?.invite !== undefined && input?.progress !== undefined) return reply(400);
    if (input?.progress !== 'stop' && (await mailbox(user.data.user, secret, 'status', null)) !== 'verified')
      return reply(403);
    if (input?.care !== undefined) {
      if (input.progress !== undefined || input.group !== undefined || input.invite !== undefined) return reply(400);
      const data = await care(client, user.data.user.id, input, target, secret, provider);
      if (typeof data === 'number') return reply(data);
      return Response.json(data, { headers });
    }
    if (input?.progress !== undefined) {
      if (typeof input.caseId !== 'string' || !uuid.test(input.caseId)) return reply(400);
      const data = await progress(client, user.data.user.id, input, target, secret, provider);
      if (typeof data === 'number') return reply(data);
      return Response.json(data, { headers });
    }
    const topics = checkedTopics(input?.topics);
    const group = input?.group === true;
    const invite = input?.invite === true || group;
    const early = group && input.assessmentId === undefined;
    if (group && (!topics.length || (early && (topics.length !== 1 || topics[0] !== 'preparation')))) return reply(400);
    const stage = input?.stage;
    if (
      (!invite &&
        ((!topics.length && !(stage && Array.isArray(input?.topics) && input.topics.length === 0)) ||
          typeof input?.code !== 'string' ||
          !/^[0-9a-f]{32}$/.test(input.code))) ||
      input?.authorized !== true ||
      typeof input.caseId !== 'string' ||
      !uuid.test(input.caseId) ||
      (!early && (typeof input.assessmentId !== 'string' || !uuid.test(input.assessmentId)))
    )
      return reply(400);
    const [record, latest] = await Promise.all([
      client.from('cases').select('id,status').eq('id', input.caseId).eq('is_sample', false).maybeSingle(),
      early ? Promise.resolve(null) : client
        .from('family_assessments')
        .select('id,status')
        .eq('case_id', input.caseId)
        .order('created_at', { ascending: false }).order('id', { ascending: false })
        .limit(1)
        .maybeSingle(),
    ]);
    if (
      record.error ||
      !record.data ||
      ['closed', 'lost'].includes(record.data.status) ||
      (!early && (!latest || latest.error || latest.data?.status !== 'submitted' || latest.data.id !== input.assessmentId))
    )
      return reply(403);
    if (invite) {
      const practice = input.practice ?? null;
      if (practice !== null && (typeof practice !== 'string' || !/^[A-Z0-9]{8}$/.test(practice))) return reply(400);
      const nonce = crypto.randomUUID().replaceAll('-', '');
      const result = await fetch(target, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(12000),
        headers: { 'Content-Type': 'application/json', 'x-starter-secret': secret },
        body: JSON.stringify(group ? {
          version: 6, nonce, practice, ...provider(nonce), topics,
          tag: createHmac('sha256', secret).update('group/' + user.data.user.id + '/' + input.caseId.toLowerCase()).digest('hex'),
        } : { version: 5, nonce, practice, ...provider(nonce) }),
      });
      if (!result.ok) return reply(result.status === 403 ? 403 : 503);
      const { code, reference, expires, unchanged } = await result.json();
      if (group) {
        if (!/^[A-F0-9]{8}$/.test(reference) || !Number.isFinite(Date.parse(expires)) ||
          (code !== null && !/^[A-Z0-9]{8}$/.test(code))) return reply(503);
        return Response.json({ code, reference, expires, unchanged: unchanged === true }, { headers });
      }
      if (typeof code !== 'string' || !/^[A-Z0-9]{8}$/.test(code)) return reply(503);
      return Response.json({ code }, { headers });
    }
    if (stage !== undefined) {
      if (!['acceptance', 'admission', 'transition', 'aftercare'].includes(stage)) return reply(400);
      const { data, error } = await client.rpc('assessment_care_stage', { p_assessment: input.assessmentId });
      if (error || data !== stage) return reply(409);
      topics.unshift(stage);
    }
    const response = await fetch(target, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
      headers: { 'Content-Type': 'application/json', 'x-starter-secret': secret },
      body: JSON.stringify({ version: 3, code: input.code, topics, ...provider(input.code) }),
    });
    if (response.status === 403) return reply(403);
    if (response.status !== 409 && !response.ok) return reply(503);
    return reply(response.ok && (await response.json()).received === true ? 200 : 409);
  } catch {
    return reply(503);
  }
});
