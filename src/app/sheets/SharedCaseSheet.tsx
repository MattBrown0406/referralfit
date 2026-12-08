import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, KeyboardAvoidingView, Modal, Platform, SafeAreaView, ScrollView, Text, TextInput, TouchableOpacity, View } from 'react-native';
import {
  PAUSED_TEXT,
  TEAM_SCOPES,
  fetchSharedCases,
  leaveCaseTeam,
  peopleByPractice,
  postAttemptFor,
  postToCaseTeam,
  releaseLine,
  reloadCaseTeam,
  respondToTeamInvite,
  scopesText,
  useCaseTeam,
  validatePost,
  type PostAttempt,
  type SharedCase,
  type TeamScope,
} from '../../lib/case-team';
import { OfflineError } from '../../lib/errors';
import { makeId } from '../helpers/async';
import { relativeActivity } from '../helpers/dates';
import { styles } from '../styles';
import { COLORS } from '../theme';
import { AppIcon } from '../components/AppIcon';
import { Pill } from '../components/Pill';
import { TeamPostRow } from './CaseTeamSection';

// A case another practice shared with this one (docs/CASE_TEAMS.md): the
// name the home practice chose, the team, and the posts the client's release
// lets this practice read. No contacts, documents, money or the home
// practice's own file, ever. Without a release in force: "Access paused" and
// nothing else. The server checks every read.

function failureText(error: unknown): string {
  return error instanceof OfflineError ? 'You are offline. Try again when you have a connection.' : (error as Error).message;
}

type Props = {
  caseId: string | null;
  /** Owner or admin: accepts, declines and leaves for the practice. */
  canManage: boolean;
  onClose: () => void;
};

export function SharedCaseSheet({ caseId, canManage, onClose }: Props) {
  return (
    <Modal visible={Boolean(caseId)} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <SafeAreaView style={styles.modalPage}>
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <View style={styles.modalHeader}>
            <TouchableOpacity accessibilityLabel="Close shared case" onPress={onClose} style={styles.closeButton}><AppIcon name="close" size={22} /></TouchableOpacity>
            <Text style={styles.modalHeaderTitle}>Shared case</Text>
            <View style={styles.closeButton} />
          </View>
          {caseId ? <SharedCaseBody key={caseId} caseId={caseId} canManage={canManage} onClose={onClose} /> : null}
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  );
}

function SharedCaseBody({ caseId, canManage, onClose }: { caseId: string; canManage: boolean; onClose: () => void }) {
  const { data, error, loading, reload } = useCaseTeam(caseId);
  const [scope, setScope] = useState<TeamScope | null>(null);
  const [draft, setDraft] = useState('');
  const postAttempt = useRef<PostAttempt | null>(null);
  const [busy, setBusy] = useState(false);
  const view = data?.view ?? null;
  const posts = data?.posts ?? [];

  function respond(accept: boolean) {
    setBusy(true);
    respondToTeamInvite(caseId, accept)
      .then(() => { if (accept) reload(); else onClose(); })
      .catch((failure: unknown) => Alert.alert('Not answered', failureText(failure)))
      .finally(() => setBusy(false));
  }

  function confirmLeave() {
    Alert.alert('Leave this case team?', 'Your practice stops seeing this case. The home practice can invite you again.', [
      { text: 'Stay', style: 'cancel' },
      {
        text: 'Leave',
        style: 'destructive',
        onPress: () => {
          setBusy(true);
          leaveCaseTeam(caseId)
            .then(onClose)
            .catch((failure: unknown) => Alert.alert('Not left', failureText(failure)))
            .finally(() => setBusy(false));
        },
      },
    ]);
  }

  async function post(allowed: TeamScope[]) {
    if (busy) return;
    const checked = validatePost(scope, draft, allowed);
    if ('error' in checked) { Alert.alert('Not posted', checked.error); return; }
    // The same id for the same draft until it goes through (postAttemptFor).
    const attempt = postAttemptFor(postAttempt.current, caseId, checked.scope, checked.body, () => makeId('post'));
    postAttempt.current = attempt;
    setBusy(true);
    try {
      await postToCaseTeam(attempt.id, caseId, checked.scope, checked.body);
      postAttempt.current = null;
      setDraft('');
      setScope(null);
      reloadCaseTeam(caseId);
    } catch (failure) {
      Alert.alert('Not posted', failureText(failure));
      reload();
    } finally {
      setBusy(false);
    }
  }

  const leaveButton = canManage ? (
    <TouchableOpacity accessibilityRole="button" disabled={busy} onPress={confirmLeave} style={{ minHeight: 44, alignItems: 'center', justifyContent: 'center', marginTop: 12 }}>
      <Text style={[styles.saveText, { color: COLORS.coral }]}>Leave this case team</Text>
    </TouchableOpacity>
  ) : null;

  return (
    <ScrollView contentContainerStyle={styles.formContent} keyboardShouldPersistTaps="handled">
      {loading && !data ? <ActivityIndicator color={COLORS.forest} style={{ marginTop: 20 }} accessibilityLabel="Loading" /> : null}
      {error ? (
        <TouchableOpacity accessibilityRole="button" onPress={reload}>
          <Text style={styles.caseEmptyNote}>This case could not be loaded. {error} Tap to try again.</Text>
        </TouchableOpacity>
      ) : null}
      {data && !data.available ? <Text style={styles.caseEmptyNote}>Shared cases need the latest ReferralFit update on the server.</Text> : null}
      {data && data.available && view?.role === 'home' ? (
        <Text style={styles.caseEmptyNote}>This is your practice's own case. Open it from Cases to see its file and the team's posts.</Text>
      ) : null}
      {data && data.available && !view ? (
        <Text style={styles.caseEmptyNote}>This case is no longer shared with your practice.</Text>
      ) : null}

      {view && view.role === 'team' && view.paused ? (
        <View style={styles.infoCard}>
          <Text style={styles.infoTitle}>From {view.homeName}</Text>
          <Text style={[styles.touchLogTitle, { marginTop: 8 }]}>{PAUSED_TEXT}</Text>
          {leaveButton}
        </View>
      ) : null}

      {view && view.role === 'team' && !view.paused ? (
        <>
          <View style={styles.infoCard}>
            <Text style={styles.screenTitle}>{view.shareTitle}</Text>
            <Text style={styles.touchLogNote}>From {view.homeName}</Text>
            <Text style={[styles.touchLogNote, { marginTop: 6 }]}>{releaseLine(view.releaseUntil)}</Text>
            <Text style={styles.touchLogNote}>Your practice may read and post: {scopesText(view.scopes)}.</Text>
            {view.status === 'invited' ? (
              canManage ? (
                <View style={{ flexDirection: 'row', gap: 16, marginTop: 8 }}>
                  <TouchableOpacity accessibilityRole="button" disabled={busy} onPress={() => respond(true)} style={[styles.primaryButton, { flex: 1 }, busy && { opacity: 0.6 }]}>
                    <Text style={styles.primaryButtonText}>Join the case team</Text>
                  </TouchableOpacity>
                  <TouchableOpacity accessibilityRole="button" disabled={busy} onPress={() => respond(false)} style={{ minHeight: 44, justifyContent: 'center' }}>
                    <Text style={[styles.saveText, { color: COLORS.gray }]}>Decline</Text>
                  </TouchableOpacity>
                </View>
              ) : (
                <Text style={[styles.touchLogNote, { marginTop: 8 }]}>{view.homeName} invited your practice. Your practice's owner or an admin can accept.</Text>
              )
            ) : null}
          </View>

          {view.status === 'active' ? (
            <>
              <View style={[styles.infoCard, { marginTop: 12 }]}>
                <Text style={styles.infoTitle}>The team</Text>
                {view.team.map((practice) => {
                  const people = peopleByPractice(posts).get(practice.name) ?? [];
                  return (
                    <View key={practice.orgId} style={{ marginTop: 6 }}>
                      <Text style={styles.touchLogTitle}>{practice.name}{practice.isHome ? ' (home practice)' : practice.isMe ? ' (your practice)' : ''}</Text>
                      {people.length ? <Text style={styles.touchLogNote}>Posted: {people.join(', ')}</Text> : null}
                    </View>
                  );
                })}
              </View>

              {view.scopes.length ? (
                <View style={[styles.infoCard, { marginTop: 12 }]}>
                  {/* A team practice's post goes to the home practice only (Matt, T-2; audit round 3, A-2). */}
                  <Text style={styles.fieldLabel}>POST TO {view.homeName.toUpperCase()}</Text>
                  <View style={styles.cadenceRow}>
                    {TEAM_SCOPES.filter((item) => view.scopes.includes(item.key)).map((item) => (
                      <Pill key={item.key} label={item.label} active={scope === item.key} onPress={() => setScope(item.key)} />
                    ))}
                  </View>
                  <TextInput
                    accessibilityLabel={`Update for ${view.homeName}`}
                    value={draft}
                    onChangeText={setDraft}
                    multiline
                    placeholder={`What ${view.homeName} should know`}
                    placeholderTextColor="#99A6A1"
                    style={[styles.formInput, { minHeight: 64, marginTop: 8 }]}
                  />
                  <Text style={[styles.caseSectionHint, { maxWidth: undefined }]}>Other practices on this team don't see your posts. Only the kinds of update the client's release covers. Posts cannot be deleted; you can edit yours for 15 minutes.</Text>
                  <TouchableOpacity accessibilityRole="button" disabled={busy || !draft.trim()} onPress={() => { void post(view.scopes); }} style={[styles.primaryButton, (busy || !draft.trim()) && { opacity: 0.6 }]}>
                    {busy ? <ActivityIndicator color={COLORS.white} accessibilityLabel="Posting" /> : <Text style={styles.primaryButtonText}>Post to {view.homeName}</Text>}
                  </TouchableOpacity>
                </View>
              ) : null}

              <Text style={styles.infoTitleStandalone}>Posts</Text>
              {posts.length ? (
                <View style={styles.followUpCard}>
                  {posts.map((item, index) => <TeamPostRow key={item.id} caseId={caseId} post={item} last={index === posts.length - 1} />)}
                </View>
              ) : <Text style={styles.caseEmptyNote}>No posts you can read yet.</Text>}
            </>
          ) : null}
          {leaveButton}
        </>
      ) : null}
    </ScrollView>
  );
}

// ─── "Shared with me" on the Cases screen ────────────────────────────────────

/** Cases other practices shared with this one. Shows nothing when there are none. */
export function SharedWithMeSection({ openCaseId, onOpen, refreshKey = 0 }: { openCaseId: string | null; onOpen: (caseId: string) => void; refreshKey?: number }) {
  const [rows, setRows] = useState<SharedCase[] | null>(null);
  const [failed, setFailed] = useState('');

  // Load on mount, again whenever a shared case closes (it may have been
  // accepted, declined or left) and after each refresh from the server
  // (refreshKey: pull to refresh, a push tap, the app back in front).
  useEffect(() => {
    if (openCaseId) return undefined;
    let live = true;
    fetchSharedCases()
      .then((result) => { if (live) { setRows(result.cases); setFailed(''); } })
      .catch((error: unknown) => { if (live) setFailed(failureText(error)); });
    return () => { live = false; };
  }, [openCaseId, refreshKey]);

  if (!rows || (!rows.length && !failed)) return failed ? <Text style={styles.caseSearchHint}>Shared cases could not be loaded. {failed}</Text> : null;
  return (
    <View style={{ marginTop: 18 }}>
      <Text style={styles.directoryCount}>SHARED WITH ME</Text>
      <View style={styles.followUpCard}>
        {rows.map((row, index) => {
          const meta = !row.access
            ? `From ${row.homeName} · ${PAUSED_TEXT}`
            : row.status === 'invited'
              ? `From ${row.homeName} · Invited to the case team`
              : `From ${row.homeName}${row.lastPostAt ? ` · last post ${relativeActivity(row.lastPostAt)}` : ''}`;
          return (
            <TouchableOpacity
              key={row.caseId}
              accessibilityRole="button"
              onPress={() => onOpen(row.caseId)}
              style={[styles.caseRow, index === rows.length - 1 && { borderBottomWidth: 0 }]}
            >
              <View style={[styles.caseRowIcon, { backgroundColor: '#E8EEF6' }]}><AppIcon name="people" size={17} color="#2F5A8A" /></View>
              <View style={{ flex: 1 }}>
                <Text numberOfLines={1} style={styles.caseRowTitle}>{row.shareTitle || 'Shared case'}</Text>
                <Text numberOfLines={2} style={styles.caseRowMeta}>{meta}</Text>
              </View>
              <AppIcon name="chevron-forward" size={16} color={COLORS.gray} />
            </TouchableOpacity>
          );
        })}
      </View>
    </View>
  );
}
