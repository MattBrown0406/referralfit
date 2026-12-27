import { createHmac, randomInt } from 'node:crypto';
import { createClient, type User } from 'npm:@supabase/supabase-js@2.110.8';

// No client-supplied addresses or message content. Use the existing ReferralFit mail sender.
export async function mailbox(user: User, secret: string, action: unknown, value: unknown) {
  const email = user.email!.trim().toLowerCase();
  if (action !== 'status' && action !== 'request' && action !== 'verify') return 'invalid';
  const key = Deno.env.get('RESEND_API_KEY');
  if (action === 'request' && !key) throw Error();
  const code = action === 'request' ? String(randomInt(10000000, 100000000)) : value;
  if (action === 'verify' && (typeof code !== 'string' || !/^[0-9]{8}$/.test(code))) return 'invalid';
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await admin.rpc('rf_provider_mailbox', {
    p_user: user.id,
    p_email: email,
    p_action: action,
    p_tag:
      action === 'status'
        ? null
        : createHmac('sha256', secret)
            .update(JSON.stringify(['provider-email', user.id, email, code]))
            .digest('hex'),
  });
  if (error || !data) throw Error();
  if (data !== 'send') return data;
  if (action !== 'request') throw Error();
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
    body: JSON.stringify({
      from: Deno.env.get('EMAIL_FROM') || 'ReferralFit <notifications@referralfit.com>',
      to: [email],
      subject: 'Your ReferralFit account verification code',
      text:
        'Enter ' +
        code +
        ' in ReferralFit to verify your professional email. It expires in 10 minutes. Never share this code. If you did not request it, ignore this email.',
    }),
  });
  if (!response.ok) throw Error();
  return 'sent';
}
