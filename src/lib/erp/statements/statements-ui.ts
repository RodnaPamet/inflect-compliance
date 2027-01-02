/**
 * Client-side helpers of the financial-statement screens (Inflect Business
 * P18.3): the API paths each view reads, the badge of each stored state,
 * figures as the pages print them, the running totals of the prior-year form
 * and the refusal codes the pages have a sentence for.
 *
 * Client-safe: every server name here is a type. Never import `content.ts`,
 * `comparatives.ts`, `../books` or a usecase value into this file: they load
 * a hash from Node.
 */
import type { StatusBadgeVariant } from '@/components/ui/status-badge';
import type { listErpStatementComparatives } from '@/app-layer/usecases/erp/statements/comparatives';
import type { readErpStatementCatalogue, listErpStatementMappings } from '@/app-layer/usecases/erp/statements/mappings';
import type { listErpReportingProfiles } from '@/app-layer/usecases/erp/statements/profiles';
import type { listErpPublicationPackages } from '@/app-layer/usecases/erp/statements/publication';
import type { getErpStatements, listErpStatements } from '@/app-layer/usecases/erp/statements/sets';
import type { getErpStatementSigners } from '@/app-layer/usecases/erp/statements/signatures';
import type { getErpStatementLine, getErpStatementLineEntries } from '@/app-layer/usecases/erp/statements/drilldown';
import { minorAsText } from '../ledger';
import { ERP_LEDGER_PAGE_SIZE, type Wire } from '../ledger-ui';

// ─── What the API returns, as the browser holds it ────────────────────────

type Read<F extends (...args: never[]) => unknown> = Wire<Awaited<ReturnType<F>>>;
export type StatementSetsWire = Read<typeof listErpStatements>;
export type StatementSetRow = StatementSetsWire['items'][number];
export type StatementSetWire = Read<typeof getErpStatements>;
export type StatementLineRow = StatementSetWire['statements']['balanceSheet'][number];
export type StatementCheckRow = StatementSetWire['checks'][number];
export type ProfilesWire = Read<typeof listErpReportingProfiles>;
export type ProfileRow = ProfilesWire['items'][number];
export type ComparativesWire = Read<typeof listErpStatementComparatives>;
export type ComparativeRow = ComparativesWire['items'][number];
export type MappingsWire = Read<typeof listErpStatementMappings>;
export type MappingRow = MappingsWire['items'][number];
export type CatalogueWire = Read<typeof readErpStatementCatalogue>;
export type CatalogueLineWire = CatalogueWire['lines'][number];
export type SignersWire = Read<typeof getErpStatementSigners>;
export type SignerRow = SignersWire['signers'][number];
export type PublicationsWire = Read<typeof listErpPublicationPackages>;
export type PublicationRow = PublicationsWire['items'][number];
export type StatementLineWire = Read<typeof getErpStatementLine>;
export type StatementEntriesWire = Read<typeof getErpStatementLineEntries>;

// ─── The page's views ─────────────────────────────────────────────────────

export const ERP_STATEMENT_VIEWS = ['statements', 'profile', 'prior', 'mappings'] as const;
export type ErpStatementView = (typeof ERP_STATEMENT_VIEWS)[number];

export function statementViewOf(value: string | null | undefined): ErpStatementView {
    return ERP_STATEMENT_VIEWS.find((v) => v === value) ?? 'statements';
}

export const STATEMENT_BASES_UI = ['PROVISIONAL', 'FINAL'] as const;
export type StatementBasisValue = (typeof STATEMENT_BASES_UI)[number];

/** The years a book has months in, newest first. */
export function statementYears(periodCodes: readonly string[]): string[] {
    return [...new Set(periodCodes.map((p) => p.slice(0, 4)).filter((y) => /^\d{4}$/.test(y)))].sort().reverse();
}

/** The year a form opens on: the last one that has ended, else the newest. */
export function defaultStatementYear(years: readonly string[], today: string): string | null {
    return years.find((y) => y < today.slice(0, 4)) ?? years[0] ?? null;
}

// ─── Paths, spelled once for the page and the browser ─────────────────────

function query(params: Record<string, string | undefined | null>): string {
    const q = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) if (value) q.set(key, value);
    const text = q.toString();
    return text ? `?${text}` : '';
}

export const statementsRoot = (bookId: string) => `/erp/books/${bookId}/financial-statements`;
export const statementSetsPath = (bookId: string, fiscalYear: string) =>
    `${statementsRoot(bookId)}/sets${query({ fiscalYear, limit: String(ERP_LEDGER_PAGE_SIZE) })}`;
export const statementSetPath = (bookId: string, setId: string) => `${statementsRoot(bookId)}/sets/${setId}`;
export const statementProfilesPath = (bookId: string, fiscalYear: string) => `${statementsRoot(bookId)}/profiles${query({ fiscalYear })}`;
export const statementComparativesPath = (bookId: string, fiscalYear: string) => `${statementsRoot(bookId)}/comparatives${query({ fiscalYear })}`;
export const statementMappingsPath = (bookId: string) => `${statementsRoot(bookId)}/mappings`;
export const statementCataloguePath = (bookId: string) => `${statementsRoot(bookId)}/catalogue`;
export const statementPublicationsPath = (bookId: string, fiscalYear: number) =>
    `${statementsRoot(bookId)}/publications${query({ fiscalYear: String(fiscalYear) })}`;
export const statementEntriesPath = (bookId: string, setId: string, line: string, accountId: string, cursor?: string | null) =>
    `${statementSetPath(bookId, setId)}/lines/${encodeURIComponent(line)}/accounts/${accountId}${query({ limit: String(ERP_LEDGER_PAGE_SIZE), cursor })}`;
/** A set's page. The book travels with it, so the page reads one book. */
export const statementSetHref = (tenantSlug: string, bookId: string, setId: string) =>
    `/t/${tenantSlug}/erp/financial-statements/${setId}?book=${encodeURIComponent(bookId)}`;

// ─── States and their badges ──────────────────────────────────────────────

export type StatementSetStatusValue = 'DRAFT' | 'PENDING_APPROVAL' | 'APPROVED' | 'SUPERSEDED' | 'RETURNED' | 'WITHDRAWN' | 'INVALIDATED';
export const STATEMENT_SET_VARIANT: Readonly<Record<StatementSetStatusValue, StatusBadgeVariant>> = {
    DRAFT: 'neutral',
    PENDING_APPROVAL: 'info',
    APPROVED: 'success',
    SUPERSEDED: 'neutral',
    RETURNED: 'warning',
    WITHDRAWN: 'neutral',
    INVALIDATED: 'warning',
};
/** The one state list of a profile and of prior-year figures. */
export type StatementProposalStatusValue = 'PROPOSED' | 'APPROVED' | 'REJECTED' | 'SUPERSEDED';
export const STATEMENT_PROPOSAL_VARIANT: Readonly<Record<StatementProposalStatusValue, StatusBadgeVariant>> = {
    PROPOSED: 'info',
    APPROVED: 'success',
    REJECTED: 'warning',
    SUPERSEDED: 'neutral',
};
export type PublicationStatusValue = 'PREPARED' | 'FILED' | 'WITHDRAWN';
export const PUBLICATION_VARIANT: Readonly<Record<PublicationStatusValue, StatusBadgeVariant>> = {
    PREPARED: 'info',
    FILED: 'success',
    WITHDRAWN: 'neutral',
};
/** A state is stored as text, so one this page does not know is said as such, never shown as a code. */
export const statementStatusKey = <T extends string>(states: Readonly<Record<T, StatusBadgeVariant>>, status: string): T | 'generic' =>
    Object.hasOwn(states, status) ? (status as T) : 'generic';
export const statementStatusVariant = <T extends string>(states: Readonly<Record<T, StatusBadgeVariant>>, status: string): StatusBadgeVariant =>
    Object.hasOwn(states, status) ? states[status as T] : 'neutral';
export type MappingPlacementValue = 'LINE' | 'OFF_BALANCE' | 'UNMAPPED';
export const MAPPING_VARIANT: Readonly<Record<MappingPlacementValue, StatusBadgeVariant>> = {
    LINE: 'success',
    OFF_BALANCE: 'neutral',
    UNMAPPED: 'warning',
};

// ─── Closed lists the pages have words for ────────────────────────────────

export const STATEMENT_RETURN_CODES_UI = ['FIGURES_WRONG', 'MAPPING_WRONG', 'COMPARATIVES_WRONG', 'PROFILE_WRONG', 'OTHER'] as const;
export const STATEMENT_REJECT_CODES = ['FACTS_WRONG', 'EVIDENCE_MISSING', 'OTHER'] as const;
export const PUBLICATION_WITHDRAW_CODES_UI = ['ATTACHMENT_WRONG', 'STATEMENTS_CORRECTED', 'REFUSED_BY_REGISTRY', 'OTHER'] as const;
/** Why a set, a proposal or a package is closed (`closed.<code>`). */
export const STATEMENT_CLOSED_CODES = [
    'REPLACED', 'SOURCE_CHANGED', 'PERIOD_REOPENED', 'CORRECTED', 'WITHDRAWN', ...STATEMENT_RETURN_CODES_UI.filter((c) => c !== 'OTHER'),
    'FACTS_WRONG', 'EVIDENCE_MISSING', 'ATTACHMENT_WRONG', 'STATEMENTS_CORRECTED', 'REFUSED_BY_REGISTRY', 'OTHER',
] as const;
export const STATEMENT_CHECKS = [
    'TRIAL_BALANCE', 'BALANCE_SHEET', 'CASH', 'RESULT', 'EQUITY', 'UNMAPPED', 'OFF_BALANCE', 'OPENING_RESULT', 'OPENING_CURRENCY',
    'OPENING_TRACE', 'PRIOR_YEAR', 'MONTHS',
] as const;
export type StatementCheckCode = (typeof STATEMENT_CHECKS)[number];
export const UNMAPPED_REASONS = ['NO_LINE', 'UNKNOWN_LINE', 'LINE_IS_A_TOTAL'] as const;
export const PROFILE_PROBLEMS = ['COMPONENTS_INCOMPLETE', 'OMISSION_UNEXPLAINED', 'OMISSION_NOT_ALLOWED', 'AUDIT_REPORT_NEEDED'] as const;
export const COMPARATIVE_PROBLEMS = [
    'LINE_UNKNOWN', 'LINE_REPEATED', 'AMOUNT_INVALID', 'NOT_WHOLE_THOUSANDS', 'NOT_BALANCED', 'RESULT_DIFFERS', 'CASH_DIFFERS',
] as const;

/** Every refusal the pages have a sentence for (`refusal.<code>`). */
export const STATEMENT_REFUSALS = [
    'ERP_STALE_VERSION', 'ERP_COMMAND_REUSED', 'ERP_FIELD_INVALID', 'ERP_SECRET_REFUSED', 'ERP_REPORTING_PROFILE_MISSING',
    'ERP_REPORTING_PROFILE_INVALID', 'ERP_REPORTING_PROFILE_DECIDED', 'ERP_REPORTING_PROFILE_SELF_APPROVAL',
    'ERP_STATEMENT_FRAMEWORK_UNSUPPORTED', 'ERP_STATEMENTS_IN_REVIEW', 'ERP_STATEMENTS_UNCHANGED', 'ERP_STATEMENTS_STATE',
    'ERP_STATEMENTS_SOURCE_CHANGED', 'ERP_STATEMENTS_ALTERED', 'ERP_STATEMENTS_BLOCKED', 'ERP_STATEMENTS_SELF_APPROVAL',
    'ERP_STATEMENTS_TOO_LARGE', 'ERP_STATEMENTS_NOT_FINAL', 'ERP_STATEMENTS_TO_CORRECT', 'ERP_STATEMENT_COMPARATIVE_INVALID',
    'ERP_STATEMENT_COMPARATIVE_DECIDED', 'ERP_STATEMENT_COMPARATIVE_SELF_APPROVAL', 'ERP_STATEMENT_MAPPING_INVALID',
    'ERP_STATEMENT_MAPPING_UNCHANGED', 'ERP_STATEMENT_ALREADY_SIGNED', 'ERP_STATEMENT_SIGNER_NOT_REQUIRED', 'ERP_PUBLICATION_PAUSED',
    'ERP_PUBLICATION_UNSIGNED', 'ERP_PUBLICATION_ATTACHMENTS', 'ERP_PUBLICATION_EXISTS', 'ERP_PUBLICATION_STATE',
    'ERP_PUBLICATION_LIMIT', 'ERP_PUBLICATION_REPORT_MISSING', 'ERP_PUBLICATION_REPORT_TO_CORRECT',
    // The page's own: the request got no answer, so it may be sent again.
    'NO_ANSWER',
] as const;

/** The known code of a closed list, or `generic` for one this build does not know. */
export function statementCodeKey<T extends string>(known: readonly T[], code: unknown): T | 'generic' {
    return known.find((k) => k === code) ?? 'generic';
}

/** The refusals after which the set on screen is an old one, so the page is read again. */
export const STATEMENT_REREAD_REFUSALS: ReadonlySet<string> = new Set([
    'ERP_STATEMENTS_SOURCE_CHANGED', 'ERP_STATEMENTS_STATE', 'ERP_STATEMENTS_ALTERED', 'ERP_PUBLICATION_STATE',
]);

// ─── Figures ──────────────────────────────────────────────────────────────

/** Minor units with two decimals and no currency: a table names it once. */
export function statementExact(minor: string | number, locale: string): string {
    return new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(minorAsText(Number(minor))));
}

/** A figure already rounded to thousands, as the statement prints it. */
export function statementThousands(value: string | number, locale: string): string {
    return new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(Number(value));
}

export function statementLabel(label: { bg: string; en: string }, locale: string): string {
    return locale.startsWith('bg') ? label.bg : label.en;
}

/** How deep a line sits under the statement's top line. */
export function lineDepth(lines: ReadonlyArray<{ line: string; parent: string | null }>, line: string): number {
    const parentOf = new Map(lines.map((l) => [l.line, l.parent]));
    let depth = 0;
    for (let at = parentOf.get(line); at && parentOf.has(at) && depth < 6; at = parentOf.get(at)) depth += 1;
    return depth;
}

/** The prior-year figure of a line; null when no prior-year figures stand behind it. */
export function priorOf(comparatives: StatementSetWire['comparatives'], line: string): { minor: string; thousands: string } | null {
    if (comparatives.source === 'NONE') return null;
    if (line.startsWith('CF.') && !comparatives.cashFlowGiven) return null;
    const found = comparatives.lines.find((l) => l.line === line);
    return { minor: String(found?.minor ?? '0'), thousands: String(found?.thousands ?? '0') };
}

// ─── The prior-year form ──────────────────────────────────────────────────

/** An amount as typed: a decimal comma is read as a point, spaces are dropped. */
export function statementAmountInput(text: string): string {
    return text.trim().replace(/\s+/g, '').replace(',', '.');
}
export const isStatementAmount = (text: string) => /^-?\d{1,13}(\.\d{1,2})?$/.test(statementAmountInput(text));

function typedMinor(text: string): number {
    const clean = statementAmountInput(text);
    const [whole, cents = ''] = clean.replace('-', '').split('.');
    const minor = Number(whole) * 100 + Number(cents.padEnd(2, '0'));
    return clean.startsWith('-') ? -minor : minor;
}

export interface FiledTotals {
    assets: number;
    funding: number;
    result: number;
    resultInEquity: number;
    cash: number;
    cashInBalance: number;
    /** Whether any cash-flow line is filled in. */
    cashFlowGiven: boolean;
}

/**
 * The totals of what is typed so far, added up as the catalogue says (a line
 * with weight -1 is taken from its total). A line nobody filled in counts as
 * zero; one that is not an amount is left out until it is.
 */
export function filedTotals(
    catalogue: ReadonlyArray<Pick<CatalogueLineWire, 'code' | 'parent' | 'kind' | 'weight'>>, amounts: Readonly<Record<string, string>>,
): FiledTotals {
    const byCode = new Map(catalogue.map((l) => [l.code, l]));
    const sum = new Map<string, number>();
    for (const leaf of catalogue) {
        const text = amounts[leaf.code];
        if (leaf.kind !== 'LEAF' || !text || !isStatementAmount(text)) continue;
        let value = typedMinor(text);
        for (let at: typeof leaf | undefined = leaf; at; at = at.parent ? byCode.get(at.parent) : undefined) {
            sum.set(at.code, (sum.get(at.code) ?? 0) + value);
            value *= at.weight;
        }
    }
    const of = (code: string) => sum.get(code) ?? 0;
    return {
        assets: of('BS.ASSETS'), funding: of('BS.FUNDING'), result: of('PL.RESULT'), resultInEquity: of('BS.C.VI'),
        cash: of('CF.CLOSING'), cashInBalance: of('BS.B.IV'),
        cashFlowGiven: Object.entries(amounts).some(([line, text]) => line.startsWith('CF.') && text.trim() !== ''),
    };
}

/** What the filled lines are sent as; an empty line is not sent. */
export function filedLines(amounts: Readonly<Record<string, string>>): Array<{ line: string; amount: string }> {
    return Object.entries(amounts)
        .filter(([, text]) => text.trim() !== '')
        .map(([line, text]) => ({ line, amount: statementAmountInput(text) }));
}

// ─── Evidence ─────────────────────────────────────────────────────────────

/** A reference to where a paper is kept, in the shape the server accepts. */
export const isStatementRef = (text: string) => /^[\p{L}\p{N}][\p{L}\p{N} ._:/#№-]{0,119}$/u.test(text.trim());
/** A file's SHA-256 checksum as pasted, in lower case. */
export const statementSha = (text: string) => text.trim().toLowerCase();
export const isStatementSha = (text: string) => /^[0-9a-f]{64}$/.test(statementSha(text));
