/**
 * Valuing stock movements, bills and stated costs one after another
 * (Inflect Business P26.1). `StockValuing` is given what the database holds
 * about the pools it will touch, and writes down the entries, layers and holds
 * that follow; the caller stores them. It reads nothing and decides everything,
 * so each accounting rule can be tested without a database.
 *
 * What cannot be valued yet is HELD, and everything after it in the same pool
 * waits behind it, because an average or an oldest layer is only right in
 * order. Other pools carry on.
 */
import { ERP_MAX_MINOR } from '../ledger';
import {
    applyChange, changeMethod, emptyPool, firstDayThatCovers, heldInLayers, heldOfOrder, issue, presentWorth, proportion, receive, revalue, shareStillHeld, slice, undo,
    type CostPool, type LayerMove, type NewLayer, type PoolChange, type TailDay,
} from './engine';
import type { ErpCostHoldCode, ErpCostMethod, ErpValueEffect, ErpValueRole } from './contract';
import type { StockMovementKind, StockSourceKind } from '../stock';

const ZERO = BigInt(0);

export type PolicyRole = Exclude<ErpValueRole, 'TRANSIT' | 'OTHER'>;

export interface PolicyFact {
    id: string;
    revision: number;
    /** `null`: every item no class policy names. */
    costClassId: string | null;
    effectiveFrom: string;
    method: ErpCostMethod;
    accounts: Readonly<Record<PolicyRole, string>>;
}

export interface PoolFact extends CostPool {
    id: string;
    warehouseId: string;
    itemId: string;
    policyId: string;
}

export interface PeriodFact {
    startsOn: string;
    endsOn: string;
    open: boolean;
}

/** One line of the stock journal, or one opening quantity (`lineId` is `null`). */
export interface StockLine {
    lineId: string | null;
    movementNumber: number;
    lineNo: number;
    kind: StockMovementKind;
    sourceKind: StockSourceKind;
    warehouseId: string;
    itemId: string;
    quantity: bigint;
    occurredDay: string;
    /** The order, sales or transfer line it answers. */
    sourceLineId: string | null;
    reversesLineId: string | null;
}

export interface StatedCost {
    adjustmentLineId: string;
    amountMinor: number;
    otherAccount: string | null;
}

export interface WaitingLine extends StockLine {
    holdId: string;
    code: ErpCostHoldCode;
    stated: StatedCost | null;
}

export interface OrderLineFact {
    currency: string;
    netMinor: number;
    baseQuantity: bigint;
    /** Every journal line that answers it, valued or not. */
    journal: { movementNumber: number; lineNo: number; quantity: bigint }[];
    /** What its receipts, less what went back, were booked at as received and not billed. */
    accruedQuantity: bigint;
    accruedMinor: number;
}

/** What a line's earlier entries left to give back. */
interface Goods {
    purchaseOrderLineId: string | null;
    acquiredDay: string;
    quantity: bigint;
    valueMinor: number;
}

export interface TransferFact {
    /** What left, oldest first. */
    goods: Goods[];
    outQuantity: bigint;
    inQuantity: bigint;
}

export interface BookedEntry {
    id: string;
    effect: ErpValueEffect;
    quantityDelta: bigint;
    valueDeltaMinor: number;
    writtenDownDelta: number;
    purchaseOrderLineId: string | null;
    salesOrderLineId: string | null;
    lines: readonly EntryLine[];
    moves: readonly LayerMove[];
}

export interface EntryLine {
    role: ErpValueRole;
    accountCode: string;
    amountMinor: number;
}

export interface EntryRefs {
    movementLineId?: string;
    movementNumber?: number;
    undoesEntryId?: string;
    purchaseOrderLineId?: string;
    salesOrderLineId?: string;
    transferLineId?: string;
    billMatchLineId?: string;
    adjustmentLineId?: string;
}

export interface EntryDraft extends EntryRefs {
    id: string;
    entryNo: number;
    poolId: string;
    warehouseId: string;
    itemId: string;
    policyId: string;
    effect: ErpValueEffect;
    quantityDelta: bigint;
    valueDeltaMinor: number;
    writtenDownDelta: number;
    entryDay: string;
    occurredDay: string;
    lines: EntryLine[];
    created: PoolChange['created'];
    moves: LayerMove[];
}

export interface CostingFacts {
    lastEntryNo: number;
    policies: readonly PolicyFact[];
    /** The class of each item that has one. */
    classOfItem: ReadonlyMap<string, string>;
    periods: readonly PeriodFact[];
    pools: readonly PoolFact[];
    /** Per pool, what each later day did, oldest first. */
    tails: ReadonlyMap<string, readonly TailDay[]>;
    /** Pools with something waiting. */
    waitingPools: ReadonlySet<string>;
    /** Order, sales and transfer lines with goods out that are not valued yet: source line to journal lines. */
    waitingSources: ReadonlyMap<string, readonly string[]>;
    orders: ReadonlyMap<string, OrderLineFact>;
    /** What a sales order line's goods cost, less what came back. */
    sales: ReadonlyMap<string, { quantity: bigint; costMinor: number }>;
    transfers: ReadonlyMap<string, TransferFact>;
    /** The entries of journal lines that something here undoes. */
    originals: ReadonlyMap<string, BookedEntry>;
    newId: () => string;
}

/** No month on or after the day is open. A movement is held before this; anything else is refused. */
export class NoOpenMonth extends Error {
    constructor(readonly day: string) {
        super('No open month.');
    }
}

export const poolKey = (warehouseId: string, itemId: string) => `${warehouseId}|${itemId}`;

/** A later start day first decides between two policies of one scope, then the later revision. */
const byStart = (a: PolicyFact, b: PolicyFact) => (a.effectiveFrom === b.effectiveFrom ? a.revision - b.revision : a.effectiveFrom < b.effectiveFrom ? -1 : 1);

const sameAccounts = (a: PolicyFact, b: PolicyFact) => a.accounts.INVENTORY === b.accounts.INVENTORY && a.accounts.RECEIVED === b.accounts.RECEIVED;

/**
 * The policy in force for an item on a day: its class's, else the general one.
 * Before a class's own policy starts the general one holds, unless it keeps
 * goods in other accounts: valued stock never changes those, so such a class is
 * on its own policy from the first day. Before the first policy, the first.
 */
export function policyFor(policies: readonly PolicyFact[], costClassId: string | null, day: string): PolicyFact | null {
    const [own, general] = [costClassId, null].map((scope) => policies.filter((p) => p.costClassId === scope).sort(byStart));
    const started = (list: PolicyFact[]) => list.filter((p) => p.effectiveFrom <= day).pop() ?? null;
    const now = started(general);
    if (own.length === 0) return now ?? general[0] ?? null;
    return started(own) ?? (now !== null && sameAccounts(now, own[0]) ? now : own[0]);
}

/** Whether goods on `current` go on to `next`: from the general policy to their class's, or to a later one of the same scope. */
const follows = (next: PolicyFact, current: PolicyFact) =>
    next.costClassId === current.costClassId ? byStart(next, current) > 0 : current.costClassId === null;

type Plan = { effect: ErpValueEffect; change: PoolChange; lines: EntryLine[]; refs: EntryRefs };
type Outcome = Plan | { hold: ErpCostHoldCode };

export class StockValuing {
    readonly newPools: PoolFact[] = [];
    readonly entries: EntryDraft[] = [];
    readonly holds: { line: StockLine; code: ErpCostHoldCode }[] = [];
    readonly recoded: { holdId: string; code: ErpCostHoldCode }[] = [];
    readonly cleared: { holdId: string; entryId: string }[] = [];

    private entryNo: number;
    private readonly pools = new Map<string, PoolFact>();
    private readonly tails = new Map<string, TailDay[]>();
    private readonly waitingPools: Set<string>;
    private readonly waitingSources = new Map<string, Set<string>>();
    private readonly orders = new Map<string, OrderLineFact>();
    private readonly sales = new Map<string, { quantity: bigint; costMinor: number }>();
    private readonly transfers = new Map<string, TransferFact>();
    private readonly originals: Map<string, BookedEntry>;
    private readonly policyById: ReadonlyMap<string, PolicyFact>;

    constructor(private readonly facts: CostingFacts) {
        this.entryNo = facts.lastEntryNo;
        for (const p of facts.pools) this.pools.set(poolKey(p.warehouseId, p.itemId), p);
        for (const [id, tail] of facts.tails) this.tails.set(id, [...tail]);
        this.waitingPools = new Set(facts.waitingPools);
        for (const [source, lines] of facts.waitingSources) this.waitingSources.set(source, new Set(lines));
        for (const [id, o] of facts.orders) this.orders.set(id, { ...o });
        for (const [id, s] of facts.sales) this.sales.set(id, { ...s });
        for (const [id, t] of facts.transfers) this.transfers.set(id, { ...t, goods: t.goods.map((g) => ({ ...g })) });
        this.originals = new Map(facts.originals);
        this.policyById = new Map(facts.policies.map((p) => [p.id, p]));
    }

    /** What one pool holds now, or `null` where nothing was ever valued. */
    poolOf(warehouseId: string, itemId: string): Readonly<PoolFact> | null {
        return this.pools.get(poolKey(warehouseId, itemId)) ?? null;
    }

    isWaiting(warehouseId: string, itemId: string): boolean {
        return this.waitingPools.has(poolKey(warehouseId, itemId));
    }

    /** Value new journal lines, in order. What cannot be valued is held. */
    valueFresh(lines: readonly StockLine[]): void {
        for (const line of lines) {
            const key = poolKey(line.warehouseId, line.itemId);
            const outcome: Outcome = this.waitingPools.has(key) ? { hold: 'BEHIND' } : this.decide(line, null);
            if ('hold' in outcome) {
                this.holds.push({ line, code: outcome.hold });
                this.waitingPools.add(key);
                this.markWaiting(line, true);
            } else {
                this.book(line.warehouseId, line.itemId, line.occurredDay, outcome);
            }
        }
    }

    /**
     * Try what waits again, in order. `first` names, per pool, the line that
     * everything else in the pool waits behind.
     */
    valueWaiting(lines: readonly WaitingLine[], first: ReadonlyMap<string, string>): void {
        const stuck = new Set<string>();
        const reached = new Set<string>();
        for (const line of lines) {
            const key = poolKey(line.warehouseId, line.itemId);
            if (!reached.has(key)) {
                reached.add(key);
                if (first.get(key) !== line.holdId) stuck.add(key);
            }
            if (stuck.has(key)) continue;
            const outcome = this.decide(line, line.stated);
            if ('hold' in outcome) {
                stuck.add(key);
                if (outcome.hold !== line.code) this.recoded.push({ holdId: line.holdId, code: outcome.hold });
                continue;
            }
            this.markWaiting(line, false);
            this.cleared.push({ holdId: line.holdId, entryId: this.book(line.warehouseId, line.itemId, line.occurredDay, outcome).id });
        }
    }

    // ── What each movement does ────────────────────────────────────────────

    private decide(line: StockLine, stated: StatedCost | null): Outcome {
        if (line.lineId === null && !stated) return { hold: 'OPENING_COST' };
        if (!this.facts.periods.some((p) => p.open && p.endsOn >= line.occurredDay)) return { hold: 'NO_OPEN_MONTH' };
        const policy = this.settlePolicy(line.warehouseId, line.itemId, line.occurredDay);
        if (!policy) return { hold: 'NO_POLICY' };
        const pool = this.poolFor(line.warehouseId, line.itemId, policy);
        const outcome = this.plan(line, stated, pool, policy);
        if ('hold' in outcome) return outcome;
        if (pool.valueMinor + outcome.change.valueDeltaMinor > ERP_MAX_MINOR) return { hold: 'VALUE_TOO_LARGE' };
        return outcome;
    }

    private plan(line: StockLine, stated: StatedCost | null, pool: PoolFact, policy: PolicyFact): Outcome {
        const refs: EntryRefs = line.lineId === null ? {} : { movementLineId: line.lineId, movementNumber: line.movementNumber };
        const source = line.sourceLineId ?? undefined;
        const role = (r: PolicyRole, amountMinor: number): EntryLine => ({ role: r, accountCode: policy.accounts[r], amountMinor });
        const quantity = line.quantity < ZERO ? -line.quantity : line.quantity;
        const arrives = (effect: ErpValueEffect, valueMinor: number, from: EntryLine[], more: EntryRefs = {}, orderLine: string | null = null): Plan => ({
            effect,
            change: receive(pool, [{ id: this.facts.newId(), purchaseOrderLineId: orderLine, acquiredDay: line.occurredDay, quantity, valueMinor }]),
            lines: [role('INVENTORY', valueMinor), ...from],
            refs: { ...refs, ...more },
        });
        if (stated) {
            const effect = line.lineId === null ? 'OPENING' : line.kind === 'RECEIPT' ? 'RECEIPT' : line.kind === 'CORRECTION' ? 'COUNT_GAIN' : 'CUSTOMER_RETURN';
            const own: PolicyRole = effect === 'COUNT_GAIN' ? 'GAIN' : effect === 'CUSTOMER_RETURN' ? 'COST_OF_SALES' : 'RECEIVED';
            const from: EntryLine = stated.otherAccount === null ? role(own, -stated.amountMinor) : { role: 'OTHER', accountCode: stated.otherAccount, amountMinor: -stated.amountMinor };
            const named = effect === 'RECEIPT' ? { purchaseOrderLineId: line.sourceKind === 'PURCHASE_ORDER' ? source : undefined } : effect === 'CUSTOMER_RETURN' ? { salesOrderLineId: source } : {};
            return arrives(effect, stated.amountMinor, [from], { ...named, adjustmentLineId: stated.adjustmentLineId }, named.purchaseOrderLineId ?? null);
        }
        const order = line.sourceKind === 'PURCHASE_ORDER' || line.reversesLineId !== null ? this.orders.get(source ?? '') : undefined;

        switch (line.kind) {
            case 'RECEIPT': {
                if (!order) return { hold: 'COST_UNKNOWN' };
                if (order.currency !== 'EUR') return { hold: 'OTHER_CURRENCY' };
                const before = receivedBefore(order, line);
                const value = slice(order.netMinor, before, before + quantity, order.baseQuantity);
                return arrives('RECEIPT', value, [role('RECEIVED', -value)], { purchaseOrderLineId: source }, source ?? null);
            }
            case 'DISPATCH': {
                const change = issue(pool, quantity);
                return { effect: 'ISSUE', change, lines: [role('INVENTORY', change.valueDeltaMinor), role('COST_OF_SALES', -change.valueDeltaMinor)], refs: { ...refs, salesOrderLineId: source } };
            }
            case 'CUSTOMER_RETURN':
            case 'UNDELIVERED_RETURN': {
                const sold = this.sales.get(source ?? '');
                if (!sold || sold.quantity < quantity) return { hold: this.waits(source) ? 'SALE_NOT_COSTED' : 'COST_UNKNOWN' };
                const value = Math.max(0, proportion(sold.costMinor, quantity, sold.quantity));
                return arrives('CUSTOMER_RETURN', value, [role('COST_OF_SALES', -value)], { salesOrderLineId: source });
            }
            case 'SUPPLIER_RETURN':
                return this.backToSupplier(line, order, pool, policy, { ...refs, purchaseOrderLineId: order ? source : undefined });
            case 'TRANSFER_OUT': {
                const change = issue(pool, quantity);
                return {
                    effect: 'TRANSFER_OUT', change, refs: { ...refs, transferLineId: source },
                    lines: [role('INVENTORY', change.valueDeltaMinor), { role: 'TRANSIT', accountCode: policy.accounts.INVENTORY, amountMinor: -change.valueDeltaMinor }],
                };
            }
            case 'TRANSFER_IN': {
                const sent = this.transfers.get(source ?? '');
                if (!sent || this.waits(source) || sent.outQuantity - sent.inQuantity < quantity) return { hold: 'TRANSFER_NOT_COSTED' };
                const goods = arrivingGoods(sent, quantity, this.facts.newId);
                const value = goods.reduce((sum, g) => sum + g.valueMinor, 0);
                return {
                    effect: 'TRANSFER_IN', change: receive(pool, goods), refs: { ...refs, transferLineId: source },
                    lines: [role('INVENTORY', value), { role: 'TRANSIT', accountCode: policy.accounts.INVENTORY, amountMinor: -value }],
                };
            }
            case 'CORRECTION':
                return line.reversesLineId !== null ? this.undoing(line, order, pool, policy, refs) : this.counted(line, pool, policy, refs);
            default:
                // Moving goods between shelves changes no cost, and is never asked about.
                return { hold: 'COST_UNKNOWN' };
        }
    }

    /** Goods found or missing. */
    private counted(line: StockLine, pool: PoolFact, policy: PolicyFact, refs: EntryRefs): Outcome {
        const inventory = policy.accounts.INVENTORY;
        if (line.quantity > ZERO) {
            const value = presentWorth(pool, line.quantity);
            if (value === null) return { hold: 'COST_UNKNOWN' };
            return {
                effect: 'COUNT_GAIN', refs,
                change: receive(pool, [{ id: this.facts.newId(), purchaseOrderLineId: null, acquiredDay: line.occurredDay, quantity: line.quantity, valueMinor: value }]),
                lines: [{ role: 'INVENTORY', accountCode: inventory, amountMinor: value }, { role: 'GAIN', accountCode: policy.accounts.GAIN, amountMinor: -value }],
            };
        }
        const change = issue(pool, -line.quantity);
        return {
            effect: 'COUNT_LOSS', change, refs,
            lines: [{ role: 'INVENTORY', accountCode: inventory, amountMinor: change.valueDeltaMinor }, { role: 'LOSS', accountCode: policy.accounts.LOSS, amountMinor: -change.valueDeltaMinor }],
        };
    }

    /** Goods sent back: what is owed falls by the order's price, stock by what the goods are worth now. */
    private backToSupplier(line: StockLine, order: OrderLineFact | undefined, pool: PoolFact, policy: PolicyFact, refs: EntryRefs): Plan {
        const quantity = -line.quantity;
        const change = issue(pool, quantity, refs.purchaseOrderLineId ? { purchaseOrderLineId: refs.purchaseOrderLineId } : undefined);
        const owed = order ? this.owedFor(order, line, -quantity) : null;
        return {
            effect: 'SUPPLIER_RETURN', change, refs,
            lines: balanced(policy, change.valueDeltaMinor, [{ role: 'RECEIVED', accountCode: policy.accounts.RECEIVED, amountMinor: owed === null ? -change.valueDeltaMinor : -owed }]),
        };
    }

    /** What an order line's units are booked at as owed: positive where goods arrive, negative where they leave. */
    private owedFor(order: OrderLineFact, line: StockLine, quantity: bigint): number | null {
        if (order.currency === 'EUR') {
            const before = receivedBefore(order, line);
            return slice(order.netMinor, before, before + quantity, order.baseQuantity);
        }
        const units = quantity < ZERO ? -quantity : quantity;
        if (order.accruedQuantity < units) return null;
        return proportion(order.accruedMinor, quantity, order.accruedQuantity);
    }

    private undoing(line: StockLine, order: OrderLineFact | undefined, pool: PoolFact, policy: PolicyFact, refs: EntryRefs): Outcome {
        const original = this.originals.get(line.reversesLineId as string);
        if (!original) {
            // What it undoes was before the opening count: goods found or missing, or sent back to their supplier.
            return order && line.quantity < ZERO
                ? this.backToSupplier(line, order, pool, policy, { ...refs, purchaseOrderLineId: line.sourceLineId ?? undefined })
                : this.counted(line, pool, policy, refs);
        }
        const { change } = undo(pool, original, { id: this.facts.newId(), acquiredDay: line.occurredDay });
        const orderLine = original.purchaseOrderLineId ?? undefined;
        const owed = orderLine && order && original.lines.some((l) => l.role === 'RECEIVED') ? this.owedFor(order, line, line.quantity) : null;
        const others = original.lines.filter((l) => l.role !== 'INVENTORY').map((l) => ({ ...l, amountMinor: -l.amountMinor || 0 }));
        const back = owed === null
            ? others
            : [...others.filter((l) => l.role !== 'RECEIVED' && l.role !== 'COST_OF_SALES'), { role: 'RECEIVED' as const, accountCode: policy.accounts.RECEIVED, amountMinor: -owed || 0 }];
        return {
            effect: 'UNDO', change,
            lines: balanced(policy, change.valueDeltaMinor, back),
            refs: { ...refs, undoesEntryId: original.id, purchaseOrderLineId: orderLine, salesOrderLineId: original.salesOrderLineId ?? undefined },
        };
    }

    // ── Value with no goods moving ─────────────────────────────────────────

    /**
     * A price difference or a late cost of goods received: the part of them
     * still here goes on the stock, the part moved to another warehouse goes
     * on that one's, and the part sold is a cost of sales.
     */
    lateCost(input: {
        effect: 'BILL_VARIANCE' | 'LANDED_COST';
        warehouseId: string;
        itemId: string;
        /** Warehouses the goods were moved to since, in order. */
        movedTo: readonly string[];
        received: bigint;
        amountMinor: number;
        occurredDay: string;
        purchaseOrderLineId: string | null;
        /** The layers of these goods where they came in, when they are known one by one. */
        layerIds?: ReadonlySet<string>;
        from: { role: ErpValueRole; accountCode?: string };
        refs: EntryRefs;
    }): EntryDraft[] {
        const policy = this.settlePolicy(input.warehouseId, input.itemId, input.occurredDay) as PolicyFact;
        const pool = this.poolFor(input.warehouseId, input.itemId, policy);
        const others = input.movedTo.map((w) => this.pools.get(poolKey(w, input.itemId))).filter((p): p is PoolFact => p !== undefined);
        const share = shareStillHeld(input.amountMinor, input.received, input.layerIds ? heldInLayers(pool, input.layerIds) : heldOfOrder(pool, input.purchaseOrderLineId), others.map((p) => heldOfOrder(p, input.purchaseOrderLineId)));
        const within = (p: PoolFact, amount: number) => Math.max(-p.valueMinor || 0, Math.min(amount, ERP_MAX_MINOR - p.valueMinor));
        const only = input.purchaseOrderLineId ? { purchaseOrderLineId: input.purchaseOrderLineId } : undefined;
        const made: EntryDraft[] = [];
        const put = (p: PoolFact, stock: number, sold: number) => {
            const own = this.policyById.get(p.policyId) as PolicyFact;
            const accountCode = input.from.accountCode ?? own.accounts[input.from.role as PolicyRole];
            made.push(this.book(p.warehouseId, p.itemId, input.occurredDay, {
                effect: input.effect, change: revalue(p, stock, p === pool && input.layerIds ? { layerIds: input.layerIds } : only), refs: { ...input.refs, ...(input.purchaseOrderLineId ? { purchaseOrderLineId: input.purchaseOrderLineId } : {}) },
                lines: [
                    { role: 'INVENTORY', accountCode: own.accounts.INVENTORY, amountMinor: stock },
                    { role: 'COST_OF_SALES', accountCode: own.accounts.COST_OF_SALES, amountMinor: sold },
                    { role: input.from.role, accountCode, amountMinor: -(stock + sold) || 0 },
                ],
            }));
        };
        let sold = share.soldMinor;
        others.forEach((p, index) => {
            const stock = this.isWaiting(p.warehouseId, p.itemId) ? 0 : within(p, share.elsewhereMinor[index]);
            sold += share.elsewhereMinor[index] - stock;
            if (stock !== 0) put(p, stock, 0);
        });
        const here = within(pool, share.hereMinor);
        sold += share.hereMinor - here;
        if (here !== 0 || sold !== 0) put(pool, here, sold);
        return made;
    }

    /** An entry that moves value between accounts, with none or all of it on the stock. */
    valueOnly(input: {
        effect: 'BILL_CLEARING' | 'BILL_UNDONE' | 'WRITE_DOWN' | 'WRITE_UP' | 'SETTLEMENT';
        warehouseId: string;
        itemId: string;
        occurredDay: string;
        stockMinor: number;
        lines: readonly { role: ErpValueRole; accountCode?: string; amountMinor: number }[];
        refs: EntryRefs;
    }): EntryDraft {
        const policy = this.settlePolicy(input.warehouseId, input.itemId, input.occurredDay) as PolicyFact;
        const pool = this.poolFor(input.warehouseId, input.itemId, policy);
        const writtenDownDelta = input.effect === 'WRITE_DOWN' || input.effect === 'WRITE_UP' ? -input.stockMinor || 0 : 0;
        return this.book(input.warehouseId, input.itemId, input.occurredDay, {
            effect: input.effect,
            change: { ...revalue(pool, input.stockMinor), writtenDownDelta },
            lines: [
                { role: 'INVENTORY', accountCode: policy.accounts.INVENTORY, amountMinor: input.stockMinor },
                ...input.lines.map((l) => ({ role: l.role, accountCode: l.accountCode ?? policy.accounts[l.role as PolicyRole], amountMinor: l.amountMinor })),
            ],
            refs: input.refs,
        });
    }

    // ── Keeping the books of it ────────────────────────────────────────────

    /** The pool's policy for the day, moving the pool to a newer one first. `null`: no policy names the item. */
    private settlePolicy(warehouseId: string, itemId: string, day: string): PolicyFact | null {
        const inForce = policyFor(this.facts.policies, this.facts.classOfItem.get(itemId) ?? null, day);
        const pool = this.pools.get(poolKey(warehouseId, itemId));
        if (!pool) return inForce;
        const current = this.policyById.get(pool.policyId) as PolicyFact;
        // A late movement of an earlier policy's day stays with the pool's present one.
        if (!inForce || !follows(inForce, current) || inForce.effectiveFrom > day || inForce.accounts.INVENTORY !== current.accounts.INVENTORY) return current;
        const change = changeMethod(pool, inForce.method, { id: this.facts.newId(), acquiredDay: day });
        this.write(pool, day, { effect: 'METHOD_CHANGE', change, lines: [], refs: {} }, inForce);
        return inForce;
    }

    private poolFor(warehouseId: string, itemId: string, policy: PolicyFact): PoolFact {
        const key = poolKey(warehouseId, itemId);
        const known = this.pools.get(key);
        if (known) return known;
        const made: PoolFact = { ...emptyPool(policy.method), id: this.facts.newId(), warehouseId, itemId, policyId: policy.id };
        this.pools.set(key, made);
        this.newPools.push({ ...made });
        return made;
    }

    private book(warehouseId: string, itemId: string, occurredDay: string, plan: Plan): EntryDraft {
        const pool = this.pools.get(poolKey(warehouseId, itemId)) as PoolFact;
        return this.write(pool, occurredDay, plan, this.policyById.get(pool.policyId) as PolicyFact);
    }

    private write(pool: PoolFact, occurredDay: string, plan: Plan, policy: PolicyFact): EntryDraft {
        const { change } = plan;
        const tail = this.tails.get(pool.id) ?? [];
        const entryDay = this.dayFor(pool, tail, occurredDay, change);
        this.entryNo += 1;
        const entry: EntryDraft = {
            ...plan.refs, id: this.facts.newId(), entryNo: this.entryNo, poolId: pool.id, warehouseId: pool.warehouseId, itemId: pool.itemId, policyId: policy.id,
            effect: plan.effect, quantityDelta: change.quantityDelta, valueDeltaMinor: change.valueDeltaMinor, writtenDownDelta: change.writtenDownDelta,
            entryDay, occurredDay, lines: merged(plan.lines), created: change.created, moves: change.moves.filter((m) => m.quantityDelta !== ZERO || m.valueDeltaMinor !== 0),
        };
        this.entries.push(entry);
        const before = pool.layers.map((l) => ({ ...l }));
        Object.assign(pool, applyChange({ ...pool, method: plan.effect === 'METHOD_CHANGE' ? policy.method : pool.method }, change), { policyId: policy.id });
        this.tails.set(pool.id, withDay(tail, entryDay, change));
        this.remember(entry, before, pool);
        return entry;
    }

    private dayFor(pool: PoolFact, tail: readonly TailDay[], occurredDay: string, change: PoolChange): string {
        let day = occurredDay;
        for (;;) {
            const open = this.openFrom(day);
            const covered = firstDayThatCovers(pool, tail, open, change) as string;
            if (covered === open) return open;
            day = covered;
        }
    }

    /** The day itself where its month is open, else the first day of the next open month. */
    private openFrom(day: string): string {
        const periods = this.facts.periods.filter((p) => p.open && p.endsOn >= day);
        if (periods.length === 0) throw new NoOpenMonth(day);
        const first = periods.reduce((a, b) => (a.startsOn <= b.startsOn ? a : b)).startsOn;
        return first > day ? first : day;
    }

    /** What later lines of this same run will ask about this entry. */
    private remember(entry: EntryDraft, before: readonly PoolFact['layers'][number][], pool: PoolFact): void {
        if (entry.movementLineId) {
            this.originals.set(entry.movementLineId, { ...entry, purchaseOrderLineId: entry.purchaseOrderLineId ?? null, salesOrderLineId: entry.salesOrderLineId ?? null });
        }
        if (entry.salesOrderLineId && entry.quantityDelta !== ZERO) {
            const sold = this.sales.get(entry.salesOrderLineId) ?? { quantity: ZERO, costMinor: 0 };
            this.sales.set(entry.salesOrderLineId, { quantity: sold.quantity - entry.quantityDelta, costMinor: sold.costMinor - entry.valueDeltaMinor });
        }
        const order = entry.purchaseOrderLineId ? this.orders.get(entry.purchaseOrderLineId) : undefined;
        if (order && entry.quantityDelta !== ZERO) {
            order.accruedQuantity += entry.quantityDelta;
            order.accruedMinor -= entry.lines.filter((l) => l.role === 'RECEIVED').reduce((sum, l) => sum + l.amountMinor, 0);
        }
        if (entry.effect === 'TRANSFER_OUT' && entry.transferLineId) {
            const sent = this.transfers.get(entry.transferLineId) ?? { outQuantity: ZERO, goods: [], inQuantity: ZERO };
            sent.outQuantity -= entry.quantityDelta;
            sent.goods.push(...sentGoods(entry, new Map([...before, ...pool.layers].map((l) => [l.id, l]))));
            this.transfers.set(entry.transferLineId, sent);
        }
        if (entry.effect === 'TRANSFER_IN' && entry.transferLineId) {
            (this.transfers.get(entry.transferLineId) as TransferFact).inQuantity += entry.quantityDelta;
        }
    }

    private waits(sourceLineId: string | undefined): boolean {
        return sourceLineId !== undefined && (this.waitingSources.get(sourceLineId)?.size ?? 0) > 0;
    }

    private markWaiting(line: StockLine, waiting: boolean): void {
        if (line.sourceLineId === null || line.lineId === null || line.quantity > ZERO) return;
        const lines = this.waitingSources.get(line.sourceLineId) ?? new Set<string>();
        if (waiting) lines.add(line.lineId);
        else lines.delete(line.lineId);
        this.waitingSources.set(line.sourceLineId, lines);
    }
}

/** The goods a transfer's entry sent, with the days they were acquired. */
export function sentGoods(
    entry: { quantityDelta: bigint; valueDeltaMinor: number; occurredDay: string; moves: readonly LayerMove[] },
    layers: ReadonlyMap<string, { purchaseOrderLineId: string | null; acquiredDay: string }>,
): Goods[] {
    if (entry.moves.length === 0) return [{ purchaseOrderLineId: null, acquiredDay: entry.occurredDay, quantity: -entry.quantityDelta, valueMinor: -entry.valueDeltaMinor || 0 }];
    return entry.moves.map((m) => {
        const layer = layers.get(m.layerId);
        return { purchaseOrderLineId: layer?.purchaseOrderLineId ?? null, acquiredDay: layer?.acquiredDay ?? entry.occurredDay, quantity: -m.quantityDelta, valueMinor: -m.valueDeltaMinor || 0 };
    });
}

/** The next units of a transfer, oldest first, each worth its part of what left. */
function arrivingGoods(sent: TransferFact, quantity: bigint, newId: () => string): NewLayer[] {
    let skip = sent.inQuantity;
    let left = quantity;
    const arriving: NewLayer[] = [];
    for (const g of sent.goods) {
        const passed = skip < g.quantity ? skip : g.quantity;
        const taken = left < g.quantity - passed ? left : g.quantity - passed;
        skip -= passed;
        left -= taken;
        if (taken > ZERO) arriving.push({ ...g, id: newId(), quantity: taken, valueMinor: slice(g.valueMinor, passed, passed + taken, g.quantity) });
    }
    return arriving;
}

/** What had been received on an order line, less what went back, before one journal line. */
function receivedBefore(order: OrderLineFact, line: StockLine): bigint {
    return order.journal
        .filter((j) => j.movementNumber < line.movementNumber || (j.movementNumber === line.movementNumber && j.lineNo < line.lineNo))
        .reduce((sum, j) => sum + j.quantity, ZERO);
}

/** The stock line, the lines named, and what is left between them as a cost of sales. */
function balanced(policy: PolicyFact, stockMinor: number, others: readonly EntryLine[]): EntryLine[] {
    const rest = stockMinor + others.reduce((sum, l) => sum + l.amountMinor, 0);
    return [
        { role: 'INVENTORY', accountCode: policy.accounts.INVENTORY, amountMinor: stockMinor },
        ...others,
        { role: 'COST_OF_SALES', accountCode: policy.accounts.COST_OF_SALES, amountMinor: -rest || 0 },
    ];
}

/** One line for each role and account, in the order first named, with no empty ones. */
function merged(lines: readonly EntryLine[]): EntryLine[] {
    const byKey = new Map<string, EntryLine>();
    for (const l of lines) {
        const key = `${l.role}|${l.accountCode}`;
        const known = byKey.get(key);
        if (known) known.amountMinor += l.amountMinor;
        else byKey.set(key, { ...l });
    }
    return [...byKey.values()].filter((l) => l.amountMinor !== 0);
}

function withDay(tail: readonly TailDay[], day: string, change: PoolChange): TailDay[] {
    const at = tail.findIndex((t) => t.day >= day);
    const delta = { day, quantityDelta: change.quantityDelta, valueDeltaMinor: change.valueDeltaMinor };
    if (at === -1) return [...tail, delta];
    if (tail[at].day > day) return [...tail.slice(0, at), delta, ...tail.slice(at)];
    const same = tail[at];
    return [...tail.slice(0, at), { day, quantityDelta: same.quantityDelta + delta.quantityDelta, valueDeltaMinor: same.valueDeltaMinor + delta.valueDeltaMinor }, ...tail.slice(at + 1)];
}
