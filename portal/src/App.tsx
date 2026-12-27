import { useCallback, useEffect, useRef, useState } from 'react';
import type { Session } from '@supabase/supabase-js';

import Credentials from './Credentials';
import PlacementRequests from './PlacementRequests';
import Discharges from './Discharges';
import ProgramInbox from './ProgramInbox';
import ProgramReferrals from './ProgramReferrals';
import Staff from './Staff';
import { supabase } from './supabase';
import ClaimRequest from './ClaimRequest';
import {
  ROLE_LABELS,
  STAFF_TOKEN_STORAGE_KEY,
  can,
  fullAccess,
  staffInviteHeadline,
  staffInviteStatusNote,
  staffInviteTokenFromLocation,
  toCenterAccess,
  toStaffInvite,
  type CenterAccess,
  type StaffInvite,
} from './staff-rules';
import {
  CLAIM_CODE_STORAGE_KEY,
  claimCodeFromLocation,
  INVITE_TOKEN_STORAGE_KEY,
  inviteHeadline,
  inviteStatusNote,
  inviteTokenFromLocation,
  type ProgramInvite,
  toProgramInvite,
} from './claim-rules';

// ReferralFit for Programs — the treatment-center side of the platform.
// A center account claims its directory listing with an admin-issued code,
// then keeps the listing accurate itself. Verification status stays with
// ReferralFit; claiming buys accuracy control, never ranking.

// Mirrors public.is_valid_insurance_networks: each carrier maps to one or
// both of these labels. The app's partner form and referral matching use the
// same two values.
type NetworkStatus = 'In-network' | 'Out-of-network';
type InsuranceNetworks = Record<string, NetworkStatus[]>;

const NETWORK_STATUSES: NetworkStatus[] = ['In-network', 'Out-of-network'];

type Listing = {
  id: string;
  name: string;
  organization: string;
  types: string[];
  city: string;
  state: string;
  phone: string;
  email: string;
  website: string;
  monthly_cost: number;
  // The price for the program's usual stay; monthly_cost is its 30-day
  // equivalent (20261206100000_stay_length_price.sql).
  stay_cost: number | null;
  stay_days: number | null;
  insurance: string[];
  insurance_networks: InsuranceNetworks;
  therapies: string[];
  populations: string[];
  levels: string[];
  description: string;
  status: 'active' | 'pending' | 'archived';
  verified_at: string | null;
};

type ListingForm = {
  name: string;
  organization: string;
  city: string;
  state: string;
  phone: string;
  email: string;
  website: string;
  // The price for stayDays.
  monthlyCost: string;
  stayDays: StayDays;
  insurance: string;
  insuranceNetworks: InsuranceNetworks;
  therapies: string;
  populations: string;
  levels: string;
  description: string;
};

// A program can list its price for the stay it sells: a hard 90-day program
// its full 90-day price, sober living or IOP a weekly fee. Families and
// referring practices also see the 30-day equivalent, so a longer stay never
// looks dearer. Same choices as the app (src/lib/directory-submission.ts).
const STAY_DAYS = [7, 14, 30, 60, 90] as const;
type StayDays = (typeof STAY_DAYS)[number];

// An interventionist or therapist lists a typical fee, never a stay (the
// app's isIndividualProfessional in src/lib/directory-submission.ts).
const INDIVIDUAL_PROFESSIONAL_TYPES = ['Interventionist', 'Therapist'];
function isIndividualProfessional(types: string[]): boolean {
  return types.length > 0 && types.every((type) => INDIVIDUAL_PROFESSIONAL_TYPES.includes(type));
}
const MAX_STAY_PRICE = 10_000_000;

function isStayDays(value: unknown): value is StayDays {
  return typeof value === 'number' && (STAY_DAYS as readonly number[]).includes(value);
}

function stayLabel(days: StayDays): string {
  return days === 7 ? '1 week' : days === 14 ? '2 weeks' : `${days} days`;
}

function stayMonthly(price: number, days: StayDays): number {
  return Math.round((price * 30) / days);
}

function toForm(listing: Listing): ListingForm {
  return {
    name: listing.name,
    organization: listing.organization,
    city: listing.city,
    state: listing.state,
    phone: listing.phone,
    email: listing.email,
    website: listing.website || '',
    ...(listing.stay_cost && isStayDays(listing.stay_days) && !isIndividualProfessional(listing.types)
      ? { monthlyCost: String(listing.stay_cost), stayDays: listing.stay_days }
      : { monthlyCost: listing.monthly_cost ? String(listing.monthly_cost) : '', stayDays: 30 as StayDays }),
    insurance: listing.insurance.join(', '),
    insuranceNetworks: listing.insurance_networks,
    therapies: listing.therapies.join(', '),
    populations: listing.populations.join(', '),
    levels: listing.levels.join(', '),
    description: listing.description,
  };
}

function csv(value: string): string[] {
  return value.split(',').map((item) => item.trim()).filter(Boolean);
}

// ─── Beds available today ────────────────────────────────────────────────────
// Mirrors public.fetch_listing_beds / public.set_listing_beds
// (20261001150000_bed_availability.sql). Only treatment programs carry beds;
// the server decides staleness (beds_stale) so the portal never computes it.

const BED_PROGRAM_TYPES = ['Inpatient', 'IOP / PHP', 'Sober Living', 'Detox'];
const MAX_BEDS = 999;

// A name / phone / website change the server held because another listing
// already uses it (directory_review_requests, kind identity_edit). The
// listing keeps its live values until ReferralFit reviews the change.
type HeldEdit = {
  collisions: string[];
  proposed: { organization?: string | null; name?: string | null; phone?: string | null; website?: string | null };
};

const HELD_FIELD_LABELS: Record<string, string> = { name: 'name', phone: 'phone number', website: 'website' };

function heldFieldsText(held: HeldEdit): string {
  const labels = held.collisions.map((field) => HELD_FIELD_LABELS[field] || field);
  if (labels.length <= 1) return labels[0] || 'name, phone number, or website';
  return `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`;
}

// The server holds only the colliding group(s) and applies everything else
// in the same save, so this names exactly what is waiting.
function heldNotice(held: HeldEdit): string {
  const several = held.collisions.length > 1;
  return `Listing saved, except the new ${heldFieldsText(held)}: another directory listing already uses ${several ? 'them' : 'it'}, so ReferralFit will review ${several ? 'those changes' : 'that change'} first. Until then your current ${heldFieldsText(held)} ${several ? 'stay' : 'stays'} up; everything else you changed is live.`;
}

type BedsStatus = {
  beds_male: number | null;
  beds_female: number | null;
  beds_updated_at: string | null;
  beds_stale: boolean;
  beds_cadence_days: number | null;
  admissions_contact_name: string;
  admissions_contact_phone: string;
};

type BedsForm = {
  bedsMale: number | null;
  bedsFemale: number | null;
  contactName: string;
  contactPhone: string;
};

type BedHistoryRow = {
  id: string;
  updated_at: string;
  beds_male: number | null;
  beds_female: number | null;
};

function carriesBeds(types: string[]): boolean {
  return types.some((type) => BED_PROGRAM_TYPES.includes(type));
}

function toBedsForm(status: BedsStatus | null): BedsForm {
  return {
    bedsMale: status?.beds_male ?? null,
    bedsFemale: status?.beds_female ?? null,
    contactName: status?.admissions_contact_name || '',
    contactPhone: status?.admissions_contact_phone || '',
  };
}

// "just now", "35m ago", "2h ago", "3d ago"
function relativeTime(iso: string, now = new Date()): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return '';
  const minutes = Math.max(0, Math.round((now.getTime() - then) / 60000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

function countWord(count: number | null, gender: 'men' | 'women'): string {
  if (count === null) return gender === 'men' ? 'men: not set' : 'women: not set';
  if (gender === 'men') return count === 1 ? '1 man' : `${count} men`;
  return count === 1 ? '1 woman' : `${count} women`;
}

function bedsSummary(status: BedsStatus): string {
  if (!status.beds_updated_at) return 'Not set yet. Interventionists see nothing about beds until you confirm a count.';
  if (status.beds_stale) return 'Unconfirmed. Your last count is more than seven days old, so the directory shows Unconfirmed instead of a number.';
  if (status.beds_male === 0 && status.beds_female === 0) return `Full, confirmed ${relativeTime(status.beds_updated_at)}.`;
  return `${[countWord(status.beds_male, 'men'), countWord(status.beds_female, 'women')].join(', ')}, confirmed ${relativeTime(status.beds_updated_at)}.`;
}

// Carriers as typed, trimmed and deduplicated, so each gets exactly one
// network-status row and exactly one key in the saved payload.
function carriersOf(value: string): string[] {
  return Array.from(new Set(csv(value)));
}

// A carrier the program has not classified yet defaults to In-network,
// matching the app's Add/Edit Partner form and the partners-table trigger.
function statusesFor(networks: InsuranceNetworks, carrier: string): NetworkStatus[] {
  const explicit = networks[carrier];
  return explicit === undefined ? ['In-network'] : explicit;
}

// The payload the database accepts: only carriers still listed, each with the
// statuses chosen for it. Choices for carriers that were removed are dropped.
function buildInsuranceNetworks(form: ListingForm): InsuranceNetworks {
  return Object.fromEntries(
    carriersOf(form.insurance).map((carrier) => [carrier, statusesFor(form.insuranceNetworks, carrier)]),
  );
}

export default function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  // A claim code from ReferralFit's invite link (/claim#<code>), kept for
  // this tab while the program creates its account or signs in.
  const [pendingClaimCode, setPendingClaimCode] = useState<string>(() => {
    const fromLink = claimCodeFromLocation(window.location.pathname, window.location.hash);
    try {
      if (fromLink) window.sessionStorage.setItem(CLAIM_CODE_STORAGE_KEY, fromLink);
      return fromLink || window.sessionStorage.getItem(CLAIM_CODE_STORAGE_KEY) || '';
    } catch {
      return fromLink || '';
    }
  });
  // A practice's invitation (/i#<token>), kept for this tab the same way. The
  // link says who invited the program and which listing; it gives no right
  // to the listing (ClaimRequest.tsx confirms the program by email).
  const [inviteToken, setInviteToken] = useState<string>(() => {
    const fromLink = inviteTokenFromLocation(window.location.pathname, window.location.hash);
    try {
      if (fromLink) window.sessionStorage.setItem(INVITE_TOKEN_STORAGE_KEY, fromLink);
      return fromLink || window.sessionStorage.getItem(INVITE_TOKEN_STORAGE_KEY) || '';
    } catch {
      return fromLink || '';
    }
  });
  const [invite, setInvite] = useState<ProgramInvite | null>(null);
  // A Director's staff invitation (/join#<token>), kept for this tab the same
  // way (20261208110000_program_staff_roles.sql).
  const [staffToken, setStaffToken] = useState<string>(() => {
    const fromLink = staffInviteTokenFromLocation(window.location.pathname, window.location.hash);
    try {
      if (fromLink) window.sessionStorage.setItem(STAFF_TOKEN_STORAGE_KEY, fromLink);
      return fromLink || window.sessionStorage.getItem(STAFF_TOKEN_STORAGE_KEY) || '';
    } catch {
      return fromLink || '';
    }
  });
  const [staffInvite, setStaffInvite] = useState<StaffInvite | null>(null);
  // What this account's role on the program's staff lets it use. The
  // database enforces it; the portal only hides the rest.
  const [access, setAccess] = useState<CenterAccess | null>(null);
  // After a claim: bring the bed counts into view once the listing is loaded.
  const [showBedsFirst, setShowBedsFirst] = useState(false);
  const [authMode, setAuthMode] = useState<'signin' | 'signup'>(() => (pendingClaimCode || inviteToken || staffToken ? 'signup' : 'signin'));
  // Signed in at some point in this tab (so a sign-out ends the invite), and
  // whether the invite's code was already put in the field once.
  const hadSessionRef = useRef(false);
  const prefilledRef = useRef(false);
  const [claimCode, setClaimCode] = useState('');
  const [listing, setListing] = useState<Listing | null | 'none'>(null);
  const [form, setForm] = useState<ListingForm | null>(null);
  const [importCount, setImportCount] = useState<number | null>(null);
  const [beds, setBeds] = useState<BedsStatus | null>(null);
  const [bedsForm, setBedsForm] = useState<BedsForm>(toBedsForm(null));
  const [bedHistory, setBedHistory] = useState<BedHistoryRow[]>([]);
  const [bedsBusy, setBedsBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [heldEdit, setHeldEdit] = useState<HeldEdit | null>(null);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      setAuthReady(true);
    });
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, next) => {
      setSession(next);
      setAuthReady(true);
    });
    return () => subscription.unsubscribe();
  }, []);

  const loadListing = useCallback(async () => {
    setError('');
    let nextAccess: CenterAccess | null;
    const { data: accessRows, error: accessError } = await supabase.rpc('my_center_access');
    if (!accessError) {
      nextAccess = toCenterAccess((Array.isArray(accessRows) ? accessRows[0] : accessRows) as Record<string, unknown> | null);
    } else if (accessError.code === 'PGRST202' || accessError.code === '42883') {
      // A database without staff roles yet: the one account on a listing
      // manages all of it, as before.
      const { data: membership, error: memberError } = await supabase
        .from('center_members')
        .select('global_partner_id')
        .maybeSingle();
      if (memberError) { setError(memberError.message); return; }
      nextAccess = membership ? fullAccess(membership.global_partner_id) : null;
    } else {
      setError(accessError.message);
      return;
    }
    setAccess(nextAccess);
    if (!nextAccess) { setListing('none'); return; }
    const { data, error: listingError } = await supabase
      .from('global_partners')
      .select('id, name, organization, types, city, state, phone, email, website, monthly_cost, stay_cost, stay_days, insurance, insurance_networks, therapies, populations, levels, description, status, verified_at')
      .eq('id', nextAccess.listingId)
      .maybeSingle();
    if (listingError) { setError(listingError.message); return; }
    if (!data) { setListing('none'); return; }
    const next: Listing = {
      ...data,
      organization: data.organization || '',
      types: data.types || [],
      website: data.website || '',
      insurance: data.insurance || [],
      insurance_networks: (data.insurance_networks as InsuranceNetworks | null) || {},
      therapies: data.therapies || [],
      populations: data.populations || [],
      levels: data.levels || [],
      description: data.description || '',
    };
    setListing(next);
    setForm(toForm(next));
    await loadHeldEdit(next.id);
    const { data: count } = await supabase.rpc('center_listing_import_count');
    setImportCount(typeof count === 'number' ? count : null);
    if (can(nextAccess, 'beds')) await loadBeds(next);
    else { setBeds(null); setBedHistory([]); }
  }, []);

  // The pending held identity change for this listing, if any. Degrades to
  // none when the server does not have the review queue yet.
  async function loadHeldEdit(listingId: string): Promise<HeldEdit | null> {
    const { data, error: heldError } = await supabase
      .from('directory_review_requests')
      .select('collisions, proposed')
      .eq('global_partner_id', listingId)
      .eq('kind', 'identity_edit')
      .eq('status', 'pending')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    const held = !heldError && data
      ? { collisions: Array.isArray(data.collisions) ? (data.collisions as string[]) : [], proposed: (data.proposed || {}) as HeldEdit['proposed'] }
      : null;
    setHeldEdit(held);
    return held;
  }

  // Bed status and the last five confirmations. Both degrade to "not
  // available yet" when the server does not have the migration.
  async function loadBeds(current: Listing) {
    if (!carriesBeds(current.types)) { setBeds(null); setBedHistory([]); return; }
    const { data: status } = await supabase.rpc('fetch_listing_beds', { p_ids: [current.id] });
    const row = Array.isArray(status) ? (status[0] as BedsStatus | undefined) : undefined;
    const nextStatus: BedsStatus | null = row
      ? {
        beds_male: typeof row.beds_male === 'number' ? row.beds_male : null,
        beds_female: typeof row.beds_female === 'number' ? row.beds_female : null,
        beds_updated_at: row.beds_updated_at || null,
        beds_stale: Boolean(row.beds_stale),
        beds_cadence_days: typeof row.beds_cadence_days === 'number' ? row.beds_cadence_days : null,
        admissions_contact_name: row.admissions_contact_name || '',
        admissions_contact_phone: row.admissions_contact_phone || '',
      }
      : null;
    setBeds(nextStatus);
    setBedsForm(toBedsForm(nextStatus));
    const { data: history } = await supabase
      .from('listing_bed_updates')
      .select('id, updated_at, beds_male, beds_female')
      .eq('global_partner_id', current.id)
      .order('updated_at', { ascending: false })
      .limit(5);
    setBedHistory((history as BedHistoryRow[] | null) || []);
  }

  // The invite's code belongs to whoever opened the link: forget it on
  // sign-out (a shared computer), and once it can no longer be used.
  const forgetClaimCode = useCallback(() => {
    setPendingClaimCode('');
    try { window.sessionStorage.removeItem(CLAIM_CODE_STORAGE_KEY); } catch { /* storage unavailable */ }
  }, []);

  const forgetInvite = useCallback(() => {
    setInviteToken('');
    setInvite(null);
    try { window.sessionStorage.removeItem(INVITE_TOKEN_STORAGE_KEY); } catch { /* storage unavailable */ }
  }, []);

  const forgetStaffInvite = useCallback(() => {
    setStaffToken('');
    setStaffInvite(null);
    try { window.sessionStorage.removeItem(STAFF_TOKEN_STORAGE_KEY); } catch { /* storage unavailable */ }
  }, []);

  // What the staff invitation says. Opening it changes nothing.
  useEffect(() => {
    if (!staffToken) return;
    let current = true;
    supabase.rpc('public_center_staff_invite_open', { p_token: staffToken }).then(({ data, error: openError }) => {
      if (!current) return;
      const opened = openError ? null : toStaffInvite((Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null);
      if (opened) { setStaffInvite(opened); return; }
      forgetStaffInvite();
      setNotice('That staff invitation link is not valid. Ask your program\'s Director for a new one.');
    });
    return () => { current = false; };
  }, [staffToken, forgetStaffInvite]);

  // What the invitation says. Opening it changes nothing on the server.
  useEffect(() => {
    if (!inviteToken) return;
    let current = true;
    supabase.rpc('public_program_invite_open', { p_token: inviteToken }).then(({ data, error: openError }) => {
      if (!current || openError) return;
      const opened = toProgramInvite(data as Record<string, unknown> | null);
      if (opened) { setInvite(opened); return; }
      // Unknown or past its date: the search still works.
      forgetInvite();
      setNotice('That invitation link is no longer active. You can still find your program and ask to manage it.');
    });
    return () => { current = false; };
  }, [inviteToken, forgetInvite]);

  useEffect(() => {
    if (session) { hadSessionRef.current = true; setPassword(''); void loadListing(); }
    else {
      if (hadSessionRef.current) { forgetClaimCode(); forgetInvite(); forgetStaffInvite(); prefilledRef.current = false; }
      // Nothing from the previous account (its held edit, its last notice,
      // the email and password it signed in with, a claim code it typed)
      // may show for the next one on a shared browser.
      setListing(null); setForm(null); setImportCount(null); setBeds(null); setBedHistory([]); setAccess(null);
      setHeldEdit(null); setNotice(''); setError('');
      setEmail(''); setPassword(''); setClaimCode(''); setBedsForm(toBedsForm(null));
    }
  }, [session, loadListing, forgetClaimCode, forgetInvite, forgetStaffInvite]);

  useEffect(() => {
    // Keep a code or an invitation token out of the address bar and history.
    if (/^\/(claim|i|join)\/?$/.test(window.location.pathname)) window.history.replaceState(null, '', '/');
  }, []);

  useEffect(() => {
    if (!showBedsFirst || !listing || listing === 'none') return;
    setShowBedsFirst(false);
    document.getElementById('beds')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [showBedsFirst, listing]);

  useEffect(() => {
    if (listing === 'none' && pendingClaimCode && !prefilledRef.current) {
      prefilledRef.current = true;
      setClaimCode(pendingClaimCode);
    }
    // An account that already manages a listing cannot use another code.
    if (listing && listing !== 'none' && pendingClaimCode) forgetClaimCode();
    // Nor does it need its invitation any more.
    if (listing && listing !== 'none' && inviteToken) forgetInvite();
  }, [listing, pendingClaimCode, forgetClaimCode, inviteToken, forgetInvite]);

  async function submitAuth(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    try {
      if (authMode === 'signup') {
        const { error: signUpError } = await supabase.auth.signUp({ email, password });
        if (signUpError) throw signUpError;
        setNotice('Account created. If email confirmation is enabled, confirm before signing in.');
      } else {
        const { error: signInError } = await supabase.auth.signInWithPassword({ email, password });
        if (signInError) throw signInError;
      }
    } catch (submitError) {
      setError((submitError as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function joinStaff() {
    if (!staffToken) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const { error: joinError } = await supabase.rpc('join_center_staff', { p_token: staffToken });
      if (joinError) throw joinError;
      const joined = staffInvite;
      forgetStaffInvite();
      setNotice(joined ? `You joined ${joined.listingName} as ${ROLE_LABELS[joined.role]}.` : 'You joined the program.');
      await loadListing();
    } catch (joinException) {
      // A used, cancelled or expired link will not work later either.
      const code = (joinException as { code?: string }).code;
      if (code === 'P0002' || code === '22023') forgetStaffInvite();
      setError((joinException as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function submitClaim(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const { error: claimError } = await supabase.rpc('claim_center_listing', { p_code: claimCode.trim().toLowerCase() });
      if (claimError) throw claimError;
      setClaimCode('');
      forgetClaimCode();
      setNotice('Listing claimed. Keep it accurate — that is what families and interventionists see.');
      await loadListing();
    } catch (claimException) {
      // A code that is unknown, used or expired will not work later either:
      // show the search again so the program can ask instead.
      // Only the code the link brought: a typo in the field keeps it.
      const code = (claimException as { code?: string }).code;
      if ((code === 'P0002' || code === '22023') && claimCode.trim().toLowerCase() === pendingClaimCode) forgetClaimCode();
      setError((claimException as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function saveListing(event: React.FormEvent) {
    event.preventDefault();
    if (!form || !listing || listing === 'none') return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const price = form.monthlyCost.trim() === '' ? 0 : Number(form.monthlyCost.replace(/[$,\s]/g, ''));
      if (!Number.isInteger(price) || price < 0) throw new Error('The price must be a whole dollar amount.');
      // A 30-day price is the monthly cost with no stay. The stay is always
      // sent, so moving from "$45,000 for 90 days" to "$15,000 for 30 days"
      // clears it even though the 30-day figure is the same.
      const withStay = price > 0 && form.stayDays !== 30 && !isIndividualProfessional(listing.types);
      if (withStay && price > MAX_STAY_PRICE) throw new Error(`A price for a stay can be at most $${MAX_STAY_PRICE.toLocaleString('en-US')}.`);
      const monthly = withStay ? stayMonthly(price, form.stayDays) : price;
      const insuranceNetworks = buildInsuranceNetworks(form);
      const unclassified = Object.keys(insuranceNetworks).find((carrier) => insuranceNetworks[carrier].length === 0);
      if (unclassified) {
        throw new Error(`Choose In-network, Out-of-network, or both for ${unclassified} before saving.`);
      }
      const { data: updated, error: updateError } = await supabase
        .from('global_partners')
        .update({
          name: form.name.trim(),
          organization: form.organization.trim(),
          city: form.city.trim(),
          state: form.state.trim().toUpperCase(),
          phone: form.phone.trim(),
          email: form.email.trim(),
          website: form.website.trim() || null,
          monthly_cost: monthly,
          stay_cost: withStay ? price : null,
          stay_days: withStay ? form.stayDays : null,
          insurance: carriersOf(form.insurance),
          insurance_networks: insuranceNetworks,
          therapies: csv(form.therapies),
          populations: csv(form.populations),
          levels: csv(form.levels),
          description: form.description.trim(),
        })
        .eq('id', listing.id)
        .select('id')
        .maybeSingle();
      if (updateError) throw updateError;
      if (!updated) throw new Error('The listing was not updated. Sign in again and retry.');
      await loadListing();
      // A name, phone or website that another listing already uses is held
      // server-side for review; say so instead of claiming it is live.
      const held = await loadHeldEdit(listing.id);
      setNotice(held
        ? heldNotice(held)
        : 'Listing saved. Your listing is the authoritative record for your program, so edits publish immediately and it stays verified.');
    } catch (saveError) {
      setError((saveError as Error).message);
    } finally {
      setBusy(false);
    }
  }

  // Confirming beds re-stamps the count even when the numbers did not change;
  // that is the point: a confirmed count stays current for seven days.
  async function saveBeds(event: React.FormEvent) {
    event.preventDefault();
    if (!listing || listing === 'none') return;
    setBedsBusy(true);
    setError('');
    setNotice('');
    try {
      const { error: bedsError } = await supabase.rpc('set_listing_beds', {
        p_global_id: listing.id,
        p_beds_male: bedsForm.bedsMale,
        p_beds_female: bedsForm.bedsFemale,
        p_contact_name: bedsForm.contactName.trim(),
        p_contact_phone: bedsForm.contactPhone.trim(),
      });
      if (bedsError) throw bedsError;
      setNotice('Beds confirmed. Interventionists see this count for the next seven days.');
      await loadBeds(listing);
    } catch (saveError) {
      setError((saveError as Error).message);
    } finally {
      setBedsBusy(false);
    }
  }

  function stepBeds(key: 'bedsMale' | 'bedsFemale', delta: number) {
    setBedsForm((current) => {
      const next = Math.min(MAX_BEDS, Math.max(0, (current[key] ?? 0) + delta));
      return { ...current, [key]: next };
    });
  }

  function toggleNetworkStatus(carrier: string, status: NetworkStatus) {
    if (!form) return;
    const current = statusesFor(form.insuranceNetworks, carrier);
    const next = current.includes(status)
      ? current.filter((item) => item !== status)
      : NETWORK_STATUSES.filter((item) => item === status || current.includes(item));
    setForm({ ...form, insuranceNetworks: { ...form.insuranceNetworks, [carrier]: next } });
  }

  // "We bill out-of-network for all carriers listed": checking adds
  // Out-of-network to every carrier and leaves In-network as it is. Unchecking
  // removes Out-of-network again; a carrier that would be left with nothing
  // falls back to In-network so the listing never saves an empty status.
  function setOutOfNetworkForAll(enabled: boolean) {
    if (!form) return;
    const next: InsuranceNetworks = { ...form.insuranceNetworks };
    for (const carrier of carriersOf(form.insurance)) {
      const current = statusesFor(form.insuranceNetworks, carrier);
      if (enabled) {
        next[carrier] = NETWORK_STATUSES.filter((item) => item === 'Out-of-network' || current.includes(item));
      } else {
        const without = current.filter((item) => item !== 'Out-of-network');
        next[carrier] = without.length ? without : ['In-network'];
      }
    }
    setForm({ ...form, insuranceNetworks: next });
  }

  const carriers = form ? carriersOf(form.insurance) : [];
  const allOutOfNetwork = carriers.length > 0
    && carriers.every((carrier) => statusesFor(form!.insuranceNetworks, carrier).includes('Out-of-network'));

  if (!authReady) return null;

  return (
    <div className="shell">
      <div className="brand">
        <h1>ReferralFit</h1>
        <span>for Programs</span>
        {session ? (
          <button className="ghost" onClick={() => void supabase.auth.signOut()}>Sign out</button>
        ) : null}
      </div>

      {error ? <div className="error">{error}</div> : null}
      {notice ? <div className="success">{notice}</div> : null}

      {!session ? (
        <form className="card" onSubmit={submitAuth}>
          {invite ? (
            <div className="invite">
              <strong>{inviteHeadline(invite)}</strong>
              <p>
                Claim your listing to keep your open beds, levels of care, insurance and admissions contacts current.
                Practices see them when they look for a placement. It is free, and programs cannot pay for placement or ranking.
              </p>
              <p>{inviteStatusNote(invite) || 'Create your program account (or sign in) to start.'}</p>
            </div>
          ) : null}
          {staffInvite ? (
            <div className="invite">
              <strong>{staffInviteHeadline(staffInvite)}</strong>
              <p>{staffInviteStatusNote(staffInvite) || 'Create your account (or sign in), then tap Join.'}</p>
            </div>
          ) : null}
          {pendingClaimCode ? (
            <div className="success">Your claim code is ready. Create your program account (or sign in), then tap Claim listing.</div>
          ) : null}
          <h2>{authMode === 'signin' ? 'Sign in' : 'Create your program account'}</h2>
          <p className="help">
            Manage your program's listing in the ReferralFit directory — the placement
            directory interventionists use to match clients to clinically appropriate care.
          </p>
          <label>Email</label>
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
          <label>Password</label>
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={8} autoComplete={authMode === 'signin' ? 'current-password' : 'new-password'} />
          <div className="actions">
            <button type="submit" disabled={busy}>{authMode === 'signin' ? 'Sign in' : 'Create account'}</button>
            <button type="button" className="ghost" onClick={() => setAuthMode(authMode === 'signin' ? 'signup' : 'signin')}>
              {authMode === 'signin' ? 'New here? Create an account' : 'Have an account? Sign in'}
            </button>
          </div>
        </form>
      ) : listing === 'none' && staffInvite ? (
        <div className="card">
          <h2>{staffInviteHeadline(staffInvite)}</h2>
          {staffInviteStatusNote(staffInvite) ? (
            <p className="help">{staffInviteStatusNote(staffInvite)}</p>
          ) : (
            <p className="help">
              Signed in as {session.user.email || 'this account'}. Join to work on this program's listing with the
              role your Director chose.
            </p>
          )}
          <div className="actions">
            {staffInvite.status === 'open' ? <button type="button" disabled={busy} onClick={() => void joinStaff()}>Join</button> : null}
            <button type="button" className="ghost" disabled={busy} onClick={forgetStaffInvite}>
              {staffInvite.status === 'open' ? 'Not now' : 'Close'}
            </button>
          </div>
        </div>
      ) : listing === 'none' ? (
        <>
          {invite && inviteStatusNote(invite) ? <div className="invite"><strong>{inviteHeadline(invite)}</strong><p>{inviteStatusNote(invite)}</p></div> : null}
          {pendingClaimCode ? null : (
            <ClaimRequest
              onError={setError}
              onNotice={setNotice}
              invite={invite}
              inviteToken={inviteToken}
              accountEmail={session.user.email || ''}
              onClaimed={() => { forgetInvite(); setShowBedsFirst(true); void loadListing(); }}
            />
          )}
          <form className="card" onSubmit={submitClaim}>
            <h2>{pendingClaimCode ? 'Claim your listing' : 'Have a claim code?'}</h2>
            <p className="help">
              {pendingClaimCode
                ? 'Your claim code from ReferralFit is filled in. Claiming lets you keep your program\'s open beds, levels of care, insurance panels and admissions contacts accurate, and answer placement requests. It is free, and listings are never ranked by payment.'
                : 'If ReferralFit sent you a code, enter it here instead of searching.'}
            </p>
            <label>Claim code</label>
            <input value={claimCode} onChange={(e) => setClaimCode(e.target.value)} required autoComplete="off" />
            <div className="actions">
              <button type="submit" disabled={busy || !claimCode.trim()}>Claim listing</button>
            </div>
          </form>
        </>
      ) : listing && form && access ? (
        <>
          {staffInvite ? (
            <div className="invite">
              <strong>{staffInviteHeadline(staffInvite)}</strong>
              <p>This account already works with {listing.organization || listing.name}. To join another program, sign in with another account.</p>
              <div className="actions"><button type="button" className="ghost small" onClick={forgetStaffInvite}>Close</button></div>
            </div>
          ) : null}
          <div className="card">
            <h2>{listing.organization || listing.name}</h2>
            <div className="status-row">
              <span className={`badge ${listing.status}`}>
                {listing.status === 'active' ? 'Live in directory' : listing.status === 'pending' ? 'Pending review' : 'Archived'}
              </span>
              {listing.verified_at ? <span className="stat">Verified <b>{listing.verified_at.slice(0, 10)}</b></span> : <span className="stat">Not yet verified</span>}
              {importCount !== null ? <span className="stat"><b>{importCount}</b> {importCount === 1 ? 'practice has' : 'practices have'} added you to their network</span> : null}
              <span className="stat">Your role: <b>{ROLE_LABELS[access.role]}</b></span>
            </div>
            <p className="footnote">
              {can(access, 'listing')
                ? 'Your program claimed this listing, so it is the authoritative record for your program. Edits to the fields below go live immediately, flow to every practice that added you to their network, and keep the listing verified. Listing status remains controlled by ReferralFit.'
                : 'Your program claimed this listing. A Director or Marketing staff member edits it. Listing status remains controlled by ReferralFit.'}
            </p>
            {access.role === 'marketing' ? (
              <p className="role-note">Marketing sees the listing, beds and referral counts. Placement requests, referrals and discharges are for Admissions and Directors.</p>
            ) : null}
          </div>
          {can(access, 'staff') ? (
            <Staff
              listingName={listing.organization || listing.name}
              onNotice={setNotice}
              onError={setError}
              onOwnAccessChanged={() => void loadListing()}
            />
          ) : null}
          {can(access, 'clients') && session && <ProgramInbox key={session.user.id + listing.id} />}
          {can(access, 'clients') ? <PlacementRequests onNotice={setNotice} onError={setError} /> : null}
          {can(access, 'clients') ? <Discharges onNotice={setNotice} onError={setError} /> : null}
          {can(access, 'clients') ? (
            <ProgramReferrals onNotice={setNotice} onError={setError} />
          ) : can(access, 'counts') ? (
            <ProgramReferrals onNotice={setNotice} onError={setError} countsOnly />
          ) : null}
          {carriesBeds(listing.types) && can(access, 'beds') ? (
            <form className="card beds" id="beds" onSubmit={saveBeds}>
              <h2>Beds available today</h2>
              <p className="help">
                Tell interventionists what is open right now, for men and for women. A count
                shows in the directory and in match results for seven days, then reads as
                Unconfirmed until you confirm it again. Confirming the same numbers is enough.
              </p>
              <div className={`beds-status${beds?.beds_stale && beds.beds_updated_at ? ' stale' : ''}`}>
                {beds ? bedsSummary(beds) : 'Bed availability is not available on the server yet.'}
                {beds?.beds_cadence_days ? <span className="stat"> Usually updates beds within <b>{beds.beds_cadence_days === 1 ? '1 day' : `${beds.beds_cadence_days} days`}</b>.</span> : null}
              </div>
              {(['bedsMale', 'bedsFemale'] as const).map((key) => {
                const value = bedsForm[key];
                const label = key === 'bedsMale' ? 'Beds for men' : 'Beds for women';
                return (
                  <div key={key} className="stepper">
                    <div className="stepper-label">
                      <span>{label}</span>
                      <small>{value === null ? 'Not set' : value === 0 ? 'Full' : `${value} open`}</small>
                    </div>
                    <div className="stepper-controls">
                      <button type="button" className="step" aria-label={`Fewer ${label.toLowerCase()}`} disabled={bedsBusy || value === null || value <= 0} onClick={() => stepBeds(key, -1)}>−</button>
                      <output aria-label={label}>{value === null ? '–' : value}</output>
                      <button type="button" className="step" aria-label={`More ${label.toLowerCase()}`} disabled={bedsBusy || (value ?? 0) >= MAX_BEDS} onClick={() => stepBeds(key, 1)}>+</button>
                      <button type="button" className="ghost small" disabled={bedsBusy || value === null} onClick={() => setBedsForm({ ...bedsForm, [key]: null })}>Not set</button>
                    </div>
                  </div>
                );
              })}
              <div className="actions">
                <button type="button" className="ghost" disabled={bedsBusy} onClick={() => setBedsForm({ ...bedsForm, bedsMale: 0, bedsFemale: 0 })}>We are full today</button>
              </div>
              <label>On-call admissions contact (optional)</label>
              <input value={bedsForm.contactName} placeholder="Name" maxLength={120} onChange={(e) => setBedsForm({ ...bedsForm, contactName: e.target.value })} />
              <input value={bedsForm.contactPhone} placeholder="Phone" maxLength={40} inputMode="tel" onChange={(e) => setBedsForm({ ...bedsForm, contactPhone: e.target.value })} />
              <div className="actions">
                <button type="submit" disabled={bedsBusy || !beds}>{bedsBusy ? 'Saving' : 'Confirm beds'}</button>
                {beds?.beds_updated_at ? <span className="stat">Last updated <b>{relativeTime(beds.beds_updated_at)}</b></span> : null}
              </div>
              {bedHistory.length ? (
                <div className="history">
                  <label>Recent confirmations</label>
                  <ul>
                    {bedHistory.map((row) => (
                      <li key={row.id}>
                        <span>{row.updated_at.slice(0, 16).replace('T', ' ')}</span>
                        <span>{row.beds_male === 0 && row.beds_female === 0 ? 'Full' : `${countWord(row.beds_male, 'men')}, ${countWord(row.beds_female, 'women')}`}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </form>
          ) : null}
          {can(access, 'listing') ? (<>
          <Credentials listingId={listing.id} listingState={listing.state} onNotice={setNotice} onError={setError} />
          <form className="card" onSubmit={saveListing}>
            <h2>Listing details</h2>
            <label>Organization</label>
            <input value={form.organization} onChange={(e) => setForm({ ...form, organization: e.target.value })} />
            <label>Admissions contact name</label>
            <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
            <label>City</label>
            <input value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} />
            <label>State (2-letter)</label>
            <input value={form.state} maxLength={2} onChange={(e) => setForm({ ...form, state: e.target.value })} />
            <label>Phone</label>
            <input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
            <label>Admissions email</label>
            <input value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
            <label>Website</label>
            <input value={form.website} onChange={(e) => setForm({ ...form, website: e.target.value })} />
            <label>{isIndividualProfessional(listing.types) ? "Typical fee (USD)" : "Cash price (USD)"}</label>
            <input inputMode="numeric" value={form.monthlyCost} onChange={(e) => setForm({ ...form, monthlyCost: e.target.value })} />
            {!isIndividualProfessional(listing.types) ? (<>
            <label>This price covers</label>
            <select value={form.stayDays} onChange={(e) => setForm({ ...form, stayDays: Number(e.target.value) as StayDays })}>
              {STAY_DAYS.map((days) => <option key={days} value={days}>{stayLabel(days)}</option>)}
            </select>
            <p className="help">
              {(() => {
                const price = Number(form.monthlyCost.replace(/[$,\s]/g, ''));
                return Number.isInteger(price) && price > 0 && form.stayDays !== 30
                  ? `Families see $${price.toLocaleString('en-US')} for ${stayLabel(form.stayDays)}, about $${stayMonthly(price, form.stayDays).toLocaleString('en-US')} per 30 days. Matches compare the 30-day amount, so a longer stay never looks more expensive.${form.stayDays >= 60 ? ` Cost estimates for families cover the whole ${form.stayDays}-day stay.` : ''}`
                  : 'If your program has a set length (for example a 90-day stay), enter the full price and choose that length. Sober living and IOP can enter a weekly fee.';
              })()}
            </p>
            </>) : null}
            <label>Insurance carriers (comma-separated)</label>
            <input value={form.insurance} onChange={(e) => setForm({ ...form, insurance: e.target.value })} />
            {carriers.length ? (
              <div className="networks">
                <label>Network status for each carrier</label>
                <p className="help">
                  Families and referring practices filter placements by network status, so if
                  your program bills a carrier out-of-network, say so here. Choose one or both
                  for every carrier.
                </p>
                <label className="check all">
                  <input type="checkbox" checked={allOutOfNetwork} onChange={(e) => setOutOfNetworkForAll(e.target.checked)} />
                  We bill out-of-network for all carriers listed
                </label>
                {carriers.map((carrier) => {
                  const statuses = statusesFor(form.insuranceNetworks, carrier);
                  return (
                    <div key={carrier} className={`network-row${statuses.length ? '' : ' missing'}`}>
                      <span className="carrier">{carrier}</span>
                      {NETWORK_STATUSES.map((status) => (
                        <label key={status} className="check">
                          <input type="checkbox" checked={statuses.includes(status)} onChange={() => toggleNetworkStatus(carrier, status)} />
                          {status}
                        </label>
                      ))}
                      {statuses.length ? null : <span className="warn">Choose at least one</span>}
                    </div>
                  );
                })}
              </div>
            ) : null}
            <label>Levels of care (comma-separated)</label>
            <input value={form.levels} onChange={(e) => setForm({ ...form, levels: e.target.value })} />
            <label>Populations served (comma-separated)</label>
            <input value={form.populations} onChange={(e) => setForm({ ...form, populations: e.target.value })} />
            <label>Therapies (comma-separated)</label>
            <input value={form.therapies} onChange={(e) => setForm({ ...form, therapies: e.target.value })} />
            <label>Program description</label>
            <textarea value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
            {heldEdit ? (
              <p className="help">
                Waiting for ReferralFit review: your new {heldFieldsText(heldEdit)}
                {heldEdit.proposed.organization && heldEdit.collisions.includes('name') ? ` ("${heldEdit.proposed.organization}")` : ''}
                {heldEdit.proposed.phone && heldEdit.collisions.includes('phone') ? ` (${heldEdit.proposed.phone})` : ''}
                {heldEdit.proposed.website && heldEdit.collisions.includes('website') ? ` (${heldEdit.proposed.website})` : ''}
                {' '}matches another directory listing. The details above stay live until it is reviewed.
              </p>
            ) : null}
            <div className="actions">
              <button type="submit" disabled={busy}>Save listing</button>
            </div>
          </form>
          </>) : null}
        </>
      ) : null}

      <p className="footnote legal-links">
        <a href="https://referralfit.com/privacy" target="_blank" rel="noopener noreferrer">Privacy Policy</a>
        {' · '}
        <a href="https://referralfit.com/terms" target="_blank" rel="noopener noreferrer">Terms of Use</a>
        {' · '}
        <a href="https://referralfit.com/support" target="_blank" rel="noopener noreferrer">Support</a>
      </p>
    </div>
  );
}
