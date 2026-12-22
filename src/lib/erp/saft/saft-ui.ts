/**
 * What the SAF-T page reads and shows (Inflect Business P19): its views and
 * paths, the shapes the API answers with, and which word stands for each
 * code. Client-safe. The long code lists are loaded by the forms that need
 * them, so nothing here imports one: the kinds of code are listed again, and
 * a test holds the two lists equal.
 */
import type { StatusBadgeVariant } from '@/components/ui/status-badge';
import { SAFT_COUNTRIES, SAFT_EU_COUNTRIES } from './codes';
import { SAFT_WARNING_CODES, type SaftWarningCode } from './warnings';
import type { SaftGapCode, SaftMappingChange, SaftMappingDetail, SaftMappingKind, SaftMappingRow, SaftPartyDetails, SaftPartyKind, SaftPartyListItem, SaftProfile, SaftSuggestion } from './contract';
import type { SaftIdentifierKind } from './identification';
import { SAFT_RULES } from './rules';

// ─── Views and paths ───────────────────────────────────────────────────

export const SAFT_VIEWS = ['file', 'company', 'parties', 'codes'] as const;
export type SaftView = (typeof SAFT_VIEWS)[number];

export const SAFT_KINDS_UI = ['ACCOUNT', 'VAT_TREATMENT', 'ITEM_COMMODITY', 'UNIT', 'ASSET_CATEGORY'] as const satisfies readonly SaftMappingKind[];
export const SAFT_PARTY_KINDS_UI = ['CUSTOMER', 'SUPPLIER'] as const satisfies readonly SaftPartyKind[];

const among = <T extends string>(list: readonly T[], value: unknown): T => list.find((v) => v === value) ?? list[0];
export const saftViewOf = (value: unknown): SaftView => among(SAFT_VIEWS, value);
export const saftKindOf = (value: unknown): SaftMappingKind => among<SaftMappingKind>(SAFT_KINDS_UI, value);
export const saftPartyKindOf = (value: unknown): SaftPartyKind => among<SaftPartyKind>(SAFT_PARTY_KINDS_UI, value);

/** Where on the page a person is: the view, and which list of it. */
export interface SaftPlace {
    readonly view: SaftView;
    readonly party: SaftPartyKind;
    readonly kind: SaftMappingKind;
}

export function saftPlaceOf(read: (name: string) => string | null): SaftPlace {
    return { view: saftViewOf(read('view')), party: saftPartyKindOf(read('party')), kind: saftKindOf(read('codes')) };
}

/** What the URL says of a place. The first choice of each leaves the URL bare. */
export function saftPlaceParams(place: SaftPlace): Record<'view' | 'party' | 'codes', string | null> {
    return {
        view: place.view === SAFT_VIEWS[0] ? null : place.view,
        party: place.view === 'parties' && place.party !== SAFT_PARTY_KINDS_UI[0] ? place.party : null,
        codes: place.view === 'codes' && place.kind !== SAFT_KINDS_UI[0] ? place.kind : null,
    };
}

const ROOT = '/erp/filings/saft';
export const SAFT_PAGE = 100;
const query = (params: Record<string, string>) => new URLSearchParams(params).toString();

export const saftReadinessPath = (bookId: string, periodLabel: string) => `${ROOT}/readiness?${query({ bookId, periodLabel })}`;
export const saftProfilePath = (bookId: string) => `${ROOT}/profile?${query({ bookId })}`;
export type SaftPartyState = 'MISSING' | 'SET';
export const saftPartyStateOf = (value: unknown): SaftPartyState | null => (value === 'MISSING' || value === 'SET' ? value : null);
/** The search and the state are the server's to answer: the records on screen are one page of them. */
export const saftPartiesPath = (bookId: string, partyKind: SaftPartyKind, only: { readonly search?: string; readonly state?: SaftPartyState | null } = {}) => {
    const search = (only.search ?? '').trim().slice(0, 100);
    return `${ROOT}/parties?${query({ bookId, partyKind, ...(search ? { search } : {}), ...(only.state ? { state: only.state } : {}), limit: String(SAFT_PAGE) })}`;
};
export const saftPartyPath = (bookId: string, partyKind: SaftPartyKind, partyId: string) => `${ROOT}/parties/${partyId}?${query({ bookId, partyKind })}`;
export const saftMappingsPath = (bookId: string, mappingKind: SaftMappingKind) => `${ROOT}/mappings?${query({ bookId, mappingKind, limit: String(SAFT_PAGE) })}`;
export const saftUnitsPath = (words: string) => `${ROOT}/units?${query({ words })}`;
/** Where a change is sent. */
export const SAFT_SEND = { profile: `${ROOT}/profile`, mappings: `${ROOT}/mappings`, party: (partyId: string) => `${ROOT}/parties/${partyId}` } as const;

// ─── What the API answers ──────────────────────────────────────────────

export interface SaftProfileWire {
    readonly book: { readonly id: string; readonly taxpayerId: string; readonly vatNumber: string | null; readonly entityLabel: string };
    /** `profile` is null when what is stored no longer reads: it is entered again, over that revision. */
    readonly details: { readonly revision: number; readonly savedAt: string; readonly profile: SaftProfile | null } | null;
    readonly can: { readonly edit: boolean };
}
export interface SaftPartiesWire {
    readonly items: SaftPartyListItem[];
    readonly nextCursor: string | null;
    readonly can: { readonly edit: boolean };
}
export interface SaftPartyWire {
    readonly partyId: string;
    readonly legalName: string;
    readonly countryCode: string;
    readonly revision: number;
    /** Null with a revision above 0: something was saved that can no longer be used. */
    readonly details: SaftPartyDetails | null;
    readonly can: { readonly edit: boolean };
}
export interface SaftMappingsWire {
    readonly items: SaftMappingRow[];
    readonly nextCursor: string | null;
    readonly can: { readonly edit: boolean };
}
export interface SaftUnitsWire {
    readonly items: ReadonlyArray<{ readonly code: string; readonly name: string }>;
}

// ─── Periods ───────────────────────────────────────────────────────────

/** The first month and the first year with a SAF-T file, as the dated rules say. */
export const SAFT_STARTS = { month: SAFT_RULES.monthlyFrom, year: SAFT_RULES.annualFrom } as const;

/** The months and years of a book that a SAF-T file exists for, newest first, each year above its months. */
export function saftPeriods(periodCodes: readonly string[]): string[] {
    const months = periodCodes.filter((p) => /^\d{4}-\d{2}$/.test(p) && p >= SAFT_STARTS.month);
    const years = months.map((p) => p.slice(0, 4)).filter((y) => y >= SAFT_STARTS.year);
    // '~' sorts after every digit, so a year stands above its December.
    const rank = (p: string) => (p.length === 4 ? `${p}~` : p);
    return [...new Set([...months, ...years])].sort((a, b) => (rank(a) < rank(b) ? 1 : -1));
}

/** The month that ended last, else the book's first one. */
export function defaultSaftPeriod(periods: readonly string[], today: string): string | null {
    const months = periods.filter((p) => p.length === 7);
    return months.find((p) => p < today.slice(0, 7)) ?? months[months.length - 1] ?? null;
}

// ─── What is missing, and where it is set ──────────────────────────────

export type SaftGapGoal = { readonly page: 'close' | 'tax' | 'accounting' } | { readonly place: Partial<SaftPlace> & { readonly view: SaftView } } | null;

/** Where a person sets what is missing. Stock has no such place yet. */
export const SAFT_GAP_GOAL: Readonly<Record<SaftGapCode, SaftGapGoal>> = {
    PERIOD_NOT_LOCKED: { page: 'close' },
    PROFILE_MISSING: { place: { view: 'company' } },
    VAT_NUMBER_MISSING: { page: 'accounting' },
    ACCOUNT_UNMAPPED: { place: { view: 'codes', kind: 'ACCOUNT' } },
    VAT_TREATMENT_UNMAPPED: { place: { view: 'codes', kind: 'VAT_TREATMENT' } },
    UNIT_UNMAPPED: { place: { view: 'codes', kind: 'UNIT' } },
    ITEM_UNMAPPED: { place: { view: 'codes', kind: 'ITEM_COMMODITY' } },
    ASSET_CLASS_UNMAPPED: { place: { view: 'codes', kind: 'ASSET_CATEGORY' } },
    CUSTOMER_DETAILS_MISSING: { place: { view: 'parties', party: 'CUSTOMER' } },
    SUPPLIER_DETAILS_MISSING: { place: { view: 'parties', party: 'SUPPLIER' } },
    PARTY_NUMBER: { place: { view: 'parties', party: 'CUSTOMER' } },
    VAT_DECISION_MISSING: { page: 'tax' },
    STOCK_SOURCE_MISSING: null,
    STOCK_KIND_UNKNOWN: { place: { view: 'codes', kind: 'ACCOUNT' } },
};

/** What a period's documents ask a person to look at. None of them stops the file by itself. */
export const isSaftWarning = (code: string): code is SaftWarningCode => SAFT_WARNING_CODES.some((c) => c === code);
export const isSaftGap = (code: string): code is SaftGapCode => Object.hasOwn(SAFT_GAP_GOAL, code);

/** The gaps whose subjects are codes a person knows. The others name records by id, which says nothing on a page. */
export const SAFT_GAPS_NAMING_CODES: ReadonlySet<string> = new Set(['ACCOUNT_UNMAPPED', 'VAT_TREATMENT_UNMAPPED', 'UNIT_UNMAPPED', 'ITEM_UNMAPPED', 'ASSET_CLASS_UNMAPPED', 'STOCK_KIND_UNKNOWN']);

// ─── Codes ─────────────────────────────────────────────────────────────

/** A VAT treatment's key is our VAT code, then for a purchase what part of the VAT is credited. */
export function vatKeyParts(key: string): { code: string; part: string | null } {
    const [code, part] = key.split(':');
    return { code, part: part ?? null };
}
export const VAT_KEY_PARTS = ['FULL', 'PARTIAL', 'NONE', 'SALE'] as const;
/** Our VAT codes a file translates; a test holds them equal to the keys the server lists. */
export const SAFT_VAT_CODES = [
    'OUT_DOM_20', 'OUT_DOM_9', 'OUT_ZERO_EXPORT', 'OUT_ZERO_SPECIAL', 'OUT_EU_GOODS', 'OUT_EU_SERVICE', 'OUT_OUTSIDE_BG', 'OUT_EXEMPT',
    'IN_DOM_20', 'IN_DOM_9', 'IN_NO_VAT', 'IN_EU_GOODS_RC', 'IN_SERVICE_RC', 'IN_IMPORT_20', 'ADJ_ANNUAL_CREDIT',
] as const;

/** Why a code is suggested. */
export const SAFT_SUGGESTION_REASONS = ['SAME_CODE', 'PARENT_CODE', 'CONTROL_ACCOUNT', 'SAME_NAME', 'TAX_TREATMENT', 'SERVICE', 'TAX_CATEGORY'] as const satisfies ReadonlyArray<SaftSuggestion['reason']>;
/** The code of every service in НАП's list of goods. */
export const SAFT_SERVICE_CODE = '00000000';
/** What an account may be said to be, when its own nature does not say it. */
export const SAFT_ACCOUNT_TYPES_UI = ['Active', 'Passive', 'Bifunctional'] as const satisfies ReadonlyArray<NonNullable<SaftMappingDetail['accountType']>>;
/** НАП's valuation classes, keyed for the words of a page: its own codes are Bulgarian words. */
export const SAFT_VALUATION_WORDS = { 'Материални': 'tangible', 'Нематериални': 'intangible', 'Финансови': 'financial' } as const satisfies Record<NonNullable<SaftMappingDetail['valuationClass']>, string>;
/** НАП's tax category of an asset beside the one the asset register shows; 0 is an asset with none. */
export const SAFT_ASSET_CATEGORIES = { '0': null, '1': 'I', '2': 'II', '3': 'III', '4': 'IV', '5': 'V', '6': 'VI', '7': 'VII' } as const;

export type SaftRowState = 'SET' | 'SUGGESTED' | 'MISSING';
export const SAFT_ROW_STATES = ['MISSING', 'SUGGESTED', 'SET'] as const;
export const SAFT_ROW_VARIANT: Readonly<Record<SaftRowState, StatusBadgeVariant>> = { SET: 'success', SUGGESTED: 'info', MISSING: 'warning' };
export const mappingStateOf = (row: Pick<SaftMappingRow, 'targetCode' | 'suggestion'>): SaftRowState =>
    row.targetCode !== null ? 'SET' : row.suggestion ? 'SUGGESTED' : 'MISSING';

/** What applying the suggestions of these rows sends: only rows nobody has set. */
export function suggestedChanges(rows: readonly SaftMappingRow[]): SaftMappingChange[] {
    return rows.flatMap((r) =>
        r.targetCode === null && r.suggestion
            ? [{ sourceKey: r.sourceKey, targetCode: r.suggestion.targetCode, detail: r.suggestion.detail, expectedRevision: r.revision }]
            : [],
    );
}

/** The ways to identify a counterparty that fit the country of its record. */
export function identifierKindsFor(country: string): SaftIdentifierKind[] {
    const own: SaftIdentifierKind = country === 'BG' ? 'COMPANY_BG' : SAFT_EU_COUNTRIES.has(country) ? 'VAT_EU' : 'NUMBER_ABROAD';
    return ['FROM_RECORD', own, 'PERSON_BG', 'NRA_NUMBER', 'OWN_CODE'];
}
export const identifierTakesValue = (kind: SaftIdentifierKind) => kind !== 'FROM_RECORD' && kind !== 'OWN_CODE';

/** On НАП's list as prefixes of a VAT number only: an address there is in Greece (GR) or the United Kingdom (GB). */
const VAT_PREFIX_ONLY: ReadonlySet<string> = new Set(['EL', 'XI']);

/** The countries of НАП's list by name in the reader's language, Bulgaria first. */
export function countryOptions(locale: string, except: ReadonlySet<string> = new Set()): Array<{ value: string; label: string }> {
    const named = [...SAFT_COUNTRIES].filter((c) => !except.has(c) && !VAT_PREFIX_ONLY.has(c)).map((value) => ({ value, label: countryLabel(value, locale) }));
    return named.sort((a, b) => Number(b.value === 'BG') - Number(a.value === 'BG') || a.label.localeCompare(b.label, locale));
}

export function countryLabel(code: string, locale: string): string {
    try {
        const name = new Intl.DisplayNames([locale], { type: 'region' }).of(code);
        return name && name !== code ? `${name} (${code})` : code;
    } catch {
        return code;
    }
}

// ─── Problems and refusals ─────────────────────────────────────────────

/** Every field a refusal can name, as the forms label it. */
export const SAFT_FIELDS = [
    'companyName', 'addressStreet', 'addressNumber', 'addressDetail', 'addressBuilding', 'addressCity', 'addressPostalCode', 'addressRegion', 'addressCountry',
    'contactFirstName', 'contactLastName', 'contactTelephone', 'contactEmail', 'ibans', 'groupPosition', 'parents', 'parentsName', 'parentsCompanyNumber',
    'parentsNameCyrillic', 'parentsNameLatin', 'parentsCountry', 'accountingBasis', 'identifierKind', 'identifierValue', 'other',
] as const;
export type SaftFieldKey = (typeof SAFT_FIELDS)[number];

/** `parents.0.companyNumber` is `parentsCompanyNumber`: a field's words do not depend on which of a list it is. */
export function saftFieldKey(field: unknown): SaftFieldKey {
    if (typeof field !== 'string') return 'other';
    const key = field.split('.').filter((p) => !/^\d+$/.test(p)).map((p, i) => (i === 0 ? p : p.charAt(0).toUpperCase() + p.slice(1))).join('');
    return SAFT_FIELDS.find((f) => f === key) ?? 'other';
}

export const SAFT_REFUSALS = [
    'ERP_STALE_VERSION', 'ERP_FIELD_INVALID', 'ERP_SAFT_CODE_UNKNOWN', 'ERP_SAFT_SOURCE_UNKNOWN', 'ERP_SAFT_CURRENCY', 'ERP_SAFT_PERIOD_NOT_LOCKED',
    'ERP_SAFT_STOCK_SOURCE_MISSING', 'ERP_SAFT_VALIDATOR_UNVERIFIED', 'ERP_SAFT_TOO_LARGE', 'ERP_PERSON_REQUIRED', 'FORBIDDEN', 'NO_ANSWER',
] as const;
export type SaftRefusal = (typeof SAFT_REFUSALS)[number] | 'generic';
export const saftRefusalKey = (reason: unknown): SaftRefusal => SAFT_REFUSALS.find((r) => r === reason) ?? 'generic';

// ─── The stored file's own figures ─────────────────────────────────────

/** Comparisons whose two sides count records; those of `QUANTITIES` count units in millionths; every other is money in minor units. */
const COUNTS: ReadonlySet<string> = new Set(['LEDGER_COUNT', 'SALES_COUNT', 'PURCHASES_COUNT', 'PAYMENT_LINES', 'STOCK_LINES']);
const QUANTITIES: ReadonlySet<string> = new Set(['STOCK_RECEIVED', 'STOCK_ISSUED']);
export const saftTieUnit = (code: string): 'COUNT' | 'QUANTITY' | 'MONEY' => (COUNTS.has(code) ? 'COUNT' : QUANTITIES.has(code) ? 'QUANTITY' : 'MONEY');

/** The comparisons by the part of the file they belong to, in the file's order. */
export const SAFT_TIE_SECTIONS = {
    ledger: ['OPENING_BALANCE', 'CLOSING_BALANCE', 'LEDGER_COUNT', 'LEDGER_DEBIT', 'LEDGER_CREDIT'],
    parties: ['RECEIVABLE_OPENING', 'RECEIVABLE_CLOSING', 'PAYABLE_OPENING', 'PAYABLE_CLOSING'],
    sales: ['SALES_COUNT', 'SALES_NET', 'SALES_VAT', 'SALES_LEDGER', 'VAT_RETURN_SALES'],
    purchases: ['PURCHASES_COUNT', 'PURCHASES_NET', 'PURCHASES_VAT', 'PURCHASES_LEDGER', 'VAT_RETURN_FULL_CREDIT', 'VAT_RETURN_PARTIAL_CREDIT'],
    payments: ['PAYMENT_LINES', 'PAYMENTS_IN', 'PAYMENTS_OUT'],
    assets: ['ASSET_BALANCE'],
    stock: ['STOCK_LINES', 'STOCK_RECEIVED', 'STOCK_ISSUED', 'STOCK_OPENING_VALUE', 'STOCK_CLOSING_VALUE'],
} as const;
export type SaftTieSection = keyof typeof SAFT_TIE_SECTIONS;
export const SAFT_SECTION_ORDER = Object.keys(SAFT_TIE_SECTIONS) as SaftTieSection[];
export const SAFT_TIES: readonly string[] = Object.values(SAFT_TIE_SECTIONS).flat();

export const SAFT_COUNTS = [
    'accounts', 'customers', 'suppliers', 'products', 'transactions', 'transactionLines', 'salesInvoices', 'purchaseInvoices', 'invoiceLines', 'payments', 'paymentLines',
    'assets', 'assetTransactions', 'stockEntries', 'stockMovements', 'stockMovementLines',
] as const;
