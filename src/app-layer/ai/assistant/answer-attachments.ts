/**
 * Charts and files under an answer: `show_chart` and `offer_file`.
 *
 * ═══ THE MODEL CHOOSES, THE SERVER COUNTS ═══
 *
 * A chart of a compliance register is read as fact, and a model that writes
 * its figures can write wrong ones. So neither tool takes a figure. The model
 * names a result a read tool returned in THIS turn, the field to group it by
 * and the words around it; the counting, the adding up and the rows of a file
 * are done here, over the data itself. What can be wrong is the choice, which
 * the title and the note under the chart show, and never a number.
 *
 * Both read only what a tool already returned to this person in this turn.
 * They hold no access of their own, so there is nothing here to authorize.
 *
 * ═══ A LIST THAT WAS CUT IS SAID TO BE ═══
 *
 * A read returns at most its limit. A chart of the first fifty risks looks
 * exactly like a chart of all of them, so each one carries whether there may
 * be more (`tool-result-data.ts`), and the screen says so.
 *
 * @module ai/assistant/answer-attachments
 */
import { z } from 'zod';

import type { AnswerAttachment, ChartAttachment, ChartPeriod, ChartPoint, FileAttachment, FileCell } from './attachment-types';
import type { TurnResult } from './tool-result-data';
import type { LoopTool } from './tool-loop';

export const SHOW_CHART = 'show_chart';
export const OFFER_FILE = 'offer_file';

/** The most charts and files of one answer. */
export const MAX_ATTACHMENTS = 3;
/** The most groups a chart draws; the rest are added together. */
export const MAX_CHART_GROUPS = 12;
/** A share is read by eye, and past this many nobody can. */
export const MAX_SHARE_GROUPS = 6;
export const MAX_CHART_PERIODS = 60;
export const MAX_FILE_COLUMNS = 15;
export const MAX_FILE_ROWS = 1_000;
/** The most characters of all cells of one file together. */
export const MAX_FILE_CHARS = 400_000;

const field = z.string().trim().min(1).max(120);
const title = z.string().trim().min(1).max(120);
const word = z.string().trim().min(1).max(60);
const from = { from: z.string().min(1).max(100), call: z.number().int().min(1).max(24).optional(), list: field.optional() };

const ChartArgs = z
    .object({
        title,
        ...from,
        kind: z.enum(['bar', 'share', 'line']),
        groupBy: field.optional(),
        every: z.enum(['day', 'week', 'month']).optional(),
        sum: field.optional(),
        labels: z.array(z.object({ value: z.string().min(1).max(120), label: word }).strict()).max(40).optional(),
        figures: z.array(z.object({ field, label: word }).strict()).min(2).max(MAX_CHART_GROUPS).optional(),
    })
    .strict();

const FileArgs = z
    .object({ title, ...from, columns: z.array(z.object({ field, header: word }).strict()).min(1).max(MAX_FILE_COLUMNS) })
    .strict();

const FROM_PROPERTIES = {
    from: { type: 'string', description: 'The name of the read tool whose result to use. It must have returned in this turn.' },
    call: { type: 'integer', minimum: 1, description: 'Which call of that tool, counted from 1. The last one if left out.' },
    list: { type: 'string', description: 'The field that holds the records, where the result is not itself a list and holds several. Dots for a field inside a field.' },
} as const;

const CHART_SCHEMA = {
    type: 'object',
    properties: {
        title: { type: 'string', description: 'What the chart shows, in the language of the question.' },
        ...FROM_PROPERTIES,
        kind: {
            type: 'string',
            enum: ['bar', 'share', 'line'],
            description: 'bar compares groups; share shows parts of a whole, for at most six groups; line shows change over time and needs every.',
        },
        groupBy: { type: 'string', description: 'The field to group the records by, such as status. Dots for a field inside a field: owner.name.' },
        every: { type: 'string', enum: ['day', 'week', 'month'], description: 'For a date in groupBy: the period to count by.' },
        sum: { type: 'string', description: 'A number field to add up in each group. Left out, the records are counted.' },
        labels: {
            type: 'array',
            description: 'Words to show for values of groupBy, in the language of the question. Never two values under one label.',
            items: {
                type: 'object',
                properties: { value: { type: 'string' }, label: { type: 'string' } },
                required: ['value', 'label'],
                additionalProperties: false,
            },
        },
        figures: {
            type: 'array',
            description: 'In place of groupBy, for a result that already holds totals: the number fields to compare, each with its label.',
            items: {
                type: 'object',
                properties: { field: { type: 'string' }, label: { type: 'string' } },
                required: ['field', 'label'],
                additionalProperties: false,
            },
        },
    },
    required: ['title', 'from', 'kind'],
    additionalProperties: false,
} as const;

const FILE_SCHEMA = {
    type: 'object',
    properties: {
        title: { type: 'string', description: 'What the file holds, in the language of the question. It becomes the file name.' },
        ...FROM_PROPERTIES,
        columns: {
            type: 'array',
            description: 'The fields to include, in order, each with its heading in the language of the question.',
            items: {
                type: 'object',
                properties: { field: { type: 'string' }, header: { type: 'string' } },
                required: ['field', 'header'],
                additionalProperties: false,
            },
        },
    },
    required: ['title', 'from', 'columns'],
    additionalProperties: false,
} as const;

/** Said to the model, which can choose again: it names fields and tools, never a value. */
class CannotAttach extends Error {}

type Row = Record<string, unknown>;
const isRow = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The value at `a.b.c`, own fields only. `undefined` where the way there ends. */
export function valueAt(row: unknown, path: string): unknown {
    let at: unknown = row;
    for (const key of path.split('.')) {
        if (!isRow(at) || !Object.hasOwn(at, key)) return undefined;
        at = at[key];
    }
    return at;
}

function resultFor(results: readonly TurnResult[], name: string, call: number | undefined): TurnResult {
    const of = results.filter((r) => r.tool === name);
    if (of.length === 0) {
        const read = [...new Set(results.map((r) => r.tool))];
        throw new CannotAttach(
            read.length === 0
                ? 'nothing was read in this turn yet. Call a read tool first.'
                : `"${name}" returned nothing in this turn. These did: ${read.join(', ')}.`,
        );
    }
    const chosen = call === undefined ? of[of.length - 1] : of[call - 1];
    if (chosen === undefined) throw new CannotAttach(`"${name}" was called ${of.length} time(s) in this turn.`);
    return chosen;
}

function rowsOf(result: TurnResult, list: string | undefined): readonly Row[] {
    const { data } = result;
    let found: unknown;
    if (list !== undefined) found = valueAt(data, list);
    else if (Array.isArray(data)) found = data;
    else {
        const lists = isRow(data) ? Object.entries(data).filter(([, v]) => Array.isArray(v)) : [];
        if (lists.length > 1) throw new CannotAttach(`the result holds several lists. Name one in "list": ${lists.map(([k]) => k).join(', ')}.`);
        found = lists[0]?.[1];
    }
    if (!Array.isArray(found)) throw new CannotAttach('the result holds no such list of records.');
    const rows = found.filter(isRow);
    if (rows.length === 0) throw new CannotAttach('the list is empty, so there is nothing to show.');
    return rows;
}

/** The names the first records carry, so the model can name one that exists. */
function fieldsOf(rows: readonly Row[]): string {
    const names = new Set<string>();
    for (const row of rows.slice(0, 5)) {
        for (const [key, value] of Object.entries(row)) {
            if (isRow(value)) for (const inner of Object.keys(value)) names.add(`${key}.${inner}`);
            else names.add(key);
        }
    }
    return [...names].slice(0, 60).join(', ');
}

function requireField(rows: readonly Row[], path: string): void {
    if (rows.some((row) => valueAt(row, path) !== undefined)) return;
    throw new CannotAttach(`no record has the field "${path}". They have: ${fieldsOf(rows)}.`);
}

const DECIMAL = /^-?\d{1,15}(?:\.\d{1,6})?$/;

/** A number as the product writes one, or as decimal text. Anything else is no number. */
function numberOf(value: unknown): number | null {
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    return typeof value === 'string' && DECIMAL.test(value) ? Number(value) : null;
}

/** Adding decimals leaves dust in the last places; no figure here has more than six. */
const tidy = (n: number): number => Math.round(n * 1e6) / 1e6;

const CODE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/;

/**
 * The product's own codes in words: `IN_PROGRESS` as `In progress`. Only where
 * every value is one, so that a name somebody wrote in capitals stays theirs.
 */
export function wordsForCodes(values: readonly string[]): (value: string) => string {
    if (!values.every((v) => CODE.test(v))) return (value) => value;
    return (value) => {
        const words = value.toLowerCase().replace(/_/g, ' ');
        return words.charAt(0).toUpperCase() + words.slice(1);
    };
}

/** Amounts in two currencies are never added together. */
function assertOneCurrency(rows: readonly Row[], sum: string, groupBy: string): void {
    const at = sum.lastIndexOf('.');
    const paths = [...new Set(['currency', 'currencyCode'].flatMap((name) => (at < 0 ? [name] : [name, `${sum.slice(0, at)}.${name}`])))];
    for (const path of paths) {
        if (path === groupBy) continue;
        const found = new Set(rows.map((row) => valueAt(row, path)).filter((v) => typeof v === 'string'));
        if (found.size > 1) throw new CannotAttach(`the records are in several currencies, which cannot be added together. Group by "${path}", or read one currency.`);
    }
}

const DAY_MS = 86_400_000;

/** The first day of the period `at` is in, in UTC; weeks begin on Monday. */
function periodStart(at: Date, every: ChartPeriod): Date {
    const day = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
    if (every === 'month') day.setUTCDate(1);
    if (every === 'week') day.setTime(day.getTime() - ((day.getUTCDay() + 6) % 7) * DAY_MS);
    return day;
}

function nextPeriod(start: Date, every: ChartPeriod): Date {
    if (every === 'month') return new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1));
    return new Date(start.getTime() + (every === 'week' ? 7 : 1) * DAY_MS);
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:T[\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)?$/;

function dateOf(value: unknown): Date | null {
    if (typeof value !== 'string' || !ISO_DATE.test(value)) return null;
    const at = new Date(value);
    return Number.isNaN(at.getTime()) ? null : at;
}

type Args = z.infer<typeof ChartArgs>;
type Counted = Pick<ChartAttachment, 'points' | 'records' | 'without' | 'measure'> & Partial<Pick<ChartAttachment, 'rest' | 'every'>>;

function overTime(rows: readonly Row[], { groupBy, every, sum }: { groupBy: string; every: ChartPeriod; sum?: string }): Counted {
    const totals = new Map<string, number>();
    let without = 0;
    for (const row of rows) {
        const at = dateOf(valueAt(row, groupBy));
        const add = sum === undefined ? 1 : numberOf(valueAt(row, sum));
        if (at === null || add === null) {
            without += 1;
            continue;
        }
        const key = periodStart(at, every).toISOString().slice(0, 10);
        totals.set(key, (totals.get(key) ?? 0) + add);
    }
    if (totals.size === 0) throw new CannotAttach(`"${groupBy}" holds no dates${sum === undefined ? '' : `, or "${sum}" no numbers`}.`);
    const days = [...totals.keys()].sort();
    const points: ChartPoint[] = [];
    // A period with nothing in it is a zero, not a gap the line jumps over.
    for (let at = new Date(days[0]); at <= new Date(days[days.length - 1]); at = nextPeriod(at, every)) {
        if (points.length >= MAX_CHART_PERIODS) throw new CannotAttach(`that is more than ${MAX_CHART_PERIODS} periods. Use a longer one in "every".`);
        const label = at.toISOString().slice(0, 10);
        points.push({ label, value: tidy(totals.get(label) ?? 0) });
    }
    return { points, every, records: rows.length - without, without, measure: sum === undefined ? 'count' : 'sum' };
}

function byGroup(rows: readonly Row[], { groupBy, sum, labels, kind }: { groupBy: string; sum?: string; labels: Args['labels']; kind: Args['kind'] }): Counted {
    const said = new Map((labels ?? []).map((l) => [l.value, l.label]));
    const totals = new Map<string | null, number>();
    let without = 0;
    for (const row of rows) {
        const value = valueAt(row, groupBy);
        if (typeof value === 'object' && value !== null) throw new CannotAttach(`"${groupBy}" holds more than one value. Name a field inside it. The records have: ${fieldsOf(rows)}.`);
        const add = sum === undefined ? 1 : numberOf(valueAt(row, sum));
        if (add === null) {
            without += 1;
            continue;
        }
        const key = value === undefined || value === null || value === '' ? null : String(value);
        totals.set(key, (totals.get(key) ?? 0) + add);
    }
    if (totals.size === 0) throw new CannotAttach(`"${sum}" holds no numbers.`);
    const all = [...totals].sort(([a, x], [b, y]) => y - x || String(a).localeCompare(String(b)));
    const most = kind === 'share' ? MAX_SHARE_GROUPS : MAX_CHART_GROUPS;
    const drawn = all.length > most ? all.slice(0, most - 1) : all;
    const rest = all.slice(drawn.length);
    const keys = all.flatMap(([key]) => (key === null ? [] : [key]));
    const words = wordsForCodes(keys);
    const labelOf = (key: string): string => said.get(key) ?? words(key);
    // Two groups under one name read as one group counted twice.
    if (said.size > 0 && new Set(keys.map(labelOf)).size !== keys.length) throw new CannotAttach('two values may not share one label.');
    return {
        points: drawn.map(([key, value]) => ({ label: key === null ? null : labelOf(key).slice(0, 80), value: tidy(value) })),
        ...(rest.length === 0 ? {} : { rest: { groups: rest.length, value: tidy(rest.reduce((n, [, v]) => n + v, 0)) } }),
        records: rows.length - without,
        without,
        measure: sum === undefined ? 'count' : 'sum',
    };
}

function chartOf(args: Args, results: readonly TurnResult[]): ChartAttachment {
    const result = resultFor(results, args.from, args.call);
    if ((args.groupBy === undefined) === (args.figures === undefined)) throw new CannotAttach('give either groupBy or figures.');
    if ((args.kind === 'line') !== (args.every !== undefined)) throw new CannotAttach('a line needs "every", and only a line takes it.');
    let counted: Counted;
    if (args.figures !== undefined) {
        if (args.kind === 'line' || args.sum !== undefined) throw new CannotAttach('figures are drawn as bar or share, without "sum".');
        if (args.kind === 'share' && args.figures.length > MAX_SHARE_GROUPS) throw new CannotAttach(`a share shows at most ${MAX_SHARE_GROUPS} figures.`);
        const points = args.figures.map(({ field: path, label }) => {
            const value = numberOf(valueAt(args.list === undefined ? result.data : valueAt(result.data, args.list), path));
            if (value === null) throw new CannotAttach(`"${path}" is not a number in that result.`);
            return { label, value: tidy(value) };
        });
        counted = { points, records: 0, without: 0, measure: 'figures' };
    } else {
        const groupBy = args.groupBy!;
        const rows = rowsOf(result, args.list);
        requireField(rows, groupBy);
        if (args.sum !== undefined) {
            requireField(rows, args.sum);
            assertOneCurrency(rows, args.sum, groupBy);
        }
        counted = args.every === undefined
            ? byGroup(rows, { groupBy, sum: args.sum, labels: args.labels, kind: args.kind })
            : overTime(rows, { groupBy, every: args.every, sum: args.sum });
    }
    if (args.kind !== 'line' && [...counted.points, ...(counted.rest ? [counted.rest] : [])].some((p) => p.value < 0)) {
        throw new CannotAttach('a bar or a share cannot show an amount below zero.');
    }
    return { type: 'chart', title: args.title, kind: args.kind, source: result.tool, partial: result.mayBeMore, filtered: result.filtered, ...counted };
}

function cellOf(value: unknown, path: string): FileCell {
    if (value === undefined || value === null) return null;
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value === 'string') return value;
    if (typeof value === 'boolean') return String(value);
    if (Array.isArray(value) && value.every((v) => typeof v !== 'object' || v === null)) return value.filter((v) => v !== null).join('; ');
    throw new CannotAttach(`"${path}" holds more than one value. Name a field inside it.`);
}

function fileOf(args: z.infer<typeof FileArgs>, results: readonly TurnResult[]): FileAttachment {
    const result = resultFor(results, args.from, args.call);
    const all = rowsOf(result, args.list);
    for (const column of args.columns) requireField(all, column.field);
    const rows: FileCell[][] = [];
    let chars = 0;
    for (const row of all.slice(0, MAX_FILE_ROWS)) {
        const cells = args.columns.map((c) => cellOf(valueAt(row, c.field), c.field));
        chars += cells.reduce<number>((n, c) => n + String(c ?? '').length, 0);
        if (chars > MAX_FILE_CHARS) break;
        rows.push(cells);
    }
    if (rows.length === 0) throw new CannotAttach('one record is too long for a file.');
    return {
        type: 'file',
        title: args.title,
        source: result.tool,
        partial: result.mayBeMore || rows.length < all.length,
        filtered: result.filtered,
        columns: args.columns.map((c) => c.header),
        rows,
    };
}

function parsed<T>(schema: z.ZodType<T>, args: unknown): T {
    const read = schema.safeParse(args);
    if (read.success) return read.data;
    throw new CannotAttach(read.error.issues.slice(0, 5).map((i) => `${i.path.join('.') || 'arguments'}: ${i.message}`).join('; '));
}

export interface AttachmentTools {
    readonly tools: readonly LoopTool[];
    /** What this turn made, in order. */
    attachments(): readonly AnswerAttachment[];
}

/** The two tools over one turn's results. Offered only beside a read tool: with nothing to read there is nothing to show. */
export function attachmentTools(results: () => readonly TurnResult[]): AttachmentTools {
    const made: AnswerAttachment[] = [];
    const keep = (attachment: AnswerAttachment): void => {
        if (made.length >= MAX_ATTACHMENTS) throw new CannotAttach(`an answer carries at most ${MAX_ATTACHMENTS} charts and files.`);
        made.push(attachment);
    };
    return {
        attachments: () => made,
        tools: [
            {
                name: SHOW_CHART,
                description:
                    'Show a chart under your answer, counted by the product from a result a read tool returned in this turn. ' +
                    'You choose the result, the field and the wording; you never give a figure. Returns the figures shown.',
                jsonSchema: CHART_SCHEMA,
                run: async (args) => {
                    const chart = chartOf(parsed(ChartArgs, args), results());
                    keep(chart);
                    const { points, rest, records, without, partial, filtered } = chart;
                    return JSON.stringify({ shown: true, points, ...(rest ? { rest } : {}), records, without, partial, filtered });
                },
            },
            {
                name: OFFER_FILE,
                description:
                    'Offer the records of a result a read tool returned in this turn as a file to download (Excel or CSV). ' +
                    'You choose the result and its columns; the product writes the rows.',
                jsonSchema: FILE_SCHEMA,
                run: async (args) => {
                    const file = fileOf(parsed(FileArgs, args), results());
                    keep(file);
                    return JSON.stringify({ offered: true, rows: file.rows.length, partial: file.partial, filtered: file.filtered });
                },
            },
        ],
    };
}
