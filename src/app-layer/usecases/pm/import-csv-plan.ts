/**
 * The CSV import's plan, pure (Islestone module A39a; Islestone's
 * `usecases/import/csv-plan.ts`, sub-phase 5.5a, same licensor; its owner
 * decisions 731, 738 and 739). From a staged row's cells and the mapping it says
 * what the row becomes: its identity in the source, its values, or the code it is
 * refused with. The dry run and the import both call it, so the import writes
 * what the dry run planned and the counts agree.
 *
 * No database, clock or environment: the caller reads the catalogue (the team's
 * states, the types, the field sets, the custom fields, the people's decisions)
 * and hands it in.
 */
import { createHash } from 'node:crypto';

import type { EstimateUnit, WorkflowStateCategory } from '@prisma/client';

import { parseCustomFieldValue } from '@/app-layer/domain/pm/custom-field';
import { AppError } from '@/lib/errors/types';
import {
    foldValue,
    readComment,
    readDateOnly,
    readInstant,
    readLabels,
    readPriority,
    readSourceKey,
    sourcePersonId,
    type CsvComment,
    type CsvDefaults,
    type CsvMapping,
    type ImportPriority,
} from '@/lib/pm/import/csv-mapping';
import type { ItemTextDocument } from '@/lib/pm/item-text';
import { isValidEstimate, parseDuration, parseEstimate } from '@/lib/pm/work-items/estimate';
import { isClosedCategory, type FieldValues } from '@/lib/pm/work-items/field-sets';

import { checkCreate, type LoadedFieldSet } from './field-set';

/** A work item's title, at most (the create's own bound). */
export const IMPORT_TITLE_MAX = 500;
/** Sub-items nest at most five levels below a top item (Islestone's ADR 0002). */
export const IMPORT_MAX_DEPTH = 5;

/** Why a row is refused (the dry run lists them; the import counts them REFUSED). */
export const CSV_ROW_REFUSALS = [
    'TITLE_MISSING',
    'TITLE_TOO_LONG',
    'DATE_INVALID',
    'ESTIMATE_INVALID',
    'START_AFTER_DUE',
    'VALUE_INVALID',
    'FIELD_SET_UNMET',
    'DUPLICATE_ROW',
    'IMPORT_CSV_ROW_TOO_WIDE',
    'IMPORT_CSV_CELL_TOO_LONG',
    // A Jira row's (A39d): an issue a JQL filter brought from another project.
    'OUTSIDE_PROJECT',
] as const;
export type CsvRowRefusal = (typeof CSV_ROW_REFUSALS)[number];

/** What a row keeps that the import notes but does not refuse it for. */
export const CSV_ROW_NOTES = ['PARENT_NOT_FOUND', 'PARENT_NOT_UNIQUE', 'PARENT_TOO_DEEP', 'PARENT_CYCLE', 'PARENT_REFUSED'] as const;
export type CsvRowNote = (typeof CSV_ROW_NOTES)[number];

/** A staged row's payload: the line it began on and its cells, as read. */
export interface CsvStagedPayload {
    line: number;
    cells: string[];
}

/** The custom field a column maps to, as the planner needs it. */
export interface PlanCustomField {
    id: string;
    type: 'TEXT' | 'NUMBER' | 'SELECT' | 'MULTI_SELECT' | 'DATE' | 'PERSON' | 'URL' | 'CHECKBOX';
    /** Option id by folded name (select and multi-select). */
    options: ReadonlyMap<string, string>;
}

/** What the planner reads besides the row. */
export interface CsvPlanContext {
    /** The target team's live states. */
    states: ReadonlyMap<string, { category: WorkflowStateCategory }>;
    /** The team's default state, which an unmapped status takes. */
    defaultStateId: string | null;
    /** The live work item types. */
    typeIds: ReadonlySet<string>;
    /** The team's estimate unit: NULL, a team that does not estimate (the column is then not imported). */
    estimateUnit: EstimateUnit | null;
    /** A source person (as `sourcePersonId` folds them) → the member chosen, or null for nobody (decision 728). */
    people: SourcePeople;
    /** The live custom fields of an existing target project, by id. */
    customFields: ReadonlyMap<string, PlanCustomField>;
    /** Each type's field set in the target project. */
    fieldSets: ReadonlyMap<string, LoadedFieldSet>;
}

/** The people's decisions, asked by the folded name a file wrote. */
export interface SourcePeople {
    get(sourcePerson: string): string | null | undefined;
}

/** A comment of a row, as the import writes it. */
export interface PlannedComment {
    /** The comment's identity: the row's, the comment's hash and its occurrence. */
    sourceEntityId: string;
    text: string;
    /** The comment as an item-text document (Jira's, converted); a CSV comment is text alone. */
    doc?: ItemTextDocument | null;
    authorName: string | null;
    /** The member the author was matched to; null writes it as the workspace's system user (decision 729). */
    authorUserId: string | null;
    at: Date | null;
}

/** One change the source recorded on the item before the import (decision 730): kept as data on it. */
export interface PlannedChange {
    at: Date;
    who: string | null;
    /** The member the person was matched to; null for nobody. */
    whoUserId: string | null;
    field: string;
    from: string | null;
    to: string | null;
}

/** A row's values, as the create takes them. */
export interface PlannedItem {
    title: string;
    description: string | null;
    /** The description as an item-text document (Jira's, converted): used instead of `description`. */
    descriptionDoc?: ItemTextDocument | null;
    typeId: string;
    stateId: string;
    category: WorkflowStateCategory;
    priority: ImportPriority;
    /** The member chosen for the assignee's source person; null when Nobody or none. */
    assigneeId: string | null;
    /** The labels as written (first spelling), folded names unique. */
    labels: string[];
    startDate: string | null;
    dueDate: string | null;
    /** In the team's unit (points or minutes); null for none. */
    estimate: number | null;
    createdAt: Date | null;
    completedAt: Date | null;
    /** When the item entered its started state, where the source says so (Jira); else its creation. */
    startedAt?: Date | null;
    customFields: Record<string, unknown>;
    comments: PlannedComment[];
    /** The source's sprint whose cycle the item goes into, and the version whose milestone it takes (Jira). */
    cycleRef?: string | null;
    milestoneRef?: string | null;
    /** What the source recorded before the import (Jira); written for a created item only. */
    changes?: PlannedChange[];
    /** What the row holds that this item cannot: counted by the check, so nothing is left out unsaid (f4). */
    leftOut?: LeftOut;
    /** The hash an import again compares (the fields it updates, decision 732). */
    contentHash: string;
}

/** Values of a row an item goes without. */
export interface LeftOut {
    /** The source has an estimate in a unit the team does not estimate in. */
    estimate: boolean;
    /** Values of fields the item's type does not show in the project. */
    hidden: number;
}

export type CsvRowPlan = { ok: true; item: PlannedItem } | { ok: false; code: CsvRowRefusal };

/** The row's identity: its id column, else its key column, else its mapped cells. */
export interface CsvRowIdentity {
    sourceEntityId: string;
    sourceKey: string | null;
    keyNumber: number | null;
    keyPrefix: string | null;
    /** The parent column's value, folded, as written; null when none. */
    parentRef: string | null;
    /** What another row's parent cell names this row by: its id and its key. */
    names: string[];
}

function sha256(text: string): string {
    return createHash('sha256').update(text, 'utf8').digest('hex');
}

function cellOf(cells: readonly string[], i: number): string {
    return cells[i] ?? '';
}

/** The columns mapped to `target`, in the file's order. */
function columnsOf(mapping: CsvMapping, target: string): number[] {
    const out: number[] = [];
    mapping.columns.forEach((c, i) => {
        if (c.target === target) out.push(i);
    });
    return out;
}

function firstCell(cells: readonly string[], mapping: CsvMapping, target: string): string {
    const [i] = columnsOf(mapping, target);
    return i === undefined ? '' : cellOf(cells, i);
}

/** A source id cell as an identity: trimmed, at most 200 characters. */
function idValue(cell: string): string | null {
    const v = cell.trim();
    return v ? v.slice(0, 200) : null;
}

/**
 * The identity of a row under the mapping. Two rows with the same
 * identity are the same source thing; the second is refused `DUPLICATE_ROW`.
 */
export function csvRowIdentity(cells: readonly string[], mapping: CsvMapping): CsvRowIdentity {
    const id = idValue(firstCell(cells, mapping, 'sourceId'));
    const keyCell = firstCell(cells, mapping, 'sourceKey');
    const key = readSourceKey(keyCell);
    const sourceKey = key ? `${key.prefix}-${key.number}` : null;
    const parent = idValue(firstCell(cells, mapping, 'parent'));
    const names: string[] = [];
    if (id) names.push(`id:${id}`);
    if (sourceKey) names.push(`key:${sourceKey}`);
    let sourceEntityId: string;
    if (id) sourceEntityId = `id:${id}`;
    else if (sourceKey) sourceEntityId = `key:${sourceKey}`;
    else {
        // The line's mapped cells, normalised: the same row in another export of the file is the same thing.
        const mapped = mapping.columns.map((c, i) => (c.target === 'ignore' ? '' : foldValue(cellOf(cells, i))));
        sourceEntityId = `row:${sha256(JSON.stringify(mapped))}`;
    }
    return {
        sourceEntityId,
        sourceKey,
        keyNumber: key?.number ?? null,
        keyPrefix: key?.prefix ?? null,
        parentRef: parent,
        names,
    };
}

/** The row's title, which another's parent cell may name it by. */
export const csvRowTitle = (cells: readonly string[], mapping: CsvMapping): string => firstCell(cells, mapping, 'title');

/** The identity of the row the order pass found to be the parent, as the staged row keeps it. */
export const parentIdentity = (parent: number | null | undefined, index: ReadonlyArray<{ ident: CsvRowIdentity }>): string | null => (parent === null || parent === undefined ? null : index[parent]!.ident.sourceEntityId);

/** What a parent cell may name: another row's id, or its key. */
export function parentNames(parentRef: string): string[] {
    const key = readSourceKey(parentRef);
    return key ? [`key:${key.prefix}-${key.number}`, `id:${parentRef}`] : [`id:${parentRef}`];
}

/** The source people a row names (its assignee, its comments' authors and its person fields), folded. `personFields`: the custom fields that hold a person. */
export function csvRowPeople(cells: readonly string[], mapping: CsvMapping, personFields: ReadonlySet<string> = new Set()): Array<{ id: string; written: string }> {
    const out: Array<{ id: string; written: string }> = [];
    const assignee = firstCell(cells, mapping, 'assignee').trim();
    const assigneeId = sourcePersonId(assignee);
    if (assigneeId) out.push({ id: assigneeId, written: assignee.slice(0, 200) });
    for (const i of columnsOf(mapping, 'comment')) {
        const comment = readComment(cellOf(cells, i));
        if (comment?.author && comment.authorName) out.push({ id: comment.author, written: comment.authorName.slice(0, 200) });
    }
    for (const [i, c] of mapping.columns.entries()) {
        if (c.target !== 'customField' || !personFields.has(c.customFieldId)) continue;
        const v = cellOf(cells, i).trim();
        const p = sourcePersonId(v);
        if (p) out.push({ id: p, written: v.slice(0, 200) });
    }
    return out;
}

/** The distinct status and type values a file holds (folded), for the mapping's steps. */
export function csvRowValues(cells: readonly string[], mapping: CsvMapping): { status: string | null; type: string | null; priority: string | null } {
    const f = (t: string) => {
        const v = foldValue(firstCell(cells, mapping, t));
        return v ? v.slice(0, 200) : null;
    };
    return { status: f('status'), type: f('type'), priority: f('priority') };
}

const CHECKED = new Set(['yes', 'true', '1', 'x', '✓', 'да']);
const UNCHECKED = new Set(['no', 'false', '0', '', 'не']);

/** A custom field cell as the create's value, or undefined when it cannot be one. */
function customFieldValue(field: PlanCustomField, cell: string, people: SourcePeople): unknown | undefined {
    const v = cell.trim();
    switch (field.type) {
        case 'TEXT':
        case 'URL':
            return v === '' ? null : v;
        case 'NUMBER':
            return v === '' ? null : v.replace(',', '.');
        case 'DATE': {
            const d = readDateOnly(v);
            return d === undefined ? undefined : d;
        }
        case 'CHECKBOX': {
            const f = foldValue(v);
            if (CHECKED.has(f)) return true;
            if (UNCHECKED.has(f)) return false;
            return undefined;
        }
        case 'SELECT': {
            if (v === '') return null;
            return field.options.get(foldValue(v)) ?? undefined;
        }
        case 'MULTI_SELECT': {
            if (v === '') return null;
            const ids: string[] = [];
            for (const name of v.split(',').map((s) => foldValue(s)).filter(Boolean)) {
                const id = field.options.get(name);
                if (!id) return undefined;
                ids.push(id);
            }
            return ids;
        }
        case 'PERSON': {
            const p = sourcePersonId(v);
            if (!p) return null;
            return people.get(p) ?? null;
        }
    }
}

/** The hash an import again compares: the fields it updates (title, description, priority and dates). */
export function plannedItemHash(item: Pick<PlannedItem, 'title' | 'description' | 'priority' | 'startDate' | 'dueDate'>): string {
    return sha256(JSON.stringify([item.title, item.description ?? '', item.priority, item.startDate ?? '', item.dueDate ?? '']));
}

/** The comments of a row, each with its identity (the row's, the comment's hash and its occurrence). */
function plannedComments(cells: readonly string[], mapping: CsvMapping, rowId: string, people: SourcePeople): PlannedComment[] {
    const out: PlannedComment[] = [];
    const seen = new Map<string, number>();
    for (const i of columnsOf(mapping, 'comment')) {
        const c: CsvComment | null = readComment(cellOf(cells, i));
        if (!c || !c.text.trim()) continue;
        const h = sha256(JSON.stringify([c.text, c.authorName ?? '', c.at?.toISOString() ?? ''])).slice(0, 32);
        const n = (seen.get(h) ?? 0) + 1;
        seen.set(h, n);
        out.push({
            sourceEntityId: `${rowId}#${h}${n > 1 ? `.${n}` : ''}`.slice(0, 512),
            text: c.text,
            authorName: c.authorName,
            authorUserId: c.author ? (people.get(c.author) ?? null) : null,
            at: c.at,
        });
    }
    return out;
}

/**
 * One row's plan. A row is refused with the first code that applies; an open
 * item that misses a field its type requires, after the mapping's defaults,
 * is `FIELD_SET_UNMET` (decision 738: the import does not start while any
 * is). A hidden field's value is dropped, as a projection's is (decision 111).
 */
export function planCsvRow(cells: readonly string[], headerCount: number, mapping: CsvMapping, pctx: CsvPlanContext, rowId: string): CsvRowPlan {
    if (cells.length > headerCount && cells.slice(headerCount).some((c) => c.trim() !== '')) return { ok: false, code: 'IMPORT_CSV_ROW_TOO_WIDE' };

    const title = firstCell(cells, mapping, 'title').trim().replace(/\s+/g, ' ');
    if (!title) return { ok: false, code: 'TITLE_MISSING' };
    if (title.length > IMPORT_TITLE_MAX) return { ok: false, code: 'TITLE_TOO_LONG' };

    const descriptionCell = firstCell(cells, mapping, 'description');
    const description = descriptionCell.trim() ? descriptionCell : (mapping.defaults.description ?? null);

    const typeValue = foldValue(firstCell(cells, mapping, 'type'));
    const typeId = (typeValue && mapping.types[typeValue]) || mapping.defaultTypeId;
    if (!pctx.typeIds.has(typeId)) return { ok: false, code: 'VALUE_INVALID' };

    const statusValue = foldValue(firstCell(cells, mapping, 'status'));
    const stateId = (statusValue && mapping.statuses[statusValue]) || pctx.defaultStateId;
    const state = stateId ? pctx.states.get(stateId) : undefined;
    if (!stateId || !state) return { ok: false, code: 'VALUE_INVALID' };

    const priorityCell = firstCell(cells, mapping, 'priority');
    const priority: ImportPriority = priorityCell.trim() ? readPriority(priorityCell, mapping.priorities) : (mapping.defaults.priority ?? 'NONE');

    const assigneeSource = sourcePersonId(firstCell(cells, mapping, 'assignee'));
    const assigneeId = assigneeSource ? (pctx.people.get(assigneeSource) ?? null) : (mapping.defaults.assigneeId ?? null);

    const labels: string[] = [];
    const folded = new Set<string>();
    for (const i of columnsOf(mapping, 'labels')) {
        for (const name of readLabels(cellOf(cells, i))) {
            const f = foldValue(name);
            if (folded.has(f)) continue;
            folded.add(f);
            labels.push(name);
        }
    }

    const startRead = readDateOnly(firstCell(cells, mapping, 'startDate'));
    const dueRead = readDateOnly(firstCell(cells, mapping, 'dueDate'));
    const createdRead = readInstant(firstCell(cells, mapping, 'createdAt'));
    const completedRead = readInstant(firstCell(cells, mapping, 'completedAt'));
    if (startRead === undefined || dueRead === undefined || createdRead === undefined || completedRead === undefined) return { ok: false, code: 'DATE_INVALID' };
    const startDate = startRead ?? mapping.defaults.startDate ?? null;
    const dueDate = dueRead ?? mapping.defaults.dueDate ?? null;
    if (startDate && dueDate && startDate > dueDate) return { ok: false, code: 'START_AFTER_DUE' };

    let estimate: number | null = null;
    // Seconds are time and nothing else. In a file that has them, the other column is points: a team takes the one in its unit.
    const inSeconds = pctx.estimateUnit === 'HOURS' && mapping.columns.some((c) => c.target === 'estimateSeconds');
    const estimateCell = firstCell(cells, mapping, 'estimate').trim();
    const secondsCell = firstCell(cells, mapping, 'estimateSeconds').trim();
    const [read, other] = inSeconds ? [secondsCell, estimateCell] : [estimateCell, secondsCell];
    if (read && pctx.estimateUnit) {
        estimate = inSeconds ? minutesOfSeconds(read) : parseEstimate(pctx.estimateUnit, read);
        if (estimate === null) return { ok: false, code: 'ESTIMATE_INVALID' };
    }
    const noEstimate = other !== '' || (read !== '' && estimate === null);

    const customFields: Record<string, unknown> = {};
    for (const [i, c] of mapping.columns.entries()) {
        if (c.target !== 'customField') continue;
        const field = pctx.customFields.get(c.customFieldId);
        if (!field) return { ok: false, code: 'VALUE_INVALID' };
        const value = customFieldValue(field, cellOf(cells, i), pctx.people);
        if (value === undefined) return { ok: false, code: 'VALUE_INVALID' };
        if (value === null || value === false) continue;
        try {
            parseCustomFieldValue(field.type, value);
        } catch {
            return { ok: false, code: 'VALUE_INVALID' };
        }
        customFields[field.id] = value;
    }

    // The type's field set (decisions 111 and 738): what the create will judge, judged here.
    const loaded = pctx.fieldSets.get(typeId);
    const values: FieldValues = {
        description,
        assigneeId,
        priority,
        labelIds: labels,
        startDate,
        dueDate,
        estimate,
        customFields,
    };
    let kept = values;
    let skipped: readonly string[] = [];
    if (loaded) {
        try {
            ({ values: kept, skipped } = checkCreate(loaded, values, { open: !isClosedCategory(state.category), projected: () => true }));
        } catch (err) {
            if (err instanceof AppError && (err.details as { reason?: string } | undefined)?.reason === 'FIELD_SET_UNMET') return { ok: false, code: 'FIELD_SET_UNMET' };
            return { ok: false, code: 'VALUE_INVALID' };
        }
    }

    const item: Omit<PlannedItem, 'contentHash'> = {
        title,
        description: (kept.description as string | null | undefined) ?? null,
        typeId,
        stateId,
        category: state.category,
        priority: ((kept.priority as ImportPriority | null | undefined) ?? 'NONE'),
        assigneeId: (kept.assigneeId as string | null | undefined) ?? null,
        labels: kept.labelIds ? labels : [],
        startDate: (kept.startDate as string | null | undefined) ?? null,
        dueDate: (kept.dueDate as string | null | undefined) ?? null,
        estimate: kept.estimate ?? null,
        createdAt: createdRead,
        completedAt: completedRead,
        customFields: { ...(kept.customFields ?? {}) },
        comments: plannedComments(cells, mapping, rowId, pctx.people),
        leftOut: { estimate: noEstimate, hidden: hiddenValues(skipped, values, mapping.defaults) },
    };
    return { ok: true, item: { ...item, contentHash: plannedItemHash(item) } };
}

/** A cell of seconds as whole minutes, the nearest; one written as time ("2h 30m") as it says. */
function minutesOfSeconds(cell: string): number | null {
    if (!/^\d+(?:\.\d+)?$/.test(cell)) return parseDuration(cell);
    const minutes = Math.round(Number(cell) / 60);
    return isValidEstimate('HOURS', minutes) ? minutes : null;
}

/** How many values the type's field set took from a row (`checkCreate`'s `skipped`), those the mapping's own defaults had put there aside. */
export function hiddenValues(skipped: readonly string[], values: FieldValues, defaults: CsvDefaults): number {
    const defaulted = [
        ['description', values.description, defaults.description],
        ['assignee', values.assigneeId, defaults.assigneeId],
        ['priority', values.priority, defaults.priority],
        ['startDate', values.startDate, defaults.startDate],
        ['dueDate', values.dueDate, defaults.dueDate],
    ].flatMap(([field, value, given]) => (given !== undefined && value === given ? [`hidden:${String(field)}`] : []));
    return skipped.filter((field) => !defaulted.includes(field)).length;
}

/** A row in the order pass: its identity and whether it was refused. */
export interface OrderInput {
    sourceEntityId: string;
    names: readonly string[];
    /** The row's title, where a parent cell may name a row by it (a file's). */
    title?: string;
    parentRef: string | null;
    refused: boolean;
    /** The number of the row's source key, when it has one: rows are written in key order where parents allow, so keys can be kept (decision 726). */
    keyNumber?: number | null;
}

export interface OrderResult {
    /** Indices of the input, parents before their sub-items, then by source key number, then file order. */
    order: number[];
    /** Each row's parent (an index), or null. */
    parentOf: Array<number | null>;
    /** The row is a second row of an identity seen before (refused `DUPLICATE_ROW`). */
    duplicate: boolean[];
    /** What happened to a parent cell the row was created without. */
    notes: Array<CsvRowNote | null>;
}

/** A title as a parent cell names it: folded, as far as the cell is kept. */
const titleName = (title: string): string => foldValue(title).slice(0, 200);

/**
 * The write order (decision 731, the map's flow 4): parents first, the file's
 * order otherwise. A parent cell names a row by its id or its key, else, in a file, by
 * its title when one other row alone has it (Asana's "Parent task" holds nothing
 * else; `PARENT_NOT_UNIQUE` for more). One naming no row is `PARENT_NOT_FOUND`, one
 * naming a refused row `PARENT_REFUSED`; a row that would nest deeper than
 * five levels, or close a loop, is created without its parent and noted
 * (`PARENT_TOO_DEEP`, `PARENT_CYCLE`). Every such row is still created.
 */
export function orderCsvRows(rows: readonly OrderInput[]): OrderResult {
    const n = rows.length;
    const duplicate = new Array<boolean>(n).fill(false);
    const seen = new Set<string>();
    for (let i = 0; i < n; i++) {
        const id = rows[i]!.sourceEntityId;
        if (seen.has(id)) duplicate[i] = true;
        else seen.add(id);
    }
    // What a parent cell may name: the first live row holding the name.
    const byName = new Map<string, number>();
    for (let i = 0; i < n; i++) {
        if (duplicate[i]) continue;
        for (const name of rows[i]!.names) if (!byName.has(name)) byName.set(name, i);
    }
    const byTitle = new Map<string, number[]>();
    for (let i = 0; i < n; i++) {
        const title = duplicate[i] ? '' : titleName(rows[i]!.title ?? '');
        if (!title) continue;
        const same = byTitle.get(title);
        // The row itself and two others are enough to tell.
        if (!same) byTitle.set(title, [i]);
        else if (same.length < 3) same.push(i);
    }
    const notes: Array<CsvRowNote | null> = new Array(n).fill(null);
    const parentOf: Array<number | null> = new Array(n).fill(null);
    for (let i = 0; i < n; i++) {
        const r = rows[i]!;
        if (r.refused || duplicate[i] || !r.parentRef) continue;
        let target: number | undefined;
        for (const name of parentNames(r.parentRef)) {
            target = byName.get(name);
            if (target !== undefined) break;
        }
        if (target === undefined) {
            const titled = (byTitle.get(titleName(r.parentRef)) ?? []).filter((other) => other !== i);
            if (titled.length > 1) {
                notes[i] = 'PARENT_NOT_UNIQUE';
                continue;
            }
            target = titled[0];
        }
        if (target === undefined || target === i) notes[i] = 'PARENT_NOT_FOUND';
        else if (rows[target]!.refused) notes[i] = 'PARENT_REFUSED';
        else parentOf[i] = target;
    }
    // Depth, iteratively (no recursion over 100,000 rows); a loop or a sixth level drops the link.
    const depth = new Array<number>(n).fill(-1);
    const ONSTACK = -2;
    for (let start = 0; start < n; start++) {
        if (depth[start]! >= 0) continue;
        const stack: number[] = [];
        let cur: number | null = start;
        while (cur !== null && depth[cur] === -1) {
            depth[cur] = ONSTACK;
            stack.push(cur);
            cur = parentOf[cur]!;
        }
        if (cur !== null && depth[cur] === ONSTACK) {
            // A loop: the row that closes it loses its parent.
            const closing = stack[stack.length - 1]!;
            parentOf[closing] = null;
            notes[closing] = 'PARENT_CYCLE';
            cur = null;
        }
        let base = cur === null ? -1 : depth[cur]!;
        while (stack.length > 0) {
            const i = stack.pop()!;
            if (parentOf[i] === null) base = -1;
            let d = base + 1;
            if (d > IMPORT_MAX_DEPTH) {
                parentOf[i] = null;
                notes[i] = 'PARENT_TOO_DEEP';
                d = 0;
            }
            depth[i] = d;
            base = d;
        }
    }
    return { order: writeOrder(rows, parentOf), parentOf, duplicate, notes };
}

/**
 * The write order (decisions 726 and 731): every parent before its
 * sub-items, and among the rows ready to be written the one with the lowest
 * source key number first (a row without one after every row with one), then
 * the file's order. Written in key order, a new project that takes the file's
 * prefix keeps the file's numbers; a file listed newest first (Jira's export)
 * is no different from one listed oldest first. Kahn's algorithm over the
 * forest of parents, on a binary heap: linear in the rows, times a log.
 */
function writeOrder(rows: readonly OrderInput[], parentOf: ReadonlyArray<number | null>): number[] {
    const n = rows.length;
    const children: number[][] = Array.from({ length: n }, () => []);
    for (let i = 0; i < n; i++) {
        const p = parentOf[i];
        if (p !== null && p !== undefined) children[p]!.push(i);
    }
    const rank = (i: number) => rows[i]!.keyNumber ?? Number.POSITIVE_INFINITY;
    const before = (a: number, b: number) => rank(a) < rank(b) || (rank(a) === rank(b) && a < b);
    const heap: number[] = [];
    const push = (x: number) => {
        heap.push(x);
        let i = heap.length - 1;
        while (i > 0) {
            const up = (i - 1) >> 1;
            if (!before(heap[i]!, heap[up]!)) break;
            [heap[i], heap[up]] = [heap[up]!, heap[i]!];
            i = up;
        }
    };
    const pop = (): number => {
        const top = heap[0]!;
        const last = heap.pop()!;
        if (heap.length > 0) {
            heap[0] = last;
            let i = 0;
            for (;;) {
                const l = 2 * i + 1;
                const r = l + 1;
                let m = i;
                if (l < heap.length && before(heap[l]!, heap[m]!)) m = l;
                if (r < heap.length && before(heap[r]!, heap[m]!)) m = r;
                if (m === i) break;
                [heap[i], heap[m]] = [heap[m]!, heap[i]!];
                i = m;
            }
        }
        return top;
    };
    for (let i = 0; i < n; i++) if (parentOf[i] === null || parentOf[i] === undefined) push(i);
    const order: number[] = [];
    while (heap.length > 0) {
        const i = pop();
        order.push(i);
        for (const c of children[i]!) push(c);
    }
    return order;
}
