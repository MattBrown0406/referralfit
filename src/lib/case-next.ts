import type { CaseStatus } from './cases';
import type { FamilyAssessment } from './family-assessment';
import type { VobStatus } from './insurance';

type Input = {
  status: CaseStatus;
  intake: Pick<FamilyAssessment, 'status' | 'expiresAt' | 'inviteFailed' | 'submittedAt'> | null;
  assessedAt?: string;
  matched: boolean;
  comparing: boolean;
  referred: boolean;
  admitted: boolean;
  declined: boolean;
  now: number;
};

// Advisory only. A manual intake, existing referral or admission can bypass the invitation.
export function caseNext(i: Input) {
  const a = i.intake;
  if (i.status === 'closed' || i.status === 'lost') return 'ended';
  if (i.status === 'aftercare') return 'aftercare';
  if (i.admitted || i.status === 'placed') return 'placed';
  if (i.referred) return 'admission';
  if (i.declined) return 'rematch';
  if (a?.status === 'submitted' && (!i.assessedAt || Date.parse(i.assessedAt) < Date.parse(a.submittedAt)))
    return 'review';
  if (i.comparing) return 'compare';
  if (i.matched) return 'match';
  if (a && a.status !== 'submitted') {
    if (a.status === 'revoked' || !(Date.parse(a.expiresAt) > i.now)) return 'renew';
    if (a.inviteFailed) return 'failed';
    return a.status === 'started' ? 'started' : 'waiting';
  }
  return i.assessedAt ? 'programs' : 'intake';
}

export function benefitsNext(loaded: boolean, carrier: string | undefined, statuses: VobStatus[]) {
  if (!loaded) return 'load';
  if (statuses.some((s) => s === 'pending' || s === 'requested')) return 'answer';
  if (statuses.length) return 'more';
  return carrier?.trim() ? 'request' : 'plan';
}
