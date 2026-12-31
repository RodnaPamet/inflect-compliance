/**
 * A CSV import's mapping (Islestone module A39a; Islestone's
 * `src/lib/import/csv-mapping.ts`, sub-phase 5.5a, same licensor; its owner
 * decisions 738 and 739). Client-safe and pure: the Settings page builds a
 * mapping from these shapes and the server parses the same schema before it
 * stores the mapping encrypted on the import.
 *
 *   - Each column maps to one item field, a custom field of an existing
 *     target project, a repeated Comment column, or nothing.
 *   - Suggestions come from Jira's, Linear's and Asana's own export headers,
 *     in English and Bulgarian; nothing is applied until the person saves.
 *   - The values a column holds are read by the pure readers below (dates,
 *     priorities, comments in Jira's `date;author;text` form), shared by the
 *     dry run and the import so both plan the same rows.
 */
import { z } from 'zod';

/** What a column can become. `comment` and `labels` may be given to several columns. */
export const CSV_COLUMN_TARGETS = [
    'ignore',
    'sourceId',
    'sourceKey',
    'title',
    'description',
    'type',
    'status',
    'priority',
    'assignee',
    'labels',
    'parent',
    'startDate',
    'dueDate',
    'estimate',
    'estimateSeconds',
    'createdAt',
    'completedAt',
    'comment',
] as const;
export type CsvColumnTarget = (typeof CSV_COLUMN_TARGETS)[number];

/** Targets that may be given to more than one column. */
export const REPEATABLE_CSV_TARGETS: ReadonlySet<CsvColumnTarget> = new Set(['ignore', 'labels', 'comment']);

export const WORK_ITEM_PRIORITIES = ['NONE', 'URGENT', 'HIGH', 'MEDIUM', 'LOW'] as const;
export type ImportPriority = (typeof WORK_ITEM_PRIORITIES)[number];

const id = z.string().min(1).max(64);
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Where the items go (decision 725): a new project the import creates, which
 * may keep the source's key prefix, or an existing one, whose items take new
 * numbers.
 */
export const CsvTargetSchema = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('new'), teamId: id, name: z.string().trim().min(1).max(100), keyPrefix: z.string().regex(/^[A-Z][A-Z0-9]{1,9}$/) }).strict(),
    z.object({ kind: z.literal('existing'), projectId: id }).strict(),
]);
export type CsvTarget = z.infer<typeof CsvTargetSchema>;

/** A column's target: a field, or a custom field of an existing target project (`customField`). */
export const CsvColumnMappingSchema = z.union([
    z.object({ target: z.enum(CSV_COLUMN_TARGETS) }).strict(),
    z.object({ target: z.literal('customField'), customFieldId: id }).strict(),
]);
export type CsvColumnMapping = z.infer<typeof CsvColumnMappingSchema>;

/**
 * Defaults for fields an open item must hold (decision 738): the import does
 * not start while an open item misses a required field unless one is given.
 */
export const CsvDefaultsSchema = z
    .object({
        dueDate: z.string().regex(DATE_ONLY).optional(),
        startDate: z.string().regex(DATE_ONLY).optional(),
        assigneeId: id.optional(),
        priority: z.enum(WORK_ITEM_PRIORITIES).optional(),
        description: z.string().trim().min(1).max(2_000).optional(),
    })
    .strict();
export type CsvDefaults = z.infer<typeof CsvDefaultsSchema>;

export const CsvMappingSchema = z
    .object({
        version: z.literal(1),
        target: CsvTargetSchema,
        /** One entry per header column, in the file's order. */
        columns: z.array(CsvColumnMappingSchema).min(1).max(1_000),
        /** A source status value (folded) → a workflow state of the target team; unmapped values take the team's default state. */
        statuses: z.record(z.string().max(200), id).default({}),
        /** A source type value (folded) → a work item type; unmapped values take `defaultTypeId`. */
        types: z.record(z.string().max(200), id).default({}),
        defaultTypeId: id,
        /** A source priority value (folded) → Islestone's five; unmapped values are read by `readPriority`, else None. */
        priorities: z.record(z.string().max(200), z.enum(WORK_ITEM_PRIORITIES)).default({}),
        defaults: CsvDefaultsSchema.default({}),
    })
    .strict()
    .superRefine((m, c) => {
        const once = new Map<string, number>();
        m.columns.forEach((col, i) => {
            const key = col.target === 'customField' ? `customField:${col.customFieldId}` : col.target;
            if (col.target !== 'customField' && REPEATABLE_CSV_TARGETS.has(col.target)) return;
            if (once.has(key)) c.addIssue({ code: 'custom', path: ['columns', i], message: `${key} is mapped to more than one column` });
            once.set(key, i);
        });
        if (!m.columns.some((col) => col.target === 'title')) c.addIssue({ code: 'custom', path: ['columns'], message: 'A column must be mapped to the title' });
        if (m.target.kind === 'new' && m.columns.some((col) => col.target === 'customField')) {
            c.addIssue({ code: 'custom', path: ['columns'], message: 'A new project has no custom fields to map to' });
        }
    });
export type CsvMapping = z.infer<typeof CsvMappingSchema>;

/** A value compared as the mapping compares it: trimmed and folded, spaces collapsed. */
export function foldValue(value: string): string {
    return value.trim().replace(/\s+/g, ' ').toLocaleLowerCase('en');
}

/** Suggested states or types for a file's values: the one of the same name, without regard to case. */
export function suggestByName(values: readonly string[], live: ReadonlyArray<{ value: string; label: string }>): Record<string, string> {
    const byName = new Map(live.map((o) => [foldValue(o.label), o.value]));
    return Object.fromEntries(values.flatMap((v) => (byName.has(foldValue(v)) ? [[foldValue(v), byName.get(foldValue(v))!]] : [])));
}

/** Suggested states for a tracker's statuses: the same name, else the first state of the categories its own kind prefers. */
export function suggestStates<S extends { id: string; name: string }>(
    statuses: readonly S[],
    states: ReadonlyArray<{ id: string; name: string; category: string }>,
    prefer: (status: S) => readonly string[],
): Record<string, string> {
    const byName = new Map(states.map((s) => [foldValue(s.name), s.id]));
    const out: Record<string, string> = {};
    for (const s of statuses) {
        const hit = byName.get(foldValue(s.name)) ?? prefer(s).map((c) => states.find((st) => st.category === c)?.id).find(Boolean);
        if (hit) out[s.id] = hit;
    }
    return out;
}

/**
 * Suggested targets for headers (decision 739): Jira's, Linear's and Asana's own
 * export headers, English and Bulgarian, each field's best name first. Asana's are
 * those its guide lists (asana.com/inside-asana/export-to-csv) and those the file
 * has had since its columns for sections and dependencies came (Asana's forum,
 * "Include sections and dependencies to CSV export", July 2022).
 */
const SUGGESTIONS: ReadonlyArray<[CsvColumnTarget, readonly string[]]> = [
    ['sourceId', ['issue id', 'task id', 'id', 'идентификатор', 'ид']],
    ['sourceKey', ['issue key', 'key', 'identifier', 'ключ']],
    ['title', ['summary', 'title', 'name', 'заглавие', 'резюме', 'обобщение', 'име']],
    ['description', ['description', 'описание', 'notes', 'бележки']],
    ['type', ['issue type', 'type', 'тип', 'тип на задачата']],
    ['status', ['status', 'state', 'статус', 'състояние', 'section/column', 'section']],
    ['priority', ['priority', 'приоритет']],
    ['assignee', ['assignee email', 'assignee', 'изпълнител', 'отговорник']],
    ['labels', ['labels', 'label', 'tags', 'етикети', 'етикет']],
    ['parent', ['parent', 'parent id', 'parent issue id', 'parent key', 'parent task', 'родител', 'родителска задача']],
    ['startDate', ['start date', 'started', 'начална дата']],
    ['dueDate', ['due date', 'due', 'краен срок', 'срок']],
    ['estimate', ['story points', 'estimate', 'original estimate', 'точки', 'оценка']],
    ['createdAt', ['created', 'created at', 'creation date', 'създадена', 'създаден']],
    ['completedAt', ['resolved', 'completed', 'completed at', 'resolution date', 'completion date', 'решена', 'завършена']],
    ['comment', ['comment', 'comments', 'коментар', 'коментари']],
];

/** Headers no file but Jira's export has. */
const JIRA_HEADERS = ['issue key', 'issue id'];

/**
 * What a header suggests, and how good a name it is for it. "Original estimate" is
 * seconds in Jira's export, 100800 for three days and four hours (Atlassian's
 * support article "Understand how the Original Estimate field value is calculated
 * when viewing the data export in Jira Cloud"); in another tool's it is an
 * estimate as people write it.
 */
function suggestionOf(header: string, fromJira: boolean): { target: CsvColumnTarget; rank: number } | null {
    if (fromJira && header === 'original estimate') return { target: 'estimateSeconds', rank: 0 };
    const hit = SUGGESTIONS.find(([, names]) => names.includes(header));
    return hit ? { target: hit[0], rank: hit[1].indexOf(header) } : null;
}

/** Of two columns for one field the better name takes it, else the first; the rest are left. Labels and comments take them all. */
export function suggestColumns(headers: readonly string[]): CsvColumnMapping[] {
    const folded = headers.map(foldValue);
    const fromJira = JIRA_HEADERS.some((h) => folded.includes(h));
    const suggested = folded.map((h) => suggestionOf(h, fromJira));
    const best = new Map<CsvColumnTarget, number>();
    suggested.forEach((s, i) => {
        const other = s && best.get(s.target);
        if (s && (other === undefined || other === null || s.rank < suggested[other]!.rank)) best.set(s.target, i);
    });
    return suggested.map((s, i) => ({ target: s && (REPEATABLE_CSV_TARGETS.has(s.target) || best.get(s.target) === i) ? s.target : 'ignore' }));
}

const PRIORITY_WORDS: Record<string, ImportPriority> = {
    highest: 'URGENT', blocker: 'URGENT', critical: 'URGENT', urgent: 'URGENT', '1': 'URGENT', спешен: 'URGENT', спешно: 'URGENT', критичен: 'URGENT',
    high: 'HIGH', major: 'HIGH', '2': 'HIGH', висок: 'HIGH',
    medium: 'MEDIUM', normal: 'MEDIUM', '3': 'MEDIUM', среден: 'MEDIUM', нормален: 'MEDIUM',
    low: 'LOW', lowest: 'LOW', minor: 'LOW', trivial: 'LOW', '4': 'LOW', нисък: 'LOW',
    none: 'NONE', 'no priority': 'NONE', '0': 'NONE', няма: 'NONE',
};

/** A priority cell: the mapping's choice, else a known word, else None. */
export function readPriority(cell: string, mapped: Readonly<Record<string, ImportPriority>>): ImportPriority {
    const f = foldValue(cell);
    if (!f) return 'NONE';
    return mapped[f] ?? PRIORITY_WORDS[f] ?? 'NONE';
}

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

function validDay(y: number, m: number, d: number): boolean {
    if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1900 || y > 2999) return false;
    const t = new Date(Date.UTC(y, m - 1, d));
    return t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

/**
 * A date or time cell, read in UTC (decision 739: no zone is guessed):
 * ISO dates and times (`2025-03-04`, `2025-03-04T10:00:00Z`), Jira's
 * `04/Mar/25 10:00 AM`, `04.03.2025` and `2025/03/04`. `null` for an empty
 * cell, `undefined` for one that is not a date.
 */
export function readInstant(cell: string): Date | null | undefined {
    const s = cell.trim();
    if (!s) return null;
    if (s.length > 40) return undefined;
    let m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,6})?)?(Z|[+-]\d{2}:?\d{2})?)?$/.exec(s);
    if (m) {
        const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
        if (!validDay(y, mo, d)) return undefined;
        if (m[4] === undefined) return new Date(Date.UTC(y, mo - 1, d));
        const [h, mi, se] = [Number(m[4]), Number(m[5]), Number(m[6] ?? 0)];
        if (h > 23 || mi > 59 || se > 59) return undefined;
        let ms = Date.UTC(y, mo - 1, d, h, mi, se);
        const zone = m[7];
        if (zone && zone !== 'Z') {
            const sign = zone[0] === '-' ? -1 : 1;
            const digits = zone.slice(1).replace(':', '');
            const offset = Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2, 4));
            if (offset > 14 * 60) return undefined;
            ms -= sign * offset * 60_000;
        }
        return new Date(ms);
    }
    m = /^(\d{1,2})\/([A-Za-z]{3})\/(\d{2,4})(?: (\d{1,2}):(\d{2})(?: ?([AaPp][Mm]))?)?$/.exec(s);
    if (m) {
        const mo = MONTHS[m[2]!.toLowerCase()];
        const y = m[3]!.length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
        const d = Number(m[1]);
        if (!mo || !validDay(y, mo, d)) return undefined;
        let h = m[4] !== undefined ? Number(m[4]) : 0;
        const mi = m[5] !== undefined ? Number(m[5]) : 0;
        if (m[6]) {
            if (h < 1 || h > 12) return undefined;
            const pm = m[6].toLowerCase() === 'pm';
            h = (h % 12) + (pm ? 12 : 0);
        }
        if (h > 23 || mi > 59) return undefined;
        return new Date(Date.UTC(y, mo - 1, d, h, mi));
    }
    m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(s) ?? null;
    if (m) {
        const [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
        return validDay(y, mo, d) ? new Date(Date.UTC(y, mo - 1, d)) : undefined;
    }
    m = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(s);
    if (m) {
        const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
        return validDay(y, mo, d) ? new Date(Date.UTC(y, mo - 1, d)) : undefined;
    }
    return undefined;
}

/** A date-only cell as `YYYY-MM-DD` (the day in UTC); `null` empty, `undefined` not a date. */
export function readDateOnly(cell: string): string | null | undefined {
    const at = readInstant(cell);
    if (at === null || at === undefined) return at;
    return at.toISOString().slice(0, 10);
}

/** A source person's identity in a file: the folded cell (an address or a name). */
export function sourcePersonId(cell: string): string | null {
    const f = foldValue(cell);
    return f ? f.slice(0, 200) : null;
}

export interface CsvComment {
    /** The source person (folded), or null. */
    author: string | null;
    /** The author as written. */
    authorName: string | null;
    at: Date | null;
    text: string;
}

/**
 * A Comment cell (decision 739): Jira's `date;author;text` when its first
 * part is a date, else the whole cell as the text. An empty cell is none.
 */
export function readComment(cell: string): CsvComment | null {
    if (!cell.trim()) return null;
    const first = cell.indexOf(';');
    if (first > 0) {
        const second = cell.indexOf(';', first + 1);
        if (second > first) {
            const at = readInstant(cell.slice(0, first));
            if (at) {
                const authorName = cell.slice(first + 1, second).trim() || null;
                const text = cell.slice(second + 1);
                if (text.trim()) return { author: authorName ? sourcePersonId(authorName) : null, authorName, at, text };
                return null;
            }
        }
    }
    return { author: null, authorName: null, at: null, text: cell };
}

/** A labels cell: names apart by a comma or a semicolon, as the tools that write such files put them, trimmed, empty ones dropped, at most 50 characters each. */
export function readLabels(cell: string): string[] {
    return cell
        .split(/[,;]/)
        .map((s) => s.trim().replace(/\s+/g, ' '))
        .filter((s) => s.length > 0 && s.length <= 50);
}

/** `ABC-12` → its prefix and number when it is a valid Islestone key; else null. */
export function readSourceKey(cell: string): { prefix: string; number: number } | null {
    const m = /^([A-Z][A-Z0-9]{1,9})-([1-9]\d{0,8})$/.exec(cell.trim().toUpperCase());
    return m ? { prefix: m[1]!, number: Number(m[2]) } : null;
}
