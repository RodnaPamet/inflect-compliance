/**
 * Client-side helpers of the year-end page (Inflect Business P35): the paths
 * it reads and sends to, where each of the year's five steps stands, and the
 * words each code stands for.
 *
 * Client-safe: every server name here is a type.
 */
import type { StatusBadgeVariant } from '@/components/ui/status-badge';
import type { getErpYearEnd } from '@/app-layer/usecases/erp/year-end/overview';
import type { getErpActivityReport } from '@/app-layer/usecases/erp/year-end/activity-reports';
import type { Wire } from '../ledger-ui';
import { factMinor } from '../cit/contract';
import { ACTIVITY_FINDING_CODES } from '../activity-report/worksheet';
import { packetState } from '../filing/filing-ui';

type Read<F extends (...args: never[]) => unknown> = Wire<Awaited<ReturnType<F>>>;
export type YearEndWire = Read<typeof getErpYearEnd>;
export type ActivityReportWire = Read<typeof getErpActivityReport>;
export type ActivityHeadWire = YearEndWire['activityReport']['items'][number];
export type InventoryWire = YearEndWire['inventory']['items'][number];
export type OwnerDecisionWire = YearEndWire['ownerDecision']['items'][number];

// ─── Paths ────────────────────────────────────────────────────────────────

export const yearEndRoot = (bookId: string) => `/erp/books/${encodeURIComponent(bookId)}/year-end`;
export const yearEndPath = (bookId: string, year: string) => `${yearEndRoot(bookId)}?${new URLSearchParams({ fiscalYear: year }).toString()}`;
export const activityReportPath = (bookId: string, reportId: string) => `${yearEndRoot(bookId)}/activity-reports/${encodeURIComponent(reportId)}`;

// ─── The five steps ───────────────────────────────────────────────────────

/** In the order the law asks for them. The owner adopts the statements before they are published. */
export const YEAR_END_STEPS = ['INVENTORY', 'ACTIVITY', 'TAX_RETURN', 'OWNER_DECISION', 'STATEMENTS'] as const;
export type YearEndStep = (typeof YEAR_END_STEPS)[number];
export const YEAR_END_STANDINGS = ['DONE', 'WAITING', 'ATTENTION', 'TODO', 'NOT_NEEDED'] as const;
export type YearEndStanding = (typeof YEAR_END_STANDINGS)[number];
export const YEAR_END_STANDING_VARIANT: Readonly<Record<YearEndStanding, StatusBadgeVariant>> = {
    DONE: 'success', WAITING: 'info', ATTENTION: 'warning', TODO: 'neutral', NOT_NEEDED: 'neutral',
};

function inventoryStanding(y: YearEndWire): YearEndStanding {
    if (y.inventory.items.some((i) => i.inventoryStatus === 'PROPOSED')) return 'WAITING';
    return y.inventory.items.some((i) => i.inventoryStatus === 'APPROVED') ? 'DONE' : 'TODO';
}
function activityStanding(y: YearEndWire): YearEndStanding {
    const has = (...statuses: string[]) => y.activityReport.items.some((i) => statuses.includes(i.reportStatus));
    if (y.activityReport.items.some((i) => i.toCorrect)) return 'ATTENTION';
    if (has('DRAFT', 'PENDING_APPROVAL', 'APPROVED')) return 'WAITING';
    if (has('FILED')) return 'DONE';
    return y.noActivity ? 'NOT_NEEDED' : 'TODO';
}
function returnStanding(y: YearEndWire): YearEndStanding {
    const state = y.taxReturn && packetState(y.taxReturn);
    if (state === 'ACCEPTED') return 'DONE';
    if (state === 'REJECTED' || state === 'INVALIDATED') return 'ATTENTION';
    return state && state !== 'WITHDRAWN' ? 'WAITING' : 'TODO';
}
function decisionStanding(y: YearEndWire): YearEndStanding {
    const active = y.ownerDecision.items.find((i) => i.decisionStatus === 'ACTIVE');
    if (!active) return 'TODO';
    return active.outdated ? 'ATTENTION' : 'DONE';
}
function statementsStanding(y: YearEndWire): YearEndStanding {
    const { set, published } = y.statements;
    if (set?.toCorrect) return 'ATTENTION';
    if (published?.packageStatus === 'FILED') return 'DONE';
    if (published || set) return 'WAITING';
    return y.noActivity ? 'NOT_NEEDED' : 'TODO';
}

export function yearEndStandings(y: YearEndWire): Readonly<Record<YearEndStep, YearEndStanding>> {
    return { INVENTORY: inventoryStanding(y), ACTIVITY: activityStanding(y), TAX_RETURN: returnStanding(y), OWNER_DECISION: decisionStanding(y), STATEMENTS: statementsStanding(y) };
}

/** The first step that still asks something of somebody, or null once the year is done. */
export function yearEndNextStep(standings: Readonly<Record<YearEndStep, YearEndStanding>>): YearEndStep | null {
    return YEAR_END_STEPS.find((s) => standings[s] === 'ATTENTION') ?? YEAR_END_STEPS.find((s) => standings[s] !== 'DONE' && standings[s] !== 'NOT_NEEDED') ?? null;
}

// ─── States ───────────────────────────────────────────────────────────────

export const ACTIVITY_STATUS_VARIANT = {
    DRAFT: 'neutral', PENDING_APPROVAL: 'info', APPROVED: 'info', FILED: 'success', SUPERSEDED: 'neutral', RETURNED: 'warning', WITHDRAWN: 'neutral', INVALIDATED: 'warning',
} as const satisfies Readonly<Record<string, StatusBadgeVariant>>;
export const INVENTORY_STATUS_VARIANT = { PROPOSED: 'info', APPROVED: 'success', DECLINED: 'warning', REPLACED: 'neutral' } as const satisfies Readonly<Record<string, StatusBadgeVariant>>;
export const OWNER_DECISION_STATUS_VARIANT = { ACTIVE: 'success', REMOVED: 'neutral' } as const satisfies Readonly<Record<string, StatusBadgeVariant>>;

// ─── Closed lists the page has words for ──────────────────────────────────

export const ACTIVITY_RETURN_REASONS = ['FIGURES_WRONG', 'DETAIL_WRONG', 'OTHER'] as const;
export const ACTIVITY_KEEP_REASONS = ['NO_FIGURE_CHANGED', 'CORRECTION_WINDOW_CLOSED'] as const;
export const ACTIVITY_CLOSED_REASONS = [
    ...ACTIVITY_RETURN_REASONS, 'PREPARED_IN_ERROR', 'RECORDED_IN_ERROR', 'REPLACED', 'CORRECTED', 'STATEMENTS_TAKEN_BACK', 'STATEMENTS_CORRECTED',
] as const;
export const ACTIVITY_FINDINGS = ACTIVITY_FINDING_CODES;

export const YEAR_END_REFUSALS = [
    'ERP_STALE_VERSION', 'ERP_COMMAND_REUSED', 'ERP_FIELD_INVALID', 'ERP_SECRET_REFUSED', 'ERP_PERSON_REQUIRED', 'ERP_BOOK_ARCHIVED',
    'ERP_ACTIVITY_IN_REVIEW', 'ERP_ACTIVITY_NOTHING_TO_CORRECT', 'ERP_ACTIVITY_ALREADY_FILED', 'ERP_ACTIVITY_CORRECTION_TAKEN', 'ERP_ACTIVITY_FORM_UNKNOWN', 'ERP_ACTIVITY_NOT_OWED',
    'ERP_ACTIVITY_STATEMENTS_MISSING', 'ERP_ACTIVITY_STATEMENTS_CHANGED', 'ERP_ACTIVITY_STATE', 'ERP_ACTIVITY_SELF_APPROVAL', 'ERP_ACTIVITY_ALTERED', 'ERP_ACTIVITY_BLOCKED',
    'ERP_ACTIVITY_CORRECTION_CLOSED', 'ERP_ACTIVITY_FIGURES_DIFFER', 'ERP_ACTIVITY_STILL_CORRECTABLE', 'ERP_STATEMENTS_ALTERED', 'ERP_INVENTORY_IN_REVIEW', 'ERP_INVENTORY_SALES_UNKNOWN',
    'ERP_INVENTORY_NOT_EXEMPT', 'ERP_INVENTORY_STATE', 'ERP_INVENTORY_SELF_APPROVAL', 'ERP_OWNER_DECISION_EXISTS', 'ERP_OWNER_DECISION_STATEMENTS_MISSING', 'ERP_OWNER_DECISION_PARTS',
    'ERP_OWNER_DECISION_STATE', 'NO_ANSWER',
] as const;
/** After these the page shows an old state, so it is read again behind the sentence. */
export const YEAR_END_REREAD: ReadonlySet<string> = new Set([
    'ERP_ACTIVITY_IN_REVIEW', 'ERP_ACTIVITY_ALREADY_FILED', 'ERP_ACTIVITY_STATEMENTS_CHANGED', 'ERP_ACTIVITY_STATE', 'ERP_INVENTORY_IN_REVIEW', 'ERP_INVENTORY_STATE', 'ERP_OWNER_DECISION_EXISTS',
    'ERP_OWNER_DECISION_STATE',
]);

// ─── What a person types ──────────────────────────────────────────────────

const spelled = (text: string) => text.trim().replace(/\s+/g, '').replace(',', '.');
/** An amount as typed, in cents, or null. */
export const typedMinor = (text: string, signed = false): string | null => factMinor(spelled(text), signed);

/** Whole thousands as typed, or null when it is not a whole number. */
export function typedThousands(text: string): string | null {
    const clean = spelled(text);
    return /^-?\d{1,12}$/.test(clean) && !/^-?0\d/.test(clean) && clean !== '-0' ? clean : null;
}

/** An incoming number as the server takes it: one line of letters, digits and the marks a number carries. */
export const isIncomingNumber = (text: string) => /^[\p{L}\p{N}][\p{L}\p{N} ._:/#№-]{0,59}$/u.test(text.trim());
