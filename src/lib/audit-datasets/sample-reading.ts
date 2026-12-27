/**
 * HOW THE NUMBERS, THE DAYS AND THE MOVEMENTS OF A FILE ARE WRITTEN (Infleqt
 * Audit 6b), proposed from its first lines. Only what the lines prove is
 * proposed: `03/04/2025` is a day in two ways, so the auditor is asked.
 *
 * Pure.
 */
import type { TabularRow } from '@/lib/tabular/types';
import { DAY_FORMATS, decimalCell, parseDay, parseDecimal, type DayFormat, type DecimalStyle } from '@/lib/tabular/values';
import { canonicalText, columnTypeOf, type DatasetKind } from './kinds';
import { MOVEMENT_TYPES_MAX, typeKey, type DatasetMapping, type DatasetReading, type FlowReading, type MappedField, type MovementFlow } from './reading';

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
    /** A number that could be read two ways: `1,234`. */
    ambiguousNumbers: boolean;
    /** The ways of writing a day that fit most of its texts, so one bad date does not hide them; none for a column of a workbook's own days. */
    dayFormats: DayFormat[];
}

const SAMPLE_VALUE_MAX = 80;

export function columnFacts(rows: readonly TabularRow[], column: number, header: string): ColumnFacts {
    const facts: ColumnFacts = { column, header, filled: 0, blank: 0, samples: [], decimalStyle: null, ambiguousNumbers: false, dayFormats: [] };
    const fits = new Map<DayFormat, number>(DAY_FORMATS.map((format) => [format, 0]));
    let texts = 0;
    for (const row of rows) {
        const text = row.cells[column - 1]?.trim() ?? '';
        if (text === '') {
            facts.blank += 1;
            continue;
        }
        facts.filled += 1;
        const shown = text.slice(0, SAMPLE_VALUE_MAX);
        if (facts.samples.length < 3 && !facts.samples.includes(shown)) facts.samples.push(shown);
        const type = row.types?.[column - 1] ?? 'text';
        if (type !== 'text') continue;
        const number = parseDecimal(text, { extraDecimals: 'round' });
        if (!number.ok) facts.ambiguousNumbers ||= number.reason === 'AMBIGUOUS_GROUPING';
        else if (number.style !== null) facts.decimalStyle = facts.decimalStyle === null || facts.decimalStyle === number.style ? number.style : 'both';
        texts += 1;
        for (const format of DAY_FORMATS) if (parseDay(text, format).ok) fits.set(format, fits.get(format)! + 1);
    }
    const most = Math.max(...fits.values());
    facts.dayFormats = most * 2 > texts ? DAY_FORMATS.filter((format) => fits.get(format) === most) : [];
    return facts;
}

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

export interface ProposedReading {
    decimalStyle: DecimalStyle | null;
    /** A number of the sample can be read two ways and nothing shows which: ask. */
    askDecimalStyle: boolean;
    dayFormat: DayFormat | null;
    /** More than one way fits: ask which of these. */
    dayFormats: DayFormat[];
    flow: FlowReading | null;
    /** The movement types of the sample, with what each probably does. */
    movementTypes: { type: string; flow: MovementFlow | null }[];
}

/** What the last file with these headers was read as; the sample wins where it shows something else. */
export type EarlierReading = Pick<DatasetReading, 'decimalStyle' | 'dayFormat' | 'flow'> | null;

export function proposeReading(kind: DatasetKind, mapping: DatasetMapping, rows: readonly TabularRow[], facts: readonly ColumnFacts[], earlier: EarlierReading): ProposedReading {
    const fields = Object.keys(mapping) as MappedField[];
    const factsOf = (type: string) =>
        fields.flatMap((field) => {
            const own = field === 'quantityIn' || field === 'quantityOut' ? 'numeric' : field === 'currency' ? 'text' : columnTypeOf(field);
            const found = facts[mapping[field]!.column - 1];
            return own === type && found ? [found] : [];
        });

    const numbers = factsOf('numeric');
    const shown = new Set(numbers.flatMap(({ decimalStyle }) => (decimalStyle === null ? [] : [decimalStyle])));
    const decimalStyle = shown.size === 1 && !shown.has('both') ? ([...shown][0] as DecimalStyle) : (earlier?.decimalStyle ?? null);

    const days = factsOf('date').filter(({ filled }) => filled > 0);
    // A workbook's own days need no format.
    const written = days.filter((column) => column.dayFormats.length > 0);
    const dayFormats = written.length === 0 ? [] : DAY_FORMATS.filter((format) => written.every((column) => column.dayFormats.includes(format)));
    const dayFormat = dayFormats.length === 1 ? dayFormats[0]! : earlier?.dayFormat && dayFormats.includes(earlier.dayFormat) ? earlier.dayFormat : null;

    const reading: ProposedReading = {
        decimalStyle,
        askDecimalStyle: decimalStyle === null && numbers.some(({ ambiguousNumbers }) => ambiguousNumbers),
        dayFormat,
        dayFormats: dayFormat === null ? dayFormats : [],
        flow: null,
        movementTypes: [],
    };
    if (kind === 'STOCK_MOVEMENTS') proposeFlow(reading, mapping, rows, earlier?.flow ?? null);
    return reading;
}

function proposeFlow(reading: ProposedReading, mapping: DatasetMapping, rows: readonly TabularRow[], earlier: FlowReading | null): void {
    const number = (row: TabularRow, field: MappedField): number | null => {
        const at = mapping[field]?.column;
        const read = at === undefined ? null : decimalCell(row, at - 1, { style: reading.decimalStyle ?? undefined, extraDecimals: 'round' });
        // Only its sign is looked at.
        return read?.ok ? Math.sign(Number(read.value)) : null;
    };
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
        const flowOf = new Map(reading.movementTypes.map(({ type, flow }) => [typeKey(type), flow]));
        const out = rows.filter((row) => flowOf.get(typeKey(row.cells[mapping.movementType!.column - 1] ?? '')) === 'OUT').map((row) => number(row, 'quantity'));
        const shown = out.includes(-1) && !out.includes(1) ? 'NEGATIVE' : out.includes(1) ? 'POSITIVE' : null;
        const known = reading.movementTypes.flatMap(({ type, flow }) => (flow ? [{ type, flow }] : []));
        // A type of the last file that this sample does not show may still come further on.
        const further = earlier?.by === 'TYPE' ? earlier.types.filter(({ type }) => !flowOf.has(typeKey(type))) : [];
        reading.flow = { by: 'TYPE', types: [...known, ...further].slice(0, MOVEMENT_TYPES_MAX), outWritten: shown ?? (earlier?.by === 'TYPE' ? earlier.outWritten : 'POSITIVE') };
    } else {
        const amounts = rows.filter((row) => number(row, 'quantity') === -1).map((row) => number(row, 'amount'));
        const shown = amounts.includes(-1) ? 'SIGNED' : amounts.includes(1) ? 'POSITIVE' : null;
        reading.flow = { by: 'SIGN', amounts: shown ?? (earlier?.by === 'SIGN' ? earlier.amounts : 'SIGNED') };
    }
}
