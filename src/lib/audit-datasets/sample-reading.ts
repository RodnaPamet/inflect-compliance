/**
 * HOW THE NUMBERS, THE DAYS AND THE MOVEMENTS OF A FILE ARE WRITTEN (Infleqt
 * Audit 6b), proposed from its first lines. Only what the lines prove is
 * proposed: `03/04/2025` is a day in two ways, so the auditor is asked.
 *
 * Pure.
 */
import type { TabularRow } from '@/lib/tabular/types';
import { DAY_FORMATS, decimalCell, parseDay, parseDecimal, shownText, type DayFormat, type DecimalStyle } from '@/lib/tabular/values';
import { canonicalText, type DatasetKind } from './kinds';
import { MOVEMENT_TYPES_MAX, mappedOf, typeKey, type DatasetMapping, type DatasetReading, type MappedField, type MovementFlow } from './reading';

/** What the sample shows of one column of the file. */
export interface ColumnFacts {
    column: number;
    header: string;
    filled: number;
    blank: number;
    /** The first three different values, cut short. */
    samples: string[];
    /** The decimal sign its text numbers show; `both` when they contradict each other. */
    decimalStyle: DecimalStyle | 'both' | null;
    /** The first number that could be read two ways: `1,234`. */
    ambiguousNumber: string | null;
    /** The ways of writing a day that fit most of its texts, so one bad date does not hide them; none for a column of a workbook's own days. */
    dayFormats: DayFormat[];
    /** How many of its cells are a workbook's own days, and how many are text. */
    ownDays: number;
    texts: number;
    /** One of its own days is after the 12th, so Excel did not swap day and month in it. */
    dayAbove12: boolean;
}

const SAMPLE_VALUE_MAX = 80;

export function columnFacts(rows: readonly TabularRow[], column: number, header: string): ColumnFacts {
    const facts: ColumnFacts = { column, header, filled: 0, blank: 0, samples: [], decimalStyle: null, ambiguousNumber: null, dayFormats: [], ownDays: 0, texts: 0, dayAbove12: false };
    const fits = new Map<DayFormat, number>(DAY_FORMATS.map((format) => [format, 0]));
    for (const row of rows) {
        const text = shownText(row, column - 1).trim();
        if (text === '') {
            facts.blank += 1;
            continue;
        }
        facts.filled += 1;
        const shown = text.slice(0, SAMPLE_VALUE_MAX);
        if (facts.samples.length < 3 && !facts.samples.includes(shown)) facts.samples.push(shown);
        const type = row.types?.[column - 1] ?? 'text';
        if (type === 'day') {
            facts.ownDays += 1;
            facts.dayAbove12 ||= isDayAbove12(text);
        }
        if (type !== 'text') continue;
        const number = parseDecimal(text, { extraDecimals: 'round' });
        if (!number.ok) facts.ambiguousNumber ??= number.reason === 'AMBIGUOUS_GROUPING' ? shown : null;
        else if (number.style !== null) facts.decimalStyle = facts.decimalStyle === null || facts.decimalStyle === number.style ? number.style : 'both';
        facts.texts += 1;
        for (const format of DAY_FORMATS) if (parseDay(text, format).ok) fits.set(format, fits.get(format)! + 1);
    }
    const most = Math.max(...fits.values());
    facts.dayFormats = most * 2 > facts.texts ? DAY_FORMATS.filter((format) => fits.get(format) === most) : [];
    return facts;
}

/** The ways of writing a day that Excel, set to another country, turns into the wrong day. */
export const isSlashed = (format: DayFormat | null) => format === 'dd/mm/yyyy' || format === 'mm/dd/yyyy';

/** Of a day as `yyyy-mm-dd`. */
export const isDayAbove12 = (day: string) => Number(day.slice(8, 10)) > 12;

const TYPE_WORDS: Readonly<Record<MovementFlow, readonly string[]>> = {
    IN: ['приход', 'покупка', 'доставка', 'получаване', 'заприхождаване', 'receipt', 'goods receipt', 'purchase', 'in'],
    OUT: ['разход', 'продажба', 'изписване', 'брак', 'бракуване', 'issue', 'goods issue', 'sale', 'scrap', 'out'],
    TRANSFER: ['трансфер', 'вътрешен трансфер', 'вътрешно движение', 'вътрешно прехвърляне', 'прехвърляне', 'transfer', 'stock transfer', 'internal transfer'],
    OPENING: ['начално салдо', 'начална наличност', 'начални наличности', 'opening balance', 'opening stock'],
};

/** What a movement type probably does to the stock; null when its words do not say. */
export function suggestFlow(type: string): MovementFlow | null {
    const text = typeKey(type).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    const found = (Object.entries(TYPE_WORDS) as [MovementFlow, readonly string[]][]).filter(([, words]) => words.some((word) => text === word || text.startsWith(`${word} `)));
    return found.length === 1 ? found[0]![0] : null;
}

/** How movements go, as far as the sample shows. An answer that is null is the auditor's to give. */
export type ProposedFlow =
    | { by: 'SIGN'; amounts: 'SIGNED' | 'POSITIVE' | null }
    | { by: 'COLUMNS' }
    | { by: 'TYPE'; types: { type: string; flow: MovementFlow }[]; outWritten: 'POSITIVE' | 'NEGATIVE' | null };

export interface ProposedReading {
    decimalStyles: DatasetReading['decimalStyles'];
    /** Columns with a number that can be read two ways, and none that shows which: ask of each. */
    askDecimals: MappedField[];
    dayFormat: DayFormat | null;
    /** More than one way fits: ask which of these. */
    dayFormats: DayFormat[];
    flow: ProposedFlow | null;
    /** Sales: as `amounts` of a movement. */
    returnAmounts: 'SIGNED' | 'POSITIVE' | null;
    /** The movement types of the sample, with what each probably does. */
    movementTypes: { type: string; flow: MovementFlow | null }[];
}

/** What the last file with these headers was read as; the sample wins where it shows something else. */
export type EarlierReading = (Pick<DatasetReading, 'decimalStyles' | 'dayFormat'> & { flow: ProposedFlow | null; returnAmounts: 'SIGNED' | 'POSITIVE' | null }) | null;

export function proposeReading(kind: DatasetKind, mapping: DatasetMapping, rows: readonly TabularRow[], facts: readonly ColumnFacts[], earlier: EarlierReading): ProposedReading {
    const factsOf = (field: MappedField) => facts[mapping[field]!.column - 1];

    const decimalStyles: DatasetReading['decimalStyles'] = {};
    const askDecimals: MappedField[] = [];
    for (const field of mappedOf(mapping, 'numeric')) {
        const found = factsOf(field);
        if (found?.decimalStyle === 'comma' || found?.decimalStyle === 'point') decimalStyles[field] = found.decimalStyle;
        // What another column shows is no proof of this one: 1.250 pieces beside 10,50 lv. may be one and a quarter.
        else if (found?.ambiguousNumber != null) {
            askDecimals.push(field);
            const said = earlier?.decimalStyles[field];
            if (said) decimalStyles[field] = said;
        }
    }

    const days = mappedOf(mapping, 'date').flatMap((field) => factsOf(field) ?? []).filter(({ filled }) => filled > 0);
    // A workbook's own days need no format.
    const written = days.filter((column) => column.dayFormats.length > 0);
    const dayFormats = written.length === 0 ? [] : DAY_FORMATS.filter((format) => written.every((column) => column.dayFormats.includes(format)));
    const dayFormat = dayFormats.length === 1 ? dayFormats[0]! : earlier?.dayFormat && dayFormats.includes(earlier.dayFormat) ? earlier.dayFormat : null;

    const reading: ProposedReading = {
        decimalStyles,
        askDecimals,
        dayFormat,
        dayFormats: dayFormat === null ? dayFormats : [],
        flow: null,
        returnAmounts: kind === 'SALES_LINES' ? proposeReturns(decimalStyles, mapping, rows, earlier?.returnAmounts ?? null) : 'SIGNED',
        movementTypes: [],
    };
    if (kind === 'STOCK_MOVEMENTS') proposeFlow(reading, mapping, rows, earlier?.flow ?? null);
    return reading;
}

/** How many of some figures have a minus, and how many have none; a zero shows nothing. */
export interface Signs {
    negative: number;
    positive: number;
}

const countSigns = (signs: readonly (number | null)[]): Signs => ({ negative: signs.filter((sign) => sign === -1).length, positive: signs.filter((sign) => sign === 1).length });

/** What the signs agree on: null when they do not, undefined when there are none. */
function agreed<T>({ negative, positive }: Signs, withMinus: T, without: T): T | null | undefined {
    if (negative > 0 && positive > 0) return null;
    return negative > 0 ? withMinus : positive > 0 ? without : undefined;
}

function signOf(row: TabularRow, field: MappedField, mapping: DatasetMapping, styles: DatasetReading['decimalStyles']): number | null {
    const at = mapping[field]?.column;
    if (at === undefined) return null;
    const read = decimalCell(row, at - 1, { style: styles[field], extraDecimals: 'round' });
    // Only its sign is looked at, and 1,250 has the same one read either way.
    const known = read.ok || read.reason !== 'AMBIGUOUS_GROUPING' ? read : decimalCell(row, at - 1, { style: 'comma', extraDecimals: 'round' });
    return known.ok ? Math.sign(Number(known.value)) : null;
}

/** The signs of what goes out, by the types said to go out. */
export function signsOfOut(mapping: DatasetMapping, rows: readonly TabularRow[], types: readonly { type: string; flow: MovementFlow | null }[], styles: DatasetReading['decimalStyles']): Signs {
    const out = new Set(types.flatMap(({ type, flow }) => (flow === 'OUT' ? [typeKey(type)] : [])));
    const at = (mapping.movementType?.column ?? 0) - 1;
    return countSigns(rows.filter((row) => out.has(typeKey(row.cells[at] ?? ''))).map((row) => signOf(row, 'quantity', mapping, styles)));
}

/** The signs of the amounts whose quantity has a minus. */
export function signsOfReturned(mapping: DatasetMapping, rows: readonly TabularRow[], styles: DatasetReading['decimalStyles']): Signs {
    const below = rows.filter((row) => signOf(row, 'quantity', mapping, styles) === -1);
    return countSigns((['amount', 'costAmount'] as const).flatMap((field) => below.map((row) => signOf(row, field, mapping, styles))));
}

function proposeReturns(styles: DatasetReading['decimalStyles'], mapping: DatasetMapping, rows: readonly TabularRow[], earlier: 'SIGNED' | 'POSITIVE' | null): 'SIGNED' | 'POSITIVE' | null {
    const shown = agreed(signsOfReturned(mapping, rows, styles), 'SIGNED' as const, 'POSITIVE' as const);
    return shown === undefined ? (earlier ?? 'SIGNED') : shown;
}

function proposeFlow(reading: ProposedReading, mapping: DatasetMapping, rows: readonly TabularRow[], earlier: ProposedFlow | null): void {
    const styles = reading.decimalStyles;
    if (mapping.movementType) {
        const named = new Map(earlier?.by === 'TYPE' ? earlier.types.map(({ type, flow }) => [typeKey(type), flow]) : []);
        const seen = new Map<string, { type: string; flow: MovementFlow | null }>();
        for (const row of rows) {
            const type = canonicalText(row.cells[mapping.movementType.column - 1] ?? '');
            const key = typeKey(type);
            if (type !== '' && !seen.has(key) && seen.size < MOVEMENT_TYPES_MAX) seen.set(key, { type: type.slice(0, 100), flow: named.get(key) ?? suggestFlow(type) });
        }
        reading.movementTypes = [...seen.values()];
    }
    if (mapping.quantityIn && mapping.quantityOut) {
        reading.flow = { by: 'COLUMNS' };
    } else if (mapping.movementType && earlier?.by !== 'SIGN') {
        // Signs both ways are a reversal among the rest, and which is the rest is not guessed.
        const shown = agreed(signsOfOut(mapping, rows, reading.movementTypes, styles), 'NEGATIVE' as const, 'POSITIVE' as const);
        const known = reading.movementTypes.flatMap(({ type, flow }) => (flow ? [{ type, flow }] : []));
        const here = new Set(reading.movementTypes.map(({ type }) => typeKey(type)));
        // A type of the last file that this sample does not show may still come further on.
        const further = earlier?.by === 'TYPE' ? earlier.types.filter(({ type }) => !here.has(typeKey(type))) : [];
        reading.flow = {
            by: 'TYPE',
            types: [...known, ...further].slice(0, MOVEMENT_TYPES_MAX),
            outWritten: shown === undefined ? (earlier?.by === 'TYPE' ? earlier.outWritten : null) : shown,
        };
    } else {
        reading.flow = { by: 'SIGN', amounts: proposeReturns(styles, mapping, rows, earlier?.by === 'SIGN' ? earlier.amounts : null) };
    }
}
