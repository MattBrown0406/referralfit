import { supabase } from './supabase';

// A request is durable before any device cleanup. Only the private reviewer
// workflow can finalize it. Neither client RPC deletes data or accepts a plan.
export type DeletionScope = {
  userId: string;
  orgId: string | null;
  soleOwner: boolean;
};

const states = {
  pending: 'Request received. Review is pending.',
  reviewing: 'Review is in progress.',
  action_required: 'Your request needs attention. Contact support about ownership or verification.',
  blocked: 'Deletion is delayed. Contact support for an update.',
} as const;

function describeReceipt(data: unknown): string {
  if (data && typeof data === 'object' && 'status' in data && 'requested_at' in data &&
    typeof data.status === 'string' && Object.prototype.hasOwnProperty.call(states, data.status) &&
    typeof data.requested_at === 'string' && Number.isFinite(Date.parse(data.requested_at))) {
    return states[data.status as keyof typeof states] + ' Requested ' +
      new Date(data.requested_at).toLocaleDateString() + '. Deletion is not complete.';
  }
  throw new Error('Could not confirm the request. Check deletion status or contact support before retrying.');
}

export async function requestAccountDeletion({ userId, orgId, soleOwner }: DeletionScope): Promise<string> {
  // The expected IDs are comparisons against auth.uid() and current membership,
  // never a choice of whose account to delete. Unknown scope requires review.
  const { data, error } = await supabase.rpc('request_account_erasure', {
    p_expected_user: userId, p_expected_org: orgId, p_sole_owner: soleOwner,
  });
  if (error?.code === 'PGRST202' || error?.code === '42883') {
    throw new Error('The in-app request service is unavailable. Use Email a deletion request below and send the draft from your sign-in address.');
  }
  if (error) throw new Error('Receipt could not be confirmed. Check deletion status or email support before retrying.');
  return describeReceipt(data);
}

export async function accountDeletionStatus(userId: string): Promise<string> {
  const { data, error } = await supabase.rpc('account_erasure_status', { p_expected_user: userId });
  if (error) throw new Error('Could not check deletion status. Try again online or email support.');
  return data === null ? 'No open request was found for this sign-in. Contact support if you already requested deletion.' : describeReceipt(data);
}
