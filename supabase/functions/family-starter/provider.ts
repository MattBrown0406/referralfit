import { createHash, createHmac } from 'node:crypto';
import type { User } from 'npm:@supabase/supabase-js@2.110.8';

// Derive exclusively from Supabase Auth's server response. No email, raw user ID,
// client-supplied identity or access token is forwarded to the other project.
export function providerFor(user: User) {
  const email = user.email?.trim().toLowerCase();
  if (
    !user.id ||
    !email ||
    !user.email_confirmed_at ||
    user.is_anonymous ||
    (user.banned_until && Date.parse(user.banned_until) > Date.now())
  )
    return null;
  const subject = createHash('sha256')
    .update('ReferralFit/provider/' + user.id)
    .digest('hex');
  return (token: string) => ({
    subject,
    proof: createHmac('sha256', token).update(email).digest('hex'),
  });
}

export type Provider = NonNullable<ReturnType<typeof providerFor>>;
