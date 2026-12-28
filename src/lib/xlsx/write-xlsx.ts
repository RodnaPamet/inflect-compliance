/**
 * A minimal .xlsx writer (#6290), on jszip, with no new dependency.
 *
 * It writes what a report needs and nothing else: several sheets, a bold
 * header row that stays in view, column widths, wrapped text, numbers and
 * text. No formulas, no shared strings, no styles beyond those and a whole
 * number shown with all its digits.
 *
 * Every text cell is an INLINE STRING (`t="inlineStr"`). A spreadsheet reads
 * an inline string as text, never as a formula, so a value beginning with
 * `=`, `+`, `-` or `@` stays the characters it is. That is why nothing here
 * prefixes a value the way the CSV writers must (`neutralizeCsvCell`): the
 * prefix would be shown, and the cell type already holds the line.
 *
 * Text is made XML-safe: the five markup characters are escaped, characters
 * XML 1.0 forbids (most C0 controls, lone surrogates, U+FFFE/U+FFFF) are
 * dropped, and a cell is cut at the 32,767 characters a spreadsheet holds.
 *
 * Server-only by use, not by import: nothing here reads the disk.
 */
import JSZip from 'jszip';

export type XlsxCell = string | number | null | undefined;

export interface XlsxColumn {
    header: string;
    /** Width in characters; 12 when absent. */
    width?: number;
    /** Wrap long text onto several lines. */
    wrap?: boolean;
}

export interface XlsxSheet {
    name: string;
    columns: readonly XlsxColumn[];
    rows: ReadonlyArray<readonly XlsxCell[]>;
}

/** What a spreadsheet cell can hold. */
export const XLSX_MAX_CELL_CHARS = 32_767;
const MAX_SHEET_NAME = 31;

// Characters XML 1.0 does not allow, and lone surrogates.
const INVALID_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

export function xmlText(value: string): string {
    return value
        .replace(INVALID_XML, '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

/** A1-style column letters: 0 → A, 25 → Z, 26 → AA. */
export function columnLetter(index: number): string {
    let n = index + 1;
    let out = '';
    while (n > 0) {
        const rem = (n - 1) % 26;
        out = String.fromCharCode(65 + rem) + out;
        n = Math.floor((n - 1) / 26);
    }
    return out;
}

/**
 * A sheet name a spreadsheet accepts: none of `[ ] : * ? / \`, not empty, at
 * most 31 characters, and unique in the workbook (a repeat gets ` (2)`).
 */
export function safeSheetName(name: string, taken: Set<string>): string {
    const base = name.replace(/[[\]:*?/\\]/g, ' ').replace(INVALID_XML, '').trim().slice(0, MAX_SHEET_NAME) || 'Sheet';
    let candidate = base;
    for (let n = 2; taken.has(candidate.toLowerCase()); n++) {
        const suffix = ` (${n})`;
        candidate = base.slice(0, MAX_SHEET_NAME - suffix.length) + suffix;
    }
    taken.add(candidate.toLowerCase());
    return candidate;
}

// Style indexes into styles.xml's cellXfs.
const STYLE_DEFAULT = 0;
const STYLE_HEADER = 1;
const STYLE_WRAP = 2;
/** Format "0": the general format shows a number of 12 digits or more with an exponent. */
const STYLE_WHOLE = 3;

function cellXml(ref: string, value: XlsxCell, style: number): string {
    const s = style === STYLE_DEFAULT ? '' : ` s="${style}"`;
    if (value === null || value === undefined || value === '') return `<c r="${ref}"${s}/>`;
    if (typeof value === 'number') {
        return Number.isFinite(value) ? `<c r="${ref}"${s}><v>${value}</v></c>` : `<c r="${ref}"${s}/>`;
    }
    const text = xmlText(value.length > XLSX_MAX_CELL_CHARS ? value.slice(0, XLSX_MAX_CELL_CHARS) : value);
    return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${text}</t></is></c>`;
}

function bodyStyle(column: XlsxColumn, value: XlsxCell): number {
    if (column.wrap) return STYLE_WRAP;
    return Number.isInteger(value) ? STYLE_WHOLE : STYLE_DEFAULT;
}

function sheetXml(sheet: XlsxSheet): string {
    const cols = sheet.columns
        .map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${c.width ?? 12}" customWidth="1"/>`)
        .join('');
    const header = `<row r="1">${sheet.columns
        .map((c, i) => cellXml(`${columnLetter(i)}1`, c.header, STYLE_HEADER))
        .join('')}</row>`;
    const body = sheet.rows
        .map((row, r) => {
            const n = r + 2;
            const cells = sheet.columns
                .map((c, i) => cellXml(`${columnLetter(i)}${n}`, row[i], bodyStyle(c, row[i])))
                .join('');
            return `<row r="${n}">${cells}</row>`;
        })
        .join('');
    return (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
        '<sheetViews><sheetView workbookViewId="0">' +
        '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' +
        '</sheetView></sheetViews>' +
        `<cols>${cols}</cols>` +
        `<sheetData>${header}${body}</sheetData>` +
        '</worksheet>'
    );
}

const STYLES_XML =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font>' +
    '<font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
    '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="4">' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
    '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1">' +
    '<alignment vertical="top" wrapText="1"/></xf>' +
    '<xf numFmtId="1" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
    '</cellXfs>' +
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
    '</styleSheet>';

/** The workbook as .xlsx bytes. At least one sheet is required. */
export async function writeXlsx(sheets: readonly XlsxSheet[]): Promise<Uint8Array> {
    if (sheets.length === 0) throw new Error('writeXlsx: a workbook needs at least one sheet');
    const taken = new Set<string>();
    const names = sheets.map((s) => safeSheetName(s.name, taken));

    const zip = new JSZip();
    zip.file(
        '[Content_Types].xml',
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
            '<Default Extension="xml" ContentType="application/xml"/>' +
            '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
            '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
            sheets
                .map(
                    (_, i) =>
                        `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
                )
                .join('') +
            '</Types>',
    );
    zip.file(
        '_rels/.rels',
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
            '</Relationships>',
    );
    zip.file(
        'xl/workbook.xml',
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
            'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
            names.map((n, i) => `<sheet name="${xmlText(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') +
            '</sheets></workbook>',
    );
    zip.file(
        'xl/_rels/workbook.xml.rels',
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
            sheets
                .map(
                    (_, i) =>
                        `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
                )
                .join('') +
            `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
            '</Relationships>',
    );
    zip.file('xl/styles.xml', STYLES_XML);
    sheets.forEach((s, i) => zip.file(`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s)));
    return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

/** The media type of an .xlsx file. */
export const XLSX_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
