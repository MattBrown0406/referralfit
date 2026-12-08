export type PartnerType =
  | 'Inpatient'
  | 'IOP / PHP'
  | 'Interventionist'
  | 'Therapist'
  | 'Sober Living'
  | 'Detox';

export type ReferralDirection = 'Inbound' | 'Outbound';
export type InsuranceNetworkPreference = 'In-network' | 'Out-of-network';

/** Who the client is. A requirement for matching, never a preference. */
export type ClientPopulation = 'Any' | 'Men' | 'Women' | 'Adolescent';
export const clientPopulations: ClientPopulation[] = ['Any', 'Men', 'Women', 'Adolescent'];

/** Where the family would like treatment to be, relative to home. */
export type LocationPreference = 'No preference' | 'Close to family' | 'Away from home';
export const locationPreferences: LocationPreference[] = ['No preference', 'Close to family', 'Away from home'];

/**
 * A financial relationship between the practice and a program. Disclosed on
 * cards and in the family packet; it never enters the ranking.
 */
export type FinancialRelationship = 'none' | 'consulting_fee' | 'marketing_agreement' | 'speaking_fee' | 'shared_ownership' | 'other';
export const financialRelationshipOptions: { value: FinancialRelationship; label: string }[] = [
  { value: 'none', label: 'None' },
  { value: 'consulting_fee', label: 'Consulting fee' },
  { value: 'marketing_agreement', label: 'Marketing agreement' },
  { value: 'speaking_fee', label: 'Speaking fee' },
  { value: 'shared_ownership', label: 'Shared ownership' },
  { value: 'other', label: 'Other' },
];

export function financialRelationshipLabel(value: FinancialRelationship | undefined): string {
  return financialRelationshipOptions.find((option) => option.value === value)?.label || 'None';
}

/** Why a clinician chose a program other than the top-ranked one. */
export type PlacementReason = 'family_preference' | 'bed_availability' | 'clinical_judgment' | 'other';
export const placementReasonOptions: { value: PlacementReason; label: string }[] = [
  { value: 'family_preference', label: 'Family preference' },
  { value: 'bed_availability', label: 'Bed availability' },
  { value: 'clinical_judgment', label: 'Clinical judgment' },
  { value: 'other', label: 'Other' },
];

export type Partner = {
  id: string;
  name: string;
  organization: string;
  type: PartnerType;
  types?: PartnerType[];
  city: string;
  state: string;
  regions: string[];
  phone: string;
  email: string;
  website?: string;
  monthlyCost?: number;
  /** The program's price for its usual stay (stayDays); monthlyCost is its 30-day equivalent. */
  stayCost?: number;
  stayDays?: 7 | 14 | 30 | 60 | 90;
  insuranceNetworks?: Partial<Record<string, InsuranceNetworkPreference[]>>;
  /** Legacy fields retained so existing cached records remain readable. */
  cashMin: number;
  cashMax: number;
  insurance: string[];
  therapies: string[];
  populations: string[];
  levels: string[];
  note: string;
  inbound: number;
  outbound: number;
  lastContact: string;
  /** partners.last_contact_at as the server keeps it (any touch); unset when never contacted. lastContact falls back to the creation date. */
  contactedAt?: string;
  favorite?: boolean;
  touchCadenceDays?: number;
  createdAt?: string;
  /** Set when this partner is linked to a shared ReferralFit directory listing (imported, submitted, or published). */
  globalPartnerId?: string;
  /** Status of the linked listing: 'pending' while ReferralFit reviews a submission. Meaningful only with globalPartnerId. */
  globalListingStatus?: 'active' | 'pending' | 'archived';
  /** Set when ReferralFit declined this partner's directory submission; cleared on resubmission. */
  directoryRejectedAt?: string;
  /** The reviewer's note that came with the decline, if any. */
  directoryReviewNote?: string;
  /** Disclosed financial relationship with the practice. Never published to the directory; never affects ranking. */
  financialRelationship?: FinancialRelationship;
  financialRelationshipNote?: string;
  /** A fictional sample record seeded for a new workspace (docs/SAMPLE_WORKSPACE.md). Set by the server only; never written by the app. */
  isSample?: boolean;
};

export type Referral = {
  id: string;
  partnerId: string;
  direction: ReferralDirection;
  date: string;
  clientLabel: string;
  outcome: 'Placed' | 'Introduced' | 'Consulted' | 'Pending';
  note: string;
  // v2 outcome-enrichment columns (migration 20260724150000)
  packetSentAt?: string; // ISO timestamptz, set when a Match Packet is shared
  matchProfileId?: string;
  caseId?: string; // v3 case-files linkage
  admitted?: boolean | null;
  admittedOn?: string; // YYYY-MM-DD
  familyExperience?: number | null; // 1-5
  outcomeNote?: string;
  // Outcomes loop (migration 20261001160000): what the check-ins record.
  completed?: boolean | null; // finished the program? null = not yet known
  completedOn?: string; // YYYY-MM-DD
  stillEnrolled?: boolean | null;
  lastCheckInAt?: string; // ISO timestamptz, server-stamped by record_placement_outcome
  /** A fictional sample record seeded for a new workspace (docs/SAMPLE_WORKSPACE.md). Set by the server only; never written by the app. */
  isSample?: boolean;
  /**
   * A follow-up of any status (a check-in done or skipped too) names this
   * referral, so the case card keeps it (caseReferralLock). Read with the
   * snapshot (store.ts fetchSnapshot); never written to the server.
   */
  hasFollowUps?: boolean;
};

export type ReferralMatch = {
  id: string;
  clientLabel: string;
  levelOfCare: PartnerType | 'Any type';
  state: string;
  insurance: string;
  networkPreferences?: InsuranceNetworkPreference[];
  maxBudget?: number;
  therapies: string[];
  /** Needs the program must offer. Missing on profiles saved before matching integrity; see defaultMustHaveNeeds. */
  mustHaveTherapies?: string[];
  /** Missing on older profiles: derived from population needs in therapies, else 'Any'. */
  population?: ClientPopulation;
  locationPreference?: LocationPreference;
  status: 'Matching' | 'Referred';
  createdAt: string;
  updatedAt: string;
  assignedPartnerId?: string;
  referralId?: string;
  caseId?: string; // v3 case-files linkage
  /** A fictional sample record seeded for a new workspace (docs/SAMPLE_WORKSPACE.md). Set by the server only; never written by the app. */
  isSample?: boolean;
};

export const partnerTypes: PartnerType[] = [
  'Inpatient',
  'IOP / PHP',
  'Interventionist',
  'Therapist',
  'Sober Living',
  'Detox',
];

export const therapyOptions = [
  'Men only',
  'Women only',
  'Adolescent',
  'LGBTQ+',
  'Trauma',
  'Dual diagnosis',
  'Eating disorders',
  'Gambling',
  'Sex addiction',
  'Chronic relapse',
  'MAT',
  'CBT',
  'DBT',
  'EMDR',
  'IFS',
  'Equine',
  'Adventure',
  'Family systems',
  'Chronic pain',
  'Faith based',
];

export const nationalInsuranceProviders = [
  'Cash pay',
  'Aetna',
  'Cigna',
  'UnitedHealthcare',
  'Blue Cross',
  'Anthem',
  'Tricare',
  'Humana',
  'Kaiser Permanente',
  'Molina Healthcare',
  'Ambetter',
  'Oscar Health',
];

export const stateOptions = [
  { code: 'AL', name: 'Alabama' }, { code: 'AK', name: 'Alaska' },
  { code: 'AZ', name: 'Arizona' }, { code: 'AR', name: 'Arkansas' },
  { code: 'CA', name: 'California' }, { code: 'CO', name: 'Colorado' },
  { code: 'CT', name: 'Connecticut' }, { code: 'DE', name: 'Delaware' },
  { code: 'DC', name: 'District of Columbia' }, { code: 'FL', name: 'Florida' },
  { code: 'GA', name: 'Georgia' }, { code: 'HI', name: 'Hawaii' },
  { code: 'ID', name: 'Idaho' }, { code: 'IL', name: 'Illinois' },
  { code: 'IN', name: 'Indiana' }, { code: 'IA', name: 'Iowa' },
  { code: 'KS', name: 'Kansas' }, { code: 'KY', name: 'Kentucky' },
  { code: 'LA', name: 'Louisiana' }, { code: 'ME', name: 'Maine' },
  { code: 'MD', name: 'Maryland' }, { code: 'MA', name: 'Massachusetts' },
  { code: 'MI', name: 'Michigan' }, { code: 'MN', name: 'Minnesota' },
  { code: 'MS', name: 'Mississippi' }, { code: 'MO', name: 'Missouri' },
  { code: 'MT', name: 'Montana' }, { code: 'NE', name: 'Nebraska' },
  { code: 'NV', name: 'Nevada' }, { code: 'NH', name: 'New Hampshire' },
  { code: 'NJ', name: 'New Jersey' }, { code: 'NM', name: 'New Mexico' },
  { code: 'NY', name: 'New York' }, { code: 'NC', name: 'North Carolina' },
  { code: 'ND', name: 'North Dakota' }, { code: 'OH', name: 'Ohio' },
  { code: 'OK', name: 'Oklahoma' }, { code: 'OR', name: 'Oregon' },
  { code: 'PA', name: 'Pennsylvania' }, { code: 'RI', name: 'Rhode Island' },
  { code: 'SC', name: 'South Carolina' }, { code: 'SD', name: 'South Dakota' },
  { code: 'TN', name: 'Tennessee' }, { code: 'TX', name: 'Texas' },
  { code: 'UT', name: 'Utah' }, { code: 'VT', name: 'Vermont' },
  { code: 'VA', name: 'Virginia' }, { code: 'WA', name: 'Washington' },
  { code: 'WV', name: 'West Virginia' }, { code: 'WI', name: 'Wisconsin' },
  { code: 'WY', name: 'Wyoming' },
];

export const regionalInsuranceByState: Record<string, string[]> = {
  AL: ['Blue Cross and Blue Shield of Alabama'],
  AK: ['Premera Blue Cross Blue Shield of Alaska'],
  AZ: ['Blue Cross Blue Shield of Arizona', 'Banner|Aetna'],
  AR: ['Arkansas Blue Cross and Blue Shield'],
  CA: ['Blue Shield of California', 'Health Net', 'L.A. Care Health Plan', 'CalOptima Health'],
  CO: ['Rocky Mountain Health Plans', 'Denver Health Medical Plan'],
  CT: ['ConnectiCare'],
  DE: ['Highmark Blue Cross Blue Shield Delaware'],
  DC: ['CareFirst BlueCross BlueShield'],
  FL: ['Florida Blue', 'AvMed', 'Capital Health Plan'],
  GA: ['Blue Cross Blue Shield of Georgia', 'CareSource Georgia'],
  HI: ['Hawaii Medical Service Association', 'Kaiser Permanente Hawaii'],
  ID: ['Blue Cross of Idaho', 'Regence BlueShield of Idaho'],
  IL: ['Blue Cross and Blue Shield of Illinois'],
  IN: ['Anthem Blue Cross and Blue Shield Indiana', 'Indiana University Health Plans'],
  IA: ['Wellmark Blue Cross and Blue Shield'],
  KS: ['Blue Cross and Blue Shield of Kansas'],
  KY: ['Anthem Blue Cross and Blue Shield Kentucky'],
  LA: ['Blue Cross and Blue Shield of Louisiana'],
  ME: ['Maine Community Health Options'],
  MD: ['CareFirst BlueCross BlueShield'],
  MA: ['Blue Cross Blue Shield of Massachusetts', 'Harvard Pilgrim Health Care', 'Tufts Health Plan'],
  MI: ['Blue Cross Blue Shield of Michigan', 'Priority Health', 'Health Alliance Plan'],
  MN: ['Blue Cross and Blue Shield of Minnesota', 'HealthPartners', 'Medica', 'UCare'],
  MS: ['Blue Cross & Blue Shield of Mississippi'],
  MO: ['Blue Cross and Blue Shield of Kansas City'],
  MT: ['Blue Cross and Blue Shield of Montana'],
  NE: ['Blue Cross and Blue Shield of Nebraska'],
  NV: ['Health Plan of Nevada', 'Hometown Health'],
  NH: ['Harvard Pilgrim Health Care', 'Anthem Blue Cross and Blue Shield New Hampshire'],
  NJ: ['Horizon Blue Cross Blue Shield of New Jersey', 'AmeriHealth New Jersey'],
  NM: ['Presbyterian Health Plan', 'Blue Cross Blue Shield of New Mexico'],
  NY: ['EmblemHealth', 'Healthfirst', 'Fidelis Care', 'Independent Health', 'CDPHP'],
  NC: ['Blue Cross and Blue Shield of North Carolina'],
  ND: ['Blue Cross Blue Shield of North Dakota', 'Sanford Health Plan'],
  OH: ['Medical Mutual of Ohio', 'CareSource'],
  OK: ['Blue Cross and Blue Shield of Oklahoma', 'CommunityCare'],
  OR: ['Regence BlueCross BlueShield of Oregon', 'PacificSource Health Plans', 'Moda Health'],
  PA: ['Highmark Blue Cross Blue Shield', 'Independence Blue Cross', 'UPMC Health Plan', 'Geisinger Health Plan'],
  RI: ['Blue Cross & Blue Shield of Rhode Island', 'Neighborhood Health Plan of Rhode Island'],
  SC: ['BlueChoice HealthPlan'],
  SD: ['Avera Health Plans', 'Sanford Health Plan'],
  TN: ['BlueCross BlueShield of Tennessee'],
  TX: ['Blue Cross and Blue Shield of Texas', 'Baylor Scott & White Health Plan', 'Community Health Choice'],
  UT: ['Select Health', 'University of Utah Health Plans'],
  VT: ['Blue Cross and Blue Shield of Vermont'],
  VA: ['CareFirst BlueCross BlueShield', 'Sentara Health Plans'],
  WA: ['Premera Blue Cross', 'Regence BlueShield', 'Community Health Plan of Washington'],
  WV: ['Highmark West Virginia'],
  WI: ['Quartz', 'Dean Health Plan', 'Security Health Plan'],
  WY: ['Blue Cross Blue Shield of Wyoming'],
};

// State program names plus major comprehensive or behavioral-health Medicaid
// managed-care plans reported in the CMS 2024 managed-care enrollment data.
export const medicaidPlansByState: Record<string, string[]> = {
  AL: ['Alabama Medicaid'],
  AK: ['Alaska Medicaid'],
  AZ: ['AHCCCS', 'UnitedHealthcare Community Plan of Arizona', 'Mercy Care', 'Arizona Complete Health', 'Banner – University Family Care', 'Health Choice Arizona', 'Molina Complete Care of Arizona'],
  AR: ['Arkansas Medicaid / ARHOME', 'Empower Healthcare Solutions', 'Summit Community Care', 'Arkansas Total Care', 'CareSource Arkansas'],
  CA: ['Medi-Cal', 'L.A. Care Health Plan', 'Health Net Community Solutions', 'CalOptima Health', 'Inland Empire Health Plan', 'Kaiser Permanente Medi-Cal', 'Community Health Group', 'Kern Family Health Care'],
  CO: ['Health First Colorado'],
  CT: ['HUSKY Health / Connecticut Medicaid'],
  DE: ['Delaware Medicaid', 'Highmark Health Options of Delaware', 'AmeriHealth Caritas Delaware', 'Delaware First Health'],
  DC: ['DC Medicaid', 'AmeriHealth Caritas District of Columbia', 'MedStar Family Choice – DC', 'Wellpoint District of Columbia', 'UnitedHealthcare Community Plan of DC', 'Health Services for Children with Special Needs'],
  FL: ['Florida Medicaid / Statewide Medicaid Managed Care', 'Sunshine Health', 'Humana Healthy Horizons Florida', 'Simply Healthcare Plans', 'UnitedHealthcare Community Plan of Florida', 'Aetna Better Health of Florida', 'Molina Healthcare of Florida'],
  GA: ['Georgia Medicaid / Georgia Families', 'Peach State Health Plan', 'Wellpoint Georgia', 'CareSource Georgia Medicaid'],
  HI: ['Med-QUEST / QUEST Integration', 'HMSA QUEST Integration', 'AlohaCare QUEST Integration', 'UnitedHealthcare Community Plan QUEST Integration', 'Kaiser Permanente QUEST Integration', 'Ohana Health Plan QUEST Integration'],
  ID: ['Idaho Medicaid', 'Magellan of Idaho', 'Blue Cross of Idaho Medicaid', 'Molina Healthcare of Idaho'],
  IL: ['Illinois Medicaid / HealthChoice Illinois', 'MeridianHealth', 'Blue Cross Community Health Plans', 'CountyCare Health Plan', 'Aetna Better Health of Illinois', 'Molina Healthcare of Illinois', 'YouthCare'],
  IN: ['Indiana Medicaid / Hoosier Healthwise', 'Anthem Blue Cross and Blue Shield Medicaid', 'MDwise', 'Managed Health Services', 'CareSource Indiana Medicaid', 'UnitedHealthcare Community Plan of Indiana', 'Humana Healthy Horizons Indiana'],
  IA: ['Iowa Medicaid / IA Health Link', 'Wellpoint Iowa', 'Iowa Total Care', 'Molina Healthcare of Iowa'],
  KS: ['KanCare', 'UnitedHealthcare Community Plan of Kansas', 'Sunflower Health Plan', 'Aetna Better Health of Kansas'],
  KY: ['Kentucky Medicaid', 'WellCare of Kentucky', 'Passport by Molina Healthcare', 'Aetna Better Health of Kentucky', 'Anthem Medicaid Kentucky', 'Humana Healthy Horizons Kentucky', 'UnitedHealthcare Community Plan of Kentucky'],
  LA: ['Healthy Louisiana', 'Louisiana Healthcare Connections', 'UnitedHealthcare Community Plan of Louisiana', 'Healthy Blue Louisiana', 'AmeriHealth Caritas Louisiana', 'Aetna Better Health of Louisiana', 'Humana Healthy Horizons Louisiana'],
  ME: ['MaineCare'],
  MD: ['Maryland Medicaid / HealthChoice', 'Priority Partners', 'Wellpoint Maryland', 'Maryland Physicians Care', 'UnitedHealthcare Community Plan of Maryland', 'Kaiser Permanente Medicaid', 'MedStar Family Choice', 'CareFirst Community Health Plan Maryland', 'Aetna Better Health of Maryland'],
  MA: ['MassHealth', 'Massachusetts Behavioral Health Partnership', 'Mass General Brigham Health Plan Medicaid', 'WellSense Health Plan', 'Tufts Health Together', 'BeHealthy Partnership'],
  MI: ['Michigan Medicaid', 'Meridian Health Plan of Michigan', 'Molina Healthcare of Michigan', 'Blue Cross Complete of Michigan', 'UnitedHealthcare Community Plan of Michigan', 'McLaren Health Plan Medicaid', 'Priority Health Choice'],
  MN: ['Minnesota Medical Assistance', 'UCare Medicaid', 'Blue Plus Medicaid', 'HealthPartners Medicaid', 'PrimeWest Health', 'UnitedHealthcare Community Plan of Minnesota', 'Hennepin Health', 'Medica Medicaid'],
  MS: ['Mississippi Medicaid / MississippiCAN', 'Magnolia Health', 'UnitedHealthcare Community Plan of Mississippi', 'Molina Healthcare of Mississippi'],
  MO: ['MO HealthNet', 'Healthy Blue Missouri', 'Home State Health', 'UnitedHealthcare Community Plan of Missouri', 'Show Me Healthy Kids'],
  MT: ['Montana Medicaid'],
  NE: ['Nebraska Medicaid / Heritage Health', 'Nebraska Total Care', 'Molina Healthcare of Nebraska', 'UnitedHealthcare Community Plan of Nebraska'],
  NV: ['Nevada Medicaid', 'Health Plan of Nevada Medicaid', 'Anthem Medicaid Nevada', 'SilverSummit Healthplan', 'Molina Healthcare of Nevada'],
  NH: ['New Hampshire Medicaid', 'WellSense Health Plan', 'New Hampshire Healthy Families', 'AmeriHealth Caritas New Hampshire'],
  NJ: ['NJ FamilyCare', 'Horizon NJ Health', 'UnitedHealthcare Community Plan of New Jersey', 'Wellpoint New Jersey', 'Aetna Better Health of New Jersey', 'WellCare of New Jersey'],
  NM: ['Turquoise Care', 'Presbyterian Turquoise Care', 'Blue Cross Community Centennial', 'Molina Healthcare of New Mexico', 'UnitedHealthcare Community Plan of New Mexico'],
  NY: ['New York Medicaid', 'Fidelis Care Medicaid', 'Healthfirst Medicaid', 'MetroPlusHealth Medicaid', 'HealthPlus Medicaid', 'UnitedHealthcare Community Plan of New York', 'Molina Healthcare of New York', 'Excellus Medicaid', 'MVP Medicaid'],
  NC: ['NC Medicaid', 'Healthy Blue of North Carolina', 'WellCare of North Carolina', 'UnitedHealthcare Community Plan of North Carolina', 'AmeriHealth Caritas North Carolina', 'Carolina Complete Health', 'Trillium Health Resources', 'Alliance Health', 'Vaya Health'],
  ND: ['North Dakota Medicaid', 'North Dakota Medicaid Expansion'],
  OH: ['Ohio Medicaid', 'CareSource Ohio Medicaid', 'Buckeye Health Plan', 'UnitedHealthcare Community Plan of Ohio', 'Molina Healthcare of Ohio', 'Anthem Ohio Medicaid', 'Humana Healthy Horizons Ohio', 'AmeriHealth Caritas Ohio', 'Aetna Better Health of Ohio'],
  OK: ['SoonerCare / SoonerSelect', 'Oklahoma Complete Health', 'Humana Healthy Horizons Oklahoma', 'Aetna Better Health of Oklahoma'],
  OR: ['Oregon Health Plan', 'Health Share of Oregon', 'PacificSource Community Solutions', 'InterCommunity Health Network CCO', 'Eastern Oregon CCO', 'AllCare Health', 'Jackson Care Connect', 'CareOregon'],
  PA: ['Pennsylvania Medical Assistance / HealthChoices', 'UPMC for You', 'Keystone First', 'Geisinger Health Plan Family', 'AmeriHealth Caritas Pennsylvania', 'Health Partners Plans Medicaid', 'Highmark Wholecare'],
  RI: ['Rhode Island Medicaid', 'Neighborhood Health Plan of Rhode Island Medicaid', 'UnitedHealthcare Community Plan of Rhode Island', 'Tufts Health RITogether'],
  SC: ['Healthy Connections Medicaid', 'First Choice by Select Health', 'Absolute Total Care', 'Healthy Blue South Carolina', 'Molina Healthcare of South Carolina', 'Humana Healthy Horizons South Carolina'],
  SD: ['South Dakota Medicaid'],
  TN: ['TennCare', 'BlueCare Tennessee', 'TennCare Select', 'UnitedHealthcare Community Plan of Tennessee', 'Wellpoint Tennessee'],
  TX: ['Texas Medicaid / STAR', 'Superior HealthPlan', 'Wellpoint Texas Medicaid', "Texas Children’s Health Plan", 'Community Health Choice', "Driscoll Children’s Health Plan", 'UnitedHealthcare Community Plan of Texas', 'Parkland Community Health Plan', 'Molina Healthcare of Texas'],
  UT: ['Utah Medicaid', 'Select Health Community Care', 'Molina Medicaid Utah', 'Healthy U Medicaid', 'Health Choice Utah Medicaid', 'Salt Lake County Behavioral Health', 'Wasatch Behavioral Health'],
  VT: ['Green Mountain Care / Vermont Medicaid'],
  VA: ['Cardinal Care', 'Sentara Community Plan', 'Anthem HealthKeepers Plus', 'Aetna Better Health of Virginia', 'UnitedHealthcare Community Plan of Virginia', 'Molina Complete Care of Virginia', 'Humana Healthy Horizons Virginia'],
  WA: ['Apple Health', 'Molina Healthcare of Washington', 'Community Health Plan of Washington', 'UnitedHealthcare Community Plan of Washington', 'Coordinated Care of Washington', 'Wellpoint Washington'],
  WV: ['West Virginia Medicaid / Mountain Health Trust', 'Wellpoint West Virginia Medicaid', 'Aetna Better Health of West Virginia', 'The Health Plan Medicaid', 'Highmark Health Options West Virginia'],
  WI: ['BadgerCare Plus', 'UnitedHealthcare Community Plan of Wisconsin', 'Anthem Medicaid Wisconsin', 'Chorus Community Health Plans', 'Molina Healthcare of Wisconsin', 'Security Health Plan Medicaid', 'MHS Health Wisconsin', 'Group Health Cooperative Medicaid'],
  WY: ['Wyoming Medicaid'],
};

// What may follow a state code for it to read as a place: the end, a
// punctuation mark, a ZIP code, or a word that does not start in lower case
// ("Portland, OR 97201", "Smith family, OR (mother)"). "OK to proceed" and
// "OR for surgery" go on in lower case, so they are not places.
const CODE_ENDS = '(?=\\s*(?:$|[.,;:!?)\\]\\u2014\\u2013-]|\\d)|\\s+[^a-z\\s])';
// A code with nothing after it but the end, a closing bracket or a ZIP code
// ("Boise ID", "(Portland OR)", "Eugene OR 97401").
const CODE_ALONE = '(?=\\s*(?:$|[)\\]])|\\s+\\d{5}(?!\\d))';
// A ZIP code right after the code ("Baltimore, MD 21201").
const ZIP_AFTER = '(?=\\s+\\d{5}(?!\\d))';
// One to three capitalized words: a city ("Seattle", "Salt Lake City").
const CITY = "[A-Z][a-z][A-Za-z'-]*(?:\\s+[A-Z][a-z][A-Za-z'-]*){0,2}";
// State codes that are also everyday words or clinical abbreviations.
// They must also end where they stand (CODE_ENDS); any other code may go on
// ("moved from TX last year").
const AMBIGUOUS_CODES = new Set(['OK', 'ME', 'HI', 'IN', 'OR', 'ID', 'MD', 'DC', 'PA', 'MA', 'OH', 'DE', 'CO', 'MS', 'CA', 'SC', 'GA', 'AL', 'LA', 'NE', 'VA', 'CT', 'MI']);
// Codes that are also credentials or answers ("Jane Roe, MD", "Kate Ross,
// MA, LPC", "Sam Diaz, PA-C", "Called from ER, OK"). They count only with a
// strong place cue: a ZIP code after them, or "in" or "near" a city
// ("Family in Denver, CO").
const CREDENTIAL_CODES = new Set(['MD', 'MA', 'MS', 'PA', 'DE', 'CO', 'OK']);
// Codes that are also words on their own ("Said HI", "Checked IN") or a
// discharge ("Son DC"): never read after a city without a comma.
const WORD_CODES = new Set(['HI', 'IN', 'ME', 'DC']);

/**
 * The state a piece of text names, 'ANY' when it names none. Read only where
 * it reads as a place, because case titles and notes are full of
 * abbreviations and credentials that look like state codes ("DC from detox"
 * is a discharge, "Jane Roe, MD" a doctor, "OK", "ID", "IN", "OR", "ME", "HI"):
 *   - a code in capitals after a comma ("Henderson family, OR", "Portland,
 *     OR") or after "in", "from" or "near" ("moved from TX"); a code that is
 *     also a word or an abbreviation (AMBIGUOUS_CODES) only when it ends
 *     there, and after a comma only after a capitalized word or "family";
 *   - a code after a city with no comma: any code that is not ambiguous
 *     ("Seattle WA", "Kim - Austin TX"); an ambiguous one only when nothing
 *     but the end or a ZIP code follows ("Boise ID", "Eugene OR 97401");
 *   - a credential-like code (CREDENTIAL_CODES) only before a ZIP code or
 *     after "in" or "near" a city ("Baltimore, MD 21201", "in Denver, CO"),
 *     so "Dr. Patel, MD", "Denver CO" and "Referral from PA." name no state;
 *   - "D.C." anywhere, and "Washington D.C." or "Washington, DC" as DC, not
 *     Washington state;
 *   - a state's name after "in", "from", "near", "to" or a comma, or at the
 *     very end ("family in Oregon", "Portland, Oregon"). A name that is a
 *     family's or a person's name ("Washington family", "Virginia Lopez")
 *     is not a state.
 * The first place named wins; at the same spot the longer name ("West
 * Virginia", not "Virginia"). A credential never counts, so a place named
 * after one wins ("Dr. Lee, MD (Portland, OR)" is OR).
 */
export function stateCodeInText(text: string): string {
  const found: { at: number; length: number; code: string }[] = [];
  const note = (at: number, length: number, code: string) => found.push({ at, length, code });
  for (const match of text.matchAll(/(?:\bWashington,?\s+)?\bD\.\s?C\.?(?![A-Za-z])|\bWashington,?\s+DC\b/gi)) {
    note(match.index ?? 0, match[0].length, 'DC');
  }
  const noteAll = (pattern: string, code: string) => {
    for (const match of text.matchAll(new RegExp(pattern, 'g'))) {
      // "Photo ID" and "Member ID" are cards, not Idaho.
      if (code === 'ID' && /\b(?:Photo|Picture|State|Member|Patient|Client|Student|Insurance)\s+ID$/.test(match[0])) continue;
      note(match.index ?? 0, match[0].length, code);
    }
  };
  for (const state of stateOptions) {
    const code = state.code;
    if (CREDENTIAL_CODES.has(code)) {
      noteAll(`\\b${CITY},?\\s+${code}\\b${ZIP_AFTER}`, code);
      noteAll(`\\b(?:in|near|In|Near)\\s+${CITY},?\\s+${code}\\b${CODE_ENDS}`, code);
      continue;
    }
    const ambiguous = AMBIGUOUS_CODES.has(code);
    const ends = ambiguous ? CODE_ENDS : '';
    const pattern = new RegExp(`(?:([A-Za-z][\\w'.-]*),\\s*|,\\s*|\\b(?:in|from|near|In|From|Near)\\s+)${code}\\b${ends}`, 'g');
    for (const match of text.matchAll(pattern)) {
      // "Spoke with mom, HI." is a greeting: a code that is also a common
      // word or abbreviation follows a comma only after a place or a name
      // (capitalized) or "family".
      const before = match[1];
      if (before !== undefined && ambiguous && !/^[A-Z]/.test(before) && before.toLowerCase() !== 'family') continue;
      note(match.index ?? 0, match[0].length, code);
    }
    // A city and the code with no comma between them.
    if (!ambiguous) {
      noteAll(`\\b${CITY}\\s+${code}\\b`, code);
    } else if (!WORD_CODES.has(code)) {
      // The city starts the text or follows a dash, a bracket or a place word ("Kim - Boise ID").
      noteAll(`(?:^|[-\\u2014\\u2013(;:/|]\\s*|\\b(?:in|from|near|In|From|Near)\\s+)${CITY}\\s+${code}\\b${CODE_ALONE}`, code);
      noteAll(`\\b${CITY}\\s+${code}\\b${ZIP_AFTER}`, code);
    }
  }
  const lower = text.toLowerCase();
  for (const state of stateOptions) {
    const name = state.name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(`(?:\\b(?:in|from|near|to)\\s+|,\\s*)${name}\\b|(?:^|\\s)${name}\\s*[.!]?\\s*$`, 'g');
    for (const match of lower.matchAll(pattern)) {
      // "in Washington D.C." is DC (noted above), never Washington state.
      const rest = text.slice((match.index ?? 0) + match[0].length);
      if (state.code === 'WA' && /^,?\s*D\.?\s?C\b/i.test(rest)) continue;
      // Where the name itself starts, so "in West Virginia" and its "Virginia" at the end compare fairly.
      note((match.index ?? 0) + match[0].indexOf(name.replace(/\\/g, '')), name.length, state.code);
    }
  }
  if (!found.length) return 'ANY';
  found.sort((a, b) => a.at - b.at || b.length - a.length);
  return found[0].code;
}

/**
 * The Directory's "Takes plan" choices: the national plans, then every other
 * plan at least one of the practice's partners lists (a state's regional or
 * Medicaid plan such as Regence), A to Z. A plan nobody lists would only ever
 * filter the list to nothing.
 */
export function plansPartnersTake(partners: Pick<Partner, 'insurance' | 'insuranceNetworks'>[]): string[] {
  const national = nationalInsuranceProviders.filter((plan) => plan !== 'Cash pay');
  const listed = new Set<string>();
  for (const partner of partners) {
    for (const plan of [...(partner.insurance || []), ...Object.keys(partner.insuranceNetworks || {})]) {
      if (plan && plan !== 'Cash pay' && !national.includes(plan)) listed.add(plan);
    }
  }
  return [...national, ...[...listed].sort((a, b) => a.localeCompare(b))];
}

/** "1 case", "3 cases": a count with its word, never "1 cases". */
export function countOf(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

export function insuranceProvidersForState(stateCode: string) {
  const medicaid = stateCode === 'ANY' ? [] : medicaidPlansByState[stateCode] || [];
  const regional = stateCode === 'ANY' ? [] : regionalInsuranceByState[stateCode] || [];
  return Array.from(new Set(['Cash pay', ...medicaid, ...regional, ...nationalInsuranceProviders.filter((provider) => provider !== 'Cash pay')]));
}

/**
 * The match form's PAYMENT / INSURANCE choices for a state, with the match's
 * own payment kept in the list (right after Cash pay) when the state's list
 * lacks it: a case plan's carrier, or a saved match's carrier from another
 * list. The form then always shows the payment that drives the ranking,
 * never "Cash pay" in its place (a dropdown shows its first option for a
 * value it does not list), as the case's benefits editor does for its
 * carrier.
 */
export function paymentOptionsForState(stateCode: string, current: string): string[] {
  const options = insuranceProvidersForState(stateCode);
  if (!current.trim() || options.includes(current)) return options;
  return [options[0], current, ...options.slice(1)];
}

export const initialPartners: Partner[] = [];

export const initialReferrals: Referral[] = [];

export const initialReferralMatches: ReferralMatch[] = [];

export const formatMoney = (value: number) =>
  new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  }).format(value);

export const shortDate = (date: string) =>
  new Date(`${date}T12:00:00`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
  });
