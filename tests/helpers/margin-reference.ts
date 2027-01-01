/**
 * Margin per product and period, worked out plainly, line by line in JavaScript, to hold
 * the SQL of `AuditInventoryMarginSql.ts` to (Infleqt Audit 8a). Nothing here is clever:
 * every rule of `lib/audit-inventory/margin.ts` is written out once more, the slow way.
 */
import { fromMillionths, lineValue, toMillionths } from '@/lib/audit-datasets/kinds';
import { periodStartOf, withoutVat, type MarginCell, type MarginPeriod } from '@/lib/audit-inventory/margin';

export interface PlainSale {
    itemCode: string;
    onDate: string;
    quantity: string;
    unitPrice?: string | null;
    amount?: string | null;
    unitCost?: string | null;
    costAmount?: string | null;
    productGroup?: string | null;
    unit?: string | null;
}
export interface PlainPurchase {
    itemCode: string;
    onDate: string;
    quantity?: string | null;
    unitCost?: string | null;
    amount?: string | null;
    unit?: string | null;
}

const ZERO = BigInt(0);
const unitKey = (unit: string | null | undefined) => (unit ? unit.toLowerCase().replace(/[. \u00a0]/g, '') || null : null);
/** `n ÷ d` in whole millionths, half away from zero, for millionths in and out. */
function divide(n: bigint, d: bigint): bigint {
    const twice = n * BigInt(2);
    return (twice + (n < ZERO ? -d : d)) / (BigInt(2) * d);
}

export interface PlainItem extends Omit<MarginCell, 'startOn'> {
    code: string;
    periods: MarginCell[];
    /** Its sales (not returns) below their own cost: how many, and by how much in millionths. */
    belowLines: number;
    belowBy: bigint;
}

/** Each product, the largest revenue first, then by code in byte order, with every period it sold in. */
export function marginPlainly(sales: readonly PlainSale[], bought: readonly PlainPurchase[] | null, options: { period: MarginPeriod; vatRate: string | null; purchaseVatRate: string | null; up: string; down: string }): PlainItem[] {
    const averages = new Map<string, { q: bigint; v: bigint; units: Set<string>; unit: string | null }>();
    for (const line of bought ?? []) {
        const value = lineValue(line.amount ?? null, line.quantity ?? null, line.unitCost ?? null);
        if (line.quantity == null || toMillionths(line.quantity) <= ZERO || value === null) continue;
        const key = `${line.itemCode}\n${periodStartOf(line.onDate, options.period)}`;
        const at = averages.get(key) ?? { q: ZERO, v: ZERO, units: new Set<string>(), unit: null };
        at.q += toMillionths(line.quantity);
        at.v += value.millionths;
        const unit = unitKey(line.unit);
        if (unit !== null) {
            at.units.add(unit);
            at.unit = unit;
        }
        averages.set(key, at);
    }
    const cells = new Map<string, Map<string, { lines: number; revenueLines: number; costedLines: number; purchaseCostedLines: number; quantity: bigint; revenue: bigint; cost: bigint; belowLines: number; belowBy: bigint }>>();
    for (const line of sales) {
        const p = periodStartOf(line.onDate, options.period);
        const value = lineValue(line.amount ?? null, line.quantity, line.unitPrice ?? null);
        const revenue = value && toMillionths(withoutVat(fromMillionths(value.millionths), options.vatRate));
        const own = lineValue(line.costAmount ?? null, line.quantity, line.unitCost ?? null);
        let cost = own && own.millionths;
        let fromPurchases = false;
        const at = averages.get(`${line.itemCode}\n${p}`);
        const unit = unitKey(line.unit);
        if (cost === null && bought !== null && at && at.q > ZERO && at.units.size <= 1 && (at.unit === null || unit === null || at.unit === unit)) {
            // quantity × value × up (× 100) ÷ (purchased × down (× (100 + rate))), each in millionths: the scales cancel but one.
            const [up, down] = [toMillionths(options.up), toMillionths(options.down)];
            const vat = options.purchaseVatRate === null ? null : toMillionths(options.purchaseVatRate);
            const hundred = BigInt(100) * BigInt(1_000_000);
            const n = toMillionths(line.quantity) * at.v * up * (vat === null ? BigInt(1) : hundred);
            const d = at.q * down * (vat === null ? BigInt(1) : hundred + vat);
            cost = divide(n, d);
            fromPurchases = true;
        }
        const of = cells.get(line.itemCode) ?? new Map();
        const cell = of.get(p) ?? { lines: 0, revenueLines: 0, costedLines: 0, purchaseCostedLines: 0, quantity: ZERO, revenue: ZERO, cost: ZERO, belowLines: 0, belowBy: ZERO };
        if (toMillionths(line.quantity) > ZERO && revenue !== null && cost !== null && revenue < cost) {
            cell.belowLines += 1;
            cell.belowBy += cost - revenue;
        }
        cell.lines += 1;
        cell.quantity += toMillionths(line.quantity);
        if (revenue !== null) {
            cell.revenueLines += 1;
            cell.revenue += revenue;
        }
        if (cost !== null) {
            cell.costedLines += 1;
            cell.cost += cost;
            if (fromPurchases) cell.purchaseCostedLines += 1;
        }
        of.set(p, cell);
        cells.set(line.itemCode, of);
    }
    const figure = (c: { lines: number; revenueLines: number; costedLines: number; purchaseCostedLines: number; quantity: bigint; revenue: bigint; cost: bigint }) => ({
        lines: c.lines,
        revenueLines: c.revenueLines,
        costedLines: c.costedLines,
        purchaseCostedLines: c.purchaseCostedLines,
        quantity: fromMillionths(c.quantity),
        revenue: fromMillionths(c.revenue),
        cost: fromMillionths(c.cost),
        margin: c.revenueLines === c.lines && c.costedLines === c.lines ? fromMillionths(c.revenue - c.cost) : null,
    });
    const items = [...cells].map(([code, of]) => {
        const sum = { lines: 0, revenueLines: 0, costedLines: 0, purchaseCostedLines: 0, quantity: ZERO, revenue: ZERO, cost: ZERO };
        let [belowLines, belowBy] = [0, ZERO];
        for (const c of of.values()) {
            belowLines += c.belowLines;
            belowBy += c.belowBy;
            sum.lines += c.lines;
            sum.revenueLines += c.revenueLines;
            sum.costedLines += c.costedLines;
            sum.purchaseCostedLines += c.purchaseCostedLines;
            sum.quantity += c.quantity;
            sum.revenue += c.revenue;
            sum.cost += c.cost;
        }
        return { code, revenue: sum.revenue, item: { code, ...figure(sum), periods: [...of].sort(([a], [b]) => (a < b ? -1 : 1)).map(([startOn, c]) => ({ startOn, ...figure(c) })), belowLines, belowBy } };
    });
    items.sort((a, b) => (a.revenue === b.revenue ? (Buffer.compare(Buffer.from(a.code), Buffer.from(b.code))) : a.revenue > b.revenue ? -1 : 1));
    return items.map(({ item }) => item);
}

export interface PlainException {
    code: string;
    shortfall: string;
    belowCostLines: number | null;
    movedFromOn: string | null;
    movedToOn: string | null;
}

const abs = (n: bigint) => (n < ZERO ? -n : n);
const MILLION = BigInt(1_000_000);
const HUNDRED = BigInt(100);

/**
 * What a margin finds of the products `marginPlainly` gives, the slow way: a loss, lines below
 * their own cost, a thin margin, and the largest sharp move between two periods one after the
 * other of `spans` (their first days, in order). Each the largest shortfall first, then by code.
 */
export function exceptionsPlainly(items: readonly PlainItem[], spans: readonly string[], thresholds: { thinPercent: string; sharpPoints: string }): Record<'NEGATIVE' | 'BELOW_COST' | 'THIN' | 'SHARP_MOVE', PlainException[]> {
    const [thin, sharp] = [toMillionths(thresholds.thinPercent), toMillionths(thresholds.sharpPoints)];
    const found = { NEGATIVE: [] as PlainException[], BELOW_COST: [] as PlainException[], THIN: [] as PlainException[], SHARP_MOVE: [] as PlainException[] };
    const none = { belowCostLines: null, movedFromOn: null, movedToOn: null };
    for (const item of items) {
        if (item.margin !== null) {
            const [r, m] = [toMillionths(item.revenue), toMillionths(item.margin)];
            if (m < ZERO) found.NEGATIVE.push({ code: item.code, shortfall: fromMillionths(-m), ...none });
            else if (r > ZERO && m * HUNDRED * MILLION < thin * r) found.THIN.push({ code: item.code, shortfall: fromMillionths(divide(thin * r - m * HUNDRED * MILLION, HUNDRED * MILLION)), ...none });
        }
        if (item.belowLines > 0) found.BELOW_COST.push({ code: item.code, shortfall: fromMillionths(item.belowBy), ...none, belowCostLines: item.belowLines });
        const cellAt = new Map(item.periods.map((cell) => [cell.startOn, cell]));
        let best: null | { fromOn: string; toOn: string; n: bigint; d: bigint; shortfall: bigint } = null;
        for (let i = 1; i < spans.length; i++) {
            const [before, after] = [cellAt.get(spans[i - 1]!), cellAt.get(spans[i]!)];
            if (!before || !after || before.margin === null || after.margin === null) continue;
            const [r1, m1, r2, m2] = [toMillionths(before.revenue), toMillionths(before.margin), toMillionths(after.revenue), toMillionths(after.margin)];
            if (r1 <= ZERO || r2 <= ZERO) continue;
            const n = abs(m2 * r1 - m1 * r2);
            if (n * HUNDRED * MILLION < sharp * r1 * r2) continue;
            const d = r1 * r2;
            // The largest move, the earlier pair on a tie: n/d against best.n/best.d.
            if (best === null || n * best.d > best.n * d) best = { fromOn: spans[i - 1]!, toOn: spans[i]!, n, d, shortfall: m2 - divide(m1 * r2, r1) };
        }
        if (best) found.SHARP_MOVE.push({ code: item.code, shortfall: fromMillionths(best.shortfall), belowCostLines: null, movedFromOn: best.fromOn, movedToOn: best.toOn });
    }
    const order = (a: PlainException, b: PlainException) => {
        const [x, y] = [abs(toMillionths(a.shortfall)), abs(toMillionths(b.shortfall))];
        return x === y ? Buffer.compare(Buffer.from(a.code), Buffer.from(b.code)) : x > y ? -1 : 1;
    };
    for (const list of Object.values(found)) list.sort(order);
    return found;
}
