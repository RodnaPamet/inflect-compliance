/**
 * The minimal .xlsx writer (#6290): the workbook opens as a zip with the parts
 * a spreadsheet reads, every text cell is an inline string (never a formula),
 * text is XML-safe, and a cell is cut at what a spreadsheet holds.
 */
import JSZip from 'jszip';
import {
    XLSX_MAX_CELL_CHARS,
    columnLetter,
    safeSheetName,
    writeXlsx,
    xmlText,
} from '@/lib/xlsx/write-xlsx';

async function open(bytes: Uint8Array) {
    const zip = await JSZip.loadAsync(bytes);
    const read = async (name: string) => {
        const file = zip.file(name);
        if (!file) throw new Error(`missing part ${name}`);
        return file.async('string');
    };
    return { zip, read };
}

describe('writeXlsx', () => {
    it('writes every part a spreadsheet needs, one worksheet per sheet', async () => {
        const bytes = await writeXlsx([
            { name: 'Summary', columns: [{ header: 'Measure' }, { header: 'Value' }], rows: [['Score', 42]] },
            { name: 'Gaps', columns: [{ header: 'Gap', wrap: true, width: 50 }], rows: [['Missing policy']] },
        ]);
        const { zip, read } = await open(bytes);
        for (const part of [
            '[Content_Types].xml',
            '_rels/.rels',
            'xl/workbook.xml',
            'xl/_rels/workbook.xml.rels',
            'xl/styles.xml',
            'xl/worksheets/sheet1.xml',
            'xl/worksheets/sheet2.xml',
        ]) {
            expect(zip.file(part)).not.toBeNull();
        }
        const workbook = await read('xl/workbook.xml');
        expect(workbook).toContain('name="Summary"');
        expect(workbook).toContain('name="Gaps"');
        const sheet1 = await read('xl/worksheets/sheet1.xml');
        // A number is a number cell; text is an inline string.
        expect(sheet1).toMatch(/<c r="B2"[^>]*><v>42<\/v><\/c>/);
        expect(sheet1).toMatch(/<c r="A2"[^>]*t="inlineStr"[^>]*><is><t[^>]*>Score<\/t><\/is><\/c>/);
        // The header row stays in view.
        expect(sheet1).toContain('ySplit="1"');
    });

    it('shows every digit of a whole number, and leaves a fraction to the general format', async () => {
        const bytes = await writeXlsx([
            { name: 'S', columns: [{ header: 'H' }], rows: [[5_497_558_138_880], [0], [1.5], ['12']] },
        ]);
        const { read } = await open(bytes);
        const sheet = await read('xl/worksheets/sheet1.xml');
        const formats = [...(await read('xl/styles.xml')).split('<cellXfs')[1].matchAll(/<xf numFmtId="(\d+)"/g)].map((m) => m[1]);
        const formatOf = (ref: string) => formats[Number(new RegExp(`<c r="${ref}"(?: s="(\\d+)")?`).exec(sheet)![1] ?? 0)];
        // 1 is the built-in format "0"; 0 is general, which turns 12 digits into an exponent.
        expect(['A2', 'A3', 'A4', 'A5'].map(formatOf)).toEqual(['1', '1', '0', '0']);
    });

    it('never writes a formula: a value starting with = stays text', async () => {
        const bytes = await writeXlsx([
            { name: 'S', columns: [{ header: 'H' }], rows: [['=HYPERLINK("http://x","y")'], ['+1'], ['@SUM(A1)']] },
        ]);
        const sheet = await (await open(bytes)).read('xl/worksheets/sheet1.xml');
        expect(sheet).not.toContain('<f>');
        expect(sheet).toContain('=HYPERLINK(&quot;http://x&quot;,&quot;y&quot;)');
        expect(sheet.match(/t="inlineStr"/g)?.length).toBe(4); // header + three values
    });

    it('makes text XML-safe and cuts it at the cell limit', async () => {
        const long = 'x'.repeat(XLSX_MAX_CELL_CHARS + 10);
        const bytes = await writeXlsx([
            { name: 'S', columns: [{ header: 'H' }], rows: [['a<b>&c\u0001d'], [long]] },
        ]);
        const sheet = await (await open(bytes)).read('xl/worksheets/sheet1.xml');
        expect(sheet).toContain('a&lt;b&gt;&amp;cd');
        expect(sheet).not.toContain('\u0001');
        expect(sheet).not.toContain('x'.repeat(XLSX_MAX_CELL_CHARS + 1));
        expect(sheet).toContain('x'.repeat(XLSX_MAX_CELL_CHARS));
    });

    it('refuses a workbook with no sheet', async () => {
        await expect(writeXlsx([])).rejects.toThrow();
    });
});

describe('xlsx helpers', () => {
    it('names columns A..Z, AA..', () => {
        expect(columnLetter(0)).toBe('A');
        expect(columnLetter(25)).toBe('Z');
        expect(columnLetter(26)).toBe('AA');
        expect(columnLetter(701)).toBe('ZZ');
        expect(columnLetter(702)).toBe('AAA');
    });

    it('keeps sheet names legal and distinct', () => {
        const taken = new Set<string>();
        const a = safeSheetName('Gaps & remediation: [draft]/v1?', taken);
        expect(a).not.toMatch(/[[\]:*?/\\]/);
        expect(a.length).toBeLessThanOrEqual(31);
        const b = safeSheetName('Gaps & remediation: [draft]/v1?', taken);
        expect(b).not.toBe(a);
        expect(safeSheetName('x'.repeat(40), new Set()).length).toBeLessThanOrEqual(31);
    });

    it('escapes the five markup characters', () => {
        expect(xmlText(`<&>"'`)).toBe('&lt;&amp;&gt;&quot;&apos;');
    });
});
