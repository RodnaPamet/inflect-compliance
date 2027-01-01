/**
 * Client-side helpers of the stock value page (Inflect Business P26): the API
 * paths, what the reads return as the browser holds it, the badge of each
 * state, which step ends each wait, and the refusals the page has a sentence
 * for.
 *
 * Client-safe: the only server names here are types. Never import a value from
 * a usecase into this file: it needs Node.
 */
import type { listErpCostAdjustments, getErpCostAdjustment, listErpCostHolds, listErpCostedReceipts, listErpStockValues, listErpValueEntries, getErpStockCostingStatus, getErpStockValue } from '@/app-layer/usecases/erp/costing/reads';
import type { listErpGoodsNotBilled } from '@/app-layer/usecases/erp/costing/reconciliation';
import type { StockCostingRun } from '@/app-layer/usecases/erp/costing/run';
import type { getErpCostingSetup } from '@/app-layer/usecases/erp/costing/setup';
import type { StatusBadgeVariant } from '@/components/ui/status-badge';
import { erpPath } from '../inventory-ui';
import { minorAsText, parseAmountMinor, parseSignedMinor } from '../ledger';
import type { Wire } from '../ledger-ui';
import { ERP_ADJUSTMENT_CAUSES, ERP_ADJUSTMENT_KINDS, ERP_COST_HOLD_CODES, ERP_COST_METHODS, ERP_VALUE_EFFECTS, ERP_VALUE_ROLES, type ErpAdjustmentKind, type ErpCostHoldCode } from './contract';

// ─── What the API returns, as the browser holds it ────────────────────────

type Read<F extends (...args: never[]) => Promise<unknown>> = Wire<Awaited<ReturnType<F>>>;

export type CostingStatusWire = Read<typeof getErpStockCostingStatus>;
export type StockValuesWire = Read<typeof listErpStockValues>;
export type StockValueRow = StockValuesWire['items'][number];
export type StockValueWire = Read<typeof getErpStockValue>;
export type ValueEntriesWire = Read<typeof listErpValueEntries>;
export type ValueEntryRow = ValueEntriesWire['items'][number];
export type CostHoldsWire = Read<typeof listErpCostHolds>;
export type CostHoldRow = CostHoldsWire['items'][number];
export type CostAdjustmentsWire = Read<typeof listErpCostAdjustments>;
export type CostAdjustmentRow = CostAdjustmentsWire['items'][number];
export type CostAdjustmentWire = Read<typeof getErpCostAdjustment>;
export type CostAdjustmentLine = CostAdjustmentWire['lines'][number];
export type CostedReceiptsWire = Read<typeof listErpCostedReceipts>;
export type CostedReceiptRow = CostedReceiptsWire['items'][number];
export type NotBilledWire = Read<typeof listErpGoodsNotBilled>;
export type NotBilledRow = NotBilledWire['lines'][number];
export type CostingSetupWire = Read<typeof getErpCostingSetup>;
export type CostPolicyRow = CostingSetupWire['policies'][number];
export type CostClassRow = CostingSetupWire['classes'][number];
export type CostingRunWire = Wire<StockCostingRun>;

export interface StockValueViewer {
    userId: string;
    /** The book lets the person who prepared something approve it. */
    onePersonAllowed: boolean;
}

// ─── The views and their paths ────────────────────────────────────────────

export const STOCK_VALUE_VIEWS = ['values', 'waiting', 'changes', 'setup'] as const;
export type StockValueView = (typeof STOCK_VALUE_VIEWS)[number];
export const stockValueViewOf = (value: string | null | undefined): StockValueView => STOCK_VALUE_VIEWS.find((v) => v === value) ?? 'values';

export const STOCK_VALUE_PAGE_SIZE = 100;
export const COST_DECISION_STATUSES = ['PREPARED', 'APPROVED', 'REJECTED'] as const;
export type CostDecisionStatus = (typeof COST_DECISION_STATUSES)[number];
export { ERP_ADJUSTMENT_KINDS, ERP_COST_HOLD_CODES, ERP_COST_METHODS, ERP_VALUE_EFFECTS, ERP_VALUE_ROLES };

const ref = encodeURIComponent;
export const costingBase = (bookId: string) => `/erp/books/${ref(bookId)}/stock-costing`;
export const costingSetupPath = (bookId: string) => `${costingBase(bookId)}/rules`;
export const stockValuesPath = (bookId: string, q: { warehouseId?: string | null; costMethod?: string | null; search?: string | null; withEmpty?: boolean }) =>
    erpPath(`${costingBase(bookId)}/values`, {
        warehouseId: q.warehouseId, costMethod: q.costMethod, q: q.search?.trim().slice(0, 100), empty: q.withEmpty ? 'true' : null, pageSize: STOCK_VALUE_PAGE_SIZE,
    });
export const stockValuePath = (bookId: string, poolId: string) => `${costingBase(bookId)}/values/${ref(poolId)}`;
export const valueEntriesPath = (bookId: string, poolId: string) => erpPath(`${costingBase(bookId)}/entries`, { poolId, pageSize: 50 });
export const costHoldsPath = (bookId: string, q: { warehouseId?: string | null; holdCode?: string | null }) =>
    erpPath(`${costingBase(bookId)}/holds`, { ...q, pageSize: STOCK_VALUE_PAGE_SIZE });
export const costAdjustmentsPath = (bookId: string, status?: string | null) => erpPath(`${costingBase(bookId)}/adjustments`, { status, pageSize: STOCK_VALUE_PAGE_SIZE });
export const costReceiptsPath = (bookId: string, q: string) => erpPath(`${costingBase(bookId)}/receipts`, { q: q.trim().slice(0, 100), pageSize: 50 });
export const notBilledPath = (bookId: string) => erpPath(`${costingBase(bookId)}/goods-not-billed`, { pageSize: STOCK_VALUE_PAGE_SIZE });
export const costAdjustmentPath = (id: string) => `/erp/stock-costing/adjustments/${ref(id)}`;
export const costPolicyPath = (id: string) => `/erp/stock-costing/policies/${ref(id)}`;
export const costClassPath = (id: string) => `/erp/stock-costing/classes/${ref(id)}`;

/** Where the documents behind an entry are shown. */
export const stockValueLinks = (tenantSlug: string) => {
    const slug = ref(tenantSlug);
    return {
        journal: (id: string) => `/t/${slug}/erp/journals/${ref(id)}`,
        movement: (id: string) => `/t/${slug}/erp/inventory?view=movements&open=${ref(id)}`,
        purchaseOrder: (id: string) => `/t/${slug}/erp/purchasing?order=${ref(id)}`,
        salesOrder: (id: string) => `/t/${slug}/erp/sales-orders?order=${ref(id)}`,
        page: (view: StockValueView, bookId: string) => `/t/${slug}/erp/stock-value?book=${ref(bookId)}${view === 'values' ? '' : `&view=${view}`}`,
    };
};

// ─── How states read ──────────────────────────────────────────────────────

export const COST_DECISION_VARIANT: Readonly<Record<CostDecisionStatus, StatusBadgeVariant>> = { PREPARED: 'warning', APPROVED: 'success', REJECTED: 'neutral' };
export const costDecisionVariant = (status: string): StatusBadgeVariant => COST_DECISION_VARIANT[status as CostDecisionStatus] ?? 'neutral';

/** The key of a code this build has words for; any other reads as a plain sentence. */
export const knownCode = (known: readonly string[], code: string): string => (known.includes(code) ? code : 'generic');
export const ALL_ADJUSTMENT_CAUSES: readonly string[] = Object.values(ERP_ADJUSTMENT_CAUSES).flat();

/** What a person does about a wait; `wait` is nothing here: another step brings it. */
export const HOLD_ENDS: Readonly<Record<ErpCostHoldCode, 'state' | 'setup' | 'month' | 'wait'>> = {
    OPENING_COST: 'state', COST_UNKNOWN: 'state', OTHER_CURRENCY: 'state', SALE_NOT_COSTED: 'wait', TRANSFER_NOT_COSTED: 'wait', BEHIND: 'wait',
    NO_POLICY: 'setup', NO_OPEN_MONTH: 'month', VALUE_TOO_LARGE: 'wait',
};
export const holdEnd = (code: string) => HOLD_ENDS[code as ErpCostHoldCode] ?? 'wait';

/** The causes that fit what is waiting, the usual one first. */
export function statedCauses(holdCode: string): readonly string[] {
    if (holdCode === 'OPENING_COST') return ['OPENING_BALANCE'];
    if (holdCode === 'OTHER_CURRENCY') return ['FOREIGN_CURRENCY'];
    return ERP_ADJUSTMENT_CAUSES.STATED_COST.filter((c) => c !== 'OPENING_BALANCE' && c !== 'FOREIGN_CURRENCY');
}
/** Stock counted in needs the account it comes from; goods on an order are booked as not billed yet. */
export const statedAccount = (holdCode: string): 'required' | 'optional' | 'none' =>
    holdCode === 'OPENING_COST' ? 'required' : holdCode === 'OTHER_CURRENCY' ? 'none' : 'optional';

/** The changes a person starts from the Changes view; a stated cost starts from what waits. */
export const NEW_CHANGE_KINDS = ['LANDED_COST', 'WRITE_DOWN', 'WRITE_UP', 'SETTLEMENT'] as const satisfies readonly ErpAdjustmentKind[];
export type NewChangeKind = (typeof NEW_CHANGE_KINDS)[number];

/** Why a prepared change or policy is turned down; the server's list, held equal by a test. */
export const COST_CLOSED_CODES = [
    'ENTERED_IN_ERROR', 'WRONG_AMOUNT', 'WRONG_ACCOUNT', 'WRONG_METHOD', 'WRONG_DATE', 'MISSING_EVIDENCE', 'OUT_OF_DATE', 'NO_LONGER_NEEDED',
] as const;
export const closedCodesFor = (what: 'adjustment' | 'policy') =>
    COST_CLOSED_CODES.filter((c) => (what === 'adjustment' ? c !== 'WRONG_METHOD' : c !== 'WRONG_AMOUNT' && c !== 'MISSING_EVIDENCE'));

/** The accounts a policy names, in the order the form asks for them. */
export const POLICY_ACCOUNTS = ['inventoryAccount', 'costOfSalesAccount', 'receivedAccount', 'gainAccount', 'lossAccount', 'writeDownAccount'] as const;
export type PolicyAccount = (typeof POLICY_ACCOUNTS)[number];
/** Goods received and not billed are on an account no other part of the policy uses. */
export const receivedIsShared = (accounts: Readonly<Record<PolicyAccount, string>>) =>
    accounts.receivedAccount !== '' && POLICY_ACCOUNTS.some((k) => k !== 'receivedAccount' && accounts[k] === accounts.receivedAccount);

export interface PolicyGroup {
    /** Null for the policy every other item takes. */
    costClassId: string | null;
    /** Newest first. */
    policies: CostPolicyRow[];
}
/** Policies by the items they are for, the general one first; each newest first. */
export function groupPolicies(policies: readonly CostPolicyRow[]): PolicyGroup[] {
    const groups = new Map<string | null, CostPolicyRow[]>();
    for (const p of policies) groups.set(p.costClassId, [...(groups.get(p.costClassId) ?? []), p]);
    return [...groups].map(([costClassId, rows]) => ({ costClassId, policies: rows })).sort((a, b) => Number(a.costClassId !== null) - Number(b.costClassId !== null));
}

// ─── Amounts ──────────────────────────────────────────────────────────────

const typed = (text: string) => text.trim().replace(/\s+/g, '').replace(',', '.');
/** What was typed as the API takes it (`12.30`), or null when it is not such an amount. */
export function typedAmount(text: string, allow: { zero?: boolean; negative?: boolean } = {}): string | null {
    const value = typed(text);
    const minor = /^0([.]0{1,2})?$/.test(value) ? 0 : allow.negative ? parseSignedMinor(value) : parseAmountMinor(value);
    if (minor === null || (minor === 0 && !allow.zero)) return null;
    return minorAsText(minor);
}
/** Minor units of an amount `typedAmount` gave. */
export const minorOf = (amount: string): number => parseSignedMinor(amount) ?? 0;
export const sumMinor = (values: ReadonlyArray<string | number>): string => values.reduce((sum, v) => sum + BigInt(v), BigInt(0)).toString();
export const isMinus = (minor: string | number) => String(minor).startsWith('-');
/** Whether `amount` takes no more than what stands open, in its own direction. */
export function settlesAtMost(amount: string, openMinor: string): boolean {
    const [a, open] = [BigInt(minorOf(amount)), BigInt(openMinor)];
    return open < BigInt(0) ? a < BigInt(0) && a >= open : a > BigInt(0) && a <= open;
}

/** A money figure in the reader's own spelling; zero is a figure and is printed as one. */
export function valueMoney(minor: string | number, currency: string, locale: string, signed = false): string {
    const text = minorAsText(BigInt(minor));
    try {
        return new Intl.NumberFormat(locale, { style: 'currency', currency, signDisplay: signed ? 'exceptZero' : 'auto' }).format(text as `${number}`);
    } catch {
        return `${text} ${currency}`;
    }
}
/** A unit cost: at least the cents, at most six decimals. */
export function unitCostText(cost: string | null, currency: string, locale: string): string {
    if (cost === null) return '—';
    try {
        return new Intl.NumberFormat(locale, { style: 'currency', currency, minimumFractionDigits: 2, maximumFractionDigits: 6 }).format(cost as `${number}`);
    } catch {
        return `${cost} ${currency}`;
    }
}
export function quantityText(quantity: string, unitCode: string, locale: string, signed = false): string {
    return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 6, signDisplay: signed ? 'exceptZero' : 'auto' }).format(quantity as `${number}`)} ${unitCode}`;
}

/** A document reference: starts with a letter or a digit, at most 120 signs. */
export const isEvidenceRef = (text: string) => /^[\p{L}\p{N}][\p{L}\p{N} ._:/#№-]{0,119}$/u.test(text.trim());

// ─── Valuing until it is done ─────────────────────────────────────────────

/** Whether the run is asked again. A draft journal holds everything after it, and an answer that did nothing would be repeated for ever. */
export function runStanding(run: CostingRunWire): 'done' | 'journal' | 'stuck' | 'again' {
    if (run.done) return 'done';
    if (run.waitingJournalId !== null) return 'journal';
    return run.movementLines + run.entries + run.cleared + run.batchesPosted === 0 ? 'stuck' : 'again';
}

// ─── Refusals ─────────────────────────────────────────────────────────────

/** The refusals the page has its own sentence for. `NO_ANSWER` is ours: the request got no reply. */
export const STOCK_VALUE_REFUSALS = [
    'NO_ANSWER', 'ERP_PERSON_REQUIRED', 'ERP_SECRET_REFUSED', 'ERP_COMMAND_REUSED', 'ERP_FIELD_INVALID', 'ERP_BOOK_ARCHIVED', 'ERP_STOCK_COSTING_PAUSED',
    'ERP_COST_WAREHOUSE_TAKEN', 'ERP_COST_TRANSFER_OPEN', 'ERP_COST_CLASS_TAKEN', 'ERP_COST_CLASS_LIMIT', 'ERP_COST_CLASS_INACTIVE', 'ERP_ITEM_NOT_GOODS',
    'ERP_COST_ITEM_VALUED', 'ERP_COST_BEFORE_EURO', 'ERP_COST_ACCOUNTS_MIXED', 'ERP_COST_ACCOUNT_UNKNOWN', 'ERP_COST_ACCOUNT_REFUSED', 'ERP_COST_ACCOUNT_DIMENSION',
    'ERP_COST_SELF_APPROVAL', 'ERP_CONTENT_CHANGED', 'ERP_COST_DECIDED', 'ERP_COST_POLICY_TOO_EARLY', 'ERP_COST_POLICY_ACCOUNT_KEPT', 'ERP_COST_POLICY_SUPERSEDED',
    'ERP_COST_DAY_AHEAD', 'ERP_COST_NO_WEIGHT', 'ERP_COST_TOO_LARGE', 'ERP_COST_NOT_SET_UP', 'ERP_COST_STATED', 'ERP_COST_NOT_ASKED', 'ERP_COST_MIXED',
    'ERP_COST_ORDER_ACCOUNT', 'ERP_COST_WRITE_DOWN_TOO_MUCH', 'ERP_COST_WRITE_UP_TOO_MUCH', 'ERP_COST_SETTLE_TOO_MUCH', 'ERP_COST_NOT_CURRENT', 'ERP_COST_PERIOD',
    'ERP_COST_NEGATIVE', 'RULES',
] as const;
/** What the database's own rules refuse: a person can only read the page again. */
export const STOCK_VALUE_RULE_REFUSALS = [
    'ERP_COST_FIXED', 'ERP_COST_DECISION', 'ERP_COST_BOOK', 'ERP_COST_START', 'ERP_COST_STATE', 'ERP_COST_DERIVED', 'ERP_COST_POOL', 'ERP_COST_ENTRY_ORDER',
    'ERP_COST_BATCH', 'ERP_COST_POLICY', 'ERP_COST_EVENT', 'ERP_COST_OPENING', 'ERP_COST_ADJUSTMENT', 'ERP_COST_LAYER', 'ERP_COST_LAYERS', 'ERP_COST_UNBALANCED', 'ERP_COST_HOLD',
] as const;
export function stockValueRefusalKey(reason: string | null): string {
    if (reason === 'ERP_CLOSE_SELF_APPROVAL') return 'ERP_COST_SELF_APPROVAL';
    if ((STOCK_VALUE_RULE_REFUSALS as readonly string[]).includes(reason ?? '')) return 'RULES';
    return STOCK_VALUE_REFUSALS.find((r) => r === reason) ?? 'generic';
}
/** The account, day or revision a refusal is about, when the server named one. */
export function stockValueRefusalFacts(details: Readonly<Record<string, unknown>> | null) {
    const text = (key: string) => (typeof details?.[key] === 'string' ? (details[key] as string) : null);
    const day = text('day');
    return { accountCode: text('accountCode'), day: day !== null && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null, revision: typeof details?.revision === 'number' ? details.revision : null };
}
