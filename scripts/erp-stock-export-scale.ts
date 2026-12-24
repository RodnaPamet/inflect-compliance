/**
 * How long a very large stock export takes, and how much memory (Inflect
 * Business P26.3). Not part of CI and no database: made-up rows go through the
 * real row writer, tallies, parts, manifest, check and comparison, with parts
 * and files on disk. What it leaves out is the queries that read the rows.
 *
 *   node --max-old-space-size=256 --import tsx scripts/erp-stock-export-scale.ts [items]
 *
 * Each item gives three value entries: an opening before the period, a
 * dispatch, and a receipt.
 */
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { compareExportFiles } from '../src/lib/erp/costing/export/compare';
import { STOCK_EXPORT_KINDS, STOCK_EXPORT_SCHEMA, stockExportFileName, type StockExportKind } from '../src/lib/erp/costing/export/contract';
import { exportDecimals, exportTallies, exportTies, exportTiesHold, type StoredTally } from '../src/lib/erp/costing/export/controls';
import { exportHeaderLine, exportRow } from '../src/lib/erp/costing/export/csv';
import { manifestText } from '../src/lib/erp/costing/export/manifest';
import { verifyStockExport } from '../src/lib/erp/costing/export/verify';

const PART_ROWS = 5_000;
const items = Number(process.argv[2] ?? 1_000_000);
const root = mkdtempSync(join(tmpdir(), 'erp-export-scale-'));
const ROWS_PER_ITEM: Record<StockExportKind, number> = { stock: 1, movements: 2, sales: 1, 'purchase-costs': 2, prices: 1 };

/** The n-th row of a file: ten at 60.00, four sent at 100.00, three more at 60.00. */
function rowAt(kind: StockExportKind, n: number, lateCost: boolean): string[] {
    const i = Math.floor(n / ROWS_PER_ITEM[kind]);
    const second = n % ROWS_PER_ITEM[kind] === 1;
    const sku = `SKU-${String(i).padStart(7, '0')}`;
    const item = [`W${1 + (i % 4)}`, sku, 'EA', 'EUR'];
    const [opened, sent, bought] = [1 + i * 3, 2 + i * 3, 3 + i * 3].map(String);
    switch (kind) {
        case 'stock': return [...item, '2026-11-30', `Дъбов рафт, ${i}`, '', '10', '9', '60.00', '540.00', '600.00'];
        case 'movements': return [
            ...item, `MV-${second ? bought : sent}-1`, '2026-11-11T09:00:00+02:00', '2026-11-11T09:01:00+02:00', second ? 'receipt' : 'dispatch', second ? '3' : '-4',
            second ? `PO-${i}/1` : `SO-${i}/1`, '', 'J-3', second ? '180.00' : '-240.00', '2026-11-11', lateCost && i % 1000 === 0 ? 'yes' : 'no', second ? bought : sent,
        ];
        case 'sales': return [...item, `SO-${i}/1`, '2026-11-11', '4', '400.00', '240.00', `MV-${sent}-1`, '4', 'J-3', sent];
        case 'purchase-costs': return second
            ? [...item, `MV-${bought}-1`, '2026-11-11', 'SUP-0001', '3', '60.00', 'period_receipt', '180.00', bought]
            : [...item, `MV-${opened}-1`, '2026-10-15', 'SUP-0001', '10', '60.00', 'opening_history', '600.00', opened];
        case 'prices': return [...item, `SO-${i}/1`, '2026-11-01', '2026-12-01', '100.00'];
    }
}

const fileOf = (set: string, kind: StockExportKind) => join(root, `${set}-${stockExportFileName(kind)}`);
const partOf = (kind: StockExportKind, n: number) => join(root, `${kind}-${n}.part`);

/** One file as the usecase makes it: parts first, each with its tally stored and read back, then one stream over them. */
async function build(set: string, kind: StockExportKind, stored: Record<string, StoredTally>, lateCost: boolean): Promise<string> {
    const total = items * ROWS_PER_ITEM[kind];
    const hashes: string[] = [];
    for (let from = 0; from < total; from += PART_ROWS) {
        const tally = exportTallies(JSON.parse(JSON.stringify(stored)) as Record<string, StoredTally>)[kind];
        const lines: string[] = [];
        for (let n = from; n < Math.min(from + PART_ROWS, total); n += 1) {
            const { line, cells } = exportRow(kind, rowAt(kind, n, lateCost));
            tally.add(cells);
            lines.push(line);
        }
        const text = lines.join('');
        hashes.push(createHash('sha256').update(text).digest('hex'));
        writeFileSync(partOf(kind, hashes.length), text);
        stored[kind] = tally.store();
    }
    async function* parts(): AsyncGenerator<string> {
        yield exportHeaderLine(kind);
        for (const [i, hash] of hashes.entries()) {
            const text = readFileSync(partOf(kind, i + 1), 'utf8');
            if (createHash('sha256').update(text).digest('hex') !== hash) throw new Error('A part changed on disk.');
            rmSync(partOf(kind, i + 1));
            yield text;
        }
    }
    const whole = createHash('sha256');
    const hashing = new Transform({ transform(chunk: Buffer, _encoding, done) { whole.update(chunk); done(null, chunk); } });
    await pipeline(Readable.from(parts()), hashing, createWriteStream(fileOf(set, kind)));
    return whole.digest('hex');
}

async function main(): Promise<void> {
    const start = Date.now();
    let since = start;
    const step = (name: string) => {
        const now = Date.now();
        process.stdout.write(`${name.padEnd(34)} ${((now - since) / 1000).toFixed(1)} s   peak memory ${Math.round(process.resourceUsage().maxRSS / 1024)} MB\n`);
        since = now;
    };
    step('started');
    const stored: Record<string, StoredTally> = {};
    const hashes = {} as Record<StockExportKind, string>;
    for (const kind of STOCK_EXPORT_KINDS) {
        hashes[kind] = await build('first', kind, stored, false);
        step(`${kind}: ${items * ROWS_PER_ITEM[kind]} rows, ${Math.round(statSync(fileOf('first', kind)).size / 1e6)} MB`);
    }
    const tallies = exportTallies(stored);
    if (!exportTiesHold(tallies)) throw new Error('The files do not tie.');
    const text = manifestText({
        schema: STOCK_EXPORT_SCHEMA, status: 'prepared', export_id: 'SCALE-EXP-0001', export_number: 1, series_id: 'scale', revision: 1, source_company: 'Scale', target_client: 'S', audit_id: 'S', request_ref: 'S',
        period: { start_inclusive: '2026-11-01', end_exclusive: '2026-12-01', time_zone: 'Europe/Sofia' }, ledger_cutoff: 'J-3', value_entry_cutoff: items * 3,
        warehouse_names: { W1: 'One', W2: 'Two', W3: 'Three', W4: 'Four' }, cost_policy: 'weighted_average',
        cost_policies: [{ cost_class: '', revision: 1, effective_from: '2026-01-01', method: 'weighted_average' }], currency: 'EUR', money_scale: 2, unit_scale: exportDecimals(tallies),
        rounding: 'ROUND_HALF_UP', price_basis: 'sales_order', ties: exportTies(tallies),
        outside_the_files: { booked_after_period: { entries: 0, value_change: '0.00' }, held_after_period: { movements: 0 }, in_transit: { transfer_lines: 0, value: '0.00' } }, changes: null,
        files: STOCK_EXPORT_KINDS.map((kind) => ({ kind, name: stockExportFileName(kind), revision: 1, rows: tallies[kind].rows, controls: tallies[kind].controls(), sha256: hashes[kind] })),
    });
    const check = await verifyStockExport(text, Object.fromEntries(STOCK_EXPORT_KINDS.map((kind) => [kind, createReadStream(fileOf('first', kind))])));
    if (!check.ok) throw new Error(`The check refused the set: ${check.code}`);
    step('checked again from the bytes');
    await build('second', 'movements', {}, true);
    since = Date.now();
    const changes = await compareExportFiles('movements', createReadStream(fileOf('first', 'movements')), createReadStream(fileOf('second', 'movements')));
    step(`movements compared, ${changes.rows_changed} changed`);
    process.stdout.write(`${items} items, ${items * 3} value entries, ${Object.values(tallies).reduce((sum, t) => sum + t.rows, 0)} rows written, in ${((Date.now() - start) / 1000).toFixed(1)} s in all\n`);
}

main().finally(() => rmSync(root, { recursive: true, force: true })).catch((err: unknown) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
});
