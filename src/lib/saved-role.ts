// The role this account was last seen with in its workspace, saved on the
// device beside the offline copies (audit C2): a launch shows money before
// the member list loads only to a role that sees it, and an account never
// seen here starts as Staff (roles.ts roleWhenUnknown). store.ts removes the
// key with the saved copies (workspace change, account deletion, the web
// wipe) under the same prefix.
//
// Best effort, unlike the saved copies: a failed read or write only means
// the role is Staff until the member list loads.

import AsyncStorage from '@react-native-async-storage/async-storage';
import { parseSavedRole, type SavedRole } from './roles';

export const ROLE_KEY_PREFIX = 'referralfit-role-v1:';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function roleKey(userId: string): string | null {
  return UUID.test(userId) ? `${ROLE_KEY_PREFIX}${userId.toLowerCase()}` : null;
}

/** The role saved for this account in workspace `orgId`, or null (never seen, another workspace, unreadable). Never throws. */
export async function readSavedRole(userId: string, orgId: string): Promise<SavedRole | null> {
  const key = roleKey(userId);
  if (!key) return null;
  try {
    const raw = await AsyncStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { version?: unknown; orgId?: unknown };
    if (parsed?.version !== 1 || typeof parsed.orgId !== 'string' || parsed.orgId.toLowerCase() !== orgId.toLowerCase()) return null;
    return parseSavedRole(parsed);
  } catch {
    return null;
  }
}

/** Saves the role just read from the member list. Never throws. */
export async function persistSavedRole(userId: string, orgId: string, saved: SavedRole): Promise<void> {
  const key = roleKey(userId);
  if (!key || !UUID.test(orgId)) return;
  try {
    await AsyncStorage.setItem(key, JSON.stringify({ version: 1, orgId: orgId.toLowerCase(), role: saved.role, solo: saved.solo }));
  } catch {
    // The next launch reads the member list again.
  }
}
