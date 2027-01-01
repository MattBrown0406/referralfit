import { partnerTypes } from '../data';
import type {
  ClientPopulation,
  InsuranceNetworkPreference,
  LocationPreference,
  Partner,
  ReferralMatch,
} from '../data';
import { bedAvailable, type BedFor, type ListingBeds } from './beds';
import { isIndividualProfessional } from './directory-submission';
import { stateCode } from './partner-import';

// ─── Matching ───────────────────────────────────────────────────────────────
// Pure ranking logic: no React, no Supabase, no side effects, so it runs in
// plain node (scripts/matching-test.mjs) and the app, the Match Packet, and
// the placement record all read the same numbers.
//
// The rule, in order:
//   1. Hard requirements hide a program; they never demote it. Level of care,
//      population, a way to pay, location (the GEOGRAPHY state as a search
//      area, except under "Away from home", where it is only the home state
//      the score measures from), and every must-have need.
//   2. A 0-100 fit score from four weighted parts (constants below).
//   3. Ties: lower family cost first (an unknown cash cost after every known
//      one), then a rotation seeded by the match profile id (stable for that
//      family, different for the next).
//
// Bed availability (src/lib/beds.ts) joins as an optional hard requirement:
// when the clinician asks for "a bed for men / women / anyone", a program
// whose linked listing confirms 0 is hidden. A program whose count is
// unknown or unconfirmed is NOT hidden; among equal fit it sorts below a
// confirmed open bed (a tie-break only; the score never moves).
//
// Referral counts (inbound / outbound) and any financial relationship with a
// program are NOT inputs. The functions here never read them.

// ─── Weights (tune here) ────────────────────────────────────────────────────

/** Share of the client's preferred (non-must-have) needs the program offers. */
export const WEIGHT_CLINICAL_FIT = 50;
/** Cost to the family: in-network, out-of-network, or cash under budget. */
export const WEIGHT_FAMILY_COST = 25;
/** Close to family / away from home, from the state on each side. */
export const WEIGHT_LOCATION = 10;
/** Family-experience average and admit rate, shrunk toward the network. */
export const WEIGHT_TRACK_RECORD = 15;
export const MAX_SCORE = WEIGHT_CLINICAL_FIT + WEIGHT_FAMILY_COST + WEIGHT_LOCATION + WEIGHT_TRACK_RECORD;

/** Out-of-network earns this share of the cost points and a "verify benefits" flag. */
export const OUT_OF_NETWORK_COST_SHARE = 0.5;
/** Cash pay at exactly the budget earns this share; the further under budget, the closer to full points. */
export const CASH_AT_BUDGET_COST_SHARE = 0.5;
/** Cash pay with no budget set earns this share (cost still breaks ties). */
export const CASH_NO_BUDGET_COST_SHARE = 0.5;
/**
 * Cash pay with no monthly cost on file (stored as 0) earns this share: no
 * more than a program priced at exactly the budget, so an unknown is never
 * read as free. It is not hidden (the budget cannot be checked either way)
 * and sorts after every known cost among equal fit.
 */
export const CASH_UNKNOWN_COST_SHARE = 0.5;
/** Shrinkage prior: a program's outcomes count as if blended with this many network-average cases. */
export const TRACK_RECORD_PRIOR_CASES = 5;
/** Needs that are must-have unless the clinician says otherwise (medication-assisted treatment). */
export const MUST_HAVE_BY_DEFAULT = ['MAT'];
/** Needs that describe who the client is. Always requirements, never preferences. */
export const POPULATION_NEEDS = ['Men only', 'Women only', 'Adolescent'];

// ─── Partner helpers (shared with App.tsx) ──────────────────────────────────

export function typesForPartner(partner: Partner): Partner['type'][] {
  if (partner.types?.length) return partner.types;
  const legacyTypes = (partner.levels || []).filter((level): level is Partner['type'] => partnerTypes.includes(level as Partner['type']));
  return legacyTypes.length ? legacyTypes : [partner.type];
}

/**
 * The monthly cash cost on file, or null when there is none. The partner form
 * and the database store "not entered" as 0, so 0 means unknown, never free.
 * The legacy cashMax / cashMin stand in when monthlyCost is blank (the same
 * fallback src/lib/store.ts applies on load).
 */
export function knownMonthlyCostForPartner(partner: Pick<Partner, 'monthlyCost' | 'cashMax' | 'cashMin'>): number | null {
  for (const value of [partner.monthlyCost, partner.cashMax, partner.cashMin]) {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
  }
  return null;
}

/** Display and form value: the known monthly cost, 0 when none is on file. Ranking reads knownMonthlyCostForPartner. */
export function monthlyCostForPartner(partner: Partner): number {
  return knownMonthlyCostForPartner(partner) ?? 0;
}

export function networkCapabilitiesForPartner(partner: Partner, insurance: string): InsuranceNetworkPreference[] {
  const explicit = partner.insuranceNetworks?.[insurance];
  if (explicit?.length) return explicit;
  return partner.insurance.includes(insurance) ? ['In-network'] : [];
}

export function hasFinancialRelationship(partner: Pick<Partner, 'financialRelationship'>): boolean {
  return Boolean(partner.financialRelationship && partner.financialRelationship !== 'none');
}

// ─── Population ─────────────────────────────────────────────────────────────

// Compare whole tags. Imports vary in case, whitespace, apostrophes and dashes.
// A clinical note or an incidental word in a description is never an eligibility rule.
function tag(value: string): string {
  return (typeof value === 'string' ? value : '').trim().toLowerCase().replace(/[’']/g, '').replace(/[-_‐‑–—\s]+/g, ' ');
}

const MEN = new Set(['men', 'mens', 'male', 'males', 'men only', 'mens only', 'male only', 'males only']);
const WOMEN = new Set(['women', 'womens', 'female', 'females', 'women only', 'womens only', 'female only', 'females only']);
const TEENS = new Set(['adolescent', 'adolescents', 'teen', 'teens']);
const ADULTS = new Set(['adults', 'adult']);

// Reviewed residential listings whose imported population is only "Adults".
// Match the directory identity even on older cached copies. Never filter a provider
// by name fragments. These limits supplement the same rules used for every listing.
const reviewedAdmissions: Record<string, { menOnly: boolean; sexAddictionOnly?: boolean }> = {
  '0e859a12-fe29-476e-a508-9719437f0d19': { menOnly: true, sexAddictionOnly: true }, // Begin Again Institute
  'b2d6d28e-767f-4915-bcd9-1a02f835ecc4': { menOnly: true }, // Spirit Mountain Recovery
};

function admissionRules(partner: Partner) {
  const verified = reviewedAdmissions[(partner.globalPartnerId || partner.id).toLowerCase()];
  const populations = partner.populations.map(tag);
  const therapies = partner.therapies.map(tag);
  const labels = [...populations, ...therapies];
  const male = labels.some((v) => MEN.has(v));
  const female = labels.some((v) => WOMEN.has(v));
  const restricted = (options: Set<string>) => labels.some((v) => options.has(v) && v.endsWith(' only'));
  const menOnly = !!verified?.menOnly || restricted(MEN) || (male && !female);
  const womenOnly = restricted(WOMEN) || (female && !male);
  const teens = labels.some((v) => TEENS.has(v));
  const adults = populations.some((v) => ADULTS.has(v) || MEN.has(v) || WOMEN.has(v)) ||
    (populations.length === 0 && !teens);
  // A general program that also treats this concern is still available. A program
  // listing it as its sole specialty needs an explicit matching reason.
  const specialties = therapies.filter((v) => v && !MEN.has(v) && !WOMEN.has(v) && !TEENS.has(v) && !ADULTS.has(v));
  const sexAddictionOnly = !!verified?.sexAddictionOnly || specialties.includes('sex addiction only') ||
    (specialties.length > 0 && specialties.every((v) => v === 'sex addiction'));
  return { menOnly, womenOnly, teens, adults, sexAddictionOnly };
}

export function isMenOnly(partner: Partner): boolean { return admissionRules(partner).menOnly; }
export function isWomenOnly(partner: Partner): boolean { return admissionRules(partner).womenOnly; }
export function servesAdolescents(partner: Partner): boolean { return admissionRules(partner).teens; }
export function servesAdults(partner: Partner): boolean { return admissionRules(partner).adults; }
export function isAdolescentOnly(partner: Partner): boolean {
  const rules = admissionRules(partner);
  return rules.teens && !rules.adults;
}

/** Older profiles carry the population as a selected need. */
export function populationForProfile(profile: Pick<ReferralMatch, 'population' | 'therapies'>): ClientPopulation {
  if (profile.population && profile.population !== 'Any') return profile.population;
  const needs = profile.therapies.map(tag);
  if (needs.includes('adolescent')) return 'Adolescent';
  if (needs.includes('women only')) return 'Women';
  if (needs.includes('men only')) return 'Men';
  return 'Any';
}

function admits(population: ClientPopulation, rules: ReturnType<typeof admissionRules>, needs: string[] = []): boolean {
  // A teen search says nothing about gender, so the Men only or Women only need
  // does: with it, boys-only and girls-only teen programs can be found.
  if (population === 'Adolescent' && rules.teens && rules.menOnly !== rules.womenOnly) {
    return needs.some((need) => tag(need) === (rules.menOnly ? 'men only' : 'women only'));
  }
  // Unknown gender is not evidence for a restricted program. Contradictory
  // "only" restrictions cannot be resolved by ranking or a positive bed count.
  if (rules.menOnly && population !== 'Men') return false;
  if (rules.womenOnly && population !== 'Women') return false;
  if (population === 'Adolescent') return rules.teens;
  return population === 'Any' || !rules.teens || rules.adults;
}

export function populationFits(population: ClientPopulation, partner: Partner, needs: string[] = []): boolean {
  return admits(population, admissionRules(partner), needs);
}

// ─── Needs ──────────────────────────────────────────────────────────────────

export function partnerOffersNeed(partner: Partner, need: string): boolean {
  const key = tag(need);
  if (key === 'men only') return isMenOnly(partner);
  if (key === 'women only') return isWomenOnly(partner);
  if (key === 'lgbtq+' && partner.populations.some((value) => tag(value) === key)) return true;
  if (key === 'adolescent') return servesAdolescents(partner);
  if (key === 'sex addiction' && admissionRules(partner).sexAddictionOnly) return true;
  return partner.therapies.some((value) => tag(value) === key);
}

export function isPopulationNeed(need: string): boolean {
  return POPULATION_NEEDS.some((value) => tag(value) === tag(need));
}

/** Must-have defaults for a list of selected needs: MAT only. */
export function defaultMustHaveNeeds(therapies: string[]): string[] {
  return therapies.filter((need) => MUST_HAVE_BY_DEFAULT.includes(need));
}

/**
 * The needs a profile requires: its explicit must-haves (or the defaults when
 * the profile predates must-haves) plus every population need, which is
 * always a requirement. Only needs that are actually selected count.
 */
export function mustHaveNeedsForProfile(profile: Pick<ReferralMatch, 'therapies' | 'mustHaveTherapies'>): string[] {
  const explicit = profile.mustHaveTherapies ?? defaultMustHaveNeeds(profile.therapies);
  return profile.therapies.filter((need) => explicit.includes(need) || isPopulationNeed(need));
}

export function preferredNeedsForProfile(profile: Pick<ReferralMatch, 'therapies' | 'mustHaveTherapies'>): string[] {
  const required = mustHaveNeedsForProfile(profile);
  return profile.therapies.filter((need) => !required.includes(need));
}

// ─── Payment ────────────────────────────────────────────────────────────────

export type PaymentFit = {
  paymentFit: boolean;
  networkStatus: InsuranceNetworkPreference | null; // null when cash pay
  /**
   * Cash pay: the monthly cost, or null when none is on file. Insurance: 0
   * in-network, 1 out-of-network. Lower wins ties; null sorts last.
   */
  familyCost: number | null;
  verifyBenefits: boolean;
  costScore: number;
};

export function paymentFitForPartner(profile: Pick<ReferralMatch, 'insurance' | 'networkPreferences' | 'maxBudget'>, partner: Partner): PaymentFit {
  if (profile.insurance === 'Cash pay') {
    const cost = knownMonthlyCostForPartner(partner);
    const budget = profile.maxBudget && profile.maxBudget > 0 ? profile.maxBudget : null;
    // An unknown cost is neither hidden nor rewarded: neutral points, sorted
    // after known costs (compareFamilyCost), and never "within budget".
    if (cost == null) {
      return { paymentFit: true, networkStatus: null, familyCost: null, verifyBenefits: false, costScore: WEIGHT_FAMILY_COST * CASH_UNKNOWN_COST_SHARE };
    }
    const paymentFit = budget == null || cost <= budget;
    let costScore = 0;
    if (paymentFit) {
      if (budget == null) {
        costScore = WEIGHT_FAMILY_COST * CASH_NO_BUDGET_COST_SHARE;
      } else {
        const underBudget = budget > 0 ? Math.max(0, Math.min(1, 1 - cost / budget)) : 0;
        costScore = WEIGHT_FAMILY_COST * (CASH_AT_BUDGET_COST_SHARE + (1 - CASH_AT_BUDGET_COST_SHARE) * underBudget);
      }
    }
    return { paymentFit, networkStatus: null, familyCost: cost, verifyBenefits: false, costScore };
  }
  const preferences = profile.networkPreferences?.length ? profile.networkPreferences : (['In-network'] as InsuranceNetworkPreference[]);
  const networkCapabilities = networkCapabilitiesForPartner(partner, profile.insurance);
  const isInNetwork = networkCapabilities.includes('In-network');
  const isOutOfNetwork = networkCapabilities.includes('Out-of-network');
  const inNetworkFit = preferences.includes('In-network') && isInNetwork;
  const outOfNetworkFit = preferences.includes('Out-of-network') && isOutOfNetwork;
  const paymentFit = inNetworkFit || outOfNetworkFit;
  const networkStatus: InsuranceNetworkPreference | null = inNetworkFit ? 'In-network' : isOutOfNetwork ? 'Out-of-network' : null;
  const costScore = !paymentFit ? 0 : networkStatus === 'In-network' ? WEIGHT_FAMILY_COST : WEIGHT_FAMILY_COST * OUT_OF_NETWORK_COST_SHARE;
  return {
    paymentFit,
    networkStatus,
    familyCost: networkStatus === 'In-network' ? 0 : 1,
    verifyBenefits: paymentFit && networkStatus === 'Out-of-network',
    costScore,
  };
}

// ─── Location ───────────────────────────────────────────────────────────────

/**
 * What the profile's state means, per location preference ("Search in" on
 * the Match screen):
 *   - No preference / Close to family: the one state searched. A program
 *     shows only when its own state is that state: a 'Nationwide' region does
 *     not bring an out-of-state program in, and a program with no state on
 *     file is hidden (counted by noStateHiddenCount). 'ANY' is All states:
 *     everything, ranked as before.
 *   - Away from home: the family's home state. All states are searched; the
 *     state is only what "away" is measured from (locationScore).
 * The match keeps one state (match_profiles.state); searching several
 * states at once would need a server column (docs/MATCHING.md).
 */
export function stateIsSearchArea(profile: Pick<ReferralMatch, 'state' | 'locationPreference'>): boolean {
  return Boolean(profile.state) && profile.state !== 'ANY' && profile.locationPreference !== 'Away from home';
}

/**
 * The program's state as a two-letter code, or null when none we recognise
 * is on file. The partner form stores a blank state as '—' and, before 1.7,
 * saved free text as typed: a state's name ("Oregon", "OREGON") reads as its
 * code and Puerto Rico as PR (partner-import's stateCode). Anything else is
 * unknown, never "another state".
 */
export function knownPartnerState(partner: Pick<Partner, 'state'>): string | null {
  return stateCode(partner.state || '') || null;
}

/**
 * What the partner form saves for the state typed: its two-letter code when
 * we recognise it ("Oregon", "oregon", "or", "PR"), else what was typed in
 * capitals (as before), '—' when blank.
 */
export function partnerStateToSave(typed: string): string {
  return stateCode(typed) || typed.trim().toUpperCase() || '—';
}

/** In the state searched: its own state is that state; 'ANY' (All states) takes everyone. */
export function partnerInSearchState(partner: Pick<Partner, 'state'>, state: string | null | undefined): boolean {
  if (!state || state === 'ANY') return true;
  return knownPartnerState(partner) === state.trim().toUpperCase();
}

export function regionFitForPartner(profile: Pick<ReferralMatch, 'state' | 'locationPreference'>, partner: Pick<Partner, 'state'>): boolean {
  if (!stateIsSearchArea(profile)) return true;
  return partnerInSearchState(partner, profile.state);
}

/**
 * Distance proxy: the only location data on both sides is the state, so
 * "close" means the program is in the client's state and "away" means it is
 * not. With no client state there is nothing to compare, so the score is
 * neutral (half). A program with no state on file is neither close nor away
 * (sameState null): it earns none of the points, so an unknown is never read
 * as the preference met. Under "Away from home" every state is searched, so
 * this score is what puts out-of-state programs first.
 */
export function locationScore(profile: Pick<ReferralMatch, 'state' | 'locationPreference'>, partner: Partner): { score: number; sameState: boolean | null } {
  const preference: LocationPreference = profile.locationPreference || 'No preference';
  const known = Boolean(profile.state) && profile.state !== 'ANY';
  const partnerState = knownPartnerState(partner);
  const sameState = known && partnerState ? partnerState === profile.state : null;
  if (preference === 'No preference') return { score: WEIGHT_LOCATION, sameState };
  if (!known) return { score: WEIGHT_LOCATION / 2, sameState };
  if (sameState === null) return { score: 0, sameState };
  const wanted = preference === 'Close to family' ? sameState : !sameState;
  return { score: wanted ? WEIGHT_LOCATION : 0, sameState };
}

// ─── Track record ───────────────────────────────────────────────────────────

/** The slice of a partner scorecard the ranking reads. */
export type TrackRecord = {
  admits: number;
  nonAdmits: number;
  avgFamilyExperience: number | null; // 1-5
  /**
   * How many referrals avgFamilyExperience averages over. Only admitted
   * referrals are rated, and the stars are optional, so this can be far below
   * the decided cases. Absent (an older cached card): the decided cases.
   */
  ratedCases?: number;
  /** Admitted referrals whose completed flag has been answered (outcomes loop). */
  decidedPlacements?: number;
  /** completed / decidedPlacements, 0-1; null until something is decided. */
  completionRate?: number | null;
  /** Disclosed network figures for the listing behind this partner, if any. */
  network?: {
    admitRate: number | null; // 0-1
    familyExperience: number | null; // 1-5
    completionRate: number | null; // 0-1
  };
  /** The card of a sample program (docs/SAMPLE_WORKSPACE.md): never part of a real program's prior. */
  isSample?: boolean;
};

export type TrackRecordPrior = {
  /** Network-average family experience, normalised 0-1 (0.5 when nobody has data). */
  experience: number;
  /** Network-average admit rate, 0-1 (0.5 when nobody has data). */
  admitRate: number;
  /** Network-average completion rate, 0-1 (0.5 when nobody has data). */
  completion: number;
};

/**
 * How the three track-record signals combine, once each has been shrunk
 * toward the prior. Family experience is the primary signal; completion
 * (did the family finish the program) is the outcomes-loop addition; admit
 * rate (does the program take what we send) keeps a smaller share. The three
 * sum to 1, so WEIGHT_TRACK_RECORD is the ceiling whatever the inputs.
 */
export const TRACK_RECORD_BLEND = { experience: 0.6, completion: 0.25, admitRate: 0.15 } as const;

function normaliseExperience(avg: number): number {
  return Math.max(0, Math.min(1, (avg - 1) / 4));
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

/**
 * The weight of a card's family-experience average: the referrals it covers,
 * never more than the decided cases. Weighted by every decided case instead,
 * one rating among twenty unrated cases (non-admits are never rated) counted
 * as twenty: a single 5-star family lifted a program over twenty 4.6s, and a
 * single 1-star sank it as if every family had said so.
 */
function ratedWeight(card: TrackRecord, decided: number): number {
  if (card.avgFamilyExperience == null) return 0;
  const rated = typeof card.ratedCases === 'number' && Number.isFinite(card.ratedCases) ? card.ratedCases : decided;
  return Math.max(0, Math.min(decided, rated));
}

/**
 * Case-weighted averages across this workspace; the prior every program is
 * shrunk toward. Sample programs' cards are left out (and, for a sample
 * match, are the only ones in): fictional outcomes never move a real
 * program's score.
 */
export function trackRecordPrior(scorecards: Record<string, TrackRecord | undefined>, sample = false): TrackRecordPrior {
  let decidedTotal = 0;
  let admitsTotal = 0;
  let experienceWeight = 0;
  let experienceTotal = 0;
  let completionWeight = 0;
  let completionTotal = 0;
  for (const card of Object.values(scorecards)) {
    if (!card || (card.isSample === true) !== sample) continue;
    const decided = card.admits + card.nonAdmits;
    if (decided <= 0) continue;
    decidedTotal += decided;
    admitsTotal += card.admits;
    const rated = ratedWeight(card, decided);
    if (card.avgFamilyExperience != null && rated > 0) {
      experienceWeight += rated;
      experienceTotal += rated * normaliseExperience(card.avgFamilyExperience);
    }
    const placements = card.decidedPlacements ?? 0;
    if (placements > 0 && card.completionRate != null) {
      completionWeight += placements;
      completionTotal += placements * clamp01(card.completionRate);
    }
  }
  return {
    experience: experienceWeight > 0 ? experienceTotal / experienceWeight : 0.5,
    admitRate: decidedTotal > 0 ? admitsTotal / decidedTotal : 0.5,
    completion: completionWeight > 0 ? completionTotal / completionWeight : 0.5,
  };
}

/**
 * The prior for one program: the disclosed network figures for its listing
 * stand in for this workspace's averages, signal by signal; a network figure
 * the directory withheld falls back to the workspace average. The prior does
 * not depend on how much local history there is (that would let bad local
 * evidence lift a score by switching priors); local history outweighs it by
 * itself as cases accrue, since the prior counts as TRACK_RECORD_PRIOR_CASES
 * cases: all of the score at 0 local cases, half at 5, a fifth at 20.
 */
export function priorForCard(card: TrackRecord | undefined, prior: TrackRecordPrior): TrackRecordPrior {
  if (!card?.network) return prior;
  const { network } = card;
  return {
    experience: network.familyExperience != null ? normaliseExperience(network.familyExperience) : prior.experience,
    admitRate: network.admitRate != null ? clamp01(network.admitRate) : prior.admitRate,
    completion: network.completionRate != null ? clamp01(network.completionRate) : prior.completion,
  };
}

function blendTrackRecord(experience: number, completion: number, admitRate: number): number {
  return WEIGHT_TRACK_RECORD * clamp01(
    TRACK_RECORD_BLEND.experience * experience
    + TRACK_RECORD_BLEND.completion * completion
    + TRACK_RECORD_BLEND.admitRate * admitRate,
  );
}

/** What a program scores on its prior alone: the no-evidence score. Half (7.5) when nobody has data. */
export function priorTrackRecordScore(prior: TrackRecordPrior): number {
  return blendTrackRecord(prior.experience, prior.completion, prior.admitRate);
}

/**
 * 0..WEIGHT_TRACK_RECORD. Each signal is blended with TRACK_RECORD_PRIOR_CASES
 * prior cases (priorForCard: the listing's network figure, else the workspace
 * average), so one great review cannot outrank twenty good ones. No decided
 * cases scores exactly the prior, so evidence moves the score one way only:
 * worse than the prior lowers it, better raises it, and a program with a bad
 * record never outranks the same program with none. The signals combine per
 * TRACK_RECORD_BLEND.
 */
export function trackRecordScore(card: TrackRecord | undefined, prior: TrackRecordPrior): { score: number; decidedCases: number } {
  const p = priorForCard(card, prior);
  const decided = card ? card.admits + card.nonAdmits : 0;
  if (!card || !(decided > 0)) return { score: priorTrackRecordScore(p), decidedCases: 0 };
  const k = TRACK_RECORD_PRIOR_CASES;
  const admitRate = (card.admits + k * p.admitRate) / (decided + k);
  const rated = ratedWeight(card, decided);
  const experienceRaw = rated > 0 && card.avgFamilyExperience != null ? normaliseExperience(card.avgFamilyExperience) : p.experience;
  const experience = (rated * experienceRaw + k * p.experience) / (rated + k);
  // Completion is weighted by decided placements, which can only be a subset
  // of decided cases; with none decided it sits exactly on the prior.
  const placements = Math.max(0, Math.min(decided, card.decidedPlacements ?? 0));
  const completionRaw = placements > 0 && card.completionRate != null ? clamp01(card.completionRate) : p.completion;
  const completion = (placements * completionRaw + k * p.completion) / (placements + k);
  return { score: blendTrackRecord(experience, completion, admitRate), decidedCases: decided };
}

// ─── Scoring ────────────────────────────────────────────────────────────────

export type ScoreComponents = {
  clinical: number;
  cost: number;
  location: number;
  trackRecord: number;
};

export type Requirement = 'level' | 'population' | 'specialty' | 'payment' | 'location' | 'mustHave' | 'bed';

/**
 * The bed filter as the ranker sees it: which bed must be open, and the live
 * status of each linked listing keyed by globalPartnerId. Partners with no
 * linked listing, or no row in `beds`, count as unknown.
 */
export type BedOptions = {
  bedFor: BedFor | null;
  beds: Record<string, ListingBeds | undefined>;
};

export type ProgramScore = {
  partner: Partner;
  eligible: boolean;
  failedRequirements: Requirement[];
  /** With a bed filter on: true = confirmed open, false = confirmed none (hidden), null = unknown or unconfirmed. Null when the filter is off. */
  bedAvailability: boolean | null;
  /** 0-100, the four components summed and rounded to one decimal. */
  total: number;
  components: ScoreComponents;
  /** Must-have needs the program offers (all of them when eligible). */
  requiredNeeds: string[];
  /** Preferred needs the program offers. */
  matchedNeeds: string[];
  /** Preferred needs it does not offer. */
  missingNeeds: string[];
  networkStatus: InsuranceNetworkPreference | null;
  verifyBenefits: boolean;
  /** See PaymentFit.familyCost: null is a cash cost not on file. */
  familyCost: number | null;
  regionFit: boolean;
  sameState: boolean | null;
  decidedCases: number;
  disclosure: boolean;
};

export type MatchProfileInput = Pick<ReferralMatch,
  'id' | 'levelOfCare' | 'state' | 'insurance' | 'networkPreferences' | 'maxBudget' | 'therapies' | 'mustHaveTherapies' | 'population' | 'locationPreference' | 'isSample'
>;

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/** A linked listing's confirmed answer to the bed filter; null when the filter is off or nothing is known. */
export function bedAvailabilityForPartner(partner: Pick<Partner, 'globalPartnerId'>, options: BedOptions | undefined): boolean | null {
  if (!options?.bedFor || !partner.globalPartnerId) return null;
  return bedAvailable(options.beds[partner.globalPartnerId], options.bedFor);
}

export function scoreProgram(
  profile: MatchProfileInput,
  partner: Partner,
  card: TrackRecord | undefined,
  prior: TrackRecordPrior,
  bedOptions?: BedOptions,
): ProgramScore {
  const failed: Requirement[] = [];
  // 'Any type' means any treatment program: a partner that is only an
  // interventionist or therapist (or both) is not a program, and its fee is
  // not a monthly program cost. It is ranked only when its own type is chosen.
  const partnerTypeList = typesForPartner(partner);
  if (profile.levelOfCare === 'Any type' ? isIndividualProfessional(partnerTypeList) : !partnerTypeList.includes(profile.levelOfCare)) failed.push('level');
  const admissions = admissionRules(partner);
  if (!admits(populationForProfile(profile), admissions, profile.therapies)) failed.push('population');
  if (admissions.sexAddictionOnly && !profile.therapies.some((need) => tag(need) === 'sex addiction')) failed.push('specialty');
  const payment = paymentFitForPartner(profile, partner);
  if (!payment.paymentFit) failed.push('payment');
  const regionFit = regionFitForPartner(profile, partner);
  if (!regionFit) failed.push('location');
  const required = mustHaveNeedsForProfile(profile);
  const requiredNeeds = required.filter((need) => partnerOffersNeed(partner, need));
  if (requiredNeeds.length !== required.length) failed.push('mustHave');
  // A confirmed 0 hides; unknown / unconfirmed never does (it only sorts lower).
  const bedAvailability = bedAvailabilityForPartner(partner, bedOptions);
  if (bedAvailability === false) failed.push('bed');

  const preferred = preferredNeedsForProfile(profile);
  const matchedNeeds = preferred.filter((need) => partnerOffersNeed(partner, need));
  const missingNeeds = preferred.filter((need) => !matchedNeeds.includes(need));
  const clinical = preferred.length ? WEIGHT_CLINICAL_FIT * (matchedNeeds.length / preferred.length) : WEIGHT_CLINICAL_FIT;
  const location = locationScore(profile, partner);
  const track = trackRecordScore(card, prior);
  const components: ScoreComponents = {
    clinical: round1(clinical),
    cost: round1(payment.costScore),
    location: round1(location.score),
    trackRecord: round1(track.score),
  };
  return {
    partner,
    eligible: failed.length === 0,
    failedRequirements: failed,
    bedAvailability,
    total: round1(components.clinical + components.cost + components.location + components.trackRecord),
    components,
    requiredNeeds,
    matchedNeeds,
    missingNeeds,
    networkStatus: payment.networkStatus,
    verifyBenefits: payment.verifyBenefits,
    familyCost: payment.familyCost,
    regionFit,
    sameState: location.sameState,
    decidedCases: track.decidedCases,
    disclosure: hasFinancialRelationship(partner),
  };
}

// ─── Ties ───────────────────────────────────────────────────────────────────

/** FNV-1a, 32-bit. Small, dependency-free, and stable across platforms. */
export function rotationKey(matchProfileId: string, partnerId: string): number {
  const text = `${matchProfileId}:${partnerId}`;
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

/**
 * Bed tie-break: with the filter on, a confirmed open bed (true) sorts
 * before an unknown or unconfirmed count (null). Confirmed 0 is already
 * hidden. 0 when the filter is off, so nothing else changes.
 */
export function compareBedAvailability(a: ProgramScore, b: ProgramScore): number {
  const rank = (value: boolean | null) => (value === true ? 0 : 1);
  return rank(a.bedAvailability) - rank(b.bedAvailability);
}

/** Lower family cost first; a cash cost not on file (null) after every known one. */
export function compareFamilyCost(a: Pick<ProgramScore, 'familyCost'>, b: Pick<ProgramScore, 'familyCost'>): number {
  if (a.familyCost == null || b.familyCost == null) return Number(a.familyCost == null) - Number(b.familyCost == null);
  return a.familyCost - b.familyCost;
}

export function compareScored(profileId: string, a: ProgramScore, b: ProgramScore): number {
  return b.total - a.total
    || compareBedAvailability(a, b)
    || compareFamilyCost(a, b)
    || rotationKey(profileId, a.partner.id) - rotationKey(profileId, b.partner.id)
    || a.partner.id.localeCompare(b.partner.id);
}

/**
 * Eligible programs, best first. Referral counts never enter.
 *
 * Sample programs (docs/SAMPLE_WORKSPACE.md) are ranked only for a sample
 * match, and a sample match sees nothing else: a real family is never shown
 * a fictional program, and the server refuses to link the two kinds.
 */
export function rankPrograms(
  profile: MatchProfileInput,
  partners: Partner[],
  scorecards: Record<string, TrackRecord | undefined>,
  bedOptions?: BedOptions,
): ProgramScore[] {
  const sample = profile.isSample === true;
  const prior = trackRecordPrior(scorecards, sample);
  return partners
    .filter((partner) => (partner.isSample === true) === sample)
    .map((partner) => scoreProgram(profile, partner, scorecards[partner.id], prior, bedOptions))
    .filter((score) => score.eligible)
    .sort((a, b) => compareScored(profile.id, a, b));
}

/**
 * Partners hidden from a one-state search only because no state is on file
 * (everything else fits): the Match screen says how many, so a missing state
 * is fixed rather than silently costing a program its place. 0 under All
 * states and Away from home, where nothing is hidden for its state.
 */
export function noStateHiddenCount(
  profile: MatchProfileInput,
  partners: Partner[],
  scorecards: Record<string, TrackRecord | undefined>,
  bedOptions?: BedOptions,
): number {
  if (!stateIsSearchArea(profile)) return 0;
  const sample = profile.isSample === true;
  const prior = trackRecordPrior(scorecards, sample);
  return partners
    .filter((partner) => (partner.isSample === true) === sample && knownPartnerState(partner) === null)
    .filter((partner) => {
      const failed = scoreProgram(profile, partner, scorecards[partner.id], prior, bedOptions).failedRequirements;
      return failed.length === 1 && failed[0] === 'location';
    }).length;
}

// ─── Placement record ───────────────────────────────────────────────────────

export const PLACEMENT_CANDIDATES_SHOWN = 5;

export type PlacementCandidate = {
  partnerId: string;
  rank: number;
  total: number;
  components: ScoreComponents;
  disclosure: boolean;
};

export function placementCandidates(ranked: ProgramScore[]): PlacementCandidate[] {
  return ranked.slice(0, PLACEMENT_CANDIDATES_SHOWN).map((score, index) => ({
    partnerId: score.partner.id,
    rank: index + 1,
    total: score.total,
    components: score.components,
    disclosure: score.disclosure,
  }));
}

/** 1-based rank of a partner in the ranked list; one past the end when it was not shown. */
export function rankOfPartner(ranked: { partner: { id: string } }[], partnerId: string): number {
  const index = ranked.findIndex((score) => score.partner.id === partnerId);
  return index >= 0 ? index + 1 : ranked.length + 1;
}

export function scoringWeights() {
  return {
    clinical: WEIGHT_CLINICAL_FIT,
    cost: WEIGHT_FAMILY_COST,
    location: WEIGHT_LOCATION,
    trackRecord: WEIGHT_TRACK_RECORD,
    priorCases: TRACK_RECORD_PRIOR_CASES,
  };
}
