/**
 * Client-side helpers of the VAT and VIES screens (Inflect Business P17):
 * the API paths each view reads, the badge of each stored state, amounts as
 * the pages print them, and the refusal codes the pages have a sentence for.
 *
 * Client-safe: the only server names here are types. Never import
 * `vat/hash.ts`, `vat/package.ts` or a usecase value into this file.
 */
import type { StatusBadgeVariant } from '@/components/ui/status-badge';
import type { getErpTaxApproverSetting } from '@/app-layer/usecases/erp/tax-approver';
import type { listErpTaxEntries, getErpTaxEntry } from '@/app-layer/usecases/erp/tax-entries';
import type { getErpTaxBox, getErpTaxPackage, listErpTaxPackages } from '@/app-layer/usecases/erp/tax-packages';
import type { getErpTaxFiler, getErpTaxRules, listErpTaxCoefficients } from '@/app-layer/usecases/erp/tax-rules';
import type { listErpTaxSources } from '@/app-layer/usecases/erp/tax-sources';
import { apiErrorMessage } from '@/lib/api-error';
import { minorAsText } from './ledger';
import { ERP_LEDGER_PAGE_SIZE, type Wire } from './ledger-ui';
import { erpRefusalReasonOf, type ErpSendResult } from './send-ui';

// ─── What the API returns, as the browser holds it ────────────────────────

export type TaxSourcesWire = Wire<Awaited<ReturnType<typeof listErpTaxSources>>>;
export type TaxSourceRow = TaxSourcesWire['rows'][number];
export type TaxRulesWire = Wire<Awaited<ReturnType<typeof getErpTaxRules>>>;
export type TaxCodeRuleWire = TaxRulesWire['codes'][number];
export type TaxEntriesWire = Wire<Awaited<ReturnType<typeof listErpTaxEntries>>>;
export type TaxEntryRow = TaxEntriesWire['rows'][number];
export type TaxEntryDetailWire = Wire<Awaited<ReturnType<typeof getErpTaxEntry>>>;
export type TaxPackagesWire = Wire<Awaited<ReturnType<typeof listErpTaxPackages>>>;
export type TaxPackageRow = TaxPackagesWire['rows'][number];
export type TaxPackageDetailWire = Wire<Awaited<ReturnType<typeof getErpTaxPackage>>>;
export type TaxPackageWire = TaxPackageDetailWire['package'];
export type TaxBoxWire = Wire<Awaited<ReturnType<typeof getErpTaxBox>>>;
export type TaxCoefficientsWire = Wire<Awaited<ReturnType<typeof listErpTaxCoefficients>>>;
export type TaxApproverSettingWire = Wire<Awaited<ReturnType<typeof getErpTaxApproverSetting>>>;
export type TaxFilerWire = Wire<Awaited<ReturnType<typeof getErpTaxFiler>>>;

// ─── The page's views ─────────────────────────────────────────────────────

export const ERP_TAX_VIEWS = ['documents', 'decisions', 'returns', 'setup'] as const;
export type ErpTaxView = (typeof ERP_TAX_VIEWS)[number];

export function taxViewOf(value: string | null | undefined): ErpTaxView {
    return (ERP_TAX_VIEWS as readonly string[]).includes(value ?? '') ? (value as ErpTaxView) : 'documents';
}

/** The period the page opens on: the last one that has ended, else the first. */
export function defaultTaxPeriod(periods: readonly string[], today: string): string | null {
    const sorted = [...periods].sort();
    return sorted.filter((p) => p < today.slice(0, 7)).pop() ?? sorted[0] ?? null;
}

// ─── Paths, spelled once for the page and the browser ─────────────────────

function query(params: Record<string, string | undefined>): string {
    const q = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) if (value) q.set(key, value);
    return q.toString();
}

export const taxSourcesPath = (bookId: string, periodCode: string) => `/erp/tax/sources?${query({ bookId, periodCode })}`;
export const taxRulesPath = (bookId: string, periodCode: string) => `/erp/tax/rules?${query({ bookId, periodCode })}`;
export const taxEntriesPath = (bookId: string, periodCode: string, status?: string) =>
    `/erp/tax/entries?${query({ bookId, periodCode, status, limit: String(ERP_LEDGER_PAGE_SIZE) })}`;
export const taxPackagesPath = (bookId: string, periodCode: string) =>
    `/erp/tax/packages?${query({ bookId, periodCode, limit: String(ERP_LEDGER_PAGE_SIZE) })}`;

// ─── States and their badges ──────────────────────────────────────────────

/** Where a document of the period stands, in the order the page asks. */
export const TAX_DOCUMENT_STATES = ['UNDECIDED', 'CHANGED', 'WAITING', 'INCLUDED', 'BLOCKED', 'EXCLUDED'] as const;
export type TaxDocumentState = (typeof TAX_DOCUMENT_STATES)[number];

export function taxDocumentStateOf(row: Pick<TaxSourceRow, 'heldEntryId' | 'unresolved' | 'entry'>): TaxDocumentState {
    if (row.heldEntryId) return 'WAITING';
    if (row.unresolved === 'SOURCE_CHANGED') return 'CHANGED';
    if (row.entry?.entryStatus === 'BLOCKED') return 'BLOCKED';
    if (row.entry?.entryStatus === 'EXCLUDED') return 'EXCLUDED';
    if (row.unresolved === null && row.entry) return 'INCLUDED';
    return 'UNDECIDED';
}

export const TAX_DOCUMENT_STATE_VARIANT: Readonly<Record<TaxDocumentState, StatusBadgeVariant>> = {
    UNDECIDED: 'warning',
    CHANGED: 'warning',
    WAITING: 'info',
    INCLUDED: 'success',
    BLOCKED: 'error',
    EXCLUDED: 'neutral',
};

export const TAX_ENTRY_STATUSES = ['INCLUDED', 'HELD', 'BLOCKED', 'EXCLUDED', 'SUPERSEDED'] as const;
export type TaxEntryStatusValue = (typeof TAX_ENTRY_STATUSES)[number];
export const TAX_ENTRY_STATUS_VARIANT: Readonly<Record<TaxEntryStatusValue, StatusBadgeVariant>> = {
    INCLUDED: 'success',
    HELD: 'info',
    BLOCKED: 'error',
    EXCLUDED: 'neutral',
    SUPERSEDED: 'neutral',
};

export const TAX_SERVICES = ['VAT_RETURN', 'VIES_RETURN'] as const;
export type TaxServiceValue = (typeof TAX_SERVICES)[number];

export type TaxPackageStatusValue = 'DRAFT' | 'PENDING_APPROVAL' | 'APPROVED' | 'RECEIVED' | 'ACCEPTED' | 'REJECTED' | 'WITHDRAWN' | 'INVALIDATED';
export const TAX_PACKAGE_STATUS_VARIANT: Readonly<Record<TaxPackageStatusValue, StatusBadgeVariant>> = {
    DRAFT: 'neutral',
    PENDING_APPROVAL: 'info',
    APPROVED: 'info',
    // Received is not closed: НАП has not decided yet.
    RECEIVED: 'warning',
    ACCEPTED: 'success',
    REJECTED: 'error',
    WITHDRAWN: 'neutral',
    INVALIDATED: 'warning',
};

export function taxPackageVariant(status: string): StatusBadgeVariant {
    return TAX_PACKAGE_STATUS_VARIANT[status as TaxPackageStatusValue] ?? 'neutral';
}
export function taxEntryVariant(status: string): StatusBadgeVariant {
    return TAX_ENTRY_STATUS_VARIANT[status as TaxEntryStatusValue] ?? 'neutral';
}

// ─── Closed lists the forms offer ─────────────────────────────────────────

export const TAX_UNSUPPORTED_REASONS = [
    'TRIANGULATION', 'CALL_OFF_STOCK', 'CASH_ACCOUNTING', 'MARGIN_SCHEME', 'ONE_STOP_SHOP',
    'DOMESTIC_REVERSE_CHARGE', 'PRIVATE_USE', 'BAD_DEBT', 'SPECIAL_SCHEME', 'OTHER',
] as const;
export const TAX_EXCLUSION_REASONS = ['NOT_A_SUPPLY', 'OUTSIDE_SCOPE', 'DUPLICATE', 'REPORTED_ELSEWHERE', 'BOOKKEEPING_ONLY'] as const;
export const TAX_CORRECTION_BASES = ['DISCOVERY_PERIOD', 'REPLACE_BEFORE_DEADLINE', 'WRITTEN_NOTICE'] as const;
export const TAX_WITHDRAW_REASONS = ['SOURCE_CORRECTION', 'WRONG_PERIOD', 'NOT_SUBMITTED', 'OTHER'] as const;
export const TAX_ACQUISITIONS = ['PORTAL', 'EMAIL_NOTICE', 'PAPER'] as const;
export const TAX_REFUND_ROUTES = ['80', '81', '82'] as const;
/** The records no ERP document stands for, each with what the server asks of it. */
export const TAX_MANUAL_KINDS = {
    CUSTOMS: { taxCode: 'IN_IMPORT_20', documentCode: '07', evidence: 'CUSTOMS_DECLARATION' },
    ADJUSTMENT: { taxCode: 'ADJ_ANNUAL_CREDIT', documentCode: '09', evidence: 'ANNUAL_CALCULATION' },
} as const;
export type TaxManualKind = keyof typeof TAX_MANUAL_KINDS;

/** The return's boxes in the order the form prints them. */
export const TAX_BOX_SECTIONS = [
    { section: 'charged', boxes: ['01', '20', '11', '21', '12', '22', '23', '13', '24', '14', '15', '16', '17', '18', '19'] },
    { section: 'credit', boxes: ['30', '31', '41', '32', '42', '43', '33', '40'] },
    { section: 'result', boxes: ['50', '60', '70', '71', '80', '81', '82'] },
] as const;
/** The boxes a document stands behind; the others are worked out from them. */
export const TAX_SUMMED_BOXES: ReadonlySet<string> = new Set([
    '01', '20', '11', '21', '12', '22', '23', '13', '24', '14', '15', '16', '17', '18', '19', '30', '31', '41', '32', '42', '43',
]);

/** The return's boxes a VIES statement agrees with: goods and services sold into the EU. */
export const TAX_VIES_BOXES = ['15', '17'] as const;

/** A box as printed: a percentage for the coefficient, money for the rest. */
export function taxBoxText(made: Pick<TaxPackageWire, 'boxes' | 'currency'>, box: string, locale: string): string {
    if (box === '33') return new Intl.NumberFormat(locale, { style: 'percent' }).format(made.boxes.coefficientBp / 10000);
    return taxMoney((made.boxes as unknown as Record<string, number>)[box] ?? 0, made.currency, locale);
}

// ─── What still stands between a package and its next step ────────────────

export type TaxAdvanceBlock = 'UNSIGNED' | 'PERIOD' | 'DEADLINE' | 'RULES';

/**
 * Why the server would refuse to submit or approve a package with nothing
 * else wrong with it, asked in the server's own order.
 */
export function taxAdvanceBlock(facts: {
    unsigned: number;
    periodCode: string;
    /** Today in Bulgaria. */
    today: string;
    dueDay: string;
    amendmentBasis: string | null;
    rulesApproved: boolean;
}): TaxAdvanceBlock | null {
    if (facts.unsigned > 0) return 'UNSIGNED';
    if (facts.today.slice(0, 7) <= facts.periodCode) return 'PERIOD';
    if (facts.amendmentBasis === 'REPLACE_BEFORE_DEADLINE' && facts.today > facts.dueDay) return 'DEADLINE';
    return facts.rulesApproved ? null : 'RULES';
}

/** The package states that keep a month and service taken: no second return is made beside one. */
export const TAX_PACKAGE_UNDER_WAY: ReadonlySet<string> = new Set(['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'RECEIVED']);

// ─── Choosing a code for a line ───────────────────────────────────────────

/** The codes that hold only while the customer is a business with that VAT number, as the server asks it. */
export const TAX_CODES_ON_NUMBER: readonly string[] = ['OUT_EU_SERVICE'];

/** A document nobody decided yet, whose suggested treatment rests on a number VIES has not confirmed. */
export function numberStandsOpen(row: Pick<TaxSourceRow, 'unresolved' | 'suggestions' | 'numberStanding'>): boolean {
    return row.unresolved !== null && row.numberStanding !== 'VALID' && row.suggestions.some((c) => c !== null && TAX_CODES_ON_NUMBER.includes(c));
}

/** Whether the server would take this code for a line of the document. */
function codeFitsLine(rule: TaxCodeRuleWire, doc: Pick<TaxSourceRow, 'register' | 'documentCode' | 'taxPointDay'>, vatRateBp: number): boolean {
    if (rule.register !== doc.register || rule.family === 'ADJUSTMENT') return false;
    if (rule.validFrom > doc.taxPointDay || (rule.validTo !== null && doc.taxPointDay > rule.validTo)) return false;
    // A self-charged tax is on a protocol, so the supplier's own document charges none.
    if (rule.family === 'REVERSE_CHARGE') return vatRateBp === 0;
    return rule.documentCodes.includes(doc.documentCode) && (rule.rateBp ?? 0) === vatRateBp;
}

/** The codes a line of the document may take, for its picker. */
export function taxCodesForLine(
    codes: readonly TaxCodeRuleWire[], doc: Pick<TaxSourceRow, 'register' | 'documentCode' | 'taxPointDay'>, vatRateBp: number,
): TaxCodeRuleWire[] {
    return codes.filter((rule) => codeFitsLine(rule, doc, vatRateBp));
}

/** The evidence the chosen codes ask a person to name; the protocol is added by the server. */
export function taxEvidenceWanted(rules: readonly TaxCodeRuleWire[]): string[] {
    return [...new Set(rules.flatMap((r) => r.evidence))].filter((e) => e !== 'NONE' && e !== 'PROTOCOL');
}

// ─── Amounts and forms ────────────────────────────────────────────────────

/** Minor units in their currency. A return prints its zeros, so a zero is 0.00 here. */
export function taxMoney(minor: number, currency: string, locale: string): string {
    const text = minorAsText(minor);
    try {
        return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(Number(text));
    } catch {
        return `${text} ${currency}`;
    }
}

/** An amount as typed, with a decimal comma read as a point; the server checks it. */
export function taxAmountInput(text: string): string {
    return text.trim().replace(/\s+/g, '').replace(',', '.');
}
export const isTaxAmount = (text: string) => /^-?\d{1,9}(\.\d{1,2})?$/.test(taxAmountInput(text));
export const isTaxRef = (text: string) => /^[\p{L}\p{N}][\p{L}\p{N} ._:/#№-]{0,119}$/u.test(text.trim());

/** A day and a time on the reader's own clock, as an instant. */
export function taxInstant(day: string, time: string): string | null {
    const at = new Date(`${day}T${time}`);
    return day && time && !Number.isNaN(at.getTime()) ? at.toISOString() : null;
}

// ─── Refusals ─────────────────────────────────────────────────────────────

/** Every refusal the pages have a sentence for (`erp.tax.refusal.<code>`). */
export const TAX_REFUSALS = [
    'ERP_STALE_VERSION', 'ERP_COMMAND_REUSED', 'ERP_FIELD_INVALID', 'ERP_SECRET_REFUSED', 'ERP_FILING_REQUIRED',
    'ERP_FILING_NOT_OPEN', 'ERP_NAP_AUTHORITY_EXPIRED', 'ERP_NAP_AUTHORITY_REVOKED',
    'ERP_FILING_NEEDS_APPROVED_PACKAGE', 'ERP_EFFECT_LOST_IN_RESTORE', 'ERP_HAND_OFF_SETTLED_OUTSIDE', 'ERP_VIES_NOT_REQUIRED', 'ERP_TAX_ALREADY_REPORTED', 'ERP_TAX_APPROVER_OWNER_ONLY', 'ERP_TAX_BOOK_VAT_NUMBER',
    'ERP_TAX_CLASSIFICATION', 'ERP_TAX_CORRECTION_CURRENCY', 'ERP_TAX_DEADLINE_PASSED', 'ERP_TAX_DIFFERENCE_CHANGED',
    'ERP_TAX_DIFFERENCE_SIGNED', 'ERP_TAX_DIFFERENCE_UNSIGNED', 'ERP_TAX_DISCOVERY_PERIOD', 'ERP_TAX_ENTRY_BLOCKED',
    'ERP_TAX_ENTRY_DECIDED', 'ERP_TAX_ENTRY_HELD', 'ERP_TAX_EU_NUMBER_NOT_CONFIRMED', 'ERP_TAX_EVENT_TIME', 'ERP_TAX_FILER_MISSING', 'ERP_TAX_FILER_OUTDATED',
    'ERP_TAX_FILES_RESTRICTED', 'ERP_TAX_FILE_ALTERED', 'ERP_TAX_FILING_NOT_HANDED_OFF', 'ERP_TAX_INCOMING_NUMBER_USED',
    'ERP_TAX_MAYBE_SUBMITTED', 'ERP_TAX_NOT_REGISTERED', 'ERP_TAX_NO_RULES', 'ERP_TAX_PACKAGES_PAUSED', 'ERP_TAX_PACKAGE_BLOCKED',
    'ERP_TAX_PACKAGE_OPEN', 'ERP_TAX_PACKAGE_SOURCE_CHANGED', 'ERP_TAX_PACKAGE_STATE', 'ERP_TAX_PACKAGE_UNDECIDED',
    'ERP_TAX_PACKAGE_WITHDRAW_FIRST', 'ERP_TAX_PACKET_ALTERED', 'ERP_TAX_PARTIAL_REGISTRATION', 'ERP_TAX_PERIOD_FILED',
    'ERP_TAX_PERIOD_MISSING', 'ERP_TAX_PERIOD_NOT_ALLOWED', 'ERP_TAX_PERIOD_NOT_ENDED', 'ERP_TAX_PROTOCOL_DIFFERS', 'ERP_TAX_RULESET_NOT_APPROVED',
    'ERP_TAX_RULES_CHANGED', 'ERP_TAX_SELF_APPROVAL', 'ERP_TAX_SELF_DECISION', 'ERP_TAX_SOURCE_CHANGED', 'ERP_TAX_TEXT_NOT_ENCODABLE',
    'ERP_TAX_TOO_MANY_POSTINGS', 'ERP_TAX_TOO_MANY_SOURCES', 'ERP_TAX_VOIDED_IS_LISTED',
    // The page's own: the request got no answer, so it may be sent again.
    'NO_ANSWER',
] as const;
export type TaxRefusal = (typeof TAX_REFUSALS)[number];

export function taxRefusalKey(reason: string | null | undefined): TaxRefusal | 'generic' {
    return (TAX_REFUSALS as readonly string[]).includes(reason ?? '') ? (reason as TaxRefusal) : 'generic';
}

/** The lines a classification refusal names, `lineNo` 0 for the whole document. */
export function taxLineProblemsOf(details: Readonly<Record<string, unknown>> | null): Array<{ lineNo: number; problem: string }> {
    const list = details?.problems;
    if (!Array.isArray(list)) return [];
    return list.filter(
        (p): p is { lineNo: number; problem: string } =>
            !!p && typeof p === 'object' && typeof (p as { lineNo?: unknown }).lineNo === 'number' && typeof (p as { problem?: unknown }).problem === 'string',
    );
}

/** Every problem a finding or a refused line can name (`erp.tax.problem.<code>`). */
export const TAX_LINE_PROBLEMS = [
    'CODE_NOT_IN_FORCE', 'DOCUMENT_CODE_NOT_ALLOWED', 'TAX_DOES_NOT_FOLLOW_RATE', 'TAX_NOT_EXPECTED', 'DEDUCTION_MISSING',
    'DEDUCTION_NOT_EXPECTED', 'EU_VAT_NUMBER_MISSING', 'WRONG_REGISTER', 'BASE_NOT_EXPECTED', 'LINE_NOT_CLASSIFIED', 'LINE_UNKNOWN',
    'MIXED_PROTOCOL',
] as const;

/** Every other finding of a package (`erp.taxPackage.finding.<code>`). */
export const TAX_PACKAGE_FINDINGS = [
    'UNRESOLVED_SOURCE', 'SOURCE_CHANGED', 'ENTRY_HELD', 'ENTRY_BLOCKED', 'DUPLICATE_DOCUMENT', 'TEXT_NOT_ENCODABLE', 'MIXED_SIGNS',
    'COEFFICIENT_MISSING', 'ANNUAL_ADJUSTMENT_MISSING', 'OFFSET_TOO_LARGE', 'VIES_NUMBER_MISSING', 'VIES_NUMBER_GB', 'VIES_NUMBER_XI',
    'VIES_XI_SERVICES', 'NIL_PERIOD', 'SALE_HELD', 'SALE_ISSUED_ELSEWHERE', 'BILL_NOT_APPROVED', 'VIES_CORRECTS_EARLIER_PERIOD', 'FIELD_TOO_LONG', 'FILE_MISSING', 'FILE_ENCODING', 'FILE_LINE_ENDING',
    'RECORD_LENGTH', 'RECORD_COUNT', 'RECORD_ORDER', 'FIELD_EMPTY', 'FIELD_FORMAT', 'FILER_NUMBER', 'PERIOD_MISMATCH', 'ROW_NUMBERING',
    'DOCUMENT_CODE', 'IDENTIFIER_WITHOUT_NAME', 'ROW_TOTAL', 'BOX_MISMATCH', 'BOX_FORMULA', 'VIES_TOTAL', 'VIES_NUMBER_SHAPE',
] as const;

export function taxFindingKey(code: string): (typeof TAX_PACKAGE_FINDINGS)[number] | 'generic' {
    return TAX_PACKAGE_FINDINGS.find((known) => known === code) ?? 'generic';
}

/** The filer's details are replaced as a whole, so they are PUT. */
export async function erpTaxPut<T = unknown>(url: string, body: unknown, fallback: string): Promise<ErpSendResult<T>> {
    try {
        const res = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        const parsed = await res.json().catch(() => null);
        if (!res.ok) return { ok: false, message: apiErrorMessage(parsed, fallback), status: res.status, reason: erpRefusalReasonOf(parsed), details: null };
        return { ok: true, body: parsed as T };
    } catch {
        return { ok: false, message: fallback, status: 0, reason: null, details: null };
    }
}

// ─── Months ───────────────────────────────────────────────────────────────

function monthNumber(periodCode: string): number {
    return Number(periodCode.slice(0, 4)) * 12 + Number(periodCode.slice(5));
}

/** The months an input may be claimed in: its own and the next twelve. A sale and a credit note have one. */
export function taxClaimPeriods(periods: readonly string[], source: Pick<TaxSourceRow, 'register' | 'documentCode' | 'naturalPeriodCode'>): string[] {
    if (source.register !== 'PURCHASES' || source.documentCode === '03') return [];
    const own = monthNumber(source.naturalPeriodCode);
    return periods.filter((p) => monthNumber(p) >= own && monthNumber(p) - own <= 12);
}

/** The months a document missed from a filed return may be reported in. */
export function taxDiscoveryPeriods(
    periods: readonly string[], entry: Pick<TaxEntryRow, 'register' | 'periodCode' | 'originPeriodCode'>, today: string,
): string[] {
    const origin = monthNumber(entry.originPeriodCode);
    return periods.filter((p) => p > entry.periodCode && p <= today.slice(0, 7) && (entry.register !== 'PURCHASES' || monthNumber(p) - origin <= 12));
}
