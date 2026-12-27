/**
 * HOW A CLIENT'S FILE IS TO BE READ (Infleqt Audit 6b): which column each field
 * comes from, how the numbers, the days and the movements are written, and
 * what is left out. The auditor states it once; the page, the start and the job
 * read it here. `read-line.ts` applies it.
 *
 * Pure: the page works out its sample lines with the same code.
 */
import type { CsvDelimiter, CsvEncoding } from '@/lib/tabular/csv-text';
import type { DayFormat, DecimalStyle } from '@/lib/tabular/values';
import { DATASET_CURRENCIES } from './currencies';
import { DATASET_KIND_SPECS, MOVEMENT_FLOWS, canonicalText, columnTypeOf, columnsFitKind, type DatasetColumn, type DatasetKind, type DatasetPeriod } from './kinds';

/** Columns of the file with no column of their own in the dataset: the in/out pair becomes a quantity, a currency is only checked. */
const FILE_ONLY_FIELDS = ['quantityIn', 'quantityOut', 'currency'] as const;
export type MappedField = Exclude<DatasetColumn, 'flow'> | (typeof FILE_ONLY_FIELDS)[number];

export interface MappedColumn {
    /** The column in the file, 1 for the first. */
    column: number;
    header: string;
}
export type DatasetMapping = Partial<Record<MappedField, MappedColumn>>;

export type MovementFlow = (typeof MOVEMENT_FLOWS)[number];

/** How a movement says whether it brings stock in or takes it out. */
export type FlowReading =
    /**
     * One quantity with a sign. The amounts carry the same sign, or are always
     * written positive and are given it.
     */
    | { by: 'SIGN'; amounts: 'SIGNED' | 'POSITIVE' }
    /** A column for what came in and one for what went out. */
    | { by: 'COLUMNS' }
    /**
     * A column that names the type. What goes out is written positive and is
     * turned round, or already negative and is kept.
     */
    | { by: 'TYPE'; types: { type: string; flow: MovementFlow }[]; outWritten: 'POSITIVE' | 'NEGATIVE' };

export interface DatasetReading {
    /** A CSV file's shape; null for a workbook. */
    csv: { encoding: CsvEncoding; delimiter: CsvDelimiter; bomLength: number; separatorLine: boolean } | null;
    headerLine: number;
    /** The first and last line that hold data, where the auditor said so; what lies outside is counted and left out. */
    firstDataLine: number | null;
    lastDataLine: number | null;
    /** Null: only a number that can be read one way is read. */
    decimalStyle: DecimalStyle | null;
    /** Null where no day is mapped, or a workbook's days are days. */
    dayFormat: DayFormat | null;
    /** Movements only. */
    flow: FlowReading | null;
    leaveOutOtherPeriods: boolean;
}

/** What the auditor stated of one import. */
export interface DatasetDeclaration {
    kind: DatasetKind;
    mapping: DatasetMapping;
    reading: DatasetReading;
    currency: string | null;
    vatBasis: 'EXCLUDED' | 'INCLUDED' | null;
    period: DatasetPeriod;
}

export const HEADER_TEXT_MAX = 200;
export const MOVEMENT_TYPES_MAX = 200;

const MONEY: readonly DatasetColumn[] = ['unitCost', 'unitPrice', 'amount', 'costAmount'];

/** A header as it is kept and compared: the text of its cell, in one form. */
export function headerText(cell: string): string {
    return canonicalText(cell).slice(0, HEADER_TEXT_MAX);
}

/** Movement types are one whatever case they are written in. */
export function typeKey(type: string): string {
    return canonicalText(type).toLowerCase();
}

/** The fields the auditor may map for a kind, in the specification's order. */
export function mappableFields(kind: DatasetKind): MappedField[] {
    const own = DATASET_KIND_SPECS[kind].columns.filter((column): column is Exclude<DatasetColumn, 'flow'> => column !== 'flow');
    return [...own, ...(kind === 'STOCK_MOVEMENTS' ? (['quantityIn', 'quantityOut'] as const) : []), 'currency'];
}

/** The dataset's columns this mapping fills, in the specification's order. */
export function presentColumnsOf(kind: DatasetKind, mapping: DatasetMapping): DatasetColumn[] {
    return DATASET_KIND_SPECS[kind].columns.filter((column) => {
        if (column === 'flow') return true;
        if (column === 'quantity' && mapping.quantityIn && mapping.quantityOut) return true;
        return mapping[column] !== undefined;
    });
}

export function hasMoney(columns: readonly string[]): boolean {
    return MONEY.some((column) => columns.includes(column));
}

export type DeclarationProblem =
    /** A field the kind needs has no column: `field` names it, or the first of an either-or. */
    | { code: 'FIELD_NOT_MAPPED'; field: string }
    | { code: 'FIELD_NOT_OF_KIND'; field: string }
    /** One column of the file for two fields. */
    | { code: 'COLUMN_USED_TWICE'; field: string }
    | { code: 'CURRENCY_NEEDED' | 'CURRENCY_NOT_NEEDED' | 'VAT_BASIS_NEEDED' | 'VAT_BASIS_NOT_NEEDED' | 'PERIOD_NEEDED' | 'PERIOD_NOT_NEEDED' | 'PERIOD_BACKWARDS' }
    | { code: 'DAY_FORMAT_NEEDED' | 'FLOW_NEEDED' | 'FLOW_NOT_NEEDED' | 'TYPES_TWICE' | 'LINES_BACKWARDS' };

/** The first thing that keeps a declaration from being an import, or null. The database holds the same rules again. */
export function declarationProblem({ kind, mapping, reading, currency, vatBasis, period }: DatasetDeclaration): DeclarationProblem | null {
    const fields = Object.keys(mapping) as MappedField[];
    const spec = DATASET_KIND_SPECS[kind];
    const allowed = mappableFields(kind);
    const { flow } = reading;

    if ((flow !== null) !== (kind === 'STOCK_MOVEMENTS')) return { code: flow === null ? 'FLOW_NEEDED' : 'FLOW_NOT_NEEDED' };
    for (const field of fields) if (!allowed.includes(field)) return { code: 'FIELD_NOT_OF_KIND', field };
    if (flow) {
        const pair = flow.by === 'COLUMNS';
        const needed: MappedField[] = pair ? ['quantityIn', 'quantityOut'] : flow.by === 'TYPE' ? ['quantity', 'movementType'] : ['quantity'];
        for (const field of needed) if (!mapping[field]) return { code: 'FIELD_NOT_MAPPED', field };
        for (const field of pair ? (['quantity'] as const) : (['quantityIn', 'quantityOut'] as const)) if (mapping[field]) return { code: 'FIELD_NOT_OF_KIND', field };
        if (flow.by === 'TYPE' && new Set(flow.types.map(({ type }) => typeKey(type))).size !== flow.types.length) return { code: 'TYPES_TWICE' };
    }

    const present = presentColumnsOf(kind, mapping);
    const missing = spec.required.find((column) => !present.includes(column));
    if (missing) return { code: 'FIELD_NOT_MAPPED', field: missing };
    if (!columnsFitKind(kind, present)) return { code: 'FIELD_NOT_MAPPED', field: spec.oneOf![0]![0]! };

    // A list with names and no codes may use the name as both.
    const mayShare = (field: MappedField) => field === 'itemCode' || field === 'itemName';
    const taken = new Map<number, MappedField>();
    for (const field of fields) {
        const { column } = mapping[field]!;
        const other = taken.get(column);
        if (other && !(mayShare(other) && mayShare(field))) return { code: 'COLUMN_USED_TWICE', field };
        taken.set(column, field);
    }

    const money = hasMoney(present);
    if (money && (currency === null || !DATASET_CURRENCIES.includes(currency))) return { code: 'CURRENCY_NEEDED' };
    if (!money && (currency !== null || mapping.currency)) return { code: 'CURRENCY_NOT_NEEDED' };
    const vat = kind === 'SALES_LINES' || kind === 'PRICE_LIST';
    if (vat !== (vatBasis !== null)) return { code: vat ? 'VAT_BASIS_NEEDED' : 'VAT_BASIS_NOT_NEEDED' };
    const spans = spec.columns.includes('onDate');
    if (spans !== (period.start !== null)) return { code: spans ? 'PERIOD_NEEDED' : 'PERIOD_NOT_NEEDED' };
    if (!spans && reading.leaveOutOtherPeriods) return { code: 'PERIOD_NOT_NEEDED' };
    if (period.start !== null && period.start > period.end) return { code: 'PERIOD_BACKWARDS' };
    // A CSV file's days are text; a workbook's may be days.
    if (reading.csv && reading.dayFormat === null && present.some((column) => columnTypeOf(column) === 'date')) return { code: 'DAY_FORMAT_NEEDED' };
    const { headerLine, firstDataLine, lastDataLine } = reading;
    if ((firstDataLine !== null && firstDataLine <= headerLine) || (lastDataLine !== null && lastDataLine < (firstDataLine ?? headerLine + 1))) return { code: 'LINES_BACKWARDS' };
    return null;
}
