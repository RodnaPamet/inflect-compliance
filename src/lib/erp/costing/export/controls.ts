/**
 * The figures that prove a file whole (Inflect Business P26.3): its rows, its
 * controls, and the ties between the files. The writer and the verifier both
 * count them from the cells as they stand in the file, a row at a time.
 *
 * A total across units of measure means nothing as a quantity. It is a check
 * that no row was lost or changed, and nothing else.
 *
 * @module lib/erp/costing/export/controls
 */
import { minorAsText } from '../../ledger';
import { formatQuantity, QUANTITY_SCALE, tryQuantity } from '../../quantity';
import { columnAt, STOCK_EXPORT_KINDS, type StockExportKind } from './contract';

const ZERO = BigInt(0);

/**
 * A whole quantity is a JSON number, as the format's first sample has it. One
 * with decimals, or too large for a number to hold, is decimal text, so no
 * reader's floating point ever changes it.
 */
export type ControlQuantity = number | string;
export type ExportControls = Record<string, ControlQuantity>;

export function controlQuantity(micro: bigint): ControlQuantity {
    const whole = micro / QUANTITY_SCALE;
    return micro % QUANTITY_SCALE === ZERO && whole <= BigInt(Number.MAX_SAFE_INTEGER) && whole >= BigInt(-Number.MAX_SAFE_INTEGER) ? Number(whole) : formatQuantity(micro);
}

function quantityCell(cell: string): bigint {
    const micro = tryQuantity(cell);
    // The reader and the writer both hold a cell to its type first, so this is a fault of ours and never a zero.
    if (micro === null) throw new RangeError('A quantity cell is not a quantity.');
    return micro;
}
const moneyCell = (cell: string): bigint => BigInt(cell.replace('.', ''));

export interface KindTotal { rows: number; signed_qty: ControlQuantity; value_change: string }
export interface StockTies {
    /** Opening, plus every movement of the period, is closing: in units and in money. */
    stock: { opening_qty: ControlQuantity; change_qty: ControlQuantity; closing_qty: ControlQuantity; opening_value: string; change_value: string; closing_value: string };
    movements_by_kind: Record<string, KindTotal>;
    /** Booked in the period for something that happened before it was booked, in a month closed by then. */
    late: { rows: number; value_change: string };
    purchases: { period_receipts_cost: string; period_returns_qty: ControlQuantity; period_returns_cost: string; period_changes_cost: string };
}

/** A tally as it is kept between two parts of a build. */
export interface StoredTally { rows: number; decimals: number; sums: Record<string, string>; byKind: Record<string, [number, string, string]> }

const at = {
    stock: { opening: columnAt('stock', 'opening_qty'), closing: columnAt('stock', 'closing_qty'), worth: columnAt('stock', 'closing_value'), was: columnAt('stock', 'opening_value') },
    movements: { kind: columnAt('movements', 'kind'), qty: columnAt('movements', 'signed_qty'), value: columnAt('movements', 'value_change'), late: columnAt('movements', 'late') },
    sales: { qty: columnAt('sales', 'signed_qty'), net: columnAt('sales', 'net_amount'), cost: columnAt('sales', 'cost_of_sales'), allocated: columnAt('sales', 'allocated_qty') },
    purchases: { qty: columnAt('purchase-costs', 'quantity'), basis: columnAt('purchase-costs', 'basis'), cost: columnAt('purchase-costs', 'total_cost') },
};

export class ExportTally {
    rows = 0;
    /** The most decimals any quantity in the file has. */
    decimals = 0;
    private readonly sums = new Map<string, bigint>();
    private readonly byKind = new Map<string, { rows: number; qty: bigint; value: bigint }>();

    constructor(readonly kind: StockExportKind, stored?: StoredTally) {
        if (!stored) return;
        this.rows = stored.rows;
        this.decimals = stored.decimals;
        for (const [name, sum] of Object.entries(stored.sums)) this.sums.set(name, BigInt(sum));
        for (const [name, [rows, qty, value]] of Object.entries(stored.byKind)) this.byKind.set(name, { rows, qty: BigInt(qty), value: BigInt(value) });
    }

    private put(name: string, amount: bigint): void {
        this.sums.set(name, (this.sums.get(name) ?? ZERO) + amount);
    }

    private quantity(cell: string): bigint {
        const point = cell.indexOf('.');
        if (point >= 0) this.decimals = Math.max(this.decimals, cell.length - point - 1);
        return quantityCell(cell);
    }

    sum(name: string): bigint {
        return this.sums.get(name) ?? ZERO;
    }

    add(cells: readonly string[]): void {
        this.rows += 1;
        switch (this.kind) {
            case 'stock':
                this.put('opening_qty', this.quantity(cells[at.stock.opening]));
                this.put('closing_qty', this.quantity(cells[at.stock.closing]));
                this.put('closing_value', moneyCell(cells[at.stock.worth]));
                this.put('opening_value', moneyCell(cells[at.stock.was]));
                return;
            case 'movements': {
                const qty = this.quantity(cells[at.movements.qty]);
                const value = moneyCell(cells[at.movements.value]);
                this.put('signed_qty', qty);
                this.put('value_change', value);
                const total = this.byKind.get(cells[at.movements.kind]) ?? { rows: 0, qty: ZERO, value: ZERO };
                this.byKind.set(cells[at.movements.kind], { rows: total.rows + 1, qty: total.qty + qty, value: total.value + value });
                if (cells[at.movements.late] === 'yes') {
                    this.put('late_rows', BigInt(1));
                    this.put('late_value', value);
                }
                return;
            }
            case 'sales':
                this.put('sold_qty', this.quantity(cells[at.sales.qty]));
                this.quantity(cells[at.sales.allocated]);
                this.put('net_amount', moneyCell(cells[at.sales.net]));
                this.put('cost_of_sales', moneyCell(cells[at.sales.cost]));
                return;
            case 'purchase-costs': {
                const basis = cells[at.purchases.basis];
                this.put(`${basis}_qty`, this.quantity(cells[at.purchases.qty]));
                this.put(`${basis}_cost`, moneyCell(cells[at.purchases.cost]));
                return;
            }
            case 'prices':
        }
    }

    controls(): ExportControls {
        const qty = (name: string) => controlQuantity(this.sum(name));
        const euro = (name: string) => minorAsText(this.sum(name));
        switch (this.kind) {
            case 'stock':
                return { closing_qty: qty('closing_qty'), closing_value: euro('closing_value'), opening_value: euro('opening_value') };
            case 'movements':
                return { signed_qty: qty('signed_qty') };
            case 'sales':
                return { cost_of_sales: euro('cost_of_sales'), net_amount: euro('net_amount'), sold_qty: qty('sold_qty') };
            case 'purchase-costs':
                return { historical_cost: euro('opening_history_cost'), historical_qty: qty('opening_history_qty'), period_receipts_qty: qty('period_receipt_qty') };
            case 'prices':
                return { price_records: this.rows };
        }
    }

    kindTotals(): Record<string, KindTotal> {
        return Object.fromEntries([...this.byKind].map(([name, t]) => [name, { rows: t.rows, signed_qty: controlQuantity(t.qty), value_change: minorAsText(t.value) }]));
    }

    store(): StoredTally {
        return {
            rows: this.rows, decimals: this.decimals,
            sums: Object.fromEntries([...this.sums].map(([name, sum]) => [name, sum.toString()])),
            byKind: Object.fromEntries([...this.byKind].map(([name, t]) => [name, [t.rows, t.qty.toString(), t.value.toString()]])),
        };
    }
}

export type ExportTallies = Readonly<Record<StockExportKind, ExportTally>>;

export function exportTallies(stored?: Readonly<Record<string, StoredTally>>): ExportTallies {
    const of = (kind: StockExportKind) => new ExportTally(kind, stored?.[kind]);
    return { stock: of('stock'), movements: of('movements'), sales: of('sales'), 'purchase-costs': of('purchase-costs'), prices: of('prices') };
}

export function exportTies(t: ExportTallies): StockTies {
    const { stock, movements } = t;
    const bought = t['purchase-costs'];
    return {
        stock: {
            opening_qty: controlQuantity(stock.sum('opening_qty')), change_qty: controlQuantity(movements.sum('signed_qty')), closing_qty: controlQuantity(stock.sum('closing_qty')),
            opening_value: minorAsText(stock.sum('opening_value')), change_value: minorAsText(movements.sum('value_change')), closing_value: minorAsText(stock.sum('closing_value')),
        },
        movements_by_kind: movements.kindTotals(),
        late: { rows: Number(movements.sum('late_rows')), value_change: minorAsText(movements.sum('late_value')) },
        purchases: {
            period_receipts_cost: minorAsText(bought.sum('period_receipt_cost')), period_returns_qty: controlQuantity(bought.sum('period_return_qty')),
            period_returns_cost: minorAsText(bought.sum('period_return_cost')), period_changes_cost: minorAsText(bought.sum('period_cost_change_cost')),
        },
    };
}

/** Whether opening plus the period's movements is closing, in units and in money. */
export function exportTiesHold(t: ExportTallies): boolean {
    return t.stock.sum('opening_qty') + t.movements.sum('signed_qty') === t.stock.sum('closing_qty')
        && t.stock.sum('opening_value') + t.movements.sum('value_change') === t.stock.sum('closing_value');
}

export const exportDecimals = (t: ExportTallies): number => Math.max(...STOCK_EXPORT_KINDS.map((kind) => t[kind].decimals));
