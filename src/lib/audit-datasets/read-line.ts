/**
 * ONE LINE OF A CLIENT'S FILE, READ AS THE AUDITOR SAID (Infleqt Audit 6b): the
 * canonical cells of its kind, everything wrong with it, or that it is left out.
 *
 * A file is untrusted text. A cell is judged only when its column is mapped, and
 * every problem of a line is found at once, so a person corrects a file in one
 * go.
 *
 * Pure: the page shows its sample lines through the same function as the job.
 */
import type { TabularIssueCode, TabularRow } from '@/lib/tabular/types';
import { asSeen, dayCell, decimalCell, shownText, type DayRefusal, type DecimalRefusal } from '@/lib/tabular/values';
import { currencyWritten } from './currencies';
import { DATASET_KIND_SPECS, canonicalText, columnTypeOf, isInPeriod, lineProblems, type DatasetColumn } from './kinds';
import { addsUp, looksLikeATotal, typeKey, type DatasetDeclaration, type MappedField, type MovementFlow } from './reading';
import type { RowRefusalCode } from './refusals';

export interface CellRefusal {
    /** 1 for the first column; null when the line as a whole is refused. */
    columnNo: number | null;
    fieldKey: string | null;
    code: RowRefusalCode;
    cellText: string | null;
}

export type LineRead =
    | { values: (string | null)[]; rounded: DatasetColumn[] }
    | { refusals: CellRefusal[] }
    | { leftOut: 'ABOVE' | 'BELOW' | 'PERIOD' };

/** What a row can have wrong as a whole: its cells cannot be trusted to be where they should. */
const OF_THE_LINE: Partial<Record<TabularIssueCode, RowRefusalCode>> = {
    ROW_TOO_SHORT: 'ROW_TOO_SHORT',
    ROW_TOO_LONG: 'ROW_TOO_LONG',
    ROW_TOO_LARGE: 'ROW_TOO_LARGE',
    TEXT_AFTER_QUOTE: 'TEXT_AFTER_QUOTE',
};
const OF_A_CELL: Partial<Record<TabularIssueCode, RowRefusalCode>> = {
    CELL_TOO_LONG: 'CELL_TOO_LONG',
    CELL_ERROR: 'CELL_ERROR',
    FORMULA_NOT_CALCULATED: 'FORMULA_NOT_CALCULATED',
    CELL_NOT_A_NUMBER: 'NOT_A_NUMBER',
    DATE_OUT_OF_RANGE: 'NO_SUCH_DATE',
};
const OF_A_NUMBER: Record<Exclude<DecimalRefusal, 'EMPTY' | 'TOO_MANY_DECIMALS'>, RowRefusalCode> = {
    NOT_A_NUMBER: 'NOT_A_NUMBER',
    BAD_GROUPING: 'NOT_A_NUMBER',
    AMBIGUOUS_GROUPING: 'NUMBER_AMBIGUOUS',
    SCIENTIFIC_NOTATION: 'NUMBER_WAS_SHORTENED',
    TOO_LARGE: 'NUMBER_TOO_LARGE',
};
const OF_A_DAY: Record<Exclude<DayRefusal, 'EMPTY'>, RowRefusalCode> = { NOT_A_DAY: 'NOT_A_DATE', IMPOSSIBLE_DAY: 'NO_SUCH_DATE' };

/** `3,80012E+12`: what Excel leaves of a bar code when it saves a CSV file. Many bar codes become one. */
const SHORTENED = /^\d(?:[.,]\d+)?E[+-]\d{2,3}$/i;

const turned = (value: string | null) => (value === null || value === '0' ? value : value.startsWith('-') ? value.slice(1) : `-${value}`);

/** With a minus, also where the file already has one: a file may write it on the sale and not on its cost. */
const belowZero = (value: string | null) => (value === null || value.startsWith('-') ? value : turned(value));

/** The column of the file a dataset's column is read from: of a pair, the first. */
export function columnNoOf({ mapping }: Pick<DatasetDeclaration, 'mapping'>, column: string): number | null {
    return (mapping[column as MappedField] ?? (column === 'quantity' ? mapping.quantityIn : undefined))?.column ?? null;
}

export function lineReader(declaration: DatasetDeclaration): (row: TabularRow) => LineRead {
    const { kind, mapping, reading, currency, period } = declaration;
    const { columns, oneOf } = DATASET_KIND_SPECS[kind];
    const { flow: flowReading, firstDataLine, lastDataLine } = reading;
    const types = new Map<string, MovementFlow>(flowReading?.by === 'TYPE' ? flowReading.types.map(({ type, flow }) => [typeKey(type), flow]) : []);
    const mapped = new Set(Object.values(mapping).map(({ column }) => column));

    return (row) => {
        if (firstDataLine !== null && row.line < firstDataLine) return { leftOut: 'ABOVE' };
        if (lastDataLine !== null && row.line > lastDataLine) return { leftOut: 'BELOW' };

        const refusals: CellRefusal[] = [];
        const issues = new Map<number, RowRefusalCode>();
        for (const { code, column } of row.issues ?? []) {
            const whole = OF_THE_LINE[code];
            // What a cell says is kept only for a mapped column.
            if (whole) refusals.push({ columnNo: column ?? null, fieldKey: null, code: whole, cellText: null });
            else if (column !== undefined && mapped.has(column)) issues.set(column, OF_A_CELL[code]!);
        }
        if (refusals.length > 0) return { refusals };

        const refused = new Set<string>();
        const refuse = (field: MappedField, code: RowRefusalCode) => {
            const { column } = mapping[field]!;
            refused.add(field === 'quantityIn' || field === 'quantityOut' ? 'quantity' : field);
            refusals.push({ columnNo: column, fieldKey: field, code, cellText: row.cells[column - 1]?.trim() || null });
            return null;
        };
        /** The place of a field's cell, or -1 when there is nothing of it to read. */
        const placeOf = (field: MappedField): number => {
            const column = mapping[field]?.column;
            if (column === undefined) return -1;
            const issue = issues.get(column);
            if (issue) refuse(field, issue);
            return issue ? -1 : column - 1;
        };

        const rounded: DatasetColumn[] = [];
        const text = (field: MappedField): string | null => {
            const at = placeOf(field);
            if (at === -1) return null;
            if (row.types?.[at] === 'day') return refuse(field, 'CODE_IS_A_DATE');
            const said = canonicalText(shownText(row, at));
            if ((field === 'itemCode' || field === 'docNo') && SHORTENED.test(said)) return refuse(field, 'NUMBER_WAS_SHORTENED');
            return said || null;
        };
        const number = (field: MappedField, column: DatasetColumn): string | null => {
            const at = placeOf(field);
            if (at === -1) return null;
            const read = decimalCell(row, at, { style: reading.decimalStyles[field], extraDecimals: 'round' });
            if (!read.ok) return read.reason === 'EMPTY' ? null : refuse(field, OF_A_NUMBER[read.reason as keyof typeof OF_A_NUMBER]);
            if (read.rounded) rounded.push(column);
            return read.value;
        };
        const day = (field: MappedField): string | null => {
            const at = placeOf(field);
            if (at === -1) return null;
            // With no stated format only a workbook's own day is one.
            if (reading.dayFormat === null && row.types?.[at] !== 'day') return asSeen(row.cells[at] ?? '') === '' ? null : refuse(field, 'NOT_A_DATE');
            const read = dayCell(row, at, reading.dayFormat ?? 'yyyy-mm-dd');
            if (!read.ok) return read.reason === 'EMPTY' ? null : refuse(field, OF_A_DAY[read.reason]);
            return read.value;
        };

        const found = new Map<DatasetColumn, string | null>();
        // The day first: a line of another period is left out before the rest of it is judged.
        if (mapping.onDate) {
            const on = day('onDate');
            found.set('onDate', on);
            // The day before the period may be an opening balance's, which only a type can say.
            if (reading.leaveOutOtherPeriods && on !== null && !isInPeriod(on, flowReading?.by === 'TYPE' ? 'OPENING' : null, period)) return { leftOut: 'PERIOD' };
        }

        let flow: MovementFlow | null = null;
        if (flowReading) {
            const type = text('movementType');
            found.set('movementType', type);
            if (flowReading.by === 'TYPE') {
                flow = (type !== null && types.get(typeKey(type))) || null;
                if (!flow && !refused.has('movementType')) refuse('movementType', type === null ? 'VALUE_MISSING' : 'MOVEMENT_TYPE_UNKNOWN');
            }
            const on = found.get('onDate');
            if (reading.leaveOutOtherPeriods && flow !== null && on && !isInPeriod(on, flow, period)) return { leftOut: 'PERIOD' };
        }

        if (mapping.currency) {
            const at = placeOf('currency');
            if (at !== -1) {
                const written = canonicalText(row.cells[at] ?? '');
                if (written === '') refuse('currency', 'VALUE_MISSING');
                else if (currencyWritten(written) !== currency) refuse('currency', 'CURRENCY_DIFFERS');
            }
        }

        for (const column of columns) {
            if (column === 'flow' || found.has(column) || (column === 'quantity' && flowReading?.by === 'COLUMNS')) continue;
            const type = columnTypeOf(column);
            found.set(column, type === 'numeric' ? number(column, column) : type === 'date' ? day(column) : text(column));
        }

        if (flowReading?.by === 'COLUMNS') {
            const came = number('quantityIn', 'quantity');
            const went = number('quantityOut', 'quantity');
            const isIn = went === null || (went === '0' && came !== null);
            if (came !== null && came !== '0' && went !== null && went !== '0') refuse('quantityOut', 'IN_AND_OUT_BOTH');
            flow = isIn ? 'IN' : 'OUT';
            found.set('quantity', isIn ? came : went);
            if (!isIn) turnRound(found);
        } else if (flowReading?.by === 'SIGN') {
            const out = found.get('quantity')?.startsWith('-') === true;
            flow = out ? 'OUT' : 'IN';
            if (out && flowReading.amounts === 'POSITIVE') found.set('amount', belowZero(found.get('amount') ?? null));
        } else if (flow === 'OUT' && flowReading?.by === 'TYPE' && flowReading.outWritten === 'POSITIVE') {
            turnRound(found);
        }

        if (kind === 'SALES_LINES' && reading.returnAmounts === 'POSITIVE' && found.get('quantity')?.startsWith('-')) {
            for (const column of ['amount', 'costAmount'] as const) found.set(column, belowZero(found.get(column) ?? null));
        }

        if (!reading.totalsAreItems && addsUp(kind)) {
            const label = (['itemCode', 'itemName'] as const).find((column) => looksLikeATotal(found.get(column) ?? '', column));
            // The one thing to say of it: what else it lacks, it lacks because it is no item.
            if (label) return { refusals: [{ columnNo: columnNoOf(declaration, label), fieldKey: label, code: 'LOOKS_LIKE_A_TOTAL', cellText: found.get(label)! }] };
        }

        const values = columns.map((column) => (column === 'flow' ? flow : (found.get(column) ?? null)));
        for (const problem of lineProblems(kind, values, period)) {
            // Said already, or missing only because something it goes with could not be read.
            const { column, code } = problem;
            if (column === 'flow' || refused.has(column)) continue;
            if (code === 'VALUE_MISSING' && oneOf?.[0]?.[0] === column && oneOf.flat().some((other) => refused.has(other))) continue;
            const columnNo = columnNoOf(declaration, column);
            refusals.push({ columnNo, fieldKey: column, code, cellText: columnNo === null ? null : row.cells[columnNo - 1]?.trim() || null });
        }
        return refusals.length === 0 ? { values, rounded } : { refusals };
    };
}

/** What went out is a change below zero. */
function turnRound(found: Map<DatasetColumn, string | null>): void {
    for (const column of ['quantity', 'amount'] as const) found.set(column, turned(found.get(column) ?? null));
}
