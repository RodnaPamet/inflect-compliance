/** A workbook from the XML of its parts, so a test can write what no program would. */
import { Readable } from 'node:stream';

import { openTabular, TabularRefusal, type TabularFile, type TabularOpenOptions, type TabularRow, type TabularRowsOptions } from '@/lib/tabular';

import workbooks from '../fixtures/tabular/workbooks.json';
import { makeZip, type ZipEntry } from './make-zip';

const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';

/** A workbook a real program wrote. */
export const realWorkbook = (name: keyof typeof workbooks.files) => Buffer.from(workbooks.files[name], 'base64');

export interface WorkbookParts {
    /** What goes between `<sheetData>` and its end, per sheet. */
    sheets?: Array<{ name: string; data: string; state?: string }>;
    /** What goes inside `<sst>`. */
    strings?: string;
    /** What goes inside `<styleSheet>`. */
    styles?: string;
    /** Attributes of `<workbookPr>`. */
    workbookPr?: string;
    /** Attributes of `<calcPr>`. */
    calcPr?: string;
    /** Parts to add, or to put in place of the ones above. */
    parts?: ZipEntry[];
}

export function workbookEntries({ sheets = [{ name: 'Sheet1', data: '' }], strings, styles, workbookPr, calcPr, parts = [] }: WorkbookParts): ZipEntry[] {
    const relationship = (id: string, type: string, target: string) => `<Relationship Id="${id}" Type="${REL}/${type}" Target="${target}"/>`;
    const written: ZipEntry[] = [
        { name: '_rels/.rels', text: `<Relationships xmlns="${PACKAGE_REL}">${relationship('rId1', 'officeDocument', 'xl/workbook.xml')}</Relationships>` },
        {
            name: 'xl/workbook.xml',
            text: `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="${MAIN}" xmlns:r="${REL}">${workbookPr ? `<workbookPr ${workbookPr}/>` : ''}<sheets>${sheets
                .map((s, i) => `<sheet name="${s.name}" sheetId="${i + 1}"${s.state ? ` state="${s.state}"` : ''} r:id="s${i}"/>`)
                .join('')}</sheets>${calcPr ? `<calcPr ${calcPr}/>` : ''}</workbook>`,
        },
        {
            name: 'xl/_rels/workbook.xml.rels',
            text: `<Relationships xmlns="${PACKAGE_REL}">${sheets.map((_, i) => relationship(`s${i}`, 'worksheet', `worksheets/sheet${i + 1}.xml`)).join('')}${relationship('st', 'styles', 'styles.xml')}${relationship('ss', 'sharedStrings', '/xl/sharedStrings.xml')}</Relationships>`,
        },
        ...sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, text: sheetXml(s.data) })),
    ];
    if (strings !== undefined) written.push({ name: 'xl/sharedStrings.xml', text: `<sst xmlns="${MAIN}">${strings}</sst>` });
    if (styles !== undefined) written.push({ name: 'xl/styles.xml', text: `<styleSheet xmlns="${MAIN}">${styles}</styleSheet>` });
    const replaced = new Set(parts.map((p) => p.name));
    return [...written.filter((p) => !replaced.has(p.name)), ...parts];
}

export const sheetXml = (data: string) => `<worksheet xmlns="${MAIN}"><sheetData>${data}</sheetData></worksheet>`;

export const workbook = (parts: WorkbookParts) => makeZip(workbookEntries(parts));

/** A row of inline text, for a sheet whose cells are not what a test is about. */
export const textRow = (line: number, ...cells: string[]) => `<row r="${line}">${cells.map((c) => `<c t="inlineStr"><is><t>${c}</t></is></c>`).join('')}</row>`;

/** Bytes as a stream in pieces of `size`, opened as often as it is asked for. */
export const streamOf =
    (bytes: Uint8Array, size = 1024) =>
    () =>
        Readable.from(
            (function* () {
                for (let at = 0; at < bytes.length; at += size) yield Buffer.from(bytes.subarray(at, at + size));
            })(),
        );

export interface ReadResult {
    file: Pick<TabularFile, 'kind' | 'csv' | 'sheets'>;
    rows: TabularRow[];
    stats: { rows: number; hiddenRows: number; rowsWithIssues: number };
}

/** Everything a file holds, or the refusal's code. */
export async function readAll(bytes: Uint8Array, options: TabularRowsOptions & { sheet?: string | number } = {}, open: TabularOpenOptions = {}): Promise<ReadResult | string> {
    let file: TabularFile | undefined;
    try {
        file = await openTabular(streamOf(bytes), open);
        const read = file.rows(options);
        const rows: TabularRow[] = [];
        for await (const row of read) rows.push(row);
        return { file, rows, stats: { ...read.stats } };
    } catch (err) {
        if (err instanceof TabularRefusal) return err.code;
        throw err;
    } finally {
        await file?.close();
    }
}

/** As `readAll`, for a file the test expects to be read. */
export async function readRows(bytes: Uint8Array, options: TabularRowsOptions & { sheet?: string | number } = {}, open: TabularOpenOptions = {}): Promise<ReadResult> {
    const result = await readAll(bytes, options, open);
    if (typeof result === 'string') throw new Error(`refused: ${result}`);
    return result;
}
