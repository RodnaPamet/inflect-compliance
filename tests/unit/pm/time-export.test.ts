/**
 * The time export's table and its two writers (Islestone modules A20d and
 * A20g; Islestone's `tests/unit/time/time-export.test.ts`, same licensor).
 */
import JSZip from 'jszip';

import { TimeExportQuerySchema } from '@/app-layer/schemas/pm/billable-rate.schemas';
import { toCsv } from '@/lib/csv/format-csv';
import { timeExportLines, timeExportTable, type TimeExportEntry, type TimeExportText } from '@/lib/pm/time/export';
import { timeExportWorkbook } from '@/lib/pm/time/export-xlsx';

const t: TimeExportText = (key, values) => (values ? `${key} ${values.currency}` : key);

const ENTRY: TimeExportEntry = {
    workDate: '2026-11-23',
    personName: 'Ada',
    projectKey: 'ISL',
    itemLabel: 'ISL-12',
    title: 'Write the brief',
    minutes: 100,
    billable: true,
    rateMinor: 12_050,
    amountMinor: 20_083,
    description: 'Drafted, "then" reviewed',
};

/** The workbook's parts a reader sees, as text. */
async function open(entries: TimeExportEntry[], currency: string | null) {
    const zip = await JSZip.loadAsync(await timeExportWorkbook(timeExportTable(entries, currency, t), 'Time entries'));
    const part = (name: string) => zip.file(name)!.async('string');
    const [workbook, sheet, strings, styles] = await Promise.all([part('xl/workbook.xml'), part('xl/worksheets/sheet1.xml'), part('xl/sharedStrings.xml'), part('xl/styles.xml')]);
    return { workbook, sheet, strings, styles };
}

describe('the table', () => {
    it('types its cells: a day, hours to two decimals, minutes, and money to the minor digits of its currency', () => {
        const [row] = timeExportTable([ENTRY], 'EUR', t).rows;
        expect(row).toEqual([
            { kind: 'date', value: '2026-11-23' },
            { kind: 'text', value: 'Ada' },
            { kind: 'text', value: 'ISL' },
            { kind: 'text', value: 'ISL-12' },
            { kind: 'text', value: 'Write the brief' },
            { kind: 'number', value: 1.67, decimals: 2 },
            { kind: 'number', value: 100, decimals: 0 },
            { kind: 'text', value: 'yes' },
            { kind: 'number', value: 120.5, decimals: 2 },
            { kind: 'number', value: 200.83, decimals: 2 },
            { kind: 'text', value: 'Drafted, "then" reviewed' },
        ]);
        expect(timeExportTable([ENTRY], 'JPY', t).rows[0]!.slice(8, 10)).toEqual([
            { kind: 'number', value: 12_050, decimals: 0 },
            { kind: 'number', value: 20_083, decimals: 0 },
        ]);
    });

    it('leaves the money columns out without a currency, and says nothing for what is not known', () => {
        const table = timeExportTable([{ ...ENTRY, personName: null, title: null, description: null }], null, t);
        expect(table.header).toHaveLength(9);
        expect(table.rows[0]).toHaveLength(9);
        expect(table.rows[0]!.filter((c) => c === null)).toHaveLength(3);
        expect(timeExportTable([{ ...ENTRY, rateMinor: null, amountMinor: null }], 'EUR', t).rows[0]!.slice(8, 10)).toEqual([null, null]);
    });
});

describe('the CSV', () => {
    it('writes the same cells as text', () => {
        expect(toCsv(timeExportLines(timeExportTable([ENTRY], 'EUR', t))).split('\n')[1]).toBe('"2026-11-23","Ada","ISL","ISL-12","Write the brief","1.67","100","yes","120.50","200.83","Drafted, ""then"" reviewed"');
    });
});

describe('the workbook', () => {
    it('is one sheet with typed cells: the day as a date, the numbers as numbers in their format', async () => {
        const { workbook, sheet, strings, styles } = await open([ENTRY], 'EUR');
        expect(workbook.match(/<sheet /g)).toHaveLength(1);
        expect(workbook).toContain('name="Time entries"');
        expect(strings).toContain('Write the brief');
        // 2026-11-23 is day 46349 of a spreadsheet's calendar.
        for (const value of ['46349', '1.67', '100', '120.5', '200.83']) expect(sheet).toContain(`<v>${value}</v>`);
        expect(styles).toContain('yyyy-mm-dd');
        expect(sheet).toMatch(/state="frozen"/);
    });

    it('holds no formula: a text that starts like one is a string with the prefix the CSV gives it', async () => {
        const { sheet, strings } = await open([{ ...ENTRY, title: '=SUM(A1)', description: '@cmd <b>&\u0001' }], null);
        expect(sheet).not.toMatch(/<f[ >]/);
        expect(strings).toContain("'=SUM(A1)");
        expect(strings).toContain("'@cmd &lt;b&gt;&amp;");
        expect(strings).not.toContain('\u0001');
    });
});

describe('the query', () => {
    it('is CSV unless Excel is asked for, and no other format', () => {
        const window = { from: '2026-11-01', to: '2026-11-30' };
        expect(TimeExportQuerySchema.parse(window).format).toBe('csv');
        expect(TimeExportQuerySchema.parse({ ...window, format: 'xlsx' }).format).toBe('xlsx');
        expect(TimeExportQuerySchema.safeParse({ ...window, format: 'pdf' }).success).toBe(false);
    });
});
