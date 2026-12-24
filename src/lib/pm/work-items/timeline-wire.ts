/**
 * The PM timeline answer's compact form (Islestone module A15; Islestone's
 * `src/lib/work-items/timeline-wire.ts`, same licensor; its owner decision
 * 419). `GET /pm/work-items/timeline` answers a {@link TimelineWire}: rows and
 * relations as arrays whose column order the answer declares once
 * (`columns`), each item's id sent once, a reference to another row (a
 * parent, a relation's end) sent as that row's position, a reference to a
 * project, milestone or calendar as its position in the answer's own list,
 * the team, type, state and assignee as a position in one value table
 * (`values`), a key as its number under its project's prefix, and a date as
 * an epoch day. The browser decodes it in `useWorkItemTimeline` back into
 * the same {@link TimelineData} the usecase returned;
 * `decodeTimeline(encodeTimeline(d))` equals `d`
 * (`tests/unit/pm/timeline-properties.test.ts`).
 *
 * Every reference falls back to the plain value when the compact one cannot
 * say it exactly (an id that is no row, a key that is not its project's
 * prefix and a number, a date that is not `YYYY-MM-DD`), so the round trip
 * is exact for any answer, not only the server's. Calendars, milestones and
 * projects are few and stay objects. Client-safe; nothing here reads a
 * database, a clock or a time zone.
 */
import type { WorkflowStateCategory } from '@prisma/client';

import { formatKey } from '@/app-layer/domain/pm/work-item-key';
import { fromEpochDay, toEpochDay } from '@/app-layer/domain/pm/schedule/calendar';

import type { TimelineData, TimelineEdge, TimelineRow } from './timeline';

/** The answer's format; a decoder refuses any other. */
export const TIMELINE_WIRE_FORMAT = 'timeline/compact-1' as const;

/** A row's columns, in the order the server sends them (the answer repeats it in `columns.rows`). */
export const TIMELINE_ROW_COLUMNS = [
    'id',
    'key',
    'title',
    'project',
    'team',
    'type',
    'state',
    'assignee',
    'parent',
    'sortKey',
    'start',
    'due',
    'actualStart',
    'actualFinish',
    'milestone',
    'calendar',
    'version',
    'context',
] as const;

/** A relation's columns: its id, then its two ends (`from` must finish before `to` starts). */
export const TIMELINE_EDGE_COLUMNS = ['id', 'from', 'to'] as const;

/** A position in the answer's own list, or the plain id when it is not in it. */
export type WireRef = number | string;
/** An epoch day, or the plain string when it is not a `YYYY-MM-DD` date. */
export type WireDate = number | string;
export type WireCell = string | number | null;

export interface TimelineWire extends Omit<TimelineData, 'rows' | 'edges'> {
    format: typeof TIMELINE_WIRE_FORMAT;
    columns: { rows: string[]; edges: string[] };
    /** The team, type, state and assignee values the rows name by position. */
    values: string[];
    rows: WireCell[][];
    edges: WireCell[][];
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function dateOut(value: string | null): WireDate | null {
    if (value === null) return null;
    if (!ISO_DATE.test(value)) return value;
    try {
        const day = toEpochDay(value);
        return fromEpochDay(day) === value ? day : value;
    } catch {
        // `2026-02-30` and the like: no such day, sent as it is.
        return value;
    }
}

function dateIn(cell: WireCell): string | null {
    if (cell === null) return null;
    return typeof cell === 'number' ? fromEpochDay(cell) : cell;
}

function positionsOf(ids: readonly string[]): Map<string, number> {
    const at = new Map<string, number>();
    ids.forEach((id, i) => {
        if (!at.has(id)) at.set(id, i);
    });
    return at;
}

function refOut(id: string | null, at: Map<string, number>): WireRef | null {
    if (id === null) return null;
    return at.get(id) ?? id;
}

/** The plain answer in its compact form: what the route sends. */
export function encodeTimeline(data: TimelineData): TimelineWire {
    const rowAt = positionsOf(data.rows.map((r) => r.id));
    const projectAt = positionsOf(data.projects.map((p) => p.id));
    const milestoneAt = positionsOf(data.milestones.map((m) => m.id));
    const calendarAt = positionsOf(data.calendars.map((c) => c.id));
    const prefixOf = new Map(data.projects.map((p) => [p.id, p.keyPrefix] as const));
    const values: string[] = [];
    const valueAt = new Map<string, number>();
    const value = (v: string | null): number | null => {
        if (v === null) return null;
        let i = valueAt.get(v);
        if (i === undefined) {
            i = values.length;
            values.push(v);
            valueAt.set(v, i);
        }
        return i;
    };
    const keyOut = (r: TimelineRow): WireCell => {
        const prefix = prefixOf.get(r.projectId);
        if (prefix !== undefined && r.key.startsWith(`${prefix}-`)) {
            const rest = r.key.slice(prefix.length + 1);
            if (/^[1-9]\d{0,14}$/.test(rest) && formatKey(prefix, Number(rest)) === r.key) return Number(rest);
        }
        return r.key;
    };
    const rows = data.rows.map((r): WireCell[] => [
        r.id,
        keyOut(r),
        r.title,
        refOut(r.projectId, projectAt),
        value(r.teamId),
        value(r.typeId),
        value(r.stateCategory),
        value(r.assigneeId),
        refOut(r.parentId, rowAt),
        r.sortKey,
        dateOut(r.startDate),
        dateOut(r.dueDate),
        dateOut(r.actualStart),
        dateOut(r.actualFinish),
        refOut(r.milestoneId, milestoneAt),
        refOut(r.calendarId, calendarAt),
        r.version,
        r.context ? 1 : 0,
    ]);
    const edges = data.edges.map((e): WireCell[] => [e.id, refOut(e.fromId, rowAt), refOut(e.toId, rowAt)]);
    return {
        format: TIMELINE_WIRE_FORMAT,
        asOf: data.asOf,
        columns: { rows: [...TIMELINE_ROW_COLUMNS], edges: [...TIMELINE_EDGE_COLUMNS] },
        values,
        rows,
        edges,
        calendars: data.calendars,
        milestones: data.milestones,
        projects: data.projects,
        hiddenDependencies: data.hiddenDependencies,
        omittedContextRows: data.omittedContextRows,
    };
}

/** The answer is not one this browser can read (another format, a missing column, a reference out of range). */
export class TimelineWireError extends Error {
    constructor(message: string) {
        super(`Timeline answer unreadable: ${message}`);
        this.name = 'TimelineWireError';
    }
}

function columnIndex<C extends string>(declared: unknown, wanted: readonly C[], what: string): Record<C, number> {
    if (!Array.isArray(declared)) throw new TimelineWireError(`no ${what} columns`);
    const out = {} as Record<C, number>;
    for (const name of wanted) {
        const i = declared.indexOf(name);
        if (i < 0) throw new TimelineWireError(`${what} column "${name}" missing`);
        out[name] = i;
    }
    return out;
}

function refIn(cell: WireCell, ids: readonly string[], what: string): string | null {
    if (cell === null) return null;
    if (typeof cell === 'string') return cell;
    const id = ids[cell];
    if (id === undefined) throw new TimelineWireError(`${what} ${cell} out of range`);
    return id;
}

function stringIn(cell: WireCell, what: string): string {
    if (typeof cell !== 'string') throw new TimelineWireError(`${what} is not text`);
    return cell;
}

function numberIn(cell: WireCell, what: string): number {
    if (typeof cell !== 'number') throw new TimelineWireError(`${what} is not a number`);
    return cell;
}

/** The compact answer back into the plain one every consumer reads: what `useWorkItemTimeline` caches. */
export function decodeTimeline(wire: TimelineWire): TimelineData {
    if (!wire || wire.format !== TIMELINE_WIRE_FORMAT) throw new TimelineWireError('unknown format');
    const c = columnIndex(wire.columns?.rows, TIMELINE_ROW_COLUMNS, 'row');
    const ec = columnIndex(wire.columns?.edges, TIMELINE_EDGE_COLUMNS, 'relation');
    const rowIds = wire.rows.map((cells) => stringIn(cells[c.id] ?? null, 'a row id'));
    const projectIds = wire.projects.map((p) => p.id);
    const milestoneIds = wire.milestones.map((m) => m.id);
    const calendarIds = wire.calendars.map((cal) => cal.id);
    const prefixOf = new Map(wire.projects.map((p) => [p.id, p.keyPrefix] as const));
    const valueIn = (cell: WireCell, what: string): string | null => {
        if (cell === null) return null;
        const v = wire.values[numberIn(cell, what)];
        if (v === undefined) throw new TimelineWireError(`${what} ${String(cell)} out of range`);
        return v;
    };
    const rows = wire.rows.map((cells, i): TimelineRow => {
        const at = (name: (typeof TIMELINE_ROW_COLUMNS)[number]): WireCell => cells[c[name]] ?? null;
        const projectId = refIn(at('project'), projectIds, 'project');
        if (projectId === null) throw new TimelineWireError(`row ${i} has no project`);
        const keyCell = at('key');
        let key: string;
        if (typeof keyCell === 'number') {
            const prefix = prefixOf.get(projectId);
            if (prefix === undefined) throw new TimelineWireError(`row ${i}'s project has no prefix`);
            key = formatKey(prefix, keyCell);
        } else {
            key = stringIn(keyCell, 'a key');
        }
        const teamId = valueIn(at('team'), 'team');
        const typeId = valueIn(at('type'), 'type');
        const stateCategory = valueIn(at('state'), 'state');
        const calendarId = refIn(at('calendar'), calendarIds, 'calendar');
        if (teamId === null || typeId === null || stateCategory === null || calendarId === null) {
            throw new TimelineWireError(`row ${i} lacks a team, type, state or calendar`);
        }
        return {
            id: rowIds[i]!,
            key,
            title: stringIn(at('title'), 'a title'),
            projectId,
            teamId,
            typeId,
            stateCategory: stateCategory as WorkflowStateCategory,
            assigneeId: valueIn(at('assignee'), 'assignee'),
            parentId: refIn(at('parent'), rowIds, 'parent row'),
            sortKey: stringIn(at('sortKey'), 'a sort key'),
            startDate: dateIn(at('start')),
            dueDate: dateIn(at('due')),
            actualStart: dateIn(at('actualStart')),
            actualFinish: dateIn(at('actualFinish')),
            milestoneId: refIn(at('milestone'), milestoneIds, 'milestone'),
            calendarId,
            version: numberIn(at('version'), 'a version'),
            context: at('context') === 1,
        };
    });
    const edges = wire.edges.map((cells, i): TimelineEdge => {
        const fromId = refIn(cells[ec.from] ?? null, rowIds, 'relation end');
        const toId = refIn(cells[ec.to] ?? null, rowIds, 'relation end');
        if (fromId === null || toId === null) throw new TimelineWireError(`relation ${i} lacks an end`);
        return { id: stringIn(cells[ec.id] ?? null, 'a relation id'), fromId, toId };
    });
    return {
        asOf: wire.asOf,
        rows,
        edges,
        calendars: wire.calendars,
        milestones: wire.milestones,
        projects: wire.projects,
        hiddenDependencies: wire.hiddenDependencies,
        omittedContextRows: wire.omittedContextRows,
    };
}
