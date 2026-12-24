/**
 * Client-side helpers of the "Stock check and audit export" page (Inflect
 * Business P26): the API paths each view reads, what a month's check says in
 * one sentence, the badge of each state of an export, and the codes the page
 * has words for.
 *
 * Client-safe: the only server names here are types. Never import a usecase
 * value into this file; the closed list the server keeps is written out below
 * and a test holds it equal to the server's.
 */
import type { StatusBadgeVariant } from '@/components/ui/status-badge';
import type { ErpStockExportView } from '@/app-layer/usecases/erp/costing/exports-records';
import type { listErpStockExports } from '@/app-layer/usecases/erp/costing/exports';
import type { getErpStockReconciliation, listErpGoodsNotBilled, StockRecordKind } from '@/app-layer/usecases/erp/costing/reconciliation';
import type { getErpCostingSetup } from '@/app-layer/usecases/erp/costing/setup';
import { closeMoney, isCloseRef } from '../close/close-ui';
import { ERP_LEDGER_PAGE_SIZE, type Wire } from '../ledger-ui';
import { ERP_COST_HOLD_CODES, ERP_VALUE_EFFECTS, type ErpValueEffect } from './contract';
import { STOCK_MOVEMENT_KINDS, type StockExportKind } from './export/contract';
import { STOCK_WAIT_CODES } from './reconciliation';

// ─── What the API returns, as the browser holds it ────────────────────────

export type StockMonthWire = Wire<Awaited<ReturnType<typeof getErpStockReconciliation>>>;
export type StockWarehouseRow = StockMonthWire['warehouses'][number];
export type StockAccountRow = StockMonthWire['accounts'][number];
export type StockWait = StockMonthWire['waiting'][number];
export type StockItemRow = StockMonthWire['items'][number];
export type StockItemRecord = StockItemRow['records'][number];
export type NotBilledWire = Wire<Awaited<ReturnType<typeof listErpGoodsNotBilled>>>;
export type NotBilledRow = NotBilledWire['lines'][number];
export type StockExportsWire = Wire<Awaited<ReturnType<typeof listErpStockExports>>>;
export type StockExportWire = Wire<ErpStockExportView>;
export type StockExportFileWire = StockExportWire['files'][number];
export type StockExportChangesWire = NonNullable<StockExportWire['changes']>;
export type CostingSetupWire = Wire<Awaited<ReturnType<typeof getErpCostingSetup>>>;

/** Who is looking: a person's keys, and their id to tell their own work apart. */
export interface StockCheckViewer {
    userId: string | null;
    manages: boolean;
    approves: boolean;
    /** May open purchase orders. */
    seesOrders: boolean;
    /** The book's own setting lets one person prepare and approve; false when it is not known. */
    onePersonAllowed: boolean;
}

// ─── The page's views ─────────────────────────────────────────────────────

export const STOCK_CHECK_VIEWS = ['month', 'billed', 'exports'] as const;
export type StockCheckView = (typeof STOCK_CHECK_VIEWS)[number];
export const stockCheckViewOf = (value: string | null | undefined): StockCheckView => STOCK_CHECK_VIEWS.find((v) => v === value) ?? 'month';

/** A calendar day as the URL carries it. */
export function isDayText(value: string | null | undefined): value is string {
    if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const at = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === value;
}

// ─── Paths, spelled once for the page and the browser ─────────────────────

function query(params: Record<string, string | null | undefined>): string {
    const q = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) if (value) q.set(key, value);
    return q.toString();
}
const base = (bookId: string) => `/erp/books/${encodeURIComponent(bookId)}/stock-costing`;
const PAGE = String(ERP_LEDGER_PAGE_SIZE);
/** Exports carry their files and changes, so fewer come at once. */
export const STOCK_EXPORT_PAGE_SIZE = 20;

export const stockMonthPath = (bookId: string, periodCode: string) => `${base(bookId)}/reconciliation?${query({ periodCode, pageSize: PAGE })}`;
export const notBilledPath = (bookId: string, asOf: string) => `${base(bookId)}/goods-not-billed?${query({ asOf, pageSize: PAGE })}`;
export const stockExportsPath = (bookId: string) => `${base(bookId)}/exports?${query({ limit: String(STOCK_EXPORT_PAGE_SIZE) })}`;
export const stockExportCreatePath = (bookId: string) => `${base(bookId)}/exports`;
export const costingSetupPath = (bookId: string) => `${base(bookId)}/rules`;
export const stockExportPath = (exportId: string) => `/erp/stock-costing/exports/${encodeURIComponent(exportId)}`;
export const stockExportFilePath = (exportId: string, file: StockExportKind | 'manifest') => `${stockExportPath(exportId)}/files/${file}`;

// ─── What a month's check says ────────────────────────────────────────────

/** An item whose records do not explain its quantity. One that was only valued later is explained. */
export const isUnexplained = (item: Pick<StockItemRow, 'unexplainedQuantity'>): boolean => item.unexplainedQuantity !== '0';
export const accountDiffers = (account: Pick<StockAccountRow, 'differenceMinor'>): boolean => account.differenceMinor !== '0';

/** Some of the item is not valued yet, whatever the month's own list says. */
const itemWaits = (item: Pick<StockItemRow, 'waitingQuantity' | 'notReadQuantity'>) => item.waitingQuantity !== '0' || item.notReadQuantity !== '0';

export type StockStanding = 'notLive' | 'nothing' | 'differs' | 'waits' | 'partRead' | 'agrees';

/**
 * Whether stock and ledger agree. "Agrees" needs something compared, nothing
 * waiting, every difference zero and every item read: a page of items that
 * all agree says nothing about the ones after it.
 */
export function stockStanding(month: Pick<StockMonthWire, 'live' | 'accounts' | 'waiting'>, items: readonly StockItemRow[], hasMore: boolean): StockStanding {
    if (!month.live) return 'notLive';
    if (month.accounts.some(accountDiffers) || items.some(isUnexplained)) return 'differs';
    if (month.waiting.length > 0) return 'waits';
    if (items.some(itemWaits)) return 'differs';
    if (hasMore) return 'partRead';
    return month.accounts.length === 0 ? 'nothing' : 'agrees';
}

export const STOCK_STANDING_VARIANT: Readonly<Record<StockStanding, 'info' | 'success' | 'warning'>> = {
    notLive: 'info', nothing: 'info', differs: 'warning', waits: 'warning', partRead: 'info', agrees: 'success',
};

/** What does not agree, counted: accounts, items and records that wait. */
export function stockDifferences(month: Pick<StockMonthWire, 'accounts' | 'waiting'>, items: readonly StockItemRow[]) {
    return {
        accounts: month.accounts.filter(accountDiffers).length,
        items: items.filter(isUnexplained).length,
        waiting: month.waiting.reduce((n, w) => n + w.count, 0),
    };
}

/** Everything that can keep a month waiting (`erp.stockCheck.wait.<code>`). */
export const STOCK_CHECK_WAITS = [
    ...STOCK_WAIT_CODES, 'STOCK_NOT_READ', 'STOCK_NOT_POSTED', 'STOCK_JOURNAL_DRAFT', 'STOCK_COST_UNDECIDED', 'STOCK_BILL_NOT_SETTLED',
] as const;
export type StockCheckWait = (typeof STOCK_CHECK_WAITS)[number];
export const stockWaitKey = (code: string): StockCheckWait | 'generic' => STOCK_CHECK_WAITS.find((c) => c === code) ?? 'generic';

/** Where a person goes to clear a wait. */
export type StockWaitPlace = 'value' | 'journals' | 'bills';
const WAIT_PLACE: Readonly<Record<StockCheckWait, StockWaitPlace>> = {
    STOCK_COST_MISSING: 'value', STOCK_POLICY_MISSING: 'value', STOCK_VALUE_TOO_LARGE: 'value', STOCK_BEHIND: 'value', STOCK_NOT_READ: 'value', STOCK_NOT_POSTED: 'value',
    STOCK_COST_UNDECIDED: 'value', STOCK_JOURNAL_DRAFT: 'journals', STOCK_BILL_NOT_SETTLED: 'bills',
};
export const stockWaitPlace = (code: string): StockWaitPlace | null => {
    const known = stockWaitKey(code);
    return known === 'generic' ? null : WAIT_PLACE[known];
};

export const ACCOUNT_KINDS = ['INVENTORY', 'RECEIVED'] as const satisfies readonly StockAccountRow['accountKind'][];

const RECORD_KIND_SET: Readonly<Record<StockRecordKind, true>> = { VALUED_LATER: true, WAITING: true, NOT_READ: true, NOT_VALUED: true };
export const STOCK_RECORD_KINDS = Object.keys(RECORD_KIND_SET) as StockRecordKind[];

export const stockEffectKey = (effect: string): ErpValueEffect | 'generic' => ERP_VALUE_EFFECTS.find((e) => e === effect) ?? 'generic';
/** An export names an effect by its own word; this gives back ours. */
export const exportEffectKey = (word: string): ErpValueEffect | 'generic' => ERP_VALUE_EFFECTS.find((e) => STOCK_MOVEMENT_KINDS[e] === word) ?? 'generic';
export const stockHoldKey = (code: string): string => ERP_COST_HOLD_CODES.find((c) => c === code) ?? 'generic';

// ─── Exports ──────────────────────────────────────────────────────────────

export type StockExportStatus = StockExportWire['exportStatus'];
export const STOCK_EXPORT_STATUS_VARIANT: Readonly<Record<StockExportStatus, StatusBadgeVariant>> = {
    BUILDING: 'info', PREPARED: 'warning', APPROVED: 'success', REJECTED: 'neutral', WITHDRAWN: 'neutral',
};
export const STOCK_EXPORT_STATUSES = Object.keys(STOCK_EXPORT_STATUS_VARIANT) as StockExportStatus[];
export const stockExportStatusKey = (status: string): StockExportStatus | 'generic' => STOCK_EXPORT_STATUSES.find((s) => s === status) ?? 'generic';

/** Why an export is rejected or withdrawn, in the order a person is offered them. */
export const STOCK_CLOSED_CODES = [
    'ENTERED_IN_ERROR', 'WRONG_AMOUNT', 'WRONG_ACCOUNT', 'WRONG_METHOD', 'WRONG_DATE', 'MISSING_EVIDENCE', 'OUT_OF_DATE', 'NO_LONGER_NEEDED',
] as const;
export const stockClosedKey = (code: string): string => STOCK_CLOSED_CODES.find((c) => c === code) ?? 'generic';

/** The totals the files carry, and which of them are money. */
const CONTROL_IS_MONEY: Readonly<Record<string, boolean>> = {
    closing_qty: false, closing_value: true, opening_value: true, signed_qty: false, cost_of_sales: true, net_amount: true, sold_qty: false,
    historical_cost: true, historical_qty: false, period_receipts_qty: false, price_records: false,
};
export const STOCK_EXPORT_CONTROLS = Object.keys(CONTROL_IS_MONEY);
export const stockControlKey = (control: string): string => (Object.hasOwn(CONTROL_IS_MONEY, control) ? control : 'generic');

/** An amount the files carry as decimal text; anything else is shown as it came. */
export function exportMoney(text: string, locale: string): string {
    return /^-?\d+\.\d{2}$/.test(text) ? closeMoney(BigInt(text.replace('.', '')).toString(), 'EUR', locale) : text;
}
export const controlText = (control: string, value: string | number, locale: string): string =>
    CONTROL_IS_MONEY[control] ? exportMoney(String(value), locale) : String(value);

/** Whether anything at all is different from the earlier revision. */
export const exportUnchanged = (c: StockExportChangesWire): boolean =>
    c.entries_since.length === 0 && c.controls.length === 0 && c.files.every((f) => f.rows_compared && f.rows_added + f.rows_removed + f.rows_changed === 0);

/** The rows of an export: what its files hold, or what is written of them so far. */
export const exportRowCount = (e: Pick<StockExportWire, 'files' | 'build'>): number =>
    e.files.length > 0 ? e.files.reduce((n, f) => n + f.rows, 0) : e.build.rows;

/** The revisions of one export among those read, newest first. */
export const exportRevisions = (all: readonly StockExportWire[], seriesId: string): StockExportWire[] =>
    all.filter((e) => e.seriesId === seriesId).sort((a, b) => b.revision - a.revision);

/** What a viewer may do with an export: the server's own answer, less the approval of their own work. */
export function exportSteps(e: Pick<StockExportWire, 'can' | 'preparedByUserId' | 'manifestSha256'>, viewer: StockCheckViewer) {
    const own = e.preparedByUserId === viewer.userId;
    const may = e.can.approve && e.manifestSha256 !== null;
    return {
        ...e.can,
        approve: may && (!own || viewer.onePersonAllowed),
        ownWork: may && own && !viewer.onePersonAllowed,
        alone: may && own && viewer.onePersonAllowed,
    };
}

/** The answer of one step of preparing the files. */
export type StockExportBuilt = StockExportWire & { done: boolean };

export interface StockExportForm {
    startsOn: string;
    endsOn: string;
    /** Null is every warehouse of the book. */
    warehouseIds: readonly string[] | null;
    auditRef: string;
    clientRef: string;
    requestRef: string;
}
export const EXPORT_REFS = ['auditRef', 'clientRef', 'requestRef'] as const;

/** What the form still lacks, as the server would refuse it; null when it can be sent. */
export function exportFormMissing(form: StockExportForm, today: string): 'dates' | 'order' | 'ahead' | 'warehouses' | 'refs' | null {
    if (!isDayText(form.startsOn) || !isDayText(form.endsOn)) return 'dates';
    if (form.endsOn < form.startsOn) return 'order';
    if (form.endsOn > today) return 'ahead';
    if (form.warehouseIds?.length === 0) return 'warehouses';
    return EXPORT_REFS.every((ref) => isCloseRef(form[ref])) ? null : 'refs';
}

export function exportFormBody(form: StockExportForm, commandId: string, revisionOf?: string) {
    return {
        commandId, startsOn: form.startsOn, endsOn: form.endsOn,
        ...(form.warehouseIds ? { warehouseIds: [...form.warehouseIds] } : {}),
        auditRef: form.auditRef.trim(), clientRef: form.clientRef.trim(), requestRef: form.requestRef.trim(),
        ...(revisionOf ? { revisionOf } : {}),
    };
}

// ─── Refusals ─────────────────────────────────────────────────────────────

/** Every refusal the page has a sentence for (`erp.stockCheck.refusal.<code>`). */
export const STOCK_CHECK_REFUSALS = [
    'ERP_EXPORT_EMPTY', 'ERP_EXPORT_NOT_TIED', 'ERP_EXPORT_CLOSED', 'ERP_EXPORT_NOT_OPEN', 'ERP_EXPORT_OPEN', 'ERP_EXPORT_SERIES', 'ERP_EXPORT_WAREHOUSE', 'ERP_EXPORT_WAREHOUSES',
    'ERP_EXPORT_PERIOD_AHEAD', 'ERP_EXPORT_NOT_VALUED', 'ERP_EXPORT_HELD', 'ERP_EXPORT_NOT_POSTED', 'ERP_EXPORT_OTHER_CURRENCY', 'ERP_EXPORT_ALTERED', 'ERP_EXPORT_FILE_UNREADABLE',
    'ERP_EXPORT_NOT_RELEASED', 'ERP_EXPORT_STEP', 'ERP_EXPORT_FIXED', 'ERP_EXPORT_REVISION', 'ERP_EXPORT_INCOMPLETE', 'ERP_STOCK_EXPORT_PAUSED', 'ERP_STOCK_COSTING_PAUSED',
    'ERP_COST_SELF_APPROVAL', 'ERP_CLOSE_SELF_APPROVAL', 'ERP_CLOSE_TOO_LARGE', 'ERP_BOOK_ARCHIVED', 'ERP_CONTENT_CHANGED', 'ERP_COMMAND_REUSED', 'ERP_COMMAND_ID_REQUIRED',
    'ERP_STALE_VERSION', 'ERP_FIELD_INVALID', 'ERP_PERSON_REQUIRED', 'ERP_SECRET_REFUSED', 'NO_ANSWER',
] as const;
export type StockCheckRefusal = (typeof STOCK_CHECK_REFUSALS)[number] | 'generic';
export const stockCheckRefusalKey = (reason: string | null): StockCheckRefusal => STOCK_CHECK_REFUSALS.find((r) => r === reason) ?? 'generic';
