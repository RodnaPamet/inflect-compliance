/**
 * The stock export's cells, lines and arithmetic (P26.3): exact columns, no
 * formula in a text, signs kept on numbers, and prices shared out to the cent.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
    allocatedNet, dayAfter, momentText, movementKindOf, paddedPrice, purchaseCostBasis, roundHalfUp, STOCK_EXPORT_COLUMNS, STOCK_EXPORT_KINDS, unitCostText,
} from '@/lib/erp/costing/export/contract';
import { exportHeaderLine, ExportReadError, exportRow, parseExportLine, readExportFile, type ByteChunks } from '@/lib/erp/costing/export/csv';
import { repoFiles } from '../../helpers/repo-files';
import { NOVEMBER } from '../../helpers/stock-export-files';

const micro = (units: number) => BigInt(units) * BigInt(1_000_000);
const stockWith = (over: Record<string, string>) => {
    const values = [...NOVEMBER.stock[0]];
    for (const [name, value] of Object.entries(over)) values[STOCK_EXPORT_COLUMNS.stock.findIndex((c) => c.name === name)] = value;
    return values;
};
async function read(kind: (typeof STOCK_EXPORT_KINDS)[number], chunks: ByteChunks): Promise<string[][]> {
    const rows: string[][] = [];
    for await (const cells of readExportFile(kind, chunks).rows) rows.push(cells);
    return rows;
}

describe('the columns', () => {
    it('are the accepted sample\'s, in its order, with ours after them', () => {
        const sample = {
            stock: 'warehouse,sku,unit,currency,snapshot_date,description_bg,lot,opening_qty,closing_qty,unit_cost,closing_value',
            movements: 'warehouse,sku,unit,currency,movement_id,effective_at,posted_at,kind,signed_qty,source_line,reversal_of,journal_id',
            sales: 'warehouse,sku,unit,currency,document_line,recognition_date,signed_qty,net_amount,cost_of_sales,movement_id,allocated_qty,journal_id',
            'purchase-costs': 'warehouse,sku,unit,currency,receipt_line,effective_date,supplier_ref,quantity,unit_cost,basis',
            prices: 'warehouse,sku,unit,currency,price_list,start_inclusive,end_exclusive,net_unit_price',
        };
        for (const kind of STOCK_EXPORT_KINDS) {
            const header = exportHeaderLine(kind);
            expect(header.endsWith('\n') && !header.includes('\r')).toBe(true);
            expect(`${header.trimEnd()},`.startsWith(`${sample[kind]},`)).toBe(true);
        }
        expect(exportHeaderLine('prices')).toBe(`${sample.prices}\n`);
    });
});

describe('a line', () => {
    it.each([['=1+1', '\'=1+1'], ['+359', '\'+359'], ['-2', '\'-2'], ['@SUM(A1)', '\'@SUM(A1)']])('writes the text %s so that no sheet runs it', (typed, written) => {
        expect(exportRow('stock', stockWith({ description_bg: typed })).cells[5]).toBe(written);
    });

    it('leaves the minus sign of a number alone', () => {
        const { line } = exportRow('movements', NOVEMBER.movements[0]);
        expect(line).toBe('W1,S-01,EA,EUR,D1,2026-11-11T09:00:00+02:00,2026-11-11T09:01:00+02:00,dispatch,-4,L1,,J-03,-240.00,2026-11-11,no,2\n');
    });

    it('stays one line whatever a name holds, and reads back as it was written', async () => {
        const { line, cells } = exportRow('stock', stockWith({ description_bg: 'Рафт, "дъб"\r\nвтори ред\u0000' }));
        expect(line.split('\n')).toHaveLength(2);
        expect(line).toContain('"Рафт, ""дъб""');
        // Bytes that end in the middle of a letter are the same file.
        const bytes = Buffer.from(exportHeaderLine('stock') + line);
        expect(await read('stock', Array.from(bytes, (b) => Uint8Array.of(b)))).toEqual([cells]);
    });

    it.each([
        ['closing_qty', '6,5'], ['closing_qty', '1e3'], ['closing_qty', '900719925474099'], ['closing_value', '360'], ['closing_value', '=360.00'], ['snapshot_date', '30.11.2026'], ['sku', ''],
    ])('refuses a %s of %s', (column, value) => {
        expect(() => exportRow('stock', stockWith({ [column]: value }))).toThrow(RangeError);
    });
    it('refuses a kind or a basis the format has no name for', () => {
        expect(() => movementKindOf('REVALUED')).toThrow('has no name');
        expect(() => movementKindOf('toString')).toThrow('has no name');
    });
});

describe('reading a file', () => {
    const file = exportHeaderLine('stock') + exportRow('stock', NOVEMBER.stock[0]).line;
    it.each([
        ['a header that is not ours', file.replace('warehouse,', 'store,'), 'HEADER', 1],
        ['another file\'s header', exportHeaderLine('prices'), 'HEADER', 1],
        ['nothing', '', 'HEADER', 1],
        ['no newline at the end', file.trimEnd(), 'LINE', 2],
        ['a carriage return', file.replace(/\n$/, '\r\n'), 'LINE', 2],
        ['a missing cell', file.replace(',600.00\n', '\n'), 'LINE', 2],
        ['a number that is not one', file.replace('600.00', '600.0'), 'CELL', 2],
    ])('refuses %s', async (_what, text, failure, lineNo) => {
        const err = await read('stock', [text]).then(() => null, (e: unknown) => e);
        expect(err).toBeInstanceOf(ExportReadError);
        expect(err).toMatchObject({ failure, lineNo });
    });
    it('refuses bytes that are not text', async () => {
        await expect(read('stock', [Buffer.from(exportHeaderLine('stock')), Uint8Array.of(0xff, 0xfe, 0x0a)])).rejects.toMatchObject({ failure: 'NOT_UTF8' });
    });
});

describe('the figures', () => {
    it('rounds half away from zero', () => {
        expect([roundHalfUp(BigInt(5), BigInt(2)), roundHalfUp(BigInt(-5), BigInt(2)), roundHalfUp(BigInt(4), BigInt(3))]).toEqual([BigInt(3), BigInt(-3), BigInt(1)]);
        expect(() => roundHalfUp(BigInt(1), BigInt(0))).toThrow(RangeError);
    });

    it('shares a line\'s net over its deliveries to the cent, and gives back what a return takes', () => {
        const net = BigInt(10_000);
        const parts = [1, 2, 3].map((n) => allocatedNet(net, micro(3), micro(n), micro(1)));
        expect(parts.map(Number)).toEqual([3333, 3334, 3333]);
        // One comes back after all three went: two stay delivered.
        expect(Number(allocatedNet(net, micro(3), micro(2), micro(-1)))).toBe(-3333);
    });

    it('states what one unit is worth, and nothing where there are none', () => {
        expect(unitCostText(BigInt(36_000), micro(6))).toBe('60.00');
        expect(unitCostText(BigInt(10_000), micro(3))).toBe('33.333333');
        expect(unitCostText(BigInt(-24_000), micro(-4))).toBe('60.00');
        expect(unitCostText(BigInt(500), BigInt(0))).toBe('');
        expect([paddedPrice('5'), paddedPrice('5.1'), paddedPrice('0.125')]).toEqual(['5.00', '5.10', '0.125']);
    });

    it('keeps what was bought before the period, and the stated opening, out of its receipts', () => {
        expect(purchaseCostBasis('RECEIPT', null, true)).toBe('opening_history');
        expect(purchaseCostBasis('OPENING', null, false)).toBe('opening_history');
        expect(purchaseCostBasis('RECEIPT', null, false)).toBe('period_receipt');
        expect(purchaseCostBasis('UNDO', 'RECEIPT', false)).toBe('period_receipt');
        expect(purchaseCostBasis('SUPPLIER_RETURN', null, false)).toBe('period_return');
        expect(purchaseCostBasis('LANDED_COST', null, false)).toBe('period_cost_change');
    });

    it('writes a moment with its distance from UTC, and the day after a day', () => {
        expect(momentText('2026-11-11T09:00:00', 120)).toBe('2026-11-11T09:00:00+02:00');
        expect(momentText('2026-11-11T09:00:00', -210)).toBe('2026-11-11T09:00:00-03:30');
        expect([dayAfter('2026-11-30'), dayAfter('2028-02-28'), dayAfter('2026-12-31')]).toEqual(['2026-12-01', '2028-02-29', '2027-01-01']);
    });
});

describe('a line that is not this format\'s', () => {
    it('is told by its quotes, its cells and its length', async () => {
        expect(['a,b"c', '"a', '"a"b', 'a\r'].map(parseExportLine)).toEqual([null, null, null, null]);
        expect([parseExportLine('"a","b"'), parseExportLine('a,"b,c"'), parseExportLine('"a",b')]).toEqual([['a', 'b'], ['a', 'b,c'], ['a', 'b']]);
        expect(() => exportRow('stock', ['one'])).toThrow(RangeError);
        await expect(read('stock', [exportHeaderLine('stock'), 'x'.repeat(1_100_000)])).rejects.toMatchObject({ failure: 'LINE', lineNo: 2 });
        expect(() => readExportFile('stock', [exportHeaderLine('stock')]).digest()).toThrow('has not been read to its end');
    });
});

describe('what the export is not', () => {
    const files = repoFiles({ under: 'src/lib/erp/costing' }).concat(repoFiles({ under: 'src/app-layer/usecases/erp/costing' })).filter((f) => /\/erp\/costing\/(export\/|exports[^/]*\.ts$)/.test(f));
    const imports = files.flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/from '([^']+)'/g)].map((m) => m[1]));

    it('shares no code with the tax authority\'s files, and calls none of Audit\'s', () => {
        expect(files.length).toBeGreaterThanOrEqual(10);
        expect(imports).toContain('@/lib/erp/costing/export/contract');
        expect(imports.filter((from) => /saft|filing|n18|nap\b|audit-evidence|audit-cycle|audit-pack|usecases\/audit|usecases\/evidence/i.test(from))).toEqual([]);
    });
    it('writes only its own records', () => {
        const writes = files.filter((f) => f.startsWith(join(process.cwd(), 'src/app-layer')))
            .flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/db\.(\w+)\.(?:create|update|delete|upsert)\w*\(/g)].map((m) => m[1]));
        expect([...new Set(writes)].sort()).toEqual(['erpStockExport', 'erpStockExportFile', 'erpStockExportPart']);
    });
});
