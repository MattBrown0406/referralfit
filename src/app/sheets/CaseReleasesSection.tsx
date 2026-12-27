import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Switch, Text, TextInput, TouchableOpacity, View } from 'react-native';
import {
  REDISCLOSURE_REMINDER,
  RELEASE_DISCLAIMER,
  RELEASE_SCOPES, PROGRAM_USES, type ProgramUse,
  canEditRelease,
  contactIsClient,
  emptyReleaseForm,
  fetchCaseReleases,
  formFromRelease,
  localDay,
  releaseDay,
  revokeCaseRelease,
  saveCaseRelease,
  scopeText,
  serverDay,
  showsRedisclosureReminder,
  signedHowLabel,
  signerText,
  sortReleases,
  statusChip,
  untilText,
  validateReleaseForm,
  type CaseRelease,
  type ReleaseForm,
} from '../../lib/case-releases';
import { searchGlobalDirectory, type GlobalPartner } from '../../lib/directory';
import { OfflineError } from '../../lib/errors';
import { makeId } from '../helpers/async';
import { styles } from '../styles';
import { COLORS } from '../theme';
import { AppIcon } from '../components/AppIcon';
import { FormField } from '../components/FormField';
import { Pill } from '../components/Pill';

// Releases of information on the case file (docs/RELEASES.md): who may
// receive information about this family, what, and until when; add, edit,
// and revoke (one way). Every member of the practice sees and changes them.
// Online only; on a server without the migration the section is not shown.

type Props = {
  caseId: string;
  contacts: { id: string; name: string; relationship: string }[];
  /** The practice's own partners (never sample ones). */
  partners: { id: string; label: string }[];
  documents: { id: string; label: string }[];
  onViewDocument: (documentId: string) => void;
  /** A save or revocation wrote the timeline and the reminder: reload them. */
  onChanged: () => void;
  nameFor: (userId: string | null) => string;
};

const TONES = {
  good: { bg: COLORS.mint, fg: COLORS.forest },
  warn: { bg: '#F6EBD2', fg: '#8A6415' },
  off: { bg: '#EEF0EE', fg: COLORS.gray },
};

function failureText(error: unknown): string {
  return error instanceof OfflineError ? 'You are offline. Try again when you have a connection.' : (error as Error).message;
}

export function CaseReleasesSection({ caseId, contacts, partners, documents, onViewDocument, onChanged, nameFor }: Props) {
  const [loaded, setLoaded] = useState<{ caseId: string; available: boolean; releases: CaseRelease[] } | null>(null);
  const [loadError, setLoadError] = useState('');
  const [form, setForm] = useState<ReleaseForm | null>(null);
  const [saving, setSaving] = useState(false);
  const [revoking, setRevoking] = useState<{ id: string; note: string } | null>(null);
  const [partnerFilter, setPartnerFilter] = useState('');
  const [directoryQuery, setDirectoryQuery] = useState('');
  const [directoryResults, setDirectoryResults] = useState<GlobalPartner[]>([]);
  const [directorySearching, setDirectorySearching] = useState(false);
  const liveCase = useRef(caseId);
  liveCase.current = caseId;
  const today = localDay();
  // Whether a release is in force turns over at the server's midnight (UTC),
  // so its status is told by that day; the form's dates stay the member's.
  const statusDay = serverDay();

  const load = useCallback(() => {
    const forCase = caseId;
    setLoadError('');
    fetchCaseReleases(forCase)
      .then((result) => { if (liveCase.current === forCase) setLoaded({ caseId: forCase, ...result }); })
      .catch((error: unknown) => { if (liveCase.current === forCase) setLoadError(failureText(error)); });
  }, [caseId]);

  useEffect(() => {
    setLoaded(null);
    setForm(null);
    setRevoking(null);
    load();
  }, [load]);

  // Directory search, a moment after typing stops.
  useEffect(() => {
    if (!form || form.recipientKind !== 'listing') return undefined;
    const query = directoryQuery.trim();
    if (query.length < 2) { setDirectoryResults([]); return undefined; }
    let live = true;
    const timer = setTimeout(() => {
      setDirectorySearching(true);
      searchGlobalDirectory({ query, limit: 8 })
        .then((rows) => { if (live) setDirectoryResults(rows); })
        .catch(() => { if (live) setDirectoryResults([]); })
        .finally(() => { if (live) setDirectorySearching(false); });
    }, 300);
    return () => { live = false; clearTimeout(timer); };
  }, [directoryQuery, form?.recipientKind]);

  if (loaded && !loaded.available) return null;
  const releases = loaded && loaded.caseId === caseId ? sortReleases(loaded.releases, statusDay) : [];

  function openForm(next: ReleaseForm) {
    setRevoking(null);
    setPartnerFilter('');
    setDirectoryQuery('');
    setDirectoryResults([]);
    setForm(next);
  }

  function update(patch: Partial<ReleaseForm>) {
    setForm((current) => (current ? { ...current, ...patch } : current));
  }

  async function save() {
    if (!form || saving) return;
    const checked = validateReleaseForm(form, caseId, today);
    if ('error' in checked) { Alert.alert('Release not saved', checked.error); return; }
    setSaving(true);
    try {
      await saveCaseRelease(checked.payload);
      setForm(null);
      load();
      onChanged();
    } catch (error) {
      Alert.alert('Release not saved', failureText(error));
    } finally {
      setSaving(false);
    }
  }

  function confirmRevoke() {
    if (!revoking || saving) return;
    const target = releases.find((release) => release.id === revoking.id);
    if (!target) return;
    const note = revoking.note.trim();
    Alert.alert(
      'Revoke this release?',
      `Records that the release for ${target.recipientName} was revoked. This cannot be undone: to share again, add a new release.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Revoke',
          style: 'destructive',
          onPress: () => {
            setSaving(true);
            revokeCaseRelease(target.id, note)
              .then(() => { setRevoking(null); load(); onChanged(); })
              .catch((error: unknown) => Alert.alert('Not revoked', failureText(error)))
              .finally(() => setSaving(false));
          },
        },
      ],
    );
  }

  const header = (
    <View style={styles.caseSectionHeader}>
      <View style={{ flex: 1 }}>
        <Text style={styles.infoTitle}>Releases</Text>
        <Text style={styles.caseSectionHint}>Who may receive information about this family, what, and until when.</Text>
      </View>
      {!form ? (
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Add a release"
          onPress={() => openForm(emptyReleaseForm(makeId('rel'), today))}
          style={styles.caseSectionAction}
        >
          <AppIcon name="add" size={15} color={COLORS.forest} /><Text style={styles.caseSectionActionText}>Add</Text>
        </TouchableOpacity>
      ) : null}
    </View>
  );

  if (form) return renderForm(form);

  return (
    <View style={[styles.infoCard, { marginTop: 12 }]}>
      {header}
      {!loaded && !loadError ? <ActivityIndicator color={COLORS.forest} style={{ marginTop: 10 }} accessibilityLabel="Loading releases" /> : null}
      {loadError ? (
        <TouchableOpacity accessibilityRole="button" onPress={load}>
          <Text style={styles.caseEmptyNote}>Releases could not be loaded. {loadError} Tap to try again.</Text>
        </TouchableOpacity>
      ) : null}
      {loaded && !releases.length ? <Text style={styles.caseEmptyNote}>No releases recorded. Add one when the client or a family member signs a release of information.</Text> : null}
      {releases.map((release) => renderRelease(release))}
      <Text style={[styles.caseSectionHint, { maxWidth: undefined, marginTop: 10 }]}>{RELEASE_DISCLAIMER}</Text>
    </View>
  );

  function renderRelease(release: CaseRelease) {
    const chip = statusChip(release, statusDay);
    const tone = TONES[chip.tone];
    const inForce = !release.revokedAt;
    const revokeOpen = revoking?.id === release.id;
    return (
      <View key={release.id} style={[styles.caseNextStepRow, { alignItems: 'flex-start', flexDirection: 'column', gap: 4 }]}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'stretch' }}>
          <Text style={[styles.touchLogTitle, { flex: 1 }]}>{release.recipientName}</Text>
          <View style={[styles.caseChip, { backgroundColor: tone.bg }]}><Text style={[styles.caseChipText, { color: tone.fg }]}>{chip.label}</Text></View>
        </View>
        {release.recipientKind === 'practice' || release.recipientOrgId ? <Text style={styles.touchLogNote}>A practice on ReferralFit</Text> : null}
        <Text style={styles.touchLogNote}>Signed by {signerText(release)} · {releaseDay(release.signedOn)} · {signedHowLabel(release.signedHow)}</Text>
        <Text style={styles.touchLogNote}>{untilText(release)}</Text>
        <Text style={styles.touchLogNote}>May share: {scopeText(release)}</Text>
        <Text style={styles.touchLogNote}>Purpose: {release.purpose}</Text>
        {release.scopes.assessment && <Text style={styles.touchLogNote}>Program sharing · {release.programUse ? PROGRAM_USES[release.programUse] : 'Not authorized in ReferralFit'}</Text>}
        {release.note ? <Text style={styles.touchLogNote}>Note: {release.note}</Text> : null}
        {release.documentId ? (
          <TouchableOpacity accessibilityRole="button" accessibilityLabel={`Open the signed copy, ${release.documentLabel}`} onPress={() => onViewDocument(release.documentId as string)}>
            <Text style={styles.saveText}>Signed copy: {release.documentLabel || 'document'}</Text>
          </TouchableOpacity>
        ) : <Text style={styles.touchLogNote}>No signed copy attached.</Text>}
        {!release.clientSigned && inForce ? (
          <Text style={styles.touchLogNote}>Signed by a family member, not the client. The client's own release is needed to share the client's treatment information.</Text>
        ) : null}
        {showsRedisclosureReminder(release, statusDay) ? <Text style={[styles.touchLogNote, { color: COLORS.inkSoft }]}>{REDISCLOSURE_REMINDER}</Text> : null}
        {release.revokedAt ? (
          <Text style={styles.touchLogNote}>
            Revoked {releaseDay(localDay(new Date(release.revokedAt)))}{release.revokedBy ? ` by ${nameFor(release.revokedBy)}` : ''}{release.revokeNote ? `: ${release.revokeNote}` : ''}
          </Text>
        ) : null}
        {inForce && !canEditRelease(release, statusDay) ? (
          <Text style={styles.touchLogNote}>Expired. To renew it, add the new signed release.</Text>
        ) : null}
        {inForce && !revokeOpen ? (
          <View style={{ flexDirection: 'row', gap: 16, marginTop: 2 }}>
            {canEditRelease(release, statusDay) ? (
              <TouchableOpacity accessibilityRole="button" accessibilityLabel={`Edit the release for ${release.recipientName}`} onPress={() => openForm(formFromRelease(release))} style={{ minHeight: 44, justifyContent: 'center' }}>
                <Text style={styles.saveText}>Edit</Text>
              </TouchableOpacity>
            ) : null}
            <TouchableOpacity accessibilityRole="button" accessibilityLabel={`Revoke the release for ${release.recipientName}`} onPress={() => setRevoking({ id: release.id, note: '' })} style={{ minHeight: 44, justifyContent: 'center' }}>
              <Text style={[styles.saveText, { color: COLORS.coral }]}>Revoke</Text>
            </TouchableOpacity>
          </View>
        ) : null}
        {revokeOpen ? (
          <View style={{ alignSelf: 'stretch' }}>
            <FormField
              label="HOW AND WHEN WAS IT REVOKED? (OPTIONAL)"
              value={revoking.note}
              onChangeText={(note) => setRevoking((current) => (current ? { ...current, note } : current))}
              placeholder="Called on Dec 8 and asked us to stop sharing"
            />
            <View style={{ flexDirection: 'row', gap: 16 }}>
              <TouchableOpacity accessibilityRole="button" disabled={saving} onPress={confirmRevoke} style={{ minHeight: 44, justifyContent: 'center' }}>
                <Text style={[styles.saveText, { color: COLORS.coral }]}>Revoke release</Text>
              </TouchableOpacity>
              <TouchableOpacity accessibilityRole="button" onPress={() => setRevoking(null)} style={{ minHeight: 44, justifyContent: 'center' }}>
                <Text style={[styles.saveText, { color: COLORS.gray }]}>Cancel</Text>
              </TouchableOpacity>
            </View>
          </View>
        ) : null}
      </View>
    );
  }

  function renderForm(current: ReleaseForm) {
    const editing = releases.some((release) => release.id === current.id);
    const filter = partnerFilter.trim().toLowerCase();
    const pickedPartner = partners.find((partner) => partner.id === current.recipientPartnerId);
    const partnerChoices = partners
      .filter((partner) => partner.id !== current.recipientPartnerId && (!filter || partner.label.toLowerCase().includes(filter)))
      .slice(0, 8);
    return (
      <View style={[styles.infoCard, { marginTop: 12 }]}>
        {header}
        <Text style={[styles.touchLogTitle, { marginTop: 6 }]}>{editing ? 'Edit release' : 'New release'}</Text>

        <Text style={styles.fieldLabel}>WHO SIGNED</Text>
        <View style={styles.cadenceRow}>
          {contacts.map((contact) => (
            <Pill
              key={contact.id}
              label={contact.relationship ? `${contact.name} (${contact.relationship})` : contact.name}
              active={current.signerContactId === contact.id}
              onPress={() => update({
                signerContactId: contact.id,
                signerName: contact.name,
                signerRelationship: contact.relationship,
                clientSigned: contactIsClient(contact.relationship) ? true : current.signerContactId === contact.id ? current.clientSigned : false,
              })}
            />
          ))}
          <Pill label="Someone else" active={!current.signerContactId} onPress={() => update({ signerContactId: '', signerName: current.signerContactId ? '' : current.signerName, signerRelationship: current.signerContactId ? '' : current.signerRelationship })} />
        </View>
        {!current.signerContactId ? (
          <>
            <FormField label="NAME" value={current.signerName} onChangeText={(signerName) => update({ signerName })} placeholder="Who signed" />
            <FormField label="RELATIONSHIP" value={current.signerRelationship} onChangeText={(signerRelationship) => update({ signerRelationship })} placeholder="client, mother, spouse" />
          </>
        ) : null}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 6 }}>
          <Text style={[styles.touchLogTitle, { flex: 1 }]}>The client signed this release</Text>
          <Switch accessibilityLabel="The client signed this release" value={current.clientSigned} onValueChange={(clientSigned) => update({ clientSigned, programUse: undefined })} trackColor={{ true: COLORS.forest }} />
        </View>
        <Text style={[styles.caseSectionHint, { maxWidth: undefined }]}>The client's own release is what permits sharing the client's treatment information.</Text>

        <Text style={styles.fieldLabel}>WHO MAY RECEIVE IT</Text>
        <View style={styles.cadenceRow}>
          <Pill label="Your network" active={current.recipientKind === 'partner'} onPress={() => update({ recipientKind: 'partner', recipientListingId: '', recipientName: pickedPartner?.label || '' })} />
          <Pill label="Directory" active={current.recipientKind === 'listing'} onPress={() => update({ recipientKind: 'listing', recipientPartnerId: '', recipientName: current.recipientListingId ? current.recipientName : '' })} />
          <Pill label="Someone else" active={current.recipientKind === 'other'} onPress={() => update({ recipientKind: 'other', recipientPartnerId: '', recipientListingId: '' })} />
        </View>
        <Pill label="Selected treatment programs" active={current.recipientKind === 'other' && current.recipientName === 'Treatment programs selected by this practice'}
          onPress={() => update({recipientKind:'other',recipientListingId:'',recipientPartnerId:'',recipientName:'Treatment programs selected by this practice',
            scopes:{...emptyReleaseForm(current.id, today).scopes, assessment:true}, programUse: undefined, purpose:''})} />
        {current.recipientName === 'Treatment programs selected by this practice' && <Text style={styles.touchLogNote}>Use only when the signed client release explicitly covers this class and these purposes. Verify applicable requirements. Recording this entry does not obtain a signature.</Text>}
        {current.recipientKind === 'partner' ? (
          <>
            {pickedPartner ? <Text style={styles.touchLogTitle}>Picked: {pickedPartner.label}</Text> : null}
            <TextInput
              accessibilityLabel="Find in your network"
              value={partnerFilter}
              onChangeText={setPartnerFilter}
              placeholder="Find in your network"
              placeholderTextColor="#99A6A1"
              style={[styles.formInput, { marginVertical: 8 }]}
            />
            <View style={styles.cadenceRow}>
              {partnerChoices.map((partner) => (
                <Pill key={partner.id} label={partner.label} onPress={() => update({ recipientPartnerId: partner.id, recipientName: partner.label })} />
              ))}
              {!partners.length ? <Text style={styles.touchLogNote}>No programs or people in your network yet.</Text> : null}
            </View>
          </>
        ) : null}
        {current.recipientKind === 'listing' ? (
          <>
            {current.recipientListingId ? <Text style={styles.touchLogTitle}>Picked: {current.recipientName}</Text> : null}
            <TextInput
              accessibilityLabel="Search the Directory"
              value={directoryQuery}
              onChangeText={setDirectoryQuery}
              placeholder="Search the Directory by name"
              placeholderTextColor="#99A6A1"
              style={[styles.formInput, { marginVertical: 8 }]}
            />
            {directorySearching ? <ActivityIndicator color={COLORS.forest} accessibilityLabel="Searching" /> : null}
            <View style={styles.cadenceRow}>
              {directoryResults.map((listing) => {
                const label = listing.organization || listing.name;
                return (
                  <Pill
                    key={listing.id}
                    label={[label, [listing.city, listing.state].filter(Boolean).join(', ')].filter(Boolean).join(' · ')}
                    active={current.recipientListingId === listing.id}
                    onPress={() => update({ recipientListingId: listing.id, recipientName: label })}
                  />
                );
              })}
            </View>
          </>
        ) : null}
        {current.recipientKind === 'other' ? (
          <FormField label="NAME OR ORGANIZATION" value={current.recipientName} onChangeText={(recipientName) => update({ recipientName })} placeholder="Dr. Lee, Riverside Counseling" />
        ) : null}

        <Text style={styles.fieldLabel}>WHAT MAY BE SHARED</Text>
        <View style={styles.cadenceRow}>
          {RELEASE_SCOPES.map((scope) => (
            <Pill
              key={scope.key}
              label={scope.label}
              icon={current.scopes[scope.key] ? 'checkmark' : undefined}
              active={current.scopes[scope.key]}
              onPress={() => update({ programUse: scope.key === 'assessment' ? undefined : current.programUse, scopes: { ...current.scopes, [scope.key]: !current.scopes[scope.key] } })}
            />
          ))}
        </View>
        <FormField label="OTHER (OPTIONAL)" value={current.shareOther} onChangeText={(shareOther) => update({ shareOther })} placeholder="Drug test results" />
        <FormField label="PURPOSE" value={current.purpose} onChangeText={(purpose) => update({ purpose })} placeholder="Coordinate care during treatment" />
        {current.scopes.assessment && current.clientSigned && <>
          <Text style={styles.fieldLabel}>PROGRAM SHARING</Text>
          <Text style={styles.touchLogNote}>Check the signed document. Choose only the purposes it authorizes. Written notes alone do not enable sharing.</Text>
          <View style={styles.cadenceRow}>
            <Pill label="No sharing" active={!current.programUse} onPress={() => update({ programUse: undefined })} />
            {(Object.keys(PROGRAM_USES) as ProgramUse[]).map((use) => (
              <Pill key={use} label={PROGRAM_USES[use]} active={current.programUse === use}
                onPress={() => update({ programUse: use })} />
            ))}
          </View>
        </>}
        <FormField label="SIGNED ON (YYYY-MM-DD)" value={current.signedOn} onChangeText={(signedOn) => update({ signedOn })} placeholder={today} />
        <FormField label="EXPIRES ON (YYYY-MM-DD)" value={current.expiresOn} onChangeText={(expiresOn) => update({ expiresOn })} placeholder="Leave blank if it ends on an event" />
        <FormField label="OR ENDS WHEN (EVENT OR CONDITION)" value={current.expiresEvent} onChangeText={(expiresEvent) => update({ expiresEvent })} placeholder="Discharge from treatment" />

        <Text style={styles.fieldLabel}>HOW IT WAS SIGNED</Text>
        <View style={styles.cadenceRow}>
          <Pill label="On paper" active={current.signedHow === 'paper'} onPress={() => update({ signedHow: 'paper' })} />
          <Pill label="E-signature" active={current.signedHow === 'e_signature'} onPress={() => update({ signedHow: 'e_signature' })} />
        </View>

        <Text style={styles.fieldLabel}>SIGNED COPY</Text>
        <View style={styles.cadenceRow}>
          <Pill label="None yet" active={!current.documentId} onPress={() => update({ documentId: '' })} />
          {documents.map((document) => (
            <Pill key={document.id} label={document.label} active={current.documentId === document.id} onPress={() => update({ documentId: document.id })} />
          ))}
        </View>
        <Text style={[styles.caseSectionHint, { maxWidth: undefined }]}>Add a photo of the signed release under Documents, then pick it here.</Text>

        <FormField label="NOTE (OPTIONAL)" value={current.note} onChangeText={(note) => update({ note })} placeholder="Anything the team should know" />

        <TouchableOpacity accessibilityRole="button" accessibilityState={{ busy: saving, disabled: saving }} disabled={saving} onPress={() => { void save(); }} style={[styles.primaryButton, saving && { opacity: 0.6 }]}>
          {saving ? <ActivityIndicator color={COLORS.white} accessibilityLabel="Saving" /> : <Text style={styles.primaryButtonText}>{editing ? 'Save changes' : 'Save release'}</Text>}
        </TouchableOpacity>
        <TouchableOpacity accessibilityRole="button" onPress={() => setForm(null)} style={{ minHeight: 44, alignItems: 'center', justifyContent: 'center' }}>
          <Text style={[styles.saveText, { color: COLORS.gray }]}>Cancel</Text>
        </TouchableOpacity>
        <Text style={[styles.caseSectionHint, { maxWidth: undefined }]}>{RELEASE_DISCLAIMER}</Text>
      </View>
    );
  }
}
