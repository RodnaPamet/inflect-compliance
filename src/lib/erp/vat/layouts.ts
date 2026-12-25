/**
 * The fixed-width layouts of the period files (Inflect Business P17.2):
 * DEKLAR.TXT, PRODAGBI.TXT and POKUPKI.TXT (ППЗДДС приложение 12) and VIES.TXT
 * (приложение 15). Pure.
 *
 * Every record has one length, no separators, and ends CR LF. Text is
 * left-aligned, a number right-aligned with a point and two decimals and never
 * a leading zero or a thousands separator. The widths come from a secondary
 * copy of приложение 12 (`ruleset.ts` says so); no sample file from НАП could be
 * checked against them.
 */
import { minorAsText } from '../ledger';
import { fieldText } from './cp1251';
import {
    PURCHASE_AMOUNT_FIELDS, RETURN_BOXES, SALES_AMOUNT_FIELDS, type ReturnBoxes, type SummedBox,
} from './ruleset';
import type { Registers } from './registers';
import type { ViesStatement } from './vies';

export type FieldKind = 'TEXT' | 'INTEGER' | 'AMOUNT' | 'RATIO' | 'PERIOD' | 'DAY' | 'MONTH';

export interface FieldSpec {
    readonly code: string;
    readonly length: number;
    readonly kind: FieldKind;
    readonly required: boolean;
}

function field(code: string, length: number, kind: FieldKind, required = true): FieldSpec {
    return { code, length, kind, required };
}
const amount = (code: string, length = 15): FieldSpec => field(code, length, 'AMOUNT');

/** The return's calculated boxes, in file order after the summed ones. */
const CALCULATED = ['40', '50', '60', '70', '71', '80', '81', '82'] as const;

export const DEKLAR_LAYOUT: readonly FieldSpec[] = [
    field('00-01', 15, 'TEXT'), field('00-02', 50, 'TEXT'), field('00-03', 6, 'PERIOD'), field('00-04', 50, 'TEXT'),
    field('00-05', 15, 'INTEGER'), field('00-06', 15, 'INTEGER'),
    ...RETURN_BOXES.map(({ box }) => amount(`01-${box}`)),
    field('01-33', 4, 'RATIO'),
    ...CALCULATED.map((box) => amount(`01-${box}`)),
];

export const PRODAGBI_LAYOUT: readonly FieldSpec[] = [
    field('02-00', 15, 'TEXT'), field('02-01', 6, 'PERIOD'), field('02-02', 4, 'TEXT', false), field('02-03', 15, 'INTEGER'),
    field('02-04', 2, 'TEXT'), field('02-05', 20, 'TEXT'), field('02-06', 10, 'DAY'), field('02-07', 15, 'TEXT', false),
    field('02-08', 50, 'TEXT', false), field('02-09', 30, 'TEXT', false),
    ...SALES_AMOUNT_FIELDS.map((code) => amount(code)),
    field('02-27', 2, 'TEXT', false),
];

export const POKUPKI_LAYOUT: readonly FieldSpec[] = [
    field('03-02', 15, 'TEXT'), field('03-01', 6, 'PERIOD'), field('03-03', 4, 'TEXT', false), field('03-04', 15, 'INTEGER'),
    field('03-05', 2, 'TEXT'), field('03-06', 20, 'TEXT'), field('03-07', 10, 'DAY'), field('03-08', 15, 'TEXT', false),
    field('03-09', 50, 'TEXT', false), field('03-10', 30, 'TEXT', false),
    ...PURCHASE_AMOUNT_FIELDS.map((code) => amount(code)),
    field('03-45', 2, 'TEXT', false),
];

export const VIES_LAYOUTS = {
    VHR: [field('VHR.1', 3, 'TEXT'), field('VHR.2', 7, 'MONTH'), field('VHR.3', 5, 'INTEGER')],
    VDR: [
        field('VDR.1', 3, 'TEXT'), field('VDR.2', 15, 'TEXT'), field('VDR.3', 150, 'TEXT'), field('VDR.4', 50, 'TEXT'),
        field('VDR.5', 4, 'INTEGER'), field('VDR.6', 150, 'TEXT'), field('VDR.7', 1, 'TEXT'),
    ],
    VTR: [field('VTR.1', 3, 'TEXT'), field('VTR.2', 15, 'TEXT'), field('VTR.3', 150, 'TEXT'), field('VTR.4', 200, 'TEXT')],
    TTR: [field('TTR.1', 3, 'TEXT'), amount('TTR.2', 12), amount('TTR.3', 12)],
    VIR: [
        field('VIR.1', 3, 'TEXT'), field('VIR.2', 5, 'INTEGER'), field('VIR.3', 15, 'TEXT'), amount('VIR.4', 12), amount('VIR.5', 12),
        amount('VIR.6', 12), field('VIR.7', 7, 'MONTH', false),
    ],
} as const satisfies Record<string, readonly FieldSpec[]>;
export type ViesRecordType = keyof typeof VIES_LAYOUTS;

export const ERP_TAX_FILE_KINDS = ['DEKLAR', 'PRODAGBI', 'POKUPKI', 'VIES'] as const;
export type ErpTaxFileKind = (typeof ERP_TAX_FILE_KINDS)[number];
export const TAX_FILE_NAMES: Readonly<Record<ErpTaxFileKind, string>> = {
    DEKLAR: 'DEKLAR.TXT', PRODAGBI: 'PRODAGBI.TXT', POKUPKI: 'POKUPKI.TXT', VIES: 'VIES.TXT',
};

export function recordLength(layout: readonly FieldSpec[]): number {
    return layout.reduce((sum, f) => sum + f.length, 0);
}

export type FieldValue = string | number | null;

/** A value a field cannot hold: refused, never cut. */
export class TaxFieldError extends RangeError {
    constructor(readonly fieldCode: string) {
        super(`the value does not fit field ${fieldCode}`);
    }
}

function compactMonth(periodCode: string): string {
    return `${periodCode.slice(5, 7)}/${periodCode.slice(0, 4)}`;
}

/** Names and addresses are the only texts cut to their width; an identifier or number that does not fit is refused. */
const CUT_FIELDS: ReadonlySet<string> = new Set([
    '00-02', '00-04', '02-08', '02-09', '03-09', '03-10', 'VDR.3', 'VDR.4', 'VDR.6', 'VTR.3', 'VTR.4',
]);

function renderField(spec: FieldSpec, value: FieldValue): string {
    let text = '';
    if (value !== null && value !== '') {
        if (spec.kind === 'AMOUNT') text = minorAsText(Number(value));
        else if (spec.kind === 'INTEGER') text = String(Number(value));
        else if (spec.kind === 'RATIO') text = minorAsText(Math.round(Number(value) / 100));
        else if (spec.kind === 'PERIOD') text = String(value).replace('-', '');
        else if (spec.kind === 'MONTH') text = compactMonth(String(value));
        else if (spec.kind === 'DAY') text = `${String(value).slice(8, 10)}/${String(value).slice(5, 7)}/${String(value).slice(0, 4)}`;
        else text = fieldText(String(value));
    }
    if (text.length > spec.length) {
        if (!CUT_FIELDS.has(spec.code)) throw new TaxFieldError(spec.code);
        text = text.slice(0, spec.length).trimEnd();
    }
    const right = spec.kind === 'AMOUNT' || spec.kind === 'INTEGER' || spec.kind === 'RATIO';
    return right ? text.padStart(spec.length, ' ') : text.padEnd(spec.length, ' ');
}

export function renderRecord(layout: readonly FieldSpec[], values: Readonly<Record<string, FieldValue>>): string {
    return layout.map((spec) => renderField(spec, values[spec.code] ?? null)).join('');
}

function joined(records: readonly string[]): string {
    return records.map((r) => `${r}\r\n`).join('');
}

/** The filer, as the files name it. */
export interface TaxFiler {
    readonly vatNumber: string;
    readonly legalName: string;
    readonly address: string;
    readonly submitterId: string;
    readonly submitterName: string;
    readonly submitterCity: string;
    readonly submitterPostcode: string;
    readonly submitterAddress: string;
    /** A for a proxy, R for the legal representative. */
    readonly submitterCapacity: 'A' | 'R';
}

export function renderDeklar(filer: TaxFiler, periodCode: string, registers: Registers, boxes: ReturnBoxes): string {
    const values: Record<string, FieldValue> = {
        '00-01': filer.vatNumber, '00-02': filer.legalName, '00-03': periodCode, '00-04': `${filer.submitterId} ${filer.submitterName}`,
        '00-05': registers.sales.length, '00-06': registers.purchases.length, '01-33': boxes.coefficientBp,
    };
    for (const { box } of RETURN_BOXES) values[`01-${box}`] = boxes[box as SummedBox];
    for (const box of CALCULATED) values[`01-${box}`] = boxes[box];
    return joined([renderRecord(DEKLAR_LAYOUT, values)]);
}

export function renderProdagbi(filer: TaxFiler, periodCode: string, registers: Registers): string {
    return joined(registers.sales.map((row) => {
        const values: Record<string, FieldValue> = {
            '02-00': filer.vatNumber, '02-01': periodCode, '02-03': row.row, '02-04': row.documentCode, '02-05': row.documentNumber,
            '02-06': row.documentDay, '02-07': row.counterpartyId, '02-08': row.counterpartyName, '02-09': row.subject,
        };
        for (const code of SALES_AMOUNT_FIELDS) values[code] = row.cells[code] ?? 0;
        return renderRecord(PRODAGBI_LAYOUT, values);
    }));
}

export function renderPokupki(filer: TaxFiler, periodCode: string, registers: Registers): string {
    return joined(registers.purchases.map((row) => {
        const values: Record<string, FieldValue> = {
            '03-02': filer.vatNumber, '03-01': periodCode, '03-04': row.row, '03-05': row.documentCode, '03-06': row.documentNumber,
            '03-07': row.documentDay, '03-08': row.counterpartyId, '03-09': row.counterpartyName, '03-10': row.subject,
        };
        for (const code of PURCHASE_AMOUNT_FIELDS) values[code] = row.cells[code] ?? 0;
        return renderRecord(POKUPKI_LAYOUT, values);
    }));
}

export function renderVies(filer: TaxFiler, periodCode: string, statement: ViesStatement): string {
    return joined([
        renderRecord(VIES_LAYOUTS.VHR, { 'VHR.1': 'VHR', 'VHR.2': periodCode, 'VHR.3': statement.rows.length }),
        renderRecord(VIES_LAYOUTS.VDR, {
            'VDR.1': 'VDR', 'VDR.2': filer.submitterId, 'VDR.3': filer.submitterName, 'VDR.4': filer.submitterCity,
            'VDR.5': filer.submitterPostcode, 'VDR.6': filer.submitterAddress, 'VDR.7': filer.submitterCapacity,
        }),
        renderRecord(VIES_LAYOUTS.VTR, { 'VTR.1': 'VTR', 'VTR.2': filer.vatNumber, 'VTR.3': filer.legalName, 'VTR.4': filer.address }),
        renderRecord(VIES_LAYOUTS.TTR, { 'TTR.1': 'TTR', 'TTR.2': statement.totalMinor, 'TTR.3': statement.goodsMinor }),
        ...statement.rows.map((row) => renderRecord(VIES_LAYOUTS.VIR, {
            'VIR.1': 'VIR', 'VIR.2': row.row, 'VIR.3': row.vatNumber, 'VIR.4': row.goodsMinor, 'VIR.5': row.triangularMinor,
            'VIR.6': row.servicesMinor, 'VIR.7': row.originPeriodCode,
        })),
    ]);
}
