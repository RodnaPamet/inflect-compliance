/**
 * Where the stock file's figures come from (Inflect Business P19). No stock
 * ledger exists yet, so nothing is registered and the file on demand is
 * refused. A source is registered only once its quantities and values are
 * reconciled to the general ledger: a stock count nobody tied to the books is
 * not something to file.
 */
import type { PrismaTx } from '@/lib/db-context';
import type { SaftProductRecord, SaftStockMovement, SaftStockPosition } from '@/lib/erp/saft/records';
import type { SaftStockTotals } from '@/lib/erp/saft/write-on-demand';

export interface SaftStockScope {
    readonly tenantId: string;
    readonly bookId: string;
    readonly startsOn: string;
    readonly endsOn: string;
}

export interface SaftStockPage<Row> {
    readonly rows: readonly Row[];
    /** Where the next page starts, or null after the last. */
    readonly next: string | null;
}

export interface SaftStockSource {
    readonly id: string;
    /** Whether every day of the scope is reconciled to the ledger. A file is refused otherwise. */
    reconciled(db: PrismaTx, scope: SaftStockScope): Promise<boolean>;
    /** Changes whenever a figure below does. */
    fingerprint(db: PrismaTx, scope: SaftStockScope): Promise<string>;
    /** What the movements add up to, read before any of them is written. */
    totals(db: PrismaTx, scope: SaftStockScope): Promise<SaftStockTotals>;
    /** Codes of НАП's stock movements the scope uses. */
    movementTypes(db: PrismaTx, scope: SaftStockScope): Promise<readonly string[]>;
    products(db: PrismaTx, scope: SaftStockScope, after: string | null): Promise<SaftStockPage<SaftProductRecord>>;
    positions(db: PrismaTx, scope: SaftStockScope, after: string | null): Promise<SaftStockPage<SaftStockPosition>>;
    movements(db: PrismaTx, scope: SaftStockScope, after: string | null): Promise<SaftStockPage<SaftStockMovement>>;
}

/** The one that is registered. Set in a reviewed change, never by configuration. */
export const saftStockRegistry: { readonly source: SaftStockSource | null } = { source: null };
