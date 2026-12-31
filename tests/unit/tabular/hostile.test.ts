/**
 * Files made to break the reader, and files that are not what they are called.
 * Each is refused by its own name, before what it carries is used, and nothing
 * is left on disk afterwards.
 */
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { openTabular } from '@/lib/tabular';

import { makeZip, type ZipEntry } from '../../helpers/make-zip';
import { holds } from '../../helpers/pm-seeded-random';
import { readAll, readRows, realWorkbook, sheetXml, streamOf, textRow, workbook, workbookEntries, type WorkbookParts } from '../../helpers/xlsx-parts';

const utf8 = (text: string) => new TextEncoder().encode(text);
const DATA = textRow(1, 'a', 'b') + textRow(2, '1', '2');
const good: WorkbookParts = { sheets: [{ name: 'S', data: DATA }], strings: '<si><t>x</t></si>', styles: '<cellXfs><xf/></cellXfs>' };
const SHEET = 'xl/worksheets/sheet1.xml';

/** The good workbook with some of its entries changed. */
const altered = (change: (entry: ZipEntry) => ZipEntry, extra: ZipEntry[] = [], end = {}) => makeZip([...workbookEntries(good).map(change), ...extra], end);
const withSheet = (text: string) => workbook({ ...good, parts: [{ name: SHEET, text }] });

let tempDir: string;
beforeEach(() => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'tabular-test-'));
});
afterEach(() => {
    const left = readdirSync(tempDir);
    rmSync(tempDir, { recursive: true, force: true });
    expect(left).toEqual([]);
});
const refusal = (bytes: Uint8Array, limits = {}, options = {}) => readAll(bytes, options, { tempDir, limits });

it('reads the workbook every case below starts from', async () => {
    expect((await readRows(altered((e) => e), {}, { tempDir })).stats.rows).toBe(1);
});

it('keeps nothing in the temporary directory even while a workbook is open', async () => {
    const file = await openTabular(streamOf(workbook(good)), { tempDir });
    expect(readdirSync(tempDir)).toEqual([]);
    for await (const row of file.rows()) expect(row.cells).toHaveLength(2);
    await file.close();
});

describe('what a file is comes from its bytes', () => {
    it.each<[string, Uint8Array, string]>([
        ['an HTML page saved as .xls', utf8('\ufeff\r\n<html xmlns:x="urn:excel"><table><tr><td>1</td></tr></table></html>'), 'TABULAR_MARKUP_NOT_SUPPORTED'],
        ['an XML spreadsheet of 2003', utf8('<?xml version="1.0"?><Workbook/>'), 'TABULAR_MARKUP_NOT_SUPPORTED'],
        ['a page in UTF-16', Buffer.from('\ufeff<table >', 'utf16le'), 'TABULAR_MARKUP_NOT_SUPPORTED'],
        ['a PDF', utf8('%PDF-1.7\n1;2\n'), 'TABULAR_NOT_A_TABLE'],
        ['a picture', Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13]), 'TABULAR_NOT_A_TABLE'],
        ['a gzip', Uint8Array.from([0x1f, 0x8b, 8, 8, 1, 2, 3]), 'TABULAR_NOT_A_TABLE'],
        ['a NUL far into a text file', utf8(`a;b\n${'1;2\n'.repeat(5_000)}\u0000;1\n`), 'TABULAR_NOT_A_TABLE'],
        ['a zip of something else', makeZip([{ name: 'data.csv', text: 'a;b' }]), 'TABULAR_NOT_A_TABLE'],
        ['an OpenDocument sheet', makeZip([{ name: 'mimetype', text: 'application/vnd.oasis.opendocument.spreadsheet', stored: true }, { name: 'content.xml', text: '<x/>' }]), 'TABULAR_ODS_NOT_SUPPORTED'],
        ['a Word document', workbook({ parts: [{ name: 'xl/workbook.xml', text: '<w:document xmlns:w="x"/>' }] }), 'TABULAR_NOT_A_TABLE'],
        ['an empty zip', makeZip([]), 'TABULAR_NOT_A_TABLE'],
        ['a binary workbook', workbook({ parts: [{ name: '_rels/.rels', text: '<Relationships><Relationship Id="a" Type="x/officeDocument" Target="xl/workbook.bin"/></Relationships>' }] }), 'TABULAR_XLSB_NOT_SUPPORTED'],
    ])('refuses %s', async (_name, bytes, code) => {
        expect(await refusal(bytes)).toBe(code);
    });

    it('reads a comma-separated file whose first cell only looks like markup', async () => {
        expect((await readRows(utf8('<b>,c\n1,2\n'))).rows[0]!.cells).toEqual(['<b>', 'c']);
    });

    it('is not fooled by an .xls that holds the name of an encrypted package as text', async () => {
        const xls = realWorkbook('old-format.xls');
        expect(await refusal(Buffer.concat([xls, Buffer.from('EncryptedPackage\0'.repeat(20), 'utf16le')]))).toBe('TABULAR_XLS_NOT_SUPPORTED');
    });
});

describe('the package', () => {
    it.each<[string, Uint8Array]>([
        ['cut short', workbook(good).subarray(0, -40)],
        ['with a changed checksum', altered((e) => (e.name === SHEET ? { ...e, statedCrc: 1 } : e))],
        ['that unpacks to less than it says', altered((e) => (e.name === SHEET ? { ...e, statedBytes: 100_000 } : e))],
        ['with fewer entries than it says', altered((e) => e, [], { statedCount: 40 })],
        ['packed in a way no spreadsheet uses', altered((e) => (e.name === SHEET ? { ...e, method: 12 } : e))],
        ['whose packed bytes are not packed', altered((e) => (e.name === SHEET ? { ...e, stored: true, method: 8 } : e))],
    ])('is refused %s', async (_name, bytes) => {
        expect(await refusal(bytes)).toBe('TABULAR_ARCHIVE_DAMAGED');
    });

    it.each(['../evil.xml', '/etc/passwd', 'xl\\sheet.xml', 'xl/../../x', 'c:x', 'a\u0000b', SHEET, 'XL/WORKSHEETS/SHEET1.XML'])('is refused for an entry named %j', async (name) => {
        expect(await refusal(altered((e) => e, [{ name, text: 'x' }]))).toBe('TABULAR_ARCHIVE_UNSAFE_NAME');
    });

    it('is refused as encrypted by the entry that is', async () => {
        expect(await refusal(altered((e) => (e.name === SHEET ? { ...e, encrypted: true } : e)))).toBe('TABULAR_PASSWORD_PROTECTED');
    });

    it('is refused for too many entries before their names are read', async () => {
        expect(await refusal(altered((e) => e, [{ name: '../never-read', text: '' }]), { maxEntries: 6 })).toBe('TABULAR_ARCHIVE_TOO_MANY_ENTRIES');
    });

    it('is refused for what it says it unpacks to, in all or against what is packed', async () => {
        expect(await refusal(workbook(good), { maxInflatedBytes: 500 })).toBe('TABULAR_ARCHIVE_BOMB');
        // 40 MB of spaces packs a thousand to one, in an entry the reader never opens.
        const spaces: ZipEntry = { name: 'xl/media/image1.png', bytes: Buffer.alloc(40 * 1024 * 1024, 32) };
        expect(await refusal(altered((e) => e, [spaces]))).toBe('TABULAR_ARCHIVE_BOMB');
    });

    it('is stopped as soon as it unpacks past what it says', async () => {
        const lie = altered((e) => (e.name === SHEET ? { ...e, text: sheetXml(DATA + ' '.repeat(30_000_000)), statedBytes: 400 } : e));
        expect(await refusal(lie)).toBe('TABULAR_ARCHIVE_BOMB');
    });

    it('is refused when it says it holds more packed bytes than the file has', async () => {
        const bytes = Buffer.from(workbook(good));
        // The first directory entry's packed size.
        bytes.writeUInt32LE(5_000_000, bytes.indexOf(Buffer.from([0x50, 0x4b, 1, 2])) + 20);
        expect(await refusal(bytes)).toBe('TABULAR_ARCHIVE_BOMB');
    });

    it('is refused over the size limit, and one shorter than it was said to be', async () => {
        const bytes = workbook(good);
        expect(await refusal(bytes, { maxBytes: { csv: 0, xlsx: bytes.length - 1 } })).toBe('TABULAR_FILE_TOO_LARGE');
        expect(await readAll(bytes, {}, { tempDir, bytes: bytes.length + 1 })).toBe('TABULAR_FILE_INCOMPLETE');
    });

    it('leaves nothing behind when the stream breaks while it is copied', async () => {
        const broken = async function* () {
            yield workbook(good).subarray(0, 500);
            await new Promise((resolve) => setTimeout(resolve, 5));
            throw new Error('connection reset');
        };
        await expect(openTabular(broken, { tempDir })).rejects.toThrow('connection reset');
    });
});

describe('the XML', () => {
    const doctype = '<!DOCTYPE x [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;">]>';
    it.each<[string, string]>([
        ['a document type', `<?xml version="1.0"?>${doctype}${sheetXml(textRow(1, 'a') + textRow(2, '&b;'))}`],
        ['an external entity', `<!DOCTYPE x SYSTEM "http://127.0.0.1:1/x.dtd">${sheetXml(DATA)}`],
        ['an entity nothing declares', sheetXml(textRow(1, 'a') + textRow(2, '&b;'))],
    ])('is refused for %s', async (_name, text) => {
        expect(await refusal(withSheet(text))).toBe('TABULAR_XML_NOT_ALLOWED');
    });

    it('is refused for a document type in every part it reads', async () => {
        for (const { name, text } of workbookEntries(good)) {
            const bytes = workbook({ ...good, parts: [{ name, text: doctype + text!.replace(/^<\?xml[^>]*\?>/, '') }] });
            expect([name, await refusal(bytes)]).toEqual([name, 'TABULAR_XML_NOT_ALLOWED']);
        }
    });

    it.each<[string, string]>([
        ['stops part way', sheetXml(DATA).slice(0, -20)],
        ['closes what it did not open', sheetXml(`${DATA}</row>`)],
        ['nests without end', sheetXml(DATA + '<a>'.repeat(100) + '</a>'.repeat(100))],
        ['has a tag that never ends', sheetXml(`${DATA}<row r="3" x="${'y'.repeat(200_000)}`)],
        ['has an attribute without its quotes', sheetXml('<row r=1></row>')],
        ['has rows out of order', sheetXml(textRow(1, 'a') + textRow(5, '1') + textRow(4, '2'))],
        ['has a row past the end of a sheet', sheetXml(textRow(1, 'a') + textRow(1_048_577, '1'))],
        ['has a row numbered in words', sheetXml('<row r="one"/>')],
        ['has two cells in one place', sheetXml('<row r="1"><c r="B1"><v>1</v></c><c r="B1"><v>2</v></c></row>')],
        ['has a cell past the last column', sheetXml('<row r="1"><c r="ZZZZ1"><v>1</v></c></row>')],
        ['points at shared text that is not there', sheetXml(`${textRow(1, 'a')}<row r="2"><c t="s"><v>9</v></c></row>`)],
        ['has a cell of no known kind', sheetXml('<row r="1"><c t="zz"><v>9</v></c></row>')],
        ['is not a worksheet', '<chartsheet/>'],
        ['has a character that is none', sheetXml(textRow(1, '&#xD800;'))],
    ])('is refused when it %s', async (_name, text) => {
        expect(await refusal(withSheet(text))).toBe('TABULAR_WORKBOOK_DAMAGED');
    });

    it('is refused in any encoding but UTF-8', async () => {
        const text = `<?xml version="1.0" encoding="UTF-16"?>${doctype}${sheetXml(DATA)}`;
        expect(await refusal(workbook({ ...good, parts: [{ name: SHEET, bytes: Buffer.from(`\ufeff${text}`, 'utf16le') }] }))).toBe('TABULAR_WORKBOOK_DAMAGED');
    });

    it('is read past comments, instructions and a `>` inside an attribute, wherever a piece ends', async () => {
        const inside = `<!-- <row r="9"> --><?x <c> ?>${textRow(1, 'a')}<!----><row r="2" note='a > "b"'><c t="inlineStr"><is><t>1 &lt; <!-- x --><![CDATA[2 ]] > &amp;]]></t></is></c></row>`;
        // Padding moves every construct across the 64 KB pieces the part unpacks in.
        for (let pad = 65_536 - 420; pad < 65_536; pad += 7) {
            const { rows } = await readRows(withSheet(sheetXml(' '.repeat(pad) + inside)));
            expect(rows.map((r) => r.cells)).toEqual([['a'], ['1 < 2 ]] > &amp;']]);
        }
    });
});

describe('what a workbook points at', () => {
    it('never follows a relationship out of the package', async () => {
        const rels = (target: string) =>
            workbookEntries(good).find((e) => e.name === 'xl/_rels/workbook.xml.rels')!.text!.replace('Target="worksheets/sheet1.xml"', `Target="${target}" TargetMode="External"`);
        for (const target of ['http://127.0.0.1:1/sheet.xml', 'worksheets/sheet1.xml', 'file:///etc/passwd']) {
            expect(await refusal(workbook({ ...good, parts: [{ name: 'xl/_rels/workbook.xml.rels', text: rels(target) }] }))).toBe('TABULAR_WORKBOOK_DAMAGED');
        }
    });

    it('never opens macros, external links or connections', async () => {
        // Each states a size it does not have: opening one would refuse the file.
        const unopened = ['xl/vbaProject.bin', 'xl/externalLinks/externalLink1.xml', 'xl/connections.xml'].map((name) => ({ name, text: 'x', statedBytes: 9 }));
        expect((await readRows(altered((e) => e, unopened))).stats.rows).toBe(1);
    });

    it('refuses shared text over its memory limit', async () => {
        const strings = Array.from({ length: 300 }, (_, i) => `<si><t>${'я'.repeat(100)}${i}</t></si>`).join('');
        expect(await refusal(workbook({ ...good, strings }), { maxSharedStringBytes: 50_000 })).toBe('TABULAR_SHARED_STRINGS_TOO_LARGE');
        expect(await refusal(workbook({ ...good, strings }), { maxSharedStringBytes: 80_000 })).not.toBe('TABULAR_SHARED_STRINGS_TOO_LARGE');
    });
});

describe('a damaged workbook is answered with rows or a named refusal, and no other error', () => {
    /**
     * What each came to. Sixteen are read at a time: a read waits for the disk
     * more than it computes, and one after another twelve hundred of them took
     * a test past its time on a busy machine.
     */
    async function outcomesOf(damaged: Uint8Array[]): Promise<Set<string>> {
        const outcomes = new Set<string>();
        for (let i = 0; i < damaged.length; i += 16) {
            const results = await Promise.all(damaged.slice(i, i + 16).map((bytes) => refusal(bytes)));
            for (const result of results) outcomes.add(typeof result === 'string' ? result : 'read');
        }
        return outcomes;
    }
    const unnamed = (outcomes: Set<string>) => [...outcomes].filter((o) => !/^(read|TABULAR_[A-Z_]+)$/.test(o));

    it('when bytes of the package changed', async () => {
        const bytes = workbook(good);
        const cases: Uint8Array[] = [];
        holds(400, (d) => {
            const copy = Uint8Array.from(bytes);
            for (let n = d.int(1, 4); n > 0; n--) copy[d.int(4, copy.length - 1)] = d.int(0, 255);
            cases.push(d.chance(0.1) ? copy.subarray(0, d.int(4, copy.length)) : copy);
        });
        const outcomes = await outcomesOf(cases);
        expect(outcomes.size).toBeGreaterThan(5);
        expect(unnamed(outcomes)).toEqual([]);
    });

    it('when characters of a part inside a sound package changed', async () => {
        const cases: Uint8Array[] = [];
        holds(800, (d) => {
            const part = d.pick(workbookEntries(good));
            let text = part.text!;
            for (let n = d.int(1, 3); n > 0; n--) {
                const at = d.int(0, text.length);
                text = text.slice(0, at) + d.pick(['', '<', '>', '"', "'", '&', ';', '/', '=', ' ', '9', '<!', '<?', '-->', ']]>', '&#0;']) + text.slice(at + d.int(0, 6));
            }
            cases.push(workbook({ ...good, parts: [{ name: part.name, text }] }));
        });
        const outcomes = await outcomesOf(cases);
        expect(outcomes.size).toBeGreaterThan(4);
        expect(unnamed(outcomes)).toEqual([]);
    });
});
