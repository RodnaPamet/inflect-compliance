/**
 * What the filing screens share (Inflect Business P19): the shapes the API
 * answers with, the paths they read, where each next step is done, and which
 * word stands for each code. A step is offered only as the server's `can`
 * says; nothing here decides one.
 *
 * Client-safe: every usecase is imported as a type.
 */
import type { StatusBadgeVariant } from '@/components/ui/status-badge';
import type { getErpFilingApproverSetting } from '@/app-layer/usecases/erp/filing/approver';
import type { getErpFilingAttempt, listErpFilingAttempts, listUnresolvedErpFilingAttempts } from '@/app-layer/usecases/erp/filing/attempt-reads';
import type { getErpFilingPacket, getErpFilingRules, listErpFilingPackets } from '@/app-layer/usecases/erp/filing/packets';
import type { getErpFilingCalendar } from '@/app-layer/usecases/erp/filing/register';
import type { listErpFilingScopes } from '@/app-layer/usecases/erp/filing/scope';
import type { listNapAuthorities } from '@/app-layer/usecases/erp/filings';
import type { Wire } from '../ledger-ui';
import { filingYearKnown, warningCodesOf, type ErpAttemptStatus, type ErpPacketService, type ErpPacketStatus, type FilingFinding } from './contract';
import type { FilingNextStep } from './attempt-rules';

// ─── What the API returns ─────────────────────────────────────────────────

type Read<F extends (...args: never[]) => unknown> = Wire<Awaited<ReturnType<F>>>;
export type FilingCalendarWire = Read<typeof getErpFilingCalendar>;
export type CalendarRowWire = FilingCalendarWire['rows'][number];
export type FilingScopesWire = Read<typeof listErpFilingScopes>;
export type FilingScopeRowWire = FilingScopesWire['rows'][number];
export type FilingRulesWire = Read<typeof getErpFilingRules>;
export type FilingApproverWire = Read<typeof getErpFilingApproverSetting>;
export type FilingPacketsWire = Read<typeof listErpFilingPackets>;
export type FilingPacketRow = FilingPacketsWire['rows'][number];
export type FilingPacketDetailWire = Read<typeof getErpFilingPacket>;
export type FilingPacketWire = FilingPacketDetailWire['packet'];
export type FilingAttemptsWire = Read<typeof listErpFilingAttempts>;
export type FilingAttemptWire = FilingAttemptsWire['rows'][number];
export type UnresolvedAttemptsWire = Read<typeof listUnresolvedErpFilingAttempts>;
export type UnresolvedAttemptWire = UnresolvedAttemptsWire['rows'][number];
export type FilingAttemptDetailWire = Read<typeof getErpFilingAttempt>;
export type FilingAttemptEventWire = FilingAttemptDetailWire['events'][number];
export type NapAuthorityWire = Read<typeof listNapAuthorities>[number];

// ─── The register page ────────────────────────────────────────────────────

export const FILING_VIEWS = ['calendar', 'decisions', 'submissions', 'setup'] as const;
export type FilingView = (typeof FILING_VIEWS)[number];
export const filingViewOf = (value: string | null | undefined): FilingView => FILING_VIEWS.find((v) => v === value) ?? 'calendar';

/** The years offered: SAF-T begins in 2026, and a corrected return may reach back five years. */
export function filingYears(today: string): string[] {
    const now = Number(today.slice(0, 4));
    return Array.from({ length: 8 }, (_, i) => String(now + 1 - i));
}
export const filingYearOf = (value: string | null | undefined, today: string): string =>
    (value && /^20\d{2}$/.test(value) && filingYearKnown(value) ? value : today.slice(0, 4));

export const CALENDAR_SERVICES = ['VAT_RETURN', 'VIES_RETURN', 'CIT_ANNUAL_RETURN', 'SAF_T'] as const satisfies ReadonlyArray<CalendarRowWire['service']>;

/** How a filing of the year stands, in the order a person looks for it. */
export const CALENDAR_STANDINGS = ['OVERDUE', 'CHANGED', 'TO_DECIDE', 'OPEN', 'DONE', 'NOT_OWED'] as const;
export type CalendarStanding = (typeof CALENDAR_STANDINGS)[number];
export function calendarStanding(row: Pick<CalendarRowWire, 'overdue' | 'position' | 'settled' | 'changedSinceFiled' | 'filing'>): CalendarStanding {
    // Marked not required, but decided since that it is owed: the register is what is out of date.
    if (row.position === 'OUT_OF_SCOPE' || (row.filing?.status === 'NOT_REQUIRED' && row.settled)) return 'NOT_OWED';
    if (row.settled) return row.changedSinceFiled ? 'CHANGED' : 'DONE';
    if (row.overdue) return 'OVERDUE';
    return row.position === 'UNDECIDED' ? 'TO_DECIDE' : 'OPEN';
}
export const CALENDAR_STANDING_VARIANT: Readonly<Record<CalendarStanding, StatusBadgeVariant>> = {
    OVERDUE: 'error', CHANGED: 'warning', TO_DECIDE: 'warning', OPEN: 'info', DONE: 'success', NOT_OWED: 'neutral',
};

// ─── Paths of the API ─────────────────────────────────────────────────────

const ROOT = '/erp/filings';
export const FILING_PAGE = 50;
function query(params: Record<string, string | undefined>): string {
    const q = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) if (value) q.set(key, value);
    return q.toString();
}
const page = String(FILING_PAGE);
export const filingCalendarPath = (bookId: string, year: string) => `${ROOT}/calendar?${query({ bookId, year })}`;
export const filingScopesPath = (bookId: string, service?: string) => `${ROOT}/scope?${query({ bookId, service, limit: page })}`;
export const filingUnresolvedPath = (bookId: string) => `${ROOT}/attempts/unresolved?${query({ bookId })}`;
export const filingAttemptsPath = (bookId: string, filter: { service?: string; status?: string; packetId?: string }) =>
    `${ROOT}/attempts?${query({ bookId, ...filter, limit: page })}`;
export const filingAttemptPath = (attemptId: string) => `${ROOT}/attempts/${encodeURIComponent(attemptId)}`;
export const filingRulesPath = (bookId: string, service: ErpPacketService, periodLabel: string) => `${ROOT}/rules?${query({ bookId, service, periodLabel })}`;
export const filingApproverPath = (bookId: string) => `${ROOT}/approver-setting?${query({ bookId })}`;
export const filingPacketsPath = (bookId: string, service: ErpPacketService, periodLabel: string) =>
    `${ROOT}/packets?${query({ bookId, service, periodLabel, limit: page })}`;
export const filingPacketPath = (packetId: string) => `${ROOT}/packets/${encodeURIComponent(packetId)}`;
export const filingFilePath = (packetId: string, partKind: string) => `${filingPacketPath(packetId)}/files/${partKind}`;

// ─── Where a step is done ─────────────────────────────────────────────────

export const packetHref = (tenantSlug: string, packetId: string) => `/t/${tenantSlug}/erp/filings/packets/${packetId}`;

/** The page where a filing of a period is worked out before it has a packet. */
export function servicePageHref(tenantSlug: string, service: CalendarRowWire['service'], bookId: string, periodLabel: string): string {
    if (service === 'CIT_ANNUAL_RETURN') return `/t/${tenantSlug}/erp/filings/corporate-tax?${query({ book: bookId, year: periodLabel })}`;
    if (service === 'SAF_T') return `/t/${tenantSlug}/erp/filings/saft?${query({ book: bookId, period: periodLabel })}`;
    return `/t/${tenantSlug}/erp/tax?${query({ book: bookId, period: periodLabel, view: 'returns' })}`;
}

/** Where the one next step of a filing is done, or null when there is nothing to do now. */
export function nextStepHref(tenantSlug: string, bookId: string, row: Pick<CalendarRowWire, 'service' | 'periodLabel' | 'nextStep' | 'packet'>): string | null {
    const step: FilingNextStep = row.nextStep;
    // Opening a filing again is done in the calendar itself.
    if (step === 'NONE' || step === 'WAIT_FOR_PERIOD_END' || step === 'REOPEN_FILING') return null;
    if (step === 'DECIDE_SCOPE') return `/t/${tenantSlug}/erp/filings?${query({ book: bookId, view: 'decisions', service: row.service })}`;
    if (step === 'PREPARE_PACKET' || step === 'USE_TAX_PACKAGES' || !row.packet) return servicePageHref(tenantSlug, row.service, bookId, row.periodLabel);
    return packetHref(tenantSlug, row.packet.id);
}

/** What opening a filing shows: its newest packet, else the page it is worked out on. */
export const calendarRowHref = (tenantSlug: string, bookId: string, row: Pick<CalendarRowWire, 'service' | 'periodLabel' | 'packet' | 'taxPackage'>): string =>
    row.packet ? packetHref(tenantSlug, row.packet.id)
        : row.taxPackage ? `/t/${tenantSlug}/erp/tax/packages/${row.taxPackage.id}`
            : servicePageHref(tenantSlug, row.service, bookId, row.periodLabel);

/** A month by its name, a year as it is, and a requested span by its first and last day. */
export function filingPeriodText(periodLabel: string, locale: string, day: (day: string) => string): string {
    const [from, to] = periodLabel.split('..');
    if (to) return `${day(from)} – ${day(to)}`;
    if (!/^\d{4}-\d{2}$/.test(periodLabel)) return periodLabel;
    const text = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${periodLabel}-01T00:00:00Z`));
    return text.charAt(0).toLocaleUpperCase(locale) + text.slice(1);
}

// ─── Badges ───────────────────────────────────────────────────────────────

/** A settled packet reads by what НАП decided, any other by its own status. */
export type PacketStateValue = ErpPacketStatus | 'ACCEPTED' | 'REJECTED';
export const PACKET_STATE_VARIANT: Readonly<Record<PacketStateValue, StatusBadgeVariant>> = {
    BUILDING: 'info', DRAFT: 'neutral', PENDING_APPROVAL: 'warning', APPROVED: 'info', WITHDRAWN: 'neutral', INVALIDATED: 'error', ACCEPTED: 'success', REJECTED: 'error',
};
export const packetState = (p: { readonly packetStatus: string; readonly settledOutcome: string | null }): PacketStateValue =>
    (p.settledOutcome ?? p.packetStatus) as PacketStateValue;

/** Received is not accepted, so it is never shown in the colour of done. */
export const ATTEMPT_STATUS_VARIANT: Readonly<Record<ErpAttemptStatus, StatusBadgeVariant>> = {
    READY: 'neutral', DISPATCHING: 'info', UNKNOWN: 'warning', RECEIVED: 'info', ACCEPTED: 'success', REJECTED: 'error', NOT_SENT: 'neutral',
};
export const attemptVariant = (status: string): StatusBadgeVariant => ATTEMPT_STATUS_VARIANT[status as ErpAttemptStatus] ?? 'neutral';

export type FilingScopeStatusValue = 'PROPOSED' | 'APPROVED' | 'DECLINED';
export const SCOPE_STATUS_VARIANT: Readonly<Record<FilingScopeStatusValue, StatusBadgeVariant>> = { PROPOSED: 'warning', APPROVED: 'success', DECLINED: 'neutral' };
export const scopeVariant = (status: string): StatusBadgeVariant => SCOPE_STATUS_VARIANT[status as FilingScopeStatusValue] ?? 'neutral';

// ─── Forms ────────────────────────────────────────────────────────────────

export const isSha256 = (text: string) => /^[0-9a-f]{64}$/i.test(text.trim());
export const sha256Of = (text: string) => text.trim().toLowerCase();

/** The codes НАП gave, one per line. A code may hold spaces, so only a line or a semicolon parts two. */
export const rejectionCodesOf = (text: string): string[] => [...new Set(text.split(/[\n;]+/).map((c) => c.trim()).filter(Boolean))];

/** The НАП powers of attorney that may file this service for this company today. */
export function authoritiesFor(all: readonly NapAuthorityWire[], taxpayerId: string | null, service: string): NapAuthorityWire[] {
    return all.filter((a) => a.state === 'ACTIVE' && a.taxpayerId === taxpayerId && a.services.some((s: string) => s === service));
}

/** The warnings an approval names, in the order the server compares them. */
export const packetWarnings = (packet: { readonly findings: ReadonlyArray<Wire<FilingFinding>> }): string[] => warningCodesOf(packet.findings as FilingFinding[]);

// ─── Refusals ─────────────────────────────────────────────────────────────

/** Every refusal the filing pages have a sentence for (`erp.filings.refusal.<code>`). */
export const FILING_REFUSALS = [
    'ERP_ASSET_REGISTER_TOO_LARGE', 'ERP_CIT_FORM_NOT_PUBLISHED', 'ERP_CIT_MONTHS_NOT_CLOSED', 'ERP_CIT_TOO_MANY_ENTRIES', 'ERP_CIT_TOO_OLD', 'ERP_CIT_YEAR_LOCKED', 'ERP_CIT_YEAR_NOT_LOCKED',
    'ERP_COMMAND_REUSED', 'ERP_FIELD_INVALID', 'ERP_FILING_ADAPTER_MISMATCH', 'ERP_FILING_ALREADY_ACCEPTED', 'ERP_FILING_APPROVER_OWNER_ONLY', 'ERP_FILING_ATTEMPT_IN_FLIGHT',
    'ERP_FILING_ATTEMPT_OPEN', 'ERP_FILING_ATTEMPT_STATE', 'ERP_FILING_ATTEMPT_UNCERTAIN', 'ERP_FILING_CHANNEL_NOT_VERIFIED', 'ERP_FILING_CONTENT_CHANGED',
    'ERP_FILING_CORRECTION_BASIS_CHANGED', 'ERP_FILING_DEADLINE_NEEDED', 'ERP_FILING_DISPATCH_PAUSED', 'ERP_FILING_EVENT_TIME', 'ERP_FILING_EVIDENCE_REQUIRED', 'ERP_FILING_FILES_RESTRICTED',
    'ERP_FILING_FILE_ALTERED', 'ERP_FILING_NEEDS_ATTEMPT', 'ERP_FILING_NEEDS_PROCESSING_DECISION', 'ERP_FILING_NOTHING_TO_CORRECT', 'ERP_FILING_NOT_OPEN', 'ERP_FILING_NOT_REQUIRED',
    'ERP_FILING_NOT_SENT_CODE', 'ERP_FILING_NO_RULES', 'ERP_FILING_OUT_OF_SCOPE', 'ERP_FILING_OWNER_NOT_ELIGIBLE', 'ERP_FILING_PACKET_ALTERED', 'ERP_FILING_PACKET_BLOCKED',
    'ERP_FILING_PACKET_OPEN', 'ERP_FILING_PACKET_STATE', 'ERP_FILING_PERIOD_NOT_ENDED', 'ERP_FILING_SCOPE_DECIDED', 'ERP_FILING_SCOPE_NOT_APPROVED', 'ERP_FILING_SCOPE_NOT_DECIDED',
    'ERP_FILING_SCOPE_NOT_PROPOSED', 'ERP_FILING_SCOPE_PROPOSED', 'ERP_FILING_SCOPE_RULES_CHANGED', 'ERP_FILING_SELF_APPROVAL', 'ERP_FILING_SIGNED_FILE_RECORDED', 'ERP_FILING_SOURCE_CHANGED',
    'ERP_FILING_STATE', 'ERP_EFFECT_LOST_IN_RESTORE', 'ERP_HAND_OFF_SETTLED_OUTSIDE', 'ERP_FILING_WARNINGS_NOT_ACCEPTED', 'ERP_FILING_WRITTEN_NOTICE_NEEDED', 'ERP_NAP_AUTHORITY_EXPIRED', 'ERP_NAP_AUTHORITY_NOT_REQUESTED', 'ERP_NAP_AUTHORITY_REVOKED', 'ERP_NAP_AUTHORITY_SERVICE',
    'ERP_NAP_AUTHORITY_TAXPAYER', 'ERP_NAP_AUTHORITY_UNKNOWN', 'ERP_PERSON_REQUIRED', 'ERP_PERSON_WITHOUT_SEAT', 'ERP_SAFT_CODE_UNKNOWN', 'ERP_SAFT_CURRENCY', 'ERP_SAFT_PERIOD_NOT_LOCKED',
    'ERP_SAFT_SOURCE_UNKNOWN', 'ERP_SAFT_STOCK_SOURCE_MISSING', 'ERP_SAFT_TOO_LARGE', 'ERP_SAFT_VALIDATOR_UNVERIFIED', 'ERP_SECRET_REFUSED', 'ERP_STALE_VERSION',
    'ERP_TAX_INCOMING_NUMBER_USED', 'ERP_TAX_NO_RULES', 'ERP_TAX_PAUSED', 'ERP_TAX_RULESET_NOT_APPROVED', 'ERP_TAX_RULES_CHANGED',
    // The page's own: the request got no answer, so it may be sent again.
    'NO_ANSWER',
] as const;
export type FilingRefusal = (typeof FILING_REFUSALS)[number];
export function filingRefusalKey(reason: string | null | undefined): FilingRefusal | 'generic' {
    return FILING_REFUSALS.find((r) => r === reason) ?? 'generic';
}
