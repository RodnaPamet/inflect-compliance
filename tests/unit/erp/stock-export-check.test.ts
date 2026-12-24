/**
 * The stock export's controls and its check (P26.3): the release gate's exact
 * figures, every way a set can be altered or left incomplete, and what one
 * revision says about another.
 */
import { compareControls, compareExportFiles } from '@/lib/erp/costing/export/compare';
import { exportTallies, exportTiesHold } from '@/lib/erp/costing/export/controls';
import { manifestText, parseStockManifest, type StockManifest } from '@/lib/erp/costing/export/manifest';
import { verifyStockExport } from '@/lib/erp/costing/export/verify';
import { asChunks, exportSet, NOVEMBER, sha256, type ExportRows } from '../../helpers/stock-export-files';

const NOV = exportSet(NOVEMBER);
const check = (text = NOV.text, files: Partial<Record<string, string>> = NOV.files) => verifyStockExport(text, asChunks(files));
const cell = (rows: ExportRows, kind: keyof ExportRows, i: number, value: string): ExportRows =>
    ({ ...rows, [kind]: rows[kind].map((r, n) => (n === 0 ? r.map((v, c) => (c === i ? value : v)) : r)) });

describe('the release gate', () => {
    it('five files with exactly the accepted controls', () => {
        expect(NOV.manifest.files.map((f) => [f.kind, f.rows, f.controls])).toEqual([
            ['stock', 1, { closing_qty: 6, closing_value: '360.00', opening_value: '600.00' }],
            ['movements', 1, { signed_qty: -4 }],
            ['sales', 1, { cost_of_sales: '240.00', net_amount: '400.00', sold_qty: 4 }],
            ['purchase-costs', 1, { historical_cost: '600.00', historical_qty: 10, period_receipts_qty: 0 }],
            ['prices', 1, { price_records: 1 }],
        ]);
        expect(NOV.manifest.ties.stock).toEqual({ opening_qty: 10, change_qty: -4, closing_qty: 6, opening_value: '600.00', change_value: '-240.00', closing_value: '360.00' });
    });
    it('and they check out from their bytes alone', async () => {
        expect(await check()).toMatchObject({ ok: true, manifest: { export_id: 'DEMO-EXP-0001' } });
    });
});

describe('the controls', () => {
    it('add up past what a number holds, and keep decimals exact', () => {
        const t = exportTallies();
        for (let i = 0; i < 3; i += 1) t.stock.add(['W1', 'S', 'EA', 'EUR', '2026-11-30', '', '', '0', '90071992547409.1', '1.00', '90071992547409.93', '0.00']);
        expect(t.stock.controls()).toEqual({ closing_qty: '270215977642227.3', closing_value: '270215977642229.79', opening_value: '0.00' });
        expect(t.stock.decimals).toBe(1);
    });
    it('go on from where a stopped build stored them', () => {
        const half = exportTallies();
        half.movements.add([...NOVEMBER.movements[0]]);
        const rest = exportTallies(JSON.parse(JSON.stringify({ movements: half.movements.store() })));
        rest.movements.add([...NOVEMBER.movements[0]]);
        expect([rest.movements.rows, rest.movements.controls(), rest.movements.kindTotals()]).toEqual([2, { signed_qty: -8 }, { dispatch: { rows: 2, signed_qty: -8, value_change: '-480.00' } }]);
        expect(exportTiesHold(rest)).toBe(false);
    });
});

describe('a set that is not whole', () => {
    const changed = (over: Partial<StockManifest>) => manifestText({ ...NOV.manifest, ...over });
    const withFile = (i: number, over: Partial<StockManifest['files'][number]>) => changed({ files: NOV.manifest.files.map((f, n) => (n === i ? { ...f, ...over } : f)) });

    it.each<[string, () => string, string]>([
        ['is not JSON', () => NOV.text.slice(0, 40), 'MANIFEST_UNREADABLE'],
        ['is another version', () => NOV.text.replace('evidence/1', 'evidence/2'), 'MANIFEST_SCHEMA'],
        ['says something nobody defined', () => NOV.text.replace('"audit_id"', '"audit_conclusion": "fine",\n  "audit_id"'), 'MANIFEST_SCHEMA'],
        ['is not its exact text', () => NOV.text.trimEnd(), 'MANIFEST_NOT_CANONICAL'],
        ['leaves out a file', () => changed({ files: NOV.manifest.files.slice(0, 4) }), 'FILE_LIST'],
        ['names a file twice', () => changed({ files: [...NOV.manifest.files.slice(0, 4), NOV.manifest.files[0]] }), 'FILE_LIST'],
        ['holds a file of another revision', () => withFile(2, { revision: 2 }), 'FILE_LIST'],
        ['names another hash', () => withFile(0, { sha256: sha256('') }), 'FILE_HASH'],
        ['counts another row', () => withFile(1, { rows: 2 }), 'FILE_ROWS'],
        ['states another control', () => withFile(2, { controls: { ...NOV.manifest.files[2].controls, cost_of_sales: '204.00' } }), 'FILE_CONTROLS'],
        ['leaves out a control', () => withFile(0, { controls: { closing_qty: 6 } }), 'FILE_CONTROLS'],
        ['does not name a warehouse', () => changed({ warehouse_names: { W2: 'Other' } }), 'FILE_WAREHOUSE'],
        ['states other ties', () => changed({ ties: { ...NOV.manifest.ties, late: { rows: 1, value_change: '0.00' } } }), 'SET_TIES'],
        ['states another scale', () => changed({ unit_scale: 3 }), 'SET_SCALE'],
    ])('refuses a manifest that %s', async (_what, text, code) => {
        expect(await check(text())).toMatchObject({ ok: false, code });
    });

    it('refuses a file that is missing, one too many, altered by a byte, or cut short', async () => {
        const { prices: _gone, ...four } = NOV.files;
        expect(await check(NOV.text, four)).toEqual({ ok: false, code: 'FILE_MISSING', kind: 'prices' });
        expect(await check(NOV.text, { ...NOV.files, counts: '' })).toEqual({ ok: false, code: 'FILE_UNKNOWN' });
        expect(await check(NOV.text, { ...NOV.files, stock: NOV.files.stock.replace('360.00', '361.00') })).toEqual({ ok: false, code: 'FILE_HASH', kind: 'stock' });
        expect(await check(NOV.text, { ...NOV.files, sales: NOV.files.sales.slice(0, -5) })).toMatchObject({ ok: false, code: 'FILE_NOT_READABLE', kind: 'sales', lineNo: 2 });
    });

    it('refuses hashes made again over rows that do not tie, and an empty set', async () => {
        const forged = exportSet(cell(NOVEMBER, 'stock', 10, '460.00'));
        expect(await check(forged.text, forged.files)).toEqual({ ok: false, code: 'SET_TIES' });
        const nothing = exportSet({ stock: [], movements: [], sales: [], 'purchase-costs': [], prices: [] });
        expect(await check(nothing.text, nothing.files)).toEqual({ ok: false, code: 'SET_EMPTY' });
    });
});

describe('what a revision changed', () => {
    const freight: ExportRows = {
        ...cell(cell(NOVEMBER, 'stock', 10, '390.00'), 'stock', 9, '65.00'),
        movements: [...NOVEMBER.movements, ['W1', 'S-01', 'EA', 'EUR', 'VE-3', '2026-11-28T00:00:00+02:00', '2026-11-28T10:00:00+02:00', 'landed_cost', '0', '', '', 'J-9', '30.00', '2026-11-28', 'no', '3']],
    };
    const second = exportSet(freight, { revision: 2 });
    const compare = (kind: keyof ExportRows, limits = {}) => compareExportFiles(kind, [NOV.files[kind]], [second.files[kind]], limits);

    it('counts and names the rows, whichever file they moved in', async () => {
        expect(await compare('stock')).toEqual({ kind: 'stock', rows_added: 0, rows_removed: 0, rows_changed: 1, added: [], removed: [], changed: ['W1|S-01'], rows_compared: true });
        expect(await compare('movements')).toMatchObject({ rows_added: 1, rows_removed: 0, rows_changed: 0, added: ['3'] });
        expect(await compareExportFiles('movements', [second.files.movements], [NOV.files.movements])).toMatchObject({ rows_added: 0, rows_removed: 1, removed: ['3'] });
        expect(await compare('sales')).toMatchObject({ rows_added: 0, rows_removed: 0, rows_changed: 0, rows_compared: true });
    });
    it('names the controls that moved, and only those', () => {
        expect(compareControls(NOV.manifest, second.manifest)).toEqual([{ kind: 'stock', control: 'closing_value', before: '360.00', after: '390.00' }]);
    });
    it('pairs rows that moved far apart, and says so when too many differ to pair', async () => {
        const many = (from: number) => ({ ...NOVEMBER, prices: Array.from({ length: 40 }, (_, i) => NOVEMBER.prices[0].map((v, c) => (c === 4 ? `L-${String(from + i).padStart(3, '0')}` : v))) });
        const [a, b] = [exportSet(many(0)).files.prices, exportSet(many(30)).files.prices];
        const moved = await compareExportFiles('prices', [a], [b], { listed: 2 });
        expect(moved).toMatchObject({ rows_added: 30, rows_removed: 30, rows_changed: 0, removed: ['W1|L-000', 'W1|L-001'], rows_compared: true });
        expect(await compareExportFiles('prices', [a], [b], { unpaired: 10 })).toMatchObject({ rows_compared: false, rows_added: 0 });
    });
    it('is part of the manifest a reader accepts', () => {
        const text = manifestText({ ...second.manifest, changes: {
            compared_revision: 1, compared_export_id: 'DEMO-EXP-0001', compared_manifest_sha256: sha256(NOV.text), entries_since: [{ effect: 'landed_cost', booked: 'by_period_end', entries: 1, value_change: '30.00' }],
            files: [], controls: compareControls(NOV.manifest, second.manifest),
        } });
        expect(parseStockManifest(text)).toHaveProperty('manifest.changes.controls.0.after', '390.00');
    });
});
