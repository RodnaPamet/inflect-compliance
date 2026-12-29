/**
 * WHAT THE AUDITOR HAS SAID OF A FILE SO FAR (Infleqt Audit 6b): the import
 * page's form. It starts from what is proposed, changes one answer at a time,
 * and says what is still missing. The start and the job judge it again.
 *
 * Pure.
 */
import type { TabularRow } from '@/lib/tabular/types';
import { DAY_FORMATS, shownText, type DayFormat } from '@/lib/tabular/values';
import { carryOver, headersAgainst, moneyHints } from './header-suggestions';
import { DATASET_KIND_SPECS, canonicalText, type DatasetKind } from './kinds';
import { lineReader, type LineRead } from './read-line';
import {
    addsUp,
    declarationProblem,
    hasMoney,
    looksLikeATotal,
    mappableFields,
    mappedOf,
    presentColumnsOf,
    typeKey,
    type DatasetDeclaration,
    type DatasetMapping,
    type DatasetReading,
    type FlowReading,
    type MappedField,
    type MovementFlow,
} from './reading';
import { isSlashed, proposeReading, signsOfOut, signsOfReturned, type ColumnFacts, type ProposedFlow, type ProposedReading, type Signs } from './sample-reading';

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
    /** Why it was refused. */
    failureCode: string | null;
}

/** What the check of an earlier try found that the first rows do not show, so it is asked now. */
export interface FoundLater {
    /** A number that could be read two ways, by the field it is in. */
    numbers: Partial<Record<MappedField, string>>;
    totals: boolean;
    days: boolean;
}
const NOTHING_LATER: FoundLater = { numbers: {}, totals: false, days: false };

/** The answers the page fills in by itself, until the person gives them. */
const GUESSED = ['currency', 'vatBasis', 'outWritten', 'signedAmounts'] as const;
type Guessed = (typeof GUESSED)[number];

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
    /** Which of the page's guesses the person has answered. The others follow the columns. */
    said: readonly Guessed[];
    decimalStyles: DatasetReading['decimalStyles'];
    dayFormat: DayFormat | null;
    daysConfirmed: boolean;
    totalsAreItems: boolean;
    /** How movements say in and out, and the answers that go with each way. Null where the file shows both. */
    flowBy: FlowReading['by'];
    /** Also of a sale's return. */
    signedAmounts: 'SIGNED' | 'POSITIVE' | null;
    outWritten: 'POSITIVE' | 'NEGATIVE' | null;
    types: MovementTypeAnswer[];
    foundLater: FoundLater;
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
        said: [],
        decimalStyles: {},
        dayFormat: null,
        daysConfirmed: false,
        totalsAreItems: false,
        flowBy: 'SIGN',
        signedAmounts: 'SIGNED',
        outWritten: null,
        types: [],
        foundLater: NOTHING_LATER,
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
        // What the person said stays; what the page guessed was of other columns.
        currency: draft.said.includes('currency') ? draft.currency : proposed.currency,
        vatBasis: draft.said.includes('vatBasis') || !asksVat(kind) ? draft.vatBasis : proposed.vatBasis,
        periodStart: spans(kind) ? draft.periodStart : null,
        leaveOutOtherPeriods: spans(kind) && draft.leaveOutOtherPeriods,
        decimalStyles: reading.decimalStyles,
        dayFormat: reading.dayFormat,
        ...signAnswers(draft, reading),
        types: withTypes(reading.movementTypes, reading.flow?.by === 'TYPE' ? reading.flow.types : []),
        flowBy: reading.flow?.by ?? draft.flowBy,
    };
}

/** How signs are written, as the sample shows, where the person has not said. */
function signAnswers(draft: ImportDraft, { flow, returnAmounts }: ProposedReading): Pick<ImportDraft, 'signedAmounts' | 'outWritten'> {
    return {
        signedAmounts: draft.said.includes('signedAmounts') ? draft.signedAmounts : flow?.by === 'SIGN' ? flow.amounts : returnAmounts,
        outWritten: draft.said.includes('outWritten') ? draft.outWritten : flow?.by === 'TYPE' ? flow.outWritten : null,
    };
}

/** An answer of the person. It stands from then on; how signs are written follows from the types until it is said too. */
export function withAnswers(draft: ImportDraft, answers: Partial<ImportDraft>, file: LookedAtFile): ImportDraft {
    const next = { ...draft, ...answers, said: [...new Set([...draft.said, ...GUESSED.filter((answer) => answer in answers)])] };
    return 'types' in answers ? { ...next, ...signAnswers(next, readAgain(next, file)) } : next;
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
export function draftFromEarlier(earlier: EarlierTry, kind: DatasetKind, file: LookedAtFile, found: Partial<FoundLater> = {}): ImportDraft {
    const { reading } = earlier;
    const hints = moneyHints(earlier.mapping);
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
        // What was only read off a header then is read off the header again.
        said: [reading.flow?.by === 'TYPE' ? 'outWritten' : 'signedAmounts', ...(hints.currency !== earlier.currency ? (['currency'] as const) : []), ...(hints.vatBasis !== earlier.vatBasis ? (['vatBasis'] as const) : [])],
        decimalStyles: reading.decimalStyles,
        dayFormat: reading.dayFormat,
        daysConfirmed: reading.daysConfirmed,
        totalsAreItems: reading.totalsAreItems,
        flowBy: reading.flow?.by ?? 'SIGN',
        signedAmounts: reading.flow?.by === 'SIGN' ? reading.flow.amounts : reading.returnAmounts,
        outWritten: reading.flow?.by === 'TYPE' ? reading.flow.outWritten : null,
        types: reading.flow?.by === 'TYPE' ? reading.flow.types : [],
        foundLater: { ...NOTHING_LATER, days: earlier.failureCode === 'DAYS_MAY_BE_SWAPPED', ...found },
        firstDataLine: reading.firstDataLine,
        lastDataLine: reading.lastDataLine,
    };
    return reread(draft, file, true);
}

/** Two columns with one header are told apart by their place. */
function keepWhatFits(mapping: DatasetMapping, headers: readonly string[]): DatasetMapping {
    return Object.fromEntries(Object.entries(mapping).filter(([, { column, header }]) => headers[column - 1] === header));
}

const readAgain = (draft: ImportDraft, file: LookedAtFile): ProposedReading =>
    proposeReading(draft.kind!, draft.mapping, file.rows, file.columns, {
        decimalStyles: draft.decimalStyles,
        dayFormat: draft.dayFormat,
        flow: proposedFlowOf(draft),
        returnAmounts: draft.signedAmounts,
    });

/** What the sample now shows, after a change of its columns. What the person answered stands where the sample does not contradict it. */
function reread(draft: ImportDraft, file: LookedAtFile, keepAnswers = false): ImportDraft {
    if (draft.kind === null) return draft;
    const reading = readAgain(draft, file);
    const next = {
        ...draft,
        decimalStyles: keepAnswers ? { ...reading.decimalStyles, ...draft.decimalStyles } : reading.decimalStyles,
        dayFormat: keepAnswers ? (draft.dayFormat ?? reading.dayFormat) : reading.dayFormat,
        types: withTypes(draft.types.filter(({ flow }) => flow !== null), reading.movementTypes),
    };
    return { ...next, ...signAnswers(next, reading) };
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
    const next: ImportDraft = { ...draft, mapping, ...moneyAfter(draft, mapping), decimalStyles: { ...draft.decimalStyles }, foundLater: { ...draft.foundLater, numbers: { ...draft.foundLater.numbers } } };
    // What was said of one column is not true of another.
    for (const known of Object.keys({ ...draft.mapping, ...mapping }) as MappedField[]) {
        if (mapping[known]?.column === draft.mapping[known]?.column) continue;
        delete next.decimalStyles[known];
        delete next.foundLater.numbers[known];
        if (known === 'movementType') next.types = [];
        if (known === 'onDate' || known === 'validFrom' || known === 'lastMovementOn') next.daysConfirmed = false;
    }
    return reread(next, file);
}

/** The currency and the VAT after a change of the columns: read off the headers again, unless the person has said. */
function moneyAfter(draft: ImportDraft, mapping: DatasetMapping): Pick<ImportDraft, 'currency' | 'vatBasis'> {
    const [before, after] = [moneyHints(draft.mapping), moneyHints(mapping)];
    // A guess no header gave, as from the last file, does not depend on them.
    const guess = <T>(said: boolean, now: T | null, was: T | null, read: T | null): T | null => (said ? now : (read ?? (was === null ? now : null)));
    return {
        currency: guess(draft.said.includes('currency'), draft.currency, before.currency, after.currency),
        vatBasis: draft.kind !== null && asksVat(draft.kind) ? guess(draft.said.includes('vatBasis'), draft.vatBasis, before.vatBasis, after.vatBasis) : draft.vatBasis,
    };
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
    // Said of the rows as they were.
    const bounds = { firstDataLine: null, lastDataLine: null, daysConfirmed: false, foundLater: NOTHING_LATER };
    if (Object.keys(carried).length < Object.keys(draft.mapping).length) return { ...withKind({ ...draft, types: [] }, draft.kind, file), ...bounds };
    return { ...reread({ ...draft, mapping: carried }, file), ...bounds };
}

function proposedFlowOf(draft: ImportDraft): ProposedFlow | null {
    if (draft.kind !== 'STOCK_MOVEMENTS') return null;
    if (draft.flowBy === 'COLUMNS') return { by: 'COLUMNS' };
    if (draft.flowBy === 'SIGN') return { by: 'SIGN', amounts: draft.signedAmounts };
    return { by: 'TYPE', types: draft.types.flatMap(({ type, flow }) => (flow ? [{ type, flow }] : [])), outWritten: draft.outWritten };
}

/** An open answer is `missingAnswer`'s to ask for; what stands here for it is never sent. */
function flowOf(draft: ImportDraft): FlowReading | null {
    const flow = proposedFlowOf(draft);
    if (flow?.by === 'SIGN') return { ...flow, amounts: flow.amounts ?? 'SIGNED' };
    return flow?.by === 'TYPE' ? { ...flow, outWritten: flow.outWritten ?? 'POSITIVE' } : flow;
}

export function asksMoney(draft: ImportDraft): boolean {
    return draft.kind !== null && hasMoney(presentColumnsOf(draft.kind, draft.mapping));
}
export const asksVatBasis = (draft: ImportDraft) => draft.kind !== null && asksVat(draft.kind);
export const asksPeriod = (draft: ImportDraft) => draft.kind !== null && spans(draft.kind);

const factsOf = (draft: ImportDraft, file: LookedAtFile, type: 'numeric' | 'date'): (ColumnFacts & { field: MappedField })[] =>
    mappedOf(draft.mapping, type).flatMap((field) => {
        const facts = file.columns[draft.mapping[field]!.column - 1];
        return facts ? [{ ...facts, field }] : [];
    });

/** Each column with a number that can be read in two ways and none that shows which, with that number. */
export function asksDecimals(draft: ImportDraft, file: LookedAtFile): { field: MappedField; example: string }[] {
    return factsOf(draft, file, 'numeric').flatMap(({ field, decimalStyle, ambiguousNumber }) => {
        const example = decimalStyle === 'comma' || decimalStyle === 'point' ? undefined : (ambiguousNumber ?? draft.foundLater.numbers[field]);
        return example === undefined ? [] : [{ field, example }];
    });
}

/** The signs that leave a question open, for the page to say how many of each there are. */
export const outSigns = (draft: ImportDraft, file: LookedAtFile): Signs => signsOfOut(draft.mapping, file.rows, draft.types, draft.decimalStyles);
export const returnSigns = (draft: ImportDraft, file: LookedAtFile): Signs => signsOfReturned(draft.mapping, file.rows, draft.decimalStyles);
export const asksOutWritten = (draft: ImportDraft) => draft.kind === 'STOCK_MOVEMENTS' && draft.flowBy === 'TYPE' && draft.types.some(({ flow }) => flow === 'OUT');
export const asksSignedAmounts = (draft: ImportDraft) =>
    ((draft.kind === 'STOCK_MOVEMENTS' && draft.flowBy === 'SIGN') || draft.kind === 'SALES_LINES') && (draft.mapping.amount !== undefined || draft.mapping.costAmount !== undefined);

/** The money columns whose own header says something else than what is stated. */
export const headersThatDiffer = (draft: ImportDraft) => headersAgainst(draft.mapping, { currency: draft.currency, vatBasis: draft.kind !== null && asksVat(draft.kind) ? draft.vatBasis : null });

/** The date columns of a workbook that hold both days and days written as text. */
export function daysOfTwoKinds(draft: ImportDraft, file: LookedAtFile): { field: MappedField; header: string; ownDays: number; texts: number; mayBeSwapped: boolean }[] {
    return factsOf(draft, file, 'date').flatMap(({ field, header, ownDays, texts, dayAbove12 }) =>
        ownDays > 0 && texts > 0 ? [{ field, header, ownDays, texts, mayBeSwapped: !dayAbove12 && isSlashed(draft.dayFormat) }] : [],
    );
}
/** Day and month may be swapped in the days Excel made: the person looks and says that they are not. */
export const asksDaysConfirmed = (draft: ImportDraft, file: LookedAtFile) => draft.foundLater.days || daysOfTwoKinds(draft, file).some(({ mayBeSwapped }) => mayBeSwapped);

/** Whether a row begins with the word for a total, so the person can say that it is an item. */
export function asksTotals(draft: ImportDraft, file: LookedAtFile): boolean {
    if (draft.kind === null || !addsUp(draft.kind)) return false;
    const starts = (field: 'itemCode' | 'itemName') => {
        const at = draft.mapping[field]?.column;
        return at !== undefined && file.rows.some((row) => looksLikeATotal(canonicalText(shownText(row, at - 1)), field));
    };
    return draft.totalsAreItems || draft.foundLater.totals || starts('itemCode') || starts('itemName');
}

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
            decimalStyles: Object.fromEntries(Object.entries(draft.decimalStyles).filter(([field]) => field in mapping)),
            dayFormat: dayFormatsOf(draft, file).length > 0 ? draft.dayFormat : null,
            daysConfirmed: draft.daysConfirmed,
            flow: flowOf(draft),
            returnAmounts: kind === 'SALES_LINES' ? (draft.signedAmounts ?? 'SIGNED') : 'SIGNED',
            totalsAreItems: draft.totalsAreItems,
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
    if (asksOutWritten(draft) && draft.outWritten === null) return { code: 'OUT_WRITTEN_NEEDED' };
    if (asksSignedAmounts(draft) && draft.signedAmounts === null) return { code: 'SIGNED_AMOUNTS_NEEDED' };
    const unclear = asksDecimals(draft, file).find(({ field }) => !draft.decimalStyles[field]);
    if (unclear) return { code: 'DECIMAL_STYLE_NEEDED', field: unclear.field };
    if (problem) return problem;
    // A workbook's text days need a way of writing too, once its own rows leave it open.
    if (draft.dayFormat === null && dayFormatsOf(draft, file).length > 1) return { code: 'DAY_FORMAT_NEEDED' };
    return asksDaysConfirmed(draft, file) && !draft.daysConfirmed ? { code: 'DAYS_TO_CONFIRM' } : null;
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
