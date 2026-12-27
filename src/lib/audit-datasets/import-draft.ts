/**
 * WHAT THE AUDITOR HAS SAID OF A FILE SO FAR (Infleqt Audit 6b): the import
 * page's form. It starts from what is proposed, changes one answer at a time,
 * and says what is still missing. The start and the job judge it again.
 *
 * Pure.
 */
import type { TabularRow } from '@/lib/tabular/types';
import { DAY_FORMATS, type DayFormat, type DecimalStyle } from '@/lib/tabular/values';
import { carryOver, moneyHints } from './header-suggestions';
import { DATASET_KIND_SPECS, columnTypeOf, type DatasetKind } from './kinds';
import { lineReader, type LineRead } from './read-line';
import { declarationProblem, hasMoney, mappableFields, presentColumnsOf, typeKey, type DatasetDeclaration, type DatasetMapping, type DatasetReading, type FlowReading, type MappedField, type MovementFlow } from './reading';
import { proposeReading, type ColumnFacts, type ProposedReading } from './sample-reading';

export type VatBasis = NonNullable<DatasetDeclaration['vatBasis']>;

/** What the page knows of the file: the part of a preview this needs. */
export interface LookedAtFile {
    csv: { encoding: NonNullable<DatasetReading['csv']>['encoding']; delimiter: NonNullable<DatasetReading['csv']>['delimiter'] } | null;
    headerLine: number;
    headers: string[];
    rows: TabularRow[];
    columns: ColumnFacts[];
    suggestions: { datasetKind: DatasetKind; mapping: DatasetMapping; reading: ProposedReading; currency: string | null; vatBasis: VatBasis | null }[];
}

/** The choices of an earlier try. */
export interface EarlierTry {
    datasetKind: string;
    label: string;
    mapping: DatasetMapping;
    reading: DatasetReading;
    currency: string | null;
    vatBasis: VatBasis | null;
    period: { start: string | null; end: string };
}

export interface MovementTypeAnswer {
    type: string;
    flow: MovementFlow | null;
}

export interface ImportDraft {
    kind: DatasetKind | null;
    label: string;
    periodStart: string | null;
    periodEnd: string | null;
    leaveOutOtherPeriods: boolean;
    mapping: DatasetMapping;
    currency: string | null;
    vatBasis: VatBasis | null;
    decimalStyle: DecimalStyle | null;
    dayFormat: DayFormat | null;
    /** How movements say in and out, and the answers that go with each way. */
    flowBy: FlowReading['by'];
    signedAmounts: 'SIGNED' | 'POSITIVE';
    outWritten: 'POSITIVE' | 'NEGATIVE';
    types: MovementTypeAnswer[];
    firstDataLine: number | null;
    lastDataLine: number | null;
}

/** A name from the file's own, without its ending. */
export function labelFrom(fileName: string): string {
    const bare = fileName.replace(/\.[^.]{1,5}$/, '').replace(/[_\s]+/g, ' ').trim();
    return bare.slice(0, 120);
}

export function emptyDraft(fileName: string): ImportDraft {
    return {
        kind: null,
        label: labelFrom(fileName),
        periodStart: null,
        periodEnd: null,
        leaveOutOtherPeriods: false,
        mapping: {},
        currency: null,
        vatBasis: null,
        decimalStyle: null,
        dayFormat: null,
        flowBy: 'SIGN',
        signedAmounts: 'SIGNED',
        outWritten: 'POSITIVE',
        types: [],
        firstDataLine: null,
        lastDataLine: null,
    };
}

const spans = (kind: DatasetKind) => DATASET_KIND_SPECS[kind].columns.includes('onDate');
const asksVat = (kind: DatasetKind) => kind === 'SALES_LINES' || kind === 'PRICE_LIST';

/** What the file is: its columns and how they are read come from the proposal for that kind. */
export function withKind(draft: ImportDraft, kind: DatasetKind, file: LookedAtFile): ImportDraft {
    const proposed = file.suggestions.find((s) => s.datasetKind === kind);
    if (!proposed) return { ...draft, kind };
    const { mapping, reading } = proposed;
    return {
        ...draft,
        kind,
        mapping,
        // Said already stays said; the file's own words win over nothing.
        currency: draft.currency ?? proposed.currency,
        vatBasis: asksVat(kind) ? (draft.vatBasis ?? proposed.vatBasis) : null,
        periodStart: spans(kind) ? draft.periodStart : null,
        leaveOutOtherPeriods: spans(kind) && draft.leaveOutOtherPeriods,
        decimalStyle: reading.decimalStyle,
        dayFormat: reading.dayFormat,
        ...flowAnswers(draft, reading),
        flowBy: reading.flow?.by ?? draft.flowBy,
    };
}

function flowAnswers(draft: ImportDraft, { flow, movementTypes }: ProposedReading): Pick<ImportDraft, 'signedAmounts' | 'outWritten' | 'types'> {
    return {
        signedAmounts: flow?.by === 'SIGN' ? flow.amounts : draft.signedAmounts,
        outWritten: flow?.by === 'TYPE' ? flow.outWritten : draft.outWritten,
        types: withTypes(movementTypes, flow?.by === 'TYPE' ? flow.types : []),
    };
}

/** Each type once, in the order it was met; an answer wins over none. */
export function withTypes(first: readonly MovementTypeAnswer[], then: readonly MovementTypeAnswer[]): MovementTypeAnswer[] {
    const found = new Map<string, MovementTypeAnswer>();
    for (const { type, flow } of [...first, ...then]) {
        const key = typeKey(type);
        const known = found.get(key);
        if (key !== '' && (!known || (known.flow === null && flow !== null))) found.set(key, { type: known?.type ?? type, flow });
    }
    return [...found.values()];
}

/** The earlier try's own choices, for the file as it is now. */
export function draftFromEarlier(earlier: EarlierTry, kind: DatasetKind, file: LookedAtFile): ImportDraft {
    const { reading } = earlier;
    const mapping = carryOver(earlier.mapping, file.headers);
    const draft: ImportDraft = {
        ...emptyDraft(''),
        kind,
        label: earlier.label,
        periodStart: earlier.period.start,
        periodEnd: earlier.period.end,
        leaveOutOtherPeriods: reading.leaveOutOtherPeriods,
        mapping: Object.keys(mapping).length === Object.keys(earlier.mapping).length ? mapping : keepWhatFits(earlier.mapping, file.headers),
        currency: earlier.currency,
        vatBasis: earlier.vatBasis,
        decimalStyle: reading.decimalStyle,
        dayFormat: reading.dayFormat,
        flowBy: reading.flow?.by ?? 'SIGN',
        signedAmounts: reading.flow?.by === 'SIGN' ? reading.flow.amounts : 'SIGNED',
        outWritten: reading.flow?.by === 'TYPE' ? reading.flow.outWritten : 'POSITIVE',
        types: reading.flow?.by === 'TYPE' ? reading.flow.types : [],
        firstDataLine: reading.firstDataLine,
        lastDataLine: reading.lastDataLine,
    };
    return reread(draft, file, true);
}

/** Two columns with one header are told apart by their place. */
function keepWhatFits(mapping: DatasetMapping, headers: readonly string[]): DatasetMapping {
    return Object.fromEntries(Object.entries(mapping).filter(([, { column, header }]) => headers[column - 1] === header));
}

/** What the sample now shows, after a change of its columns. What the person answered stands where the sample does not contradict it. */
function reread(draft: ImportDraft, file: LookedAtFile, keepAnswers = false): ImportDraft {
    if (draft.kind === null) return draft;
    const reading = proposeReading(draft.kind, draft.mapping, file.rows, file.columns, { decimalStyle: draft.decimalStyle, dayFormat: draft.dayFormat, flow: flowOf(draft) });
    return {
        ...draft,
        decimalStyle: keepAnswers ? (draft.decimalStyle ?? reading.decimalStyle) : reading.decimalStyle,
        dayFormat: keepAnswers ? (draft.dayFormat ?? reading.dayFormat) : reading.dayFormat,
        types: withTypes(draft.types.filter(({ flow }) => flow !== null), reading.movementTypes),
    };
}

/** The fields to offer: what the way of saying in and out does not use is not asked for. */
export function fieldsToMap(draft: Pick<ImportDraft, 'kind' | 'flowBy'>): MappedField[] {
    if (draft.kind === null) return [];
    const fields = mappableFields(draft.kind);
    if (draft.kind !== 'STOCK_MOVEMENTS') return fields;
    const pair = draft.flowBy === 'COLUMNS';
    return fields.filter((field) => (field === 'quantity' ? !pair : field === 'quantityIn' || field === 'quantityOut' ? pair : true));
}

export function requiredFields(draft: Pick<ImportDraft, 'kind' | 'flowBy'>): MappedField[] {
    if (draft.kind === null) return [];
    const required = DATASET_KIND_SPECS[draft.kind].required as readonly string[];
    return fieldsToMap(draft).filter(
        (field) => required.includes(field) || field === 'quantityIn' || field === 'quantityOut' || (field === 'movementType' && draft.flowBy === 'TYPE'),
    );
}

/** The other sets of the either-or a kind asks for: `amount` or `unitPrice`. */
export function eitherFields(kind: DatasetKind | null): MappedField[][] {
    return ((kind && DATASET_KIND_SPECS[kind].oneOf) ?? []).map((set) => [...set] as MappedField[]);
}

const maySharing = (field: MappedField) => field === 'itemCode' || field === 'itemName';

/** One column of the file holds one field: taking it here frees it there. The code and the name may be one column. */
export function withColumn(draft: ImportDraft, field: MappedField, column: number | null, file: LookedAtFile): ImportDraft {
    const mapping: DatasetMapping = { ...draft.mapping };
    delete mapping[field];
    if (column !== null) {
        for (const other of Object.keys(mapping) as MappedField[]) {
            if (mapping[other]!.column === column && !(maySharing(other) && maySharing(field))) delete mapping[other];
        }
        mapping[field] = { column, header: file.headers[column - 1] ?? '' };
    }
    // The header may say the currency and the VAT where nobody has yet.
    const hints = moneyHints(mapping);
    const next = { ...draft, mapping, currency: draft.currency ?? hints.currency, vatBasis: draft.vatBasis ?? (draft.kind !== null && asksVat(draft.kind) ? hints.vatBasis : null) };
    // Other types stand in another column.
    if (field === 'movementType') next.types = [];
    return reread(next, file);
}

export function withFlowBy(draft: ImportDraft, flowBy: ImportDraft['flowBy'], file: LookedAtFile): ImportDraft {
    const offered = fieldsToMap({ kind: draft.kind, flowBy });
    const proposed = file.suggestions.find((s) => s.datasetKind === draft.kind)?.mapping ?? {};
    const mapping: DatasetMapping = Object.fromEntries(Object.entries(draft.mapping).filter(([field]) => offered.includes(field as MappedField)));
    const taken = new Set(Object.values(mapping).map(({ column }) => column));
    for (const field of ['quantity', 'quantityIn', 'quantityOut', 'movementType'] as const) {
        const column = proposed[field];
        if (offered.includes(field) && !mapping[field] && column && !taken.has(column.column)) {
            mapping[field] = column;
            taken.add(column.column);
        }
    }
    return reread({ ...draft, flowBy, mapping }, file);
}

/** The same answers for the file looked at another way: another sheet, header row or encoding. */
export function onAnotherLook(draft: ImportDraft, file: LookedAtFile): ImportDraft {
    if (draft.kind === null) return draft;
    const carried = carryOver(draft.mapping, file.headers);
    const bounds = { firstDataLine: null, lastDataLine: null };
    if (Object.keys(carried).length < Object.keys(draft.mapping).length) return { ...withKind({ ...draft, types: [] }, draft.kind, file), ...bounds };
    return { ...reread({ ...draft, mapping: carried }, file), ...bounds };
}

function flowOf(draft: ImportDraft): FlowReading | null {
    if (draft.kind !== 'STOCK_MOVEMENTS') return null;
    if (draft.flowBy === 'COLUMNS') return { by: 'COLUMNS' };
    if (draft.flowBy === 'SIGN') return { by: 'SIGN', amounts: draft.signedAmounts };
    return { by: 'TYPE', types: draft.types.flatMap(({ type, flow }) => (flow ? [{ type, flow }] : [])), outWritten: draft.outWritten };
}

export function asksMoney(draft: ImportDraft): boolean {
    return draft.kind !== null && hasMoney(presentColumnsOf(draft.kind, draft.mapping));
}
export const asksVatBasis = (draft: ImportDraft) => draft.kind !== null && asksVat(draft.kind);
export const asksPeriod = (draft: ImportDraft) => draft.kind !== null && spans(draft.kind);

const factsOf = (draft: ImportDraft, file: LookedAtFile, type: 'numeric' | 'date'): ColumnFacts[] =>
    (Object.entries(draft.mapping) as [MappedField, { column: number }][]).flatMap(([field, { column }]) => {
        const own = field === 'quantityIn' || field === 'quantityOut' ? 'numeric' : field === 'currency' ? 'text' : columnTypeOf(field);
        const facts = file.columns[column - 1];
        return own === type && facts ? [facts] : [];
    });

/** A number of the sample can be read in two ways, and none of them shows which. */
export function asksDecimals(draft: ImportDraft, file: LookedAtFile): boolean {
    const numbers = factsOf(draft, file, 'numeric');
    const shown = new Set(numbers.flatMap(({ decimalStyle }) => (decimalStyle === null ? [] : [decimalStyle])));
    return numbers.some(({ ambiguousNumbers }) => ambiguousNumbers) && !(shown.size === 1 && !shown.has('both'));
}
export const hasNumbers = (draft: ImportDraft, file: LookedAtFile) => factsOf(draft, file, 'numeric').length > 0;

/** The ways the mapped days may be written: one is settled, none is a workbook's own days. A CSV file with no day in the sample may be any. */
export function dayFormatsOf(draft: ImportDraft, file: LookedAtFile): readonly DayFormat[] {
    const days = factsOf(draft, file, 'date');
    const written = days.filter(({ dayFormats, filled }) => dayFormats.length > 0 || (filled > 0 && file.csv !== null));
    if (written.length === 0) return days.length > 0 && file.csv !== null ? DAY_FORMATS : [];
    const fit = DAY_FORMATS.filter((format) => written.every(({ dayFormats }) => dayFormats.includes(format)));
    return fit.length > 0 ? fit : DAY_FORMATS;
}

/** The answers as the import takes them; null while it is not said what the file is. */
export function declarationOf(draft: ImportDraft, file: LookedAtFile): DatasetDeclaration | null {
    if (draft.kind === null) return null;
    const { kind } = draft;
    const money = asksMoney(draft);
    const mapping = { ...draft.mapping };
    if (!money) delete mapping.currency;
    return {
        kind,
        mapping,
        reading: {
            // Whether the file starts with a mark is the server's to say; no line is read differently for it.
            csv: file.csv && { encoding: file.csv.encoding, delimiter: file.csv.delimiter, bomLength: 0, separatorLine: false },
            headerLine: file.headerLine,
            firstDataLine: draft.firstDataLine,
            lastDataLine: draft.lastDataLine,
            decimalStyle: draft.decimalStyle,
            dayFormat: dayFormatsOf(draft, file).length > 0 ? draft.dayFormat : null,
            flow: flowOf(draft),
            leaveOutOtherPeriods: spans(kind) && draft.leaveOutOtherPeriods,
        },
        currency: money ? draft.currency : null,
        vatBasis: asksVat(kind) ? draft.vatBasis : null,
        period: { start: spans(kind) ? draft.periodStart : null, end: draft.periodEnd ?? '' },
    };
}

export type MissingAnswer = { code: string; field?: string };

/** The first thing still to be answered, in the page's own order. */
export function missingAnswer(draft: ImportDraft, file: LookedAtFile): MissingAnswer | null {
    const declaration = declarationOf(draft, file);
    if (!declaration) return { code: 'KIND_NEEDED' };
    if (draft.label.trim() === '') return { code: 'LABEL_NEEDED' };
    if (spans(declaration.kind) && (!draft.periodStart || !draft.periodEnd)) return { code: 'PERIOD_NEEDED' };
    if (!draft.periodEnd) return { code: 'DAY_NEEDED' };
    const problem = declarationProblem(declaration);
    if (problem && problem.code !== 'DAY_FORMAT_NEEDED' && problem.code !== 'LINES_BACKWARDS') return problem;
    if (draft.kind === 'STOCK_MOVEMENTS' && draft.flowBy === 'TYPE' && draft.types.some(({ flow }) => flow === null)) return { code: 'TYPES_NEEDED' };
    if (asksDecimals(draft, file) && draft.decimalStyle === null) return { code: 'DECIMAL_STYLE_NEEDED' };
    return problem;
}

export interface SampleLine {
    line: number;
    read: LineRead;
    /** What the file says, to show beside a reason it was refused. */
    cells: string[];
}

/** The first lines as the import would read them; none while the answers do not make an import. */
export function sampleLines(draft: ImportDraft, file: LookedAtFile, count: number): SampleLine[] {
    const declaration = declarationOf(draft, file);
    if (!declaration || missingAnswer(draft, file)) return [];
    const read = lineReader(declaration);
    return file.rows.slice(0, count).map((row) => ({ line: row.line, read: read(row), cells: row.cells }));
}

/** What the start is asked, beside the file. */
export function startBody(draft: ImportDraft, file: LookedAtFile, { itemId, sheet }: { itemId: string; sheet: string | null }) {
    const declaration = declarationOf(draft, file)!;
    const { csv, ...reading } = declaration.reading;
    return {
        itemId,
        datasetKind: declaration.kind,
        label: draft.label.trim(),
        ...(sheet === null ? {} : { sheet }),
        periodStart: declaration.period.start,
        periodEnd: declaration.period.end,
        currency: declaration.currency,
        vatBasis: declaration.vatBasis,
        mapping: declaration.mapping,
        reading: { ...reading, ...(csv ? { encoding: csv.encoding, delimiter: csv.delimiter } : {}) },
    };
}
