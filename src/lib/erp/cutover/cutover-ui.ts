/**
 * Client-side helpers of the move to ERP (Inflect Business P27): the API
 * paths, what the reads return as the browser holds it, the badge of each
 * state, and the refusals the pages have a sentence for.
 *
 * Client-safe. `plan.ts` reaches Node through the books, so only its types are
 * used here; the lists it owns are written out again and a unit test holds
 * them equal.
 */
import type { StatusBadgeVariant } from '@/components/ui/status-badge';
import type { getErpAuthorityCheck } from '@/app-layer/usecases/erp/cutover/authority-check';
import type { listErpLostEffects } from '@/app-layer/usecases/erp/cutover/lost-effects';
import type { ErpLostDocumentView } from '@/app-layer/usecases/erp/cutover/lost-document';
import type { ErpSettleChoices } from '@/app-layer/usecases/erp/cutover/settle-choices';
import type { listUnsettledErpEffects } from '@/app-layer/usecases/erp/cutover/unsettled-effects';
import type { ErpCutoverView, listErpCutovers } from '@/app-layer/usecases/erp/cutover/views';
import type { readErpReleaseGate } from '@/app-layer/usecases/erp/release-gate';
import type { ErpRestoreHoldView } from '@/app-layer/usecases/erp/restore-hold';
import { parseSignedMinor } from '../ledger';
import { ERP_LEDGER_PAGE_SIZE, type Wire } from '../ledger-ui';
import { ERP_RELEASE_GATE_CODES, type ErpReleaseGateCode, type ErpReleaseOpenItem } from '../release-gate';
import type { ErpLostEffectKind, ErpLostEffectSettlement } from '../restore-hold';
import type { ErpArea, ErpAreaState } from './areas';
import type {
    ErpAreaReturnCode, ErpCutoverAbandonCode, ErpCutoverCapacity, ErpCutoverItemCode, ErpCutoverService, ErpFigureSection,
} from './plan';
import type { UnsettledEffect } from './unsettled';

// ─── What the API returns, as the browser holds it ────────────────────────

export type CutoverListWire = Wire<Awaited<ReturnType<typeof listErpCutovers>>>;
export type CutoverRow = CutoverListWire['cutovers'][number];
export type CutoverAreaStanding = CutoverListWire['areas'][number];
export type CutoverWire = Wire<ErpCutoverView>;
export type CutoverItem = CutoverWire['items'][number];
export type CutoverArea = CutoverWire['areas'][number];
export type UnsettledWire = Wire<Awaited<ReturnType<typeof listUnsettledErpEffects>>>;
export type UnsettledRow = UnsettledWire['effects'][number];
export type AuthorityWire = Wire<Awaited<ReturnType<typeof getErpAuthorityCheck>>>;
export type ReleaseGateWire = Wire<Awaited<ReturnType<typeof readErpReleaseGate>>>;
export type RestoreWire = Wire<ErpRestoreHoldView>;
export type LostEffectsWire = Wire<Awaited<ReturnType<typeof listErpLostEffects>>>;
export type LostEffectRow = LostEffectsWire['items'][number];
export type LostDocumentWire = Wire<ErpLostDocumentView>;
export type SettleChoicesWire = Wire<ErpSettleChoices>;

export type CutoverStatus = 'PLANNED' | 'FROZEN' | 'ACTIVE' | 'CLOSED' | 'RETURNED' | 'ABANDONED';

// ─── plan.ts's lists, written out for the browser ─────────────────────────

/** Every value of a union, in the order written; a missing or extra one does not compile. */
const listOf = <T extends string>(all: Record<T, true>): readonly T[] => Object.keys(all) as T[];

export const CUTOVER_STATUSES = listOf<CutoverStatus>({ PLANNED: true, FROZEN: true, ACTIVE: true, CLOSED: true, RETURNED: true, ABANDONED: true });
export const CUTOVER_ITEM_CODES = listOf<ErpCutoverItemCode>({
    MIGRATION_ACCEPTED: true, PARALLEL_CERTIFIED: true, DRILL: true, SERVICE_SIGN_OFF: true, DEADLINE_OWNER: true, RECEIPTS_RESOLVED: true, EFFECTS_SETTLED: true,
    NUMBERS_CONTINUE: true, QUEUES_DRAINED: true, CAPACITY_BUDGETED: true, BACKUP_RUNNING: true, RETENTION_DOCUMENTED: true, CRM_HANDOFF: true, CRM_DISCONNECT: true,
});
export const CUTOVER_SERVICES = listOf<ErpCutoverService>({
    VAT_RETURN: true, VIES_RETURN: true, CIT_ANNUAL_RETURN: true, SAF_T: true, SOCIAL_INSURANCE_DECLARATION: true, EMPLOYMENT_REGISTER: true,
});
export const CUTOVER_DRILL_CODES = [
    'RESTORE', 'SECOND_WRITER', 'ROLLBACK', 'CORRECTION', 'CAPACITY',
    'NAP_OUTAGE', 'REJECTED_FILE', 'AUTHORIZED_FALLBACK', 'DEADLINE_TIMEOUT', 'SIGNER_LOST',
] as const;
export const CUTOVER_CAPACITIES = listOf<ErpCutoverCapacity>({
    OWNER: true, CONTROLLER: true, ACCOUNTANT: true, PAYROLL_REVIEWER: true, TREASURY_APPROVER: true, OPERATIONS_LEAD: true, SECURITY_LEAD: true,
});
export const CUTOVER_ABANDON_CODES = listOf<ErpCutoverAbandonCode>({ PLANNED_IN_ERROR: true, POSTPONED: true, STAYS_WITH_FORMER_SYSTEM: true, RECORDS_NOT_READY: true });
export const AREA_RETURN_CODES = listOf<ErpAreaReturnCode>({ FIGURES_WRONG: true, SERVICE_NOT_WORKING: true, PEOPLE_NOT_READY: true, STARTED_IN_ERROR: true });
export const CUTOVER_ENDED_CODES = [...CUTOVER_ABANDON_CODES, 'FIRST_MONTH_CLOSED', 'ALL_AREAS_RETURNED'] as const;
export const FIGURE_SECTIONS = listOf<ErpFigureSection>({
    numbering: true, payments: true, filings: true, payroll: true, dispatches: true, sources: true, openItems: true, stock: true, tax: true, ledger: true,
});
/** Areas that move only from the first day of a month. */
export const MONTH_START_AREAS: readonly ErpArea[] = ['SALES', 'PAYROLL'];
export const needsMonthStart = (day: string, areas: readonly ErpArea[]): boolean => day.length === 10 && !day.endsWith('-01') && areas.some((a) => MONTH_START_AREAS.includes(a));

/** What may already have left ERP for good, so an area no longer goes back. */
export const LIVE_EFFECTS = [
    'SALES_DOCUMENT', 'PAYMENT_BATCH', 'CASH_VOUCHER', 'FILING', 'FILING_ATTEMPT', 'PUBLICATION', 'PAY_RUN', 'DECLARATION', 'REGISTER_RECORD', 'STOCK_DISPATCH',
    'TAX_PACKAGE', 'FILING_PACKET', 'LOST_IN_RESTORE',
] as const;

/** What an unconfirmed effect is waiting on. */
export const UNSETTLED_STATES = ['UNKNOWN', 'DISPATCHED', 'DISPATCHING', 'HANDED_OFF', 'READY', 'OPEN'] as const;

// ─── Badges ───────────────────────────────────────────────────────────────

export const CUTOVER_VARIANT: Readonly<Record<CutoverStatus, StatusBadgeVariant>> = {
    PLANNED: 'info', FROZEN: 'warning', ACTIVE: 'success', CLOSED: 'neutral', RETURNED: 'neutral', ABANDONED: 'neutral',
};
export const AREA_VARIANT: Readonly<Record<ErpAreaState, StatusBadgeVariant>> = {
    PLANNED: 'info', FROZEN: 'warning', NATIVE: 'success', RETURNED: 'neutral', ABANDONED: 'neutral',
};
export const ITEM_VARIANT: Readonly<Record<'OPEN' | 'DONE' | 'NOT_NEEDED', StatusBadgeVariant>> = { OPEN: 'warning', DONE: 'success', NOT_NEEDED: 'neutral' };
export const variantIn = (map: Readonly<Record<string, StatusBadgeVariant>>, value: string): StatusBadgeVariant => map[value] ?? 'neutral';

/** A code the page has words for, or `generic`: a code itself is never shown. */
export const knownOr = <T extends string>(known: readonly T[], code: string | null | undefined): T | 'generic' => known.find((k) => k === code) ?? 'generic';

// ─── Views and paths ──────────────────────────────────────────────────────

export const CUTOVER_VIEWS = ['restore', 'move', 'unconfirmed', 'readiness'] as const;
export type CutoverViewKey = (typeof CUTOVER_VIEWS)[number];
/** The restore view exists only while ERP is on hold, and is then the first thing to see. */
export const cutoverViewsFor = (held: boolean): readonly CutoverViewKey[] => (held ? CUTOVER_VIEWS : CUTOVER_VIEWS.filter((v) => v !== 'restore'));
export function cutoverViewOf(raw: string | null | undefined, held: boolean): CutoverViewKey {
    const views = cutoverViewsFor(held);
    return views.find((v) => v === raw) ?? views[0];
}

export const CUTOVER_TABS = ['checklist', 'figures', 'signatures', 'areas'] as const;
export type CutoverTabKey = (typeof CUTOVER_TABS)[number];

const seg = encodeURIComponent;
export const cutoversPath = (bookId: string): string => `/erp/books/${seg(bookId)}/cutovers`;
export const unsettledPath = (bookId: string): string => `/erp/books/${seg(bookId)}/unsettled-effects`;
export const authorityPath = (bookId: string): string => `/erp/books/${seg(bookId)}/authority-check`;
export const releaseGatePath = (bookId: string): string => `/erp/books/${seg(bookId)}/release-gate`;
export const cutoverActPath = (cutoverId: string, act: string): string => `/erp/cutovers/${seg(cutoverId)}/${act}`;
export const RESTORE_HOLD_PATH = '/erp/restore-hold';
export const lostEffectsPath = (holdId: string): string => `/erp/lost-effects?holdId=${seg(holdId)}&limit=${ERP_LEDGER_PAGE_SIZE}`;
export const lostEffectPath = (effectId: string, act: string): string => `/erp/lost-effects/${seg(effectId)}/${act}`;

/** The page where an unconfirmed effect is settled; null where ERP has none. */
export function unsettledHref(slug: string, effect: Pick<Wire<UnsettledEffect>, 'kind' | 'subjectId' | 'bookId'>): string | null {
    const erp = `/t/${slug}/erp`;
    switch (effect.kind) {
        case 'PAYMENT_DISPATCH':
        case 'PAYMENT_LINE':
            return `${erp}/payments/${seg(effect.subjectId)}`;
        case 'FILING_ATTEMPT':
        case 'FILING_HANDOFF':
            return `${erp}/filings?book=${seg(effect.bookId)}`;
        case 'DECLARATION_ATTEMPT':
            return `${erp}/hr/declarations/${seg(effect.subjectId)}`;
        case 'NOI_PAPER':
            return `${erp}/hr/benefits`;
        case 'REGISTER_RECORD':
            return `${erp}/hr`;
        case 'LOST_EFFECT':
            return `${erp}/cutover?view=restore`;
        case 'EXTERNAL_INVOICE':
            return null;
    }
}

// ─── One move ─────────────────────────────────────────────────────────────

export type ItemAnswer = 'DONE' | 'NOT_NEEDED' | 'OPEN';
/** What a person may say of a line. ERP reads a system line itself, so nobody calls one done. */
export function itemAnswersFor(item: Pick<CutoverItem, 'itemStatus' | 'system' | 'mayBeNotNeeded'>): ItemAnswer[] {
    const out: ItemAnswer[] = [];
    if (!item.system) out.push('DONE');
    if (item.mayBeNotNeeded && item.itemStatus !== 'NOT_NEEDED') out.push('NOT_NEEDED');
    if (item.itemStatus === 'NOT_NEEDED' || (!item.system && item.itemStatus === 'DONE')) out.push('OPEN');
    return out;
}

export type CutoverNextStep = 'checklist' | 'freezeWaits' | 'freeze' | 'finishFreeze' | 'sign' | 'signWaits' | 'start' | 'startWaits' | 'close' | 'closeWaits';
/** What the move waits for, and whether this person is the one to do it; null once it ended. */
export function cutoverNextStep(c: Pick<CutoverWire, 'cutoverStatus' | 'freezeHash' | 'open' | 'missing' | 'can' | 'areas'>): CutoverNextStep | null {
    switch (c.cutoverStatus) {
        case 'PLANNED':
            return c.open.length > 0 ? 'checklist' : c.can.freeze ? 'freeze' : 'freezeWaits';
        case 'FROZEN':
            if (c.freezeHash === null) return 'finishFreeze';
            if (c.can.sign.length > 0) return 'sign';
            if (c.missing.length > 0) return 'signWaits';
            return c.can.activate.length > 0 ? 'start' : 'startWaits';
        case 'ACTIVE':
            if (c.can.activate.length > 0) return 'start';
            if (c.can.close) return 'close';
            return c.areas.some((a) => a.domainState === 'FROZEN') ? 'startWaits' : 'closeWaits';
        default:
            return null;
    }
}

/** What a frozen figure is called (`erp.cutover.figure.<label>`). */
export const FIGURE_LABELS = [
    'series', 'numbersGiven', 'numbersVoided', 'numberFloor', 'batchesReleased', 'lastBatch', 'vouchersApproved', 'lastVoucher', 'filingsHandedOff', 'filingAttempts',
    'publications', 'payRuns', 'lastPayMonth', 'historyMonths', 'declarationAttempts', 'registerRecords', 'dispatches', 'lastDispatch', 'postedSources', 'routedSources',
    'receivable', 'payable', 'receivableUnallocated', 'payableUnallocated', 'stockItems', 'stockOnHand', 'stockReserved', 'stockValue', 'stockWrittenDown', 'taxBalance',
    'journalsPosted', 'lastJournal',
] as const;
export type FigureLabel = (typeof FIGURE_LABELS)[number];
/** `name`: the series, account or system it is about. `currency`: the value is money, in minor units as text. */
export interface FigureFact {
    label: FigureLabel;
    value: string;
    name?: string;
    currency?: string;
}

const partOf = (v: unknown, key: string): unknown => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>)[key] : undefined);
const listIn = (v: unknown, key: string): unknown[] => {
    const list = partOf(v, key);
    return Array.isArray(list) ? list : [];
};
/** A figure as text: null and anything that is not a plain value are nothing to show. */
const textOf = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : typeof v === 'number' ? String(v) : null);
const MINOR_TEXT = /^-?\d{1,24}$/;

/** A frozen section as label and value pairs. It was stored as it was hashed, so it is read without trusting its shape. */
export function figureFacts(section: ErpFigureSection, value: unknown): FigureFact[] {
    const out: FigureFact[] = [];
    const add = (label: FigureLabel, v: unknown, name?: unknown): void => {
        const text = textOf(v);
        const about = textOf(name);
        if (text !== null) out.push({ label, value: text, ...(about ? { name: about } : {}) });
    };
    const money = (label: FigureLabel, v: unknown, currency: unknown, name?: unknown): void => {
        const text = textOf(v);
        const about = textOf(name);
        if (text !== null && MINOR_TEXT.test(text)) out.push({ label, value: text, currency: textOf(currency) ?? 'EUR', ...(about ? { name: about } : {}) });
    };
    const rows = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
    switch (section) {
        case 'numbering':
            for (const s of listIn(value, 'series')) {
                add('series', partOf(s, 'last'), partOf(s, 'prefix'));
                add('numbersGiven', partOf(s, 'count'), partOf(s, 'prefix'));
                add('numbersVoided', partOf(s, 'voided'), partOf(s, 'prefix'));
            }
            for (const f of listIn(value, 'floors')) add('numberFloor', partOf(f, 'floorNumber'));
            break;
        case 'payments':
            add('batchesReleased', partOf(partOf(value, 'batches'), 'released'));
            add('lastBatch', partOf(partOf(value, 'batches'), 'last'));
            add('vouchersApproved', partOf(partOf(value, 'vouchers'), 'approved'));
            add('lastVoucher', partOf(partOf(value, 'vouchers'), 'last'));
            break;
        case 'filings':
            add('filingsHandedOff', partOf(partOf(value, 'handedOff'), 'count'));
            add('filingAttempts', partOf(partOf(value, 'attempts'), 'count'));
            add('publications', partOf(partOf(value, 'publications'), 'count'));
            break;
        case 'payroll':
            add('payRuns', partOf(value, 'runs'), partOf(value, 'year'));
            add('lastPayMonth', partOf(value, 'lastPeriod'));
            add('historyMonths', partOf(value, 'historyMonths'));
            add('declarationAttempts', partOf(value, 'declarationAttempts'));
            add('registerRecords', partOf(value, 'registerRecords'));
            break;
        case 'dispatches':
            add('dispatches', partOf(value, 'count'));
            add('lastDispatch', partOf(value, 'last'));
            break;
        case 'sources': {
            const total = (list: unknown[]): number => list.reduce<number>((sum, s) => sum + (typeof partOf(s, 'count') === 'number' ? (partOf(s, 'count') as number) : 0), 0);
            if (partOf(value, 'posted') !== undefined) add('postedSources', total(listIn(value, 'posted')));
            if (partOf(value, 'routed') !== undefined) add('routedSources', total(listIn(value, 'routed')));
            break;
        }
        case 'openItems':
            for (const o of rows(value)) {
                const receivable = partOf(o, 'kind') === 'RECEIVABLE';
                money(receivable ? 'receivable' : 'payable', partOf(o, 'openMinor'), partOf(o, 'currency'));
                money(receivable ? 'receivableUnallocated' : 'payableUnallocated', partOf(o, 'unallocatedMinor'), partOf(o, 'currency'));
            }
            break;
        case 'stock':
            add('stockItems', partOf(partOf(value, 'onHand'), 'rows'));
            add('stockOnHand', partOf(partOf(value, 'onHand'), 'onHand'));
            add('stockReserved', partOf(partOf(value, 'onHand'), 'reserved'));
            money('stockValue', partOf(partOf(value, 'value'), 'valueMinor'), 'EUR');
            money('stockWrittenDown', partOf(partOf(value, 'value'), 'writtenDownMinor'), 'EUR');
            break;
        case 'tax':
            for (const a of rows(value)) money('taxBalance', partOf(a, 'balanceMinor'), 'EUR', partOf(a, 'code'));
            break;
        case 'ledger':
            add('journalsPosted', partOf(value, 'posted'));
            add('lastJournal', partOf(value, 'last'));
            break;
    }
    return out;
}

// ─── What a person types ──────────────────────────────────────────────────

/** A document or register number: no names and no free text. */
export const isCutoverRef = (value: string): boolean => /^[\p{L}\p{N}][\p{L}\p{N}._:/#№-]{0,119}$/u.test(value.trim());
export const isEffectRef = (value: string): boolean => /^[A-Za-z0-9._:/-]{1,80}$/.test(value.trim());
export const LAST_NUMBER_MAX = 9_999_999_999;
export const isLastNumberText = (value: string): boolean => /^\d{1,10}$/.test(value.trim());

/** The ways to settle an effect the restore lost. A sales document is recorded again on its own form, and a payment never is. */
export const settlementsFor = (kind: string): readonly ErpLostEffectSettlement[] =>
    kind === 'SALES_DOCUMENT' || kind === 'PAYMENT_BATCH' ? ['CONFIRMED_ABSENT', 'SETTLED_OUTSIDE'] : ['RECORDED_AGAIN', 'CONFIRMED_ABSENT', 'SETTLED_OUTSIDE'];
export const settleNeedsTarget = (settlement: ErpLostEffectSettlement): boolean => settlement === 'RECORDED_AGAIN';
export const settleNeedsEvidence = (settlement: ErpLostEffectSettlement): boolean => settlement !== 'RECORDED_AGAIN';

/** VAT rates a sales line takes, in hundredths of a percent. */
export const SALE_VAT_RATES = [2000, 900, 0] as const;
export const SALE_CHANNELS = ['BANK_TRANSFER', 'LICENSED_POSTAL_TRANSFER', 'CASH', 'CARD', 'COURIER_CASH', 'NOT_CLASSIFIED'] as const;
export const SALE_NOTE_REASONS = ['PRICE_CHANGE', 'RETURN', 'DISCOUNT', 'CANCELLATION', 'ERROR_CORRECTION'] as const;

export interface SaleLineInput {
    key: string;
    label: string;
    amount: string;
    vatRateBp: number;
}
export type SaleLineBody = { label: string; netMinor: number; vatRateBp: number };

/** The typed lines (a discount is a negative one) as the server takes them, or null while one is unfinished. */
export function saleLinesOf(lines: readonly SaleLineInput[]): SaleLineBody[] | null {
    const out: SaleLineBody[] = [];
    for (const line of lines) {
        const minor = parseSignedMinor(line.amount.trim().replace(',', '.'));
        const label = line.label.trim();
        if (minor === null || label === '' || label.length > 200) return null;
        out.push({ label, netMinor: minor, vatRateBp: line.vatRateBp });
    }
    return out.length > 0 ? out : null;
}

// ─── Readiness ────────────────────────────────────────────────────────────

/** `NONE_YET`: nothing was found wrong because there is nothing to look at. That is not "met". */
export type ReadinessState = 'MISSING' | 'MET' | 'NONE_YET' | 'NOT_ASKED';

/** The gate's lines that count faults among records, so they say something only once ERP has acted. */
const FAULT_CODES: ReadonlySet<ErpReleaseGateCode> = new Set<ErpReleaseGateCode>([
    'CLOSE_REOPENED', 'VARIANCE_UNEXPLAINED', 'DUPLICATE_DOCUMENT', 'DUPLICATE_SETTLEMENT', 'DUPLICATE_FILING', 'EFFECT_UNSETTLED',
]);

export function readinessLines(gate: Pick<ReleaseGateWire, 'codes' | 'facts'>): Array<{ code: ErpReleaseGateCode; state: ReadinessState }> {
    const { facts } = gate;
    return ERP_RELEASE_GATE_CODES.map((code) => {
        if (gate.codes.includes(code)) return { code, state: 'MISSING' as const };
        if ((code === 'CRM_HANDOFF_MISSING' || code === 'ROLLBACK_DRILL_MISSING') && !facts.withCrm) return { code, state: 'NOT_ASKED' as const };
        if (code === 'PAYROLL_COMPARISON_MISSING' && !facts.payrollMoved) return { code, state: 'NOT_ASKED' as const };
        if (code === 'CLOSE_REOPENED' && facts.lockedCloses + facts.reopenedCloses === 0) return { code, state: 'NONE_YET' as const };
        if (code === 'VARIANCE_UNEXPLAINED' && facts.parallelMonths === 0) return { code, state: 'NONE_YET' as const };
        if (FAULT_CODES.has(code) && facts.nativeAreas === 0) return { code, state: 'NONE_YET' as const };
        return { code, state: 'MET' as const };
    });
}

/** `outside`: decided by a person outside ERP, so never met here. */
export interface ReadinessRow {
    code: ErpReleaseGateCode | ErpReleaseOpenItem;
    state: ReadinessState | 'OUTSIDE';
    outside: boolean;
}
export const READINESS_VARIANT: Readonly<Record<ReadinessRow['state'], StatusBadgeVariant>> = { MISSING: 'warning', OUTSIDE: 'info', NONE_YET: 'neutral', NOT_ASKED: 'neutral', MET: 'success' };
const READINESS_ORDER: readonly ReadinessRow['state'][] = ['MISSING', 'OUTSIDE', 'NONE_YET', 'MET', 'NOT_ASKED'];
/** Every line, what somebody still has to do first. */
export function readinessRows(gate: ReleaseGateWire): ReadinessRow[] {
    const rows: ReadinessRow[] = [
        ...readinessLines(gate).map((l) => ({ ...l, outside: false })),
        ...gate.stillOpen.map((code) => ({ code, state: 'OUTSIDE' as const, outside: true })),
    ];
    return READINESS_ORDER.flatMap((state) => rows.filter((r) => r.state === state));
}

// ─── Refusals ─────────────────────────────────────────────────────────────

/** Every refusal the pages have a sentence for (`erp.cutover.refusal.<code>`). */
export const CUTOVER_REFUSALS = [
    'ERP_STALE_VERSION', 'ERP_FIELD_INVALID', 'ERP_PERSON_REQUIRED', 'ERP_SECRET_REFUSED', 'ERP_BOOK_ARCHIVED', 'ERP_REHEARSAL_WORKSPACE', 'MODULE_DISPATCH_HELD',
    'ERP_CUTOVER_COMMAND_REUSED', 'ERP_CUTOVER_MONTH_START', 'ERP_CUTOVER_AREA_TAKEN', 'ERP_CUTOVER_BY_HAND_AREAS', 'ERP_CUTOVER_BY_HAND_FORMER', 'ERP_CUTOVER_BY_HAND_CRM', 'ERP_CUTOVER_ACTIVE', 'ERP_CUTOVER_FINISHED', 'ERP_CUTOVER_AREA_NOT_WAITING',
    'ERP_CUTOVER_NOT_ACTIVE', 'ERP_CUTOVER_AREAS_OPEN', 'ERP_CUTOVER_MONTH_NOT_CLOSED', 'ERP_CUTOVER_EFFECTS_OPEN', 'ERP_CUTOVER_NOT_PLANNED', 'ERP_CUTOVER_ITEM_SYSTEM', 'ERP_CUTOVER_ITEM_NEEDED',
    'ERP_CUTOVER_SIGN_OFF_SHORT', 'ERP_CUTOVER_BACKUP_REQUIRED', 'ERP_CUTOVER_NOT_A_MEMBER', 'ERP_PERSON_WITHOUT_SEAT', 'ERP_CUTOVER_LAST_NUMBER', 'ERP_CUTOVER_TASK_KEY_REUSED',
    'ERP_CUTOVER_CHECKLIST_OPEN', 'ERP_CUTOVER_FREEZE_TAKEN_BACK', 'ERP_CUTOVER_NOT_FROZEN',
    'ERP_CUTOVER_CAPACITY_NOT_HELD', 'ERP_CUTOVER_CAPACITY_NOT_NEEDED', 'ERP_CUTOVER_ALREADY_SIGNED', 'ERP_CUTOVER_TWO_PEOPLE', 'ERP_CUTOVER_FREEZE_CHANGED',
    'ERP_CUTOVER_OWNER_ONLY', 'ERP_CUTOVER_DAY_NOT_COME', 'ERP_CUTOVER_NOT_SIGNED', 'ERP_CUTOVER_SIGN_OFF_EXPIRED', 'ERP_CUTOVER_FIGURES_MOVED',
    'ERP_CUTOVER_AREA_FIGURES_MOVED', 'ERP_CUTOVER_STOCK_NOT_OPEN', 'ERP_CUTOVER_AREA_NOT_NATIVE', 'ERP_CUTOVER_LIVE_EFFECTS', 'ERP_CUTOVER_AREA_NOT_PLANNED',
    'ERP_RESTORE_OWNER_ONLY', 'ERP_RESTORE_NOT_HELD', 'ERP_RESTORE_CHECKS_FAILED', 'ERP_RESTORE_SIGN_OFF_NEEDED', 'ERP_RESTORE_NUMBER_TAKEN', 'ERP_RESTORE_NUMBER_FREE', 'ERP_RESTORE_SOURCE_MISSING',
    'ERP_RESTORE_SOURCE_DIFFERS', 'ERP_RESTORE_DOCUMENT_DIFFERS', 'ERP_RESTORE_SALE_HELD',
    'ERP_LOST_EFFECT_SETTLED', 'ERP_LOST_EFFECT_TARGET', 'ERP_LOST_EFFECT_INVALID', 'ERP_LOST_EFFECT_LISTED', 'ERP_LOST_EFFECT_KNOWN', 'ERP_LOST_EFFECT_NOT_A_DOCUMENT',
    'ERP_LOST_DOCUMENT_NEEDS_RECOVERY', 'ERP_LOST_PAYMENT_ITEM_MISSING', 'ERP_LOST_PAYMENT_PLANNED', 'ERP_LOST_PAYMENT_STILL_OWED', 'ERP_LOST_PAYMENT_NOT_AGAIN',
    'ERP_EFFECT_LOST_IN_RESTORE', 'ERP_EFFECT_SETTLED_OUTSIDE',
    'ERP_SALES_SOURCE_ISSUED', 'ERP_SOURCE_NOT_NATIVE', 'ERP_SOURCE_NOT_ISSUABLE', 'ERP_SOURCE_CURRENCY', 'ERP_SALES_LINES_DIFFER', 'ERP_SALES_BUYER_UNMAPPED',
    'ERP_SALES_ISSUE_DAY', 'ERP_SALES_NOTE_TARGET', 'ERP_SALES_NOTE_CURRENCY', 'ERP_SALES_CREDIT_EXCEEDS', 'ERP_SALES_DOCUMENT_STATE', 'ERP_SALES_CORRECT_BY_NOTE',
    'ERP_ACCOUNT_NOT_POSTABLE', 'ERP_PERIOD_NOT_OPEN', 'ERP_POSTING_PAUSED', 'ERP_COMMAND_REUSED', 'NO_ANSWER',
] as const;
export type CutoverRefusal = (typeof CUTOVER_REFUSALS)[number];
export const cutoverRefusalKey = (reason: string | null | undefined): CutoverRefusal | 'generic' => knownOr(CUTOVER_REFUSALS, reason);

/** Checklist lines, figures, services or capacities a refusal names, for the page to say in words. */
export type RefusalNames = { of: 'items' | 'sections' | 'services' | 'missing' | 'warehouses' | 'month' | 'effect'; codes: string[] } | null;
export function cutoverRefusalNames(details: Readonly<Record<string, unknown>> | null): RefusalNames {
    const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 20) : []);
    for (const named of ['items', 'sections', 'services', 'missing', 'warehouses'] as const) {
        const codes = strings(details?.[named]);
        if (codes.length > 0) return { of: named, codes };
    }
    if (typeof details?.periodCode === 'string') return { of: 'month', codes: [details.periodCode] };
    if (typeof details?.effect === 'string') return { of: 'effect', codes: [details.effect] };
    return null;
}

/** An open checklist line is told as `CODE` or `CODE:SUBJECT`. */
export function openLine(value: string): { code: string; subject: string } {
    const at = value.indexOf(':');
    return at < 0 ? { code: value, subject: '' } : { code: value.slice(0, at), subject: value.slice(at + 1) };
}

export type { ErpLostEffectKind };
