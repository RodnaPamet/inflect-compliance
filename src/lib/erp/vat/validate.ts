/**
 * An independent reading of the period files (Inflect Business P17.2): takes
 * BYTES and answers what the revenue agency's published checks would refuse.
 *
 * Pure, and deliberately apart from the builder: it reads each record by
 * position from the file itself and sums the registers again, so a mistake in
 * the builder is a finding here rather than a file that agrees with itself. It
 * also reads a file somebody else made, which is how a malformed file is shown
 * to be refused.
 */
import {
    DOCUMENT_CODES, PURCHASE_AMOUNT_FIELDS, RETURN_BOXES, SALES_AMOUNT_FIELDS, isBulgarianVat, isOtherMemberStateVat,
} from './ruleset';
import { decodeCp1251 } from './cp1251';
import {
    DEKLAR_LAYOUT, POKUPKI_LAYOUT, PRODAGBI_LAYOUT, VIES_LAYOUTS, recordLength, type ErpTaxFileKind, type FieldSpec, type ViesRecordType,
} from './layouts';
import { partialCreditOf } from './registers';
import { viesNumberProblem } from './vies';

export const TAX_FILE_FINDINGS = [
    'FILE_MISSING', 'FILE_ENCODING', 'FILE_LINE_ENDING', 'RECORD_LENGTH', 'RECORD_COUNT', 'RECORD_ORDER', 'FIELD_EMPTY', 'FIELD_FORMAT',
    'FILER_NUMBER', 'PERIOD_MISMATCH', 'ROW_NUMBERING', 'DOCUMENT_CODE', 'MIXED_SIGNS', 'IDENTIFIER_WITHOUT_NAME', 'ROW_TOTAL',
    'BOX_MISMATCH', 'BOX_FORMULA', 'VIES_TOTAL', 'VIES_NUMBER_SHAPE', 'VIES_NUMBER_GB', 'VIES_NUMBER_XI', 'VIES_XI_SERVICES',
] as const;
export type TaxFileFindingCode = (typeof TAX_FILE_FINDINGS)[number];

export interface TaxFileFinding {
    readonly code: TaxFileFindingCode;
    readonly file: ErpTaxFileKind;
    /** The record, from 1, or null when the finding is about the file. */
    readonly record: number | null;
    /** The field or box, or null. */
    readonly field: string | null;
}

type Values = Readonly<Record<string, string>>;

const TEXT_SHAPES: Readonly<Record<FieldSpec['kind'], RegExp>> = {
    TEXT: /^\S(.*\S)?$/,
    INTEGER: /^(0|[1-9][0-9]*)$/,
    AMOUNT: /^-?(0|[1-9][0-9]*)\.[0-9]{2}$/,
    RATIO: /^(0\.[0-9]{2}|1\.00)$/,
    PERIOD: /^[0-9]{4}(0[1-9]|1[0-2])$/,
    DAY: /^(0[1-9]|[12][0-9]|3[01])\/(0[1-9]|1[0-2])\/[0-9]{4}$/,
    MONTH: /^(0[1-9]|1[0-2])\/[0-9]{4}$/,
};

/** An amount field as minor units; a malformed one is already a finding and counts as 0. */
function minor(text: string | undefined): number {
    if (!text || !TEXT_SHAPES.AMOUNT.test(text)) return 0;
    const negative = text.startsWith('-');
    const digits = Number(text.replace(/[-.]/g, ''));
    return negative && digits !== 0 ? -digits : digits;
}

class Reader {
    readonly findings: TaxFileFinding[] = [];

    constructor(readonly file: ErpTaxFileKind) {}

    add(code: TaxFileFindingCode, record: number | null = null, field: string | null = null): void {
        this.findings.push({ code, file: this.file, record, field });
    }

    /** The file's records, or none when it cannot be split. */
    lines(bytes: Uint8Array): string[] {
        if (bytes.length === 0) return [];
        const stray = bytes.some((b) => (b < 0x20 && b !== 0x0d && b !== 0x0a) || b === 0x7f || b === 0x98);
        const bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
        if (stray || bom) this.add('FILE_ENCODING');
        const text = decodeCp1251(bytes);
        if (!text.endsWith('\r\n') || /(^|[^\r])\n/.test(text) || /\r(?!\n)/.test(text)) {
            this.add('FILE_LINE_ENDING');
            return [];
        }
        return text.slice(0, -2).split('\r\n');
    }

    /** One record's fields by position, each checked for its own shape and alignment. */
    record(layout: readonly FieldSpec[], line: string, n: number): Values | null {
        if (line.length !== recordLength(layout)) {
            this.add('RECORD_LENGTH', n);
            return null;
        }
        const values: Record<string, string> = {};
        let at = 0;
        for (const spec of layout) {
            const raw = line.slice(at, at + spec.length);
            at += spec.length;
            const text = raw.trim();
            values[spec.code] = text;
            if (text === '') {
                if (spec.required) this.add('FIELD_EMPTY', n, spec.code);
                continue;
            }
            const right = spec.kind === 'AMOUNT' || spec.kind === 'INTEGER' || spec.kind === 'RATIO';
            const aligned = right ? raw.endsWith(text) : raw.startsWith(text);
            if (!aligned || !TEXT_SHAPES[spec.kind].test(text)) this.add('FIELD_FORMAT', n, spec.code);
        }
        return values;
    }
}

/** What a VAT packet is checked against. */
export interface TaxFileExpectation {
    readonly vatNumber: string;
    readonly periodCode: string;
}

function compactPeriod(periodCode: string): string {
    return periodCode.replace('-', '');
}

function sums(rows: readonly Values[], codes: readonly string[]): Record<string, number> {
    return Object.fromEntries(codes.map((code) => [code, rows.reduce((total, row) => total + minor(row[code]), 0)]));
}

function readRegister(
    reader: Reader, bytes: Uint8Array, layout: readonly FieldSpec[], expect: TaxFileExpectation,
    codes: { filer: string; period: string; row: string; document: string; party: string; name: string; amounts: readonly string[]; side: 'sales' | 'purchases' },
): Values[] {
    const rows: Values[] = [];
    reader.lines(bytes).forEach((line, i) => {
        const n = i + 1;
        const values = reader.record(layout, line, n);
        if (!values) return;
        rows.push(values);
        if (values[codes.filer] !== expect.vatNumber) reader.add('FILER_NUMBER', n, codes.filer);
        if (values[codes.period] !== compactPeriod(expect.periodCode)) reader.add('PERIOD_MISMATCH', n, codes.period);
        if (values[codes.row] !== String(n)) reader.add('ROW_NUMBERING', n, codes.row);
        if (!DOCUMENT_CODES[values[codes.document]]?.[codes.side]) reader.add('DOCUMENT_CODE', n, codes.document);
        if (values[codes.party] !== '' && values[codes.name] === '') reader.add('IDENTIFIER_WITHOUT_NAME', n, codes.name);
        const amounts = codes.amounts.map((code) => minor(values[code])).filter((v) => v !== 0);
        if (amounts.some((v) => v > 0) && amounts.some((v) => v < 0)) reader.add('MIXED_SIGNS', n);
    });
    return rows;
}

/** The three files of a VAT return, read and checked against each other. */
export function validateVatFiles(
    files: Readonly<Record<'DEKLAR' | 'PRODAGBI' | 'POKUPKI', Uint8Array | null>>, expect: TaxFileExpectation,
): TaxFileFinding[] {
    const deklar = new Reader('DEKLAR');
    const prodagbi = new Reader('PRODAGBI');
    const pokupki = new Reader('POKUPKI');
    if (!files.DEKLAR) deklar.add('FILE_MISSING');
    if (!files.PRODAGBI) prodagbi.add('FILE_MISSING');
    if (!files.POKUPKI) pokupki.add('FILE_MISSING');
    const done = () => [...deklar.findings, ...prodagbi.findings, ...pokupki.findings];
    if (!files.DEKLAR || !files.PRODAGBI || !files.POKUPKI) return done();

    const sales = readRegister(prodagbi, files.PRODAGBI, PRODAGBI_LAYOUT, expect, {
        filer: '02-00', period: '02-01', row: '02-03', document: '02-04', party: '02-07', name: '02-08', amounts: SALES_AMOUNT_FIELDS, side: 'sales',
    });
    sales.forEach((row, i) => {
        const base = ['02-11', '02-12', '02-13', '02-14', '02-15', '02-16', '02-26'].reduce((t, c) => t + minor(row[c]), 0);
        const tax = ['02-21', '02-22', '02-23', '02-24'].reduce((t, c) => t + minor(row[c]), 0);
        if (minor(row['02-10']) !== base) prodagbi.add('ROW_TOTAL', i + 1, '02-10');
        if (minor(row['02-20']) !== tax) prodagbi.add('ROW_TOTAL', i + 1, '02-20');
    });
    const purchases = readRegister(pokupki, files.POKUPKI, POKUPKI_LAYOUT, expect, {
        filer: '03-02', period: '03-01', row: '03-04', document: '03-05', party: '03-08', name: '03-09', amounts: PURCHASE_AMOUNT_FIELDS, side: 'purchases',
    });

    const lines = deklar.lines(files.DEKLAR);
    if (lines.length !== 1) {
        deklar.add('RECORD_COUNT');
        return done();
    }
    const head = deklar.record(DEKLAR_LAYOUT, lines[0], 1);
    if (!head) return done();
    if (head['00-01'] !== expect.vatNumber || !isBulgarianVat(head['00-01'])) deklar.add('FILER_NUMBER', 1, '00-01');
    if (head['00-03'] !== compactPeriod(expect.periodCode)) deklar.add('PERIOD_MISMATCH', 1, '00-03');
    if (head['00-05'] !== String(sales.length)) deklar.add('RECORD_COUNT', 1, '00-05');
    if (head['00-06'] !== String(purchases.length)) deklar.add('RECORD_COUNT', 1, '00-06');

    const totals = { ...sums(sales, SALES_AMOUNT_FIELDS), ...sums(purchases, PURCHASE_AMOUNT_FIELDS) };
    for (const { box, from } of RETURN_BOXES) {
        const expected = from.reduce((t, code) => t + (totals[code] ?? 0), 0);
        if (minor(head[`01-${box}`]) !== expected) deklar.add('BOX_MISMATCH', 1, `01-${box}`);
    }
    const box = (code: string) => minor(head[`01-${code}`]);
    const coefficientBp = TEXT_SHAPES.RATIO.test(head['01-33']) ? Number(head['01-33'].replace('.', '')) * 100 : 0;
    const credit = box('41') + partialCreditOf(box('42'), coefficientBp) + box('43');
    const result = box('20') - box('40');
    const formulas: readonly (readonly [string, boolean])[] = [
        ['01', box('01') === box('11') + box('12') + box('13') + box('14') + box('15') + box('16')],
        ['20', box('20') === box('21') + box('22') + box('23') + box('24')],
        ['40', box('40') === credit],
        ['50', box('50') === Math.max(result, 0)],
        ['60', box('60') === Math.max(-result, 0)],
        ['71', box('70') + box('71') === box('50') && box('70') >= 0 && box('71') >= 0],
        ['80', box('80') + box('81') + box('82') === box('60')],
    ];
    for (const [code, holds] of formulas) if (!holds) deklar.add('BOX_FORMULA', 1, `01-${code}`);
    return done();
}

/** The VIES file. */
export function validateViesFile(bytes: Uint8Array | null, expect: TaxFileExpectation): TaxFileFinding[] {
    const reader = new Reader('VIES');
    if (!bytes || bytes.length === 0) {
        reader.add('FILE_MISSING');
        return reader.findings;
    }
    const lines = reader.lines(bytes);
    const month = `${expect.periodCode.slice(5, 7)}/${expect.periodCode.slice(0, 4)}`;
    const HEAD: readonly ViesRecordType[] = ['VHR', 'VDR', 'VTR', 'TTR'];
    const heads: Partial<Record<ViesRecordType, Values>> = {};
    const rows: Values[] = [];
    lines.forEach((line, i) => {
        const n = i + 1;
        const wanted: ViesRecordType = HEAD[i] ?? 'VIR';
        if (line.slice(0, 3) !== wanted) {
            reader.add('RECORD_ORDER', n);
            return;
        }
        const values = reader.record(VIES_LAYOUTS[wanted], line, n);
        if (!values) return;
        if (wanted === 'VIR') rows.push(values);
        else heads[wanted] = values;
    });
    if (lines.length > 0 && lines.length < HEAD.length + 1) reader.add('RECORD_COUNT');
    if (heads.VHR) {
        if (heads.VHR['VHR.2'] !== month) reader.add('PERIOD_MISMATCH', 1, 'VHR.2');
        if (heads.VHR['VHR.3'] !== String(rows.length)) reader.add('RECORD_COUNT', 1, 'VHR.3');
    }
    if (heads.VDR && !['A', 'R'].includes(heads.VDR['VDR.7'])) reader.add('FIELD_FORMAT', 2, 'VDR.7');
    if (heads.VTR && heads.VTR['VTR.2'] !== expect.vatNumber) reader.add('FILER_NUMBER', 3, 'VTR.2');
    const total = sums(rows, ['VIR.4', 'VIR.5', 'VIR.6']);
    if (heads.TTR) {
        if (minor(heads.TTR['TTR.2']) !== total['VIR.4'] + total['VIR.5'] + total['VIR.6']) reader.add('VIES_TOTAL', 4, 'TTR.2');
        if (minor(heads.TTR['TTR.3']) !== total['VIR.4']) reader.add('VIES_TOTAL', 4, 'TTR.3');
    }
    rows.forEach((row, i) => {
        const n = HEAD.length + i + 1;
        if (row['VIR.2'] !== String(i + 1)) reader.add('ROW_NUMBERING', n, 'VIR.2');
        const origin = row['VIR.7'] === '' ? null : `${row['VIR.7'].slice(3)}-${row['VIR.7'].slice(0, 2)}`;
        const problem = viesNumberProblem({ vatNumber: row['VIR.3'], servicesMinor: minor(row['VIR.6']), originPeriodCode: origin }, expect.periodCode);
        if (problem) reader.add(problem, n, 'VIR.3');
        else if (!isOtherMemberStateVat(row['VIR.3'])) reader.add('VIES_NUMBER_SHAPE', n, 'VIR.3');
    });
    return reader.findings;
}
