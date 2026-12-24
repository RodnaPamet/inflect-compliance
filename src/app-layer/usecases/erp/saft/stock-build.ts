/**
 * The stock file, made only when НАП asks for it (Inflect Business P19). It
 * writes whatever the registered, reconciled source answers
 * (`stock-source.ts`).
 */
import { SAFT_PIECE, SAFT_STOCK_MOVEMENTS } from '@/lib/erp/saft/codes';
import { saftUnitName } from '@/lib/erp/saft/codes-units.server';
import { openStockMovements, stockTotals, writeMovementTypes, writeStockMovement, writeStockPosition } from '@/lib/erp/saft/write-on-demand';
import { writeProduct, writeUnits } from '@/lib/erp/saft/write-shared';
import type { SaftFlow, StageRun } from './build';
import { watched } from './company';
import { companyFacts, startFile } from './sections/header';
import type { SaftStockScope, SaftStockSource } from './stock-source';
import { tie, type SaftTie } from './tie-outs';

export interface StockTally {
    units: string[];
    positions: number;
    movements: number;
    lines: number;
    /** Millionths of a unit, as text. */
    received: string;
    issued: string;
    /** Values of the positions, minor units as text. */
    opening: string;
    closing: string;
    ties: SaftTie[];
}

type Run = StageRun<StockTally>;
const at = (cursor: Run['cursor']) => (typeof cursor === 'string' ? cursor : null);
const add = (sum: string, more: bigint) => (BigInt(sum) + more).toString();

export function stockFlow(source: SaftStockSource, scope: SaftStockScope): SaftFlow<StockTally> {
    const typeName = (code: string) => SAFT_STOCK_MOVEMENTS[code] ?? code;
    return {
        kind: 'ON_DEMAND', empty: () => ({ units: [SAFT_PIECE], positions: 0, movements: 0, lines: 0, received: '0', issued: '0', opening: '0', closing: '0', ties: [] }), ties: (t) => t.ties,
        scan: [
            {
                name: 'SCAN_PRODUCTS',
                run: async ({ db, c, cursor, tally: t }) => {
                    const { rows, next } = await source.products(db, scope, at(cursor), c);
                    t.units = [...new Set([...t.units, ...rows.map((r) => r.unit)])].sort();
                    return { next, work: rows.length };
                },
            },
            {
                name: 'SCAN_STOCK',
                run: async ({ db, c, cursor, tally: t }) => {
                    const { rows, next } = await source.positions(db, scope, at(cursor), c);
                    for (const p of rows) {
                        t.opening = add(t.opening, p.openingMinor);
                        t.closing = add(t.closing, p.closingMinor);
                    }
                    return { next, work: rows.length };
                },
            },
            {
                name: 'SCAN_MOVEMENTS',
                run: async ({ db, c, cursor, tally: t }) => {
                    const { rows, next } = await source.movements(db, scope, at(cursor), c);
                    const sums = stockTotals(rows);
                    t.movements += rows.length;
                    t.lines += sums.lines;
                    t.received = add(t.received, sums.receivedMicro);
                    t.issued = add(t.issued, sums.issuedMicro);
                    return { next, work: rows.length };
                },
            },
            {
                name: 'TIE_OUTS',
                run: async ({ db, c, tally: t }) => {
                    await companyFacts(db, c);
                    const said = await source.totals(db, scope);
                    tie(c, t.ties, 'STOCK_LINES', t.lines, said.lines);
                    tie(c, t.ties, 'STOCK_RECEIVED', BigInt(t.received), said.receivedMicro);
                    tie(c, t.ties, 'STOCK_ISSUED', BigInt(t.issued), said.issuedMicro);
                    const ledger = await source.values?.(db, scope, c);
                    if (ledger) {
                        tie(c, t.ties, 'STOCK_OPENING_VALUE', BigInt(t.opening), ledger.openingMinor);
                        tie(c, t.ties, 'STOCK_CLOSING_VALUE', BigInt(t.closing), ledger.closingMinor);
                    }
                    // НАП publishes no record that stands for "no movements", so an empty answer is not guessed at.
                    if (t.movements === 0) c.findings.block('STOCK_NO_MOVEMENTS');
                    return { next: null, work: 0 };
                },
            },
        ],
        write: [
            {
                name: 'START',
                run: async (x) => {
                    await startFile(x, { kind: 'ON_DEMAND', startsOn: scope.startsOn, endsOn: scope.endsOn });
                    x.w.open('MasterFilesOnDemand');
                    writeMovementTypes(x.w, [...(await source.movementTypes(x.db, scope))].sort((a, b) => Number(a) - Number(b)).map((code) => ({ code, name: typeName(code) })));
                    writeUnits(x.w, x.tally.units.map((code) => ({ code, name: saftUnitName(code) ?? code })));
                    return { next: null, work: 0 };
                },
            },
            {
                name: 'PRODUCTS',
                run: async ({ db, c, w, cursor }) => {
                    if (cursor === null) w.open('Products');
                    const { rows, next } = await source.products(db, scope, at(cursor), c);
                    for (const p of rows) watched(c, w, p.code, () => writeProduct(w, p));
                    if (next === null) w.close('Products');
                    return { next, work: rows.length };
                },
            },
            {
                name: 'STOCK',
                run: async ({ db, c, w, cursor, tally: t }) => {
                    if (cursor === null) w.open('PhysicalStock');
                    const { rows, next } = await source.positions(db, scope, at(cursor), c);
                    for (const p of rows) watched(c, w, p.productCode, () => writeStockPosition(w, p));
                    t.positions += rows.length;
                    if (next === null) w.close('PhysicalStock').close('MasterFilesOnDemand').open('SourceDocumentsOnDemand');
                    return { next, work: rows.length };
                },
            },
            {
                name: 'MOVEMENTS',
                run: async ({ db, c, w, cursor, tally: t }) => {
                    if (cursor === null) openStockMovements(w, { lines: t.lines, receivedMicro: BigInt(t.received), issuedMicro: BigInt(t.issued) });
                    const { rows, next } = await source.movements(db, scope, at(cursor), c);
                    for (const m of rows) watched(c, w, m.reference, () => writeStockMovement(w, m, typeName(m.type)));
                    if (next === null) w.close('MovementOfGoods').close('SourceDocumentsOnDemand').close('AuditFile');
                    return { next, work: rows.length };
                },
            },
        ],
        expected: (t) => ({ stockEntries: t.positions, stockMovements: t.movements, stockMovementLines: t.lines }),
    };
}

/** The scans that show what the file still wants from the company. */
export const stockGapScan = (source: SaftStockSource, scope: SaftStockScope): { readonly empty: () => StockTally; readonly stages: SaftFlow<StockTally>['scan'] } => {
    const flow = stockFlow(source, scope);
    const company: SaftFlow<StockTally>['scan'][number] = { name: 'SCAN_COMPANY', run: async ({ db, c }) => { await companyFacts(db, c); return { next: null, work: 0 }; } };
    return { empty: flow.empty, stages: [company, ...flow.scan.filter((stage) => stage.name !== 'TIE_OUTS')] };
};
