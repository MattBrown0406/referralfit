import { supabase } from './supabase';

export type SafetyFlags = { blocked: boolean; blockable: boolean };
export type Target = { kind: 'listing'; id: string } | { kind: 'post'; id: string; caseId: string } | { kind: 'ai' };
export type Concern = 'content' | 'user' | 'privacy' | 'danger' | 'inaccurate';
export type Feature = 'draft' | 'assessment' | 'planning' | 'other';
type Command = { action: 'report'; concern: Concern; feature?: Feature } | { action: 'block' | 'unblock' };

// No content, prompts, names, contact details or author IDs in report payloads.
export async function sendSafetyAction(user: string, target: Target, command: Command): Promise<string> {
  const { data, error } = await supabase.rpc('content_safety_action', {
    p_expected_user: user, p_kind: target.kind,
    p_id: target.kind === 'ai' ? null : target.id,
    p_case: target.kind === 'post' ? target.caseId : null,
    p_action: command.action, p_concern: command.action === 'report' ? command.concern : null,
    p_feature: command.action === 'report' && target.kind === 'ai' ? command.feature : null,
  });
  if (error || data?.action !== command.action ||
      (command.action === 'report' && (typeof data.ticket !== 'string' ||
        !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(data.ticket)))) {
    throw new Error('Could not confirm. Retry online or contact support without sending client information.');
  }
  return command.action === 'report' ? data.ticket : '';
}

// One checked batch per page. Missing targets may have lost their release or
// been withdrawn between reads. Never display unchecked content on failure.
export async function checkedContent<T extends { id: string }>(rows: T[], caseId: string | null): Promise<(T & SafetyFlags)[]> {
  const result: (T & SafetyFlags)[] = [];
  for (let offset = 0; offset < rows.length; offset += 500) {
    const page = rows.slice(offset, offset + 500);
    const { data, error } = await supabase.rpc('content_safety_flags', {
      p_kind: caseId === null ? 'listing' : 'post', p_ids: page.map(row => row.id), p_case: caseId,
    });
    if (error || !Array.isArray(data)) throw new Error('Could not check blocked content. Refresh to try again.');
    const flags = new Map<string, SafetyFlags>();
    for (const row of data) {
      if (typeof row?.blocked === 'boolean' && typeof row.blockable === 'boolean')
        flags.set(row.id, { blocked: row.blocked, blockable: row.blockable });
    }
    for (const row of page) {
      const flag = flags.get(row.id);
      if (!flag) throw new Error('Shared content changed. Refresh to check access.');
      result.push({ ...row, ...flag });
    }
  }
  return result;
}
