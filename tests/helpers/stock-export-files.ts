/** A stock export's files and manifest from given rows, for tests with no database. */
import { createHash } from 'node:crypto';
import { STOCK_EXPORT_KINDS, STOCK_EXPORT_SCHEMA, stockExportFileName, type StockExportKind } from '@/lib/erp/costing/export/contract';
import { exportDecimals, exportTallies, exportTies } from '@/lib/erp/costing/export/controls';
import { exportHeaderLine, exportRow } from '@/lib/erp/costing/export/csv';
import { manifestText, type StockManifest } from '@/lib/erp/costing/export/manifest';

export type ExportRows = Record<StockExportKind, readonly (readonly string[])[]>;
export const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

/** The accepted November sample: ten at 60.00 in October, four sent in November. */
export const NOVEMBER: ExportRows = {
    stock: [['W1', 'S-01', 'EA', 'EUR', '2026-11-30', 'Дъбов рафт', '', '10', '6', '60.00', '360.00', '600.00']],
    movements: [['W1', 'S-01', 'EA', 'EUR', 'D1', '2026-11-11T09:00:00+02:00', '2026-11-11T09:01:00+02:00', 'dispatch', '-4', 'L1', '', 'J-03', '-240.00', '2026-11-11', 'no', '2']],
    sales: [['W1', 'S-01', 'EA', 'EUR', 'S01', '2026-11-11', '4', '400.00', '240.00', 'D1', '4', 'J-03', '2']],
    'purchase-costs': [['W1', 'S-01', 'EA', 'EUR', 'R1', '2026-10-15', 'SUP-DEMO', '10', '60.00', 'opening_history', '600.00', '1']],
    prices: [['W1', 'S-01', 'EA', 'EUR', 'NOV-DEMO', '2026-11-01', '2026-12-01', '100.00']],
};

export function exportSet(rows: ExportRows, over: Partial<StockManifest> = {}): { manifest: StockManifest; text: string; files: Record<StockExportKind, string> } {
    const tallies = exportTallies();
    const files = Object.fromEntries(STOCK_EXPORT_KINDS.map((kind) => [kind, exportHeaderLine(kind) + rows[kind].map((values) => {
        const { line, cells } = exportRow(kind, values);
        tallies[kind].add(cells);
        return line;
    }).join('')])) as Record<StockExportKind, string>;
    const revision = over.revision ?? 1;
    const manifest: StockManifest = {
        schema: STOCK_EXPORT_SCHEMA, status: 'prepared', export_id: 'DEMO-EXP-0001', export_number: 1, series_id: 'series-1', revision, source_company: 'Demo EOOD', target_client: 'CLIENT-DEMO',
        audit_id: 'AUDIT-DEMO', request_ref: 'REQ-1', period: { start_inclusive: '2026-11-01', end_exclusive: '2026-12-01', time_zone: 'Europe/Sofia' }, ledger_cutoff: 'J-3', value_entry_cutoff: 2,
        warehouse_names: { W1: 'Main store' }, cost_policy: 'weighted_average', cost_policies: [{ cost_class: '', revision: 1, effective_from: '2026-01-01', method: 'weighted_average' }],
        currency: 'EUR', money_scale: 2, unit_scale: exportDecimals(tallies), rounding: 'ROUND_HALF_UP', price_basis: 'sales_order', ties: exportTies(tallies),
        outside_the_files: { booked_after_period: { entries: 0, value_change: '0.00' }, held_after_period: { movements: 0 }, in_transit: { transfer_lines: 0, value: '0.00' } }, changes: null,
        files: STOCK_EXPORT_KINDS.map((kind) => ({ kind, name: stockExportFileName(kind), revision, rows: tallies[kind].rows, controls: tallies[kind].controls(), sha256: sha256(files[kind]) })),
        ...over,
    };
    return { manifest, text: manifestText(manifest), files };
}
export const asChunks = (files: Partial<Record<string, string>>): Record<string, Uint8Array[]> =>
    Object.fromEntries(Object.entries(files).map(([kind, text]) => [kind, [Buffer.from(text as string)]]));
