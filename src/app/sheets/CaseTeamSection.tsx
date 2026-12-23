import { SafetyMenu } from '../../lib/ContentSafety';
import { refreshBlockedAuthors } from '../../lib/case-team';
import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Text, TextInput, TouchableOpacity, View } from 'react-native';
import {
  TEAM_HINT,
  TEAM_SCOPES,
  canStillEdit,
  defaultShareTitle,
  editCaseTeamPost,
  fetchTeamCandidates,
  homeReleaseText,
  homeStatusChip,
  invitableCandidates,
  inviteTeamPractice,
  mergeTimeline,
  postAttemptFor,
  postToCaseTeam,
  postByline,
  reloadCaseTeam,
  removeTeamPractice,
  scopesText,
  setShareTitle,
  timelinePostLabel,
  useCaseTeam,
  validatePost,
  validateShareTitle,
  type PostAttempt,
  type TeamCandidate,
  type TeamPost,
  type TeamScope,
} from '../../lib/case-team';
import { OfflineError } from '../../lib/errors';
import { makeId } from '../helpers/async';
import { relativeActivity } from '../helpers/dates';
import { styles } from '../styles';
import { COLORS } from '../theme';
import { AppIcon } from '../components/AppIcon';
import { FormField } from '../components/FormField';
import { Pill } from '../components/Pill';

// The home practice's side of a shared case team (docs/CASE_TEAMS.md): the
// Case team card on the case file (who is on the team, their release, invite
// and remove, the name the team sees, a post to the team) and the team posts
// inside the case timeline. Every member of the practice, Staff included.
// Online only; on a server without the migration nothing is shown.

const TONES = {
  good: { bg: COLORS.mint, fg: COLORS.forest },
  warn: { bg: '#F6EBD2', fg: '#8A6415' },
  off: { bg: '#EEF0EE', fg: COLORS.gray },
};

function failureText(error: unknown): string {
  return error instanceof OfflineError ? 'You are offline. Try again when you have a connection.' : (error as Error).message;
}

type CardProps = {
  caseId: string;
  contacts: { name: string; relationship: string }[];
  /** An invitation or removal wrote the case timeline: reload it. */
  onChanged: () => void;
};

export function CaseTeamSection({ caseId, contacts, onChanged }: CardProps) {
  const { data, error, loading, reload } = useCaseTeam(caseId);
  const [candidates, setCandidates] = useState<TeamCandidate[] | null>(null);
  const [candidateError, setCandidateError] = useState('');
  const [titleDraft, setTitleDraft] = useState<string | null>(null);
  const [scope, setScope] = useState<TeamScope | null>(null);
  const [draft, setDraft] = useState('');
  const postAttempt = useRef<PostAttempt | null>(null);
  const [busy, setBusy] = useState(false);
  const liveCase = useRef(caseId);
  liveCase.current = caseId;

  useEffect(() => {
    setCandidates(null);
    setCandidateError('');
    setTitleDraft(null);
    setScope(null);
    setDraft('');
  }, [caseId]);

  if (data && !data.available) return null;
  const view = data?.view && data.view.role === 'home' ? data.view : null;
  const shareTitle = view?.shareTitle || '';
  const team = view?.team ?? [];
  const onTeam = team.filter((practice) => practice.status === 'invited' || practice.status === 'active');
  const past = team.filter((practice) => practice.status !== 'invited' && practice.status !== 'active');
  const editingTitle = Boolean(shareTitle) && titleDraft !== null;

  function openInvite() {
    const forCase = caseId;
    setCandidateError('');
    setCandidates([]);
    if (!shareTitle) setTitleDraft(defaultShareTitle(contacts));
    fetchTeamCandidates(forCase)
      .then((rows) => { if (liveCase.current === forCase) setCandidates(rows); })
      .catch((failure: unknown) => { if (liveCase.current === forCase) { setCandidates(null); setCandidateError(failureText(failure)); } });
  }

  async function invite(candidate: TeamCandidate) {
    if (busy) return;
    let title: string | null = null;
    if (!shareTitle) {
      const checked = validateShareTitle(titleDraft ?? '');
      if ('error' in checked) { Alert.alert('Not invited', checked.error); return; }
      title = checked.title;
    }
    setBusy(true);
    try {
      await inviteTeamPractice(caseId, candidate.orgId, title);
      setCandidates(null);
      setTitleDraft(null);
      reload();
      onChanged();
    } catch (failure) {
      Alert.alert('Not invited', failureText(failure));
    } finally {
      setBusy(false);
    }
  }

  async function saveTitle() {
    if (busy || titleDraft === null) return;
    const checked = validateShareTitle(titleDraft);
    if ('error' in checked) { Alert.alert('Name not saved', checked.error); return; }
    setBusy(true);
    try {
      await setShareTitle(caseId, checked.title);
      setTitleDraft(null);
      reload();
    } catch (failure) {
      Alert.alert('Name not saved', failureText(failure));
    } finally {
      setBusy(false);
    }
  }

  function confirmRemove(orgId: string, name: string, invited: boolean) {
    Alert.alert(
      invited ? 'Cancel the invitation?' : `Remove ${name}?`,
      invited
        ? `${name} will not join the case team.`
        : `${name} stops seeing this case at once. Their posts stay on the record. You can invite them again later.`,
      [
        { text: 'Keep', style: 'cancel' },
        {
          text: invited ? 'Cancel invitation' : 'Remove',
          style: 'destructive',
          onPress: () => {
            setBusy(true);
            removeTeamPractice(caseId, orgId)
              .then(() => { reload(); onChanged(); })
              .catch((failure: unknown) => Alert.alert('Not removed', failureText(failure)))
              .finally(() => setBusy(false));
          },
        },
      ],
    );
  }

  async function post() {
    if (busy) return;
    const checked = validatePost(scope, draft, null);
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
    } finally {
      setBusy(false);
    }
  }

  const choosable = candidates ? invitableCandidates(candidates) : [];

  return (
    <View style={[styles.infoCard, { marginTop: 12 }]}>
      <View style={styles.caseSectionHeader}>
        <View style={{ flex: 1 }}>
          <Text style={styles.infoTitle}>Case team</Text>
          <Text style={styles.caseSectionHint}>{TEAM_HINT}</Text>
        </View>
        {view && candidates === null && !editingTitle ? (
          <TouchableOpacity accessibilityRole="button" accessibilityLabel="Invite a practice to the case team" onPress={openInvite} style={styles.caseSectionAction}>
            <AppIcon name="add" size={15} color={COLORS.forest} /><Text style={styles.caseSectionActionText}>Invite</Text>
          </TouchableOpacity>
        ) : null}
      </View>

      {loading && !data ? <ActivityIndicator color={COLORS.forest} style={{ marginTop: 10 }} accessibilityLabel="Loading the case team" /> : null}
      {error ? (
        <TouchableOpacity accessibilityRole="button" onPress={reload}>
          <Text style={styles.caseEmptyNote}>The case team could not be loaded. {error} Tap to try again.</Text>
        </TouchableOpacity>
      ) : null}

      {shareTitle && !editingTitle ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 6 }}>
          <Text style={[styles.touchLogNote, { flex: 1 }]}>The team sees this case as: <Text style={styles.touchLogTitle}>{shareTitle}</Text></Text>
          {candidates === null ? (
            <TouchableOpacity accessibilityRole="button" accessibilityLabel="Change the name the team sees" onPress={() => setTitleDraft(shareTitle)} style={{ minHeight: 44, justifyContent: 'center' }}>
              <Text style={styles.saveText}>Change</Text>
            </TouchableOpacity>
          ) : null}
        </View>
      ) : null}
      {editingTitle ? (
        <View>
          <FormField label="NAME THE TEAM SEES" value={titleDraft ?? ''} onChangeText={setTitleDraft} placeholder="First name and last initial" />
          <View style={{ flexDirection: 'row', gap: 16 }}>
            <TouchableOpacity accessibilityRole="button" disabled={busy} onPress={() => { void saveTitle(); }} style={{ minHeight: 44, justifyContent: 'center' }}>
              <Text style={styles.saveText}>Save name</Text>
            </TouchableOpacity>
            <TouchableOpacity accessibilityRole="button" onPress={() => setTitleDraft(null)} style={{ minHeight: 44, justifyContent: 'center' }}>
              <Text style={[styles.saveText, { color: COLORS.gray }]}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </View>
      ) : null}

      {view && !onTeam.length && !past.length && candidates === null ? (
        <Text style={styles.caseEmptyNote}>No other practice on this case. Invite one that the client's release names.</Text>
      ) : null}
      {[...onTeam, ...past].map((practice) => {
        const chip = homeStatusChip(practice);
        const tone = TONES[chip.tone];
        const current = practice.status === 'invited' || practice.status === 'active';
        return (
          <View key={practice.orgId} style={[styles.caseNextStepRow, { alignItems: 'flex-start', flexDirection: 'column', gap: 4 }]}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'stretch' }}>
              <Text style={[styles.touchLogTitle, { flex: 1 }]}>{practice.name}</Text>
              <View style={[styles.caseChip, { backgroundColor: tone.bg }]}><Text style={[styles.caseChipText, { color: tone.fg }]}>{chip.label}</Text></View>
            </View>
            {current ? <Text style={styles.touchLogNote}>{homeReleaseText(practice)}</Text> : null}
            {practice.status === 'invited' ? <Text style={styles.touchLogNote}>Waiting for their owner or an admin to accept.</Text> : null}
            {current ? (
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel={practice.status === 'invited' ? `Cancel the invitation to ${practice.name}` : `Remove ${practice.name} from the case team`}
                disabled={busy}
                onPress={() => confirmRemove(practice.orgId, practice.name, practice.status === 'invited')}
                style={{ minHeight: 44, justifyContent: 'center' }}
              >
                <Text style={[styles.saveText, { color: COLORS.coral }]}>{practice.status === 'invited' ? 'Cancel invitation' : 'Remove'}</Text>
              </TouchableOpacity>
            ) : null}
          </View>
        );
      })}

      {candidates !== null ? (
        <View style={{ marginTop: 10 }}>
          <Text style={styles.fieldLabel}>INVITE A PRACTICE</Text>
          {!shareTitle ? (
            <FormField
              label="NAME THE TEAM SEES"
              value={titleDraft ?? ''}
              onChangeText={setTitleDraft}
              placeholder="First name and last initial"
            />
          ) : null}
          {candidateError ? <Text style={styles.caseEmptyNote}>{candidateError}</Text> : null}
          {choosable.map((candidate) => (
            <View key={candidate.orgId} style={[styles.caseNextStepRow, { alignItems: 'flex-start', flexDirection: 'column', gap: 4 }]}>
              <Text style={styles.touchLogTitle}>{candidate.name}</Text>
              <Text style={styles.touchLogNote}>Client release {candidate.releaseUntil || 'in force'}. Covers: {scopesText(candidate.scopes)}.</Text>
              <TouchableOpacity accessibilityRole="button" accessibilityLabel={`Invite ${candidate.name}`} disabled={busy} onPress={() => { void invite(candidate); }} style={{ minHeight: 44, justifyContent: 'center' }}>
                <Text style={styles.saveText}>Invite</Text>
              </TouchableOpacity>
            </View>
          ))}
          {candidates.length > 0 && !choosable.length ? <Text style={styles.caseEmptyNote}>Every practice the client's release names is already on the team.</Text> : null}
          {!candidates.length && !candidateError ? (
            <Text style={styles.caseEmptyNote}>Only practices on ReferralFit that a release signed by the client names can join. Add the release under Releases first, to the practice's Directory listing.</Text>
          ) : null}
          <TouchableOpacity accessibilityRole="button" onPress={() => { setCandidates(null); setTitleDraft(null); }} style={{ minHeight: 44, justifyContent: 'center' }}>
            <Text style={[styles.saveText, { color: COLORS.gray }]}>Close</Text>
          </TouchableOpacity>
        </View>
      ) : null}

      {view && onTeam.length ? (
        <View style={{ marginTop: 10 }}>
          <Text style={styles.fieldLabel}>POST TO THE CASE TEAM</Text>
          <View style={styles.cadenceRow}>
            {TEAM_SCOPES.map((item) => (
              <Pill key={item.key} label={item.label} active={scope === item.key} onPress={() => setScope(item.key)} />
            ))}
          </View>
          <TextInput
            accessibilityLabel="Update for the case team"
            value={draft}
            onChangeText={setDraft}
            multiline
            placeholder="What the team should know"
            placeholderTextColor="#99A6A1"
            style={[styles.formInput, { minHeight: 64, marginTop: 8 }]}
          />
          <Text style={[styles.caseSectionHint, { maxWidth: undefined }]}>A practice sees a post only while the client's release to it covers that kind of update. Posts cannot be deleted; you can edit yours for 15 minutes.</Text>
          <TouchableOpacity accessibilityRole="button" disabled={busy || !draft.trim()} onPress={() => { void post(); }} style={[styles.primaryButton, (busy || !draft.trim()) && { opacity: 0.6 }]}>
            {busy ? <ActivityIndicator color={COLORS.white} accessibilityLabel="Posting" /> : <Text style={styles.primaryButtonText}>Post to the team</Text>}
          </TouchableOpacity>
        </View>
      ) : null}
    </View>
  );
}

// ─── The case timeline with the team posts in it ─────────────────────────────

type TimelineProps<E extends { id: string; occurredAt: string }> = {
  caseId: string;
  events: E[];
  renderEvent: (event: E, last: boolean) => React.ReactNode;
  emptyText: string;
};

export function CaseTimelineWithTeam<E extends { id: string; occurredAt: string }>({ caseId, events, renderEvent, emptyText }: TimelineProps<E>) {
  const { data } = useCaseTeam(caseId);
  const posts = data?.view?.role === 'home' ? data.posts : [];
  const items = mergeTimeline(events, posts);
  if (!items.length) return <Text style={styles.caseEmptyNote}>{emptyText}</Text>;
  return (
    <View style={styles.followUpCard}>
      {items.map((item, index) => {
        const last = index === items.length - 1;
        if (item.kind === 'event') return <React.Fragment key={item.event.id}>{renderEvent(item.event, last)}</React.Fragment>;
        return <TeamPostRow key={`post-${item.post.id}`} caseId={caseId} post={item.post} last={last} label={timelinePostLabel(item.post)} />;
      })}
    </View>
  );
}

/** One post: who, which practice, what kind; Edit for its author in the first 15 minutes. */
export function TeamPostRow({ caseId, post, last, label }: { caseId: string; post: TeamPost; last: boolean; label?: string }) {
  const [editing, setEditing] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const editable = canStillEdit(post);
  const safety = <SafetyMenu target={{ kind: 'post', id: post.id, caseId }} blocked={post.blocked}
    postOnly={!post.blockable} onBlock={refreshBlockedAuthors} />;
  if (post.blocked) return <View style={styles.followUpCard}>
    <Text style={styles.touchLogNote}>Team post hidden · {relativeActivity(post.createdAt)}</Text>
    {safety}
  </View>;

  async function save() {
    if (editing === null || saving) return;
    const text = editing.trim();
    if (!text) { Alert.alert('Not changed', 'A post cannot be empty. Post a correction instead.'); return; }
    setSaving(true);
    try {
      await editCaseTeamPost(post.id, text);
      setEditing(null);
      reloadCaseTeam(caseId);
    } catch (failure) {
      Alert.alert('Not changed', failureText(failure));
    } finally {
      setSaving(false);
    }
  }

  return (
    <View style={[styles.followUpRow, last && { borderBottomWidth: 0 }]}>
      <View style={[styles.touchLogIcon, !post.ownPractice && { backgroundColor: '#E8EEF6' }]}>
        <AppIcon name="people" size={14} color={post.ownPractice ? COLORS.forest : '#2F5A8A'} />
      </View>
      <View style={{ flex: 1 }}>
        {label ? <Text style={[styles.touchLogNote, { fontWeight: '700', marginTop: 0 }]}>{label}</Text> : null}
        {editing === null ? (
          <Text style={styles.touchLogTitle}>{post.body}</Text>
        ) : (
          <TextInput
            accessibilityLabel="Edit the post"
            value={editing}
            onChangeText={setEditing}
            multiline
            style={[styles.formInput, { minHeight: 56 }]}
          />
        )}
        <Text style={styles.touchLogNote}>{postByline(post)} · {relativeActivity(post.createdAt)}</Text>
        {!post.mine && safety}
        {editing !== null ? (
          <View style={{ flexDirection: 'row', gap: 16 }}>
            <TouchableOpacity accessibilityRole="button" disabled={saving} onPress={() => { void save(); }} style={{ minHeight: 44, justifyContent: 'center' }}>
              <Text style={styles.saveText}>Save</Text>
            </TouchableOpacity>
            <TouchableOpacity accessibilityRole="button" onPress={() => setEditing(null)} style={{ minHeight: 44, justifyContent: 'center' }}>
              <Text style={[styles.saveText, { color: COLORS.gray }]}>Cancel</Text>
            </TouchableOpacity>
          </View>
        ) : editable ? (
          <TouchableOpacity accessibilityRole="button" accessibilityLabel="Edit your post" onPress={() => setEditing(post.body)} style={{ minHeight: 36, justifyContent: 'center' }}>
            <Text style={styles.saveText}>Edit</Text>
          </TouchableOpacity>
        ) : null}
      </View>
    </View>
  );
}
