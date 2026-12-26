/**
 * The PM board's pure model (Islestone module A3c; Islestone's
 * `board/board-model.ts`, same licensor, cut to A2's fields; cycle lanes
 * since A6c, milestone lanes since A7b, waiting-on lanes since A10a,
 * custom-field lanes since A5c3).
 * Columns for a scope, lanes for a grouping, a drop's placement between
 * neighbours, and the keyboard's moves. No React and no DOM, so every rule
 * here is unit-tested (`tests/unit/pm/board-model.test.ts`).
 *
 *   - **Columns.** A project's board (one team) has one column per live
 *     workflow state, grouped by category in the category order. A board over
 *     several teams (the workspace list) has one column per CATEGORY: a drop
 *     maps the item to its own team's default state of that category, as the
 *     bulk state change does, so two teams' "In review" are never mixed.
 *   - **Lanes.** By assignee, priority, type, label or project, or none.
 *     Lanes group the loaded rows; they never filter them (the server owns
 *     filtering). A row with several labels sits in the lane of its first
 *     label in the workspace's label order. Moving a card to another lane
 *     changes that field for assignee, priority and type; label and project
 *     lanes are fixed. A project's page also groups by a laneable custom
 *     field (`cf:<id>`, A5c3): a select, a person or a checkbox takes the
 *     lane's value on a drop; a multi-select's lanes are fixed, as labels'.
 *   - **Placement.** A drop at an index sends the neighbour above
 *     (`afterId`) or, at the top, the neighbour below (`beforeId`), and the
 *     client's optimistic `sortKey` between them (`keyBetween`); the server
 *     computes its own key from the same neighbour, and the server's wins.
 *     Keys compare with `<` (COLLATE "C"), never `localeCompare`. An anchor
 *     in another project is not sent.
 */
import { keyBetween } from '@/app-layer/domain/pm/fractional-index';
import { waitingOnKeyOf } from '@/lib/pm/firms/firm';
import { WORKFLOW_STATE_CATEGORIES, type ViewCustomField, type ViewState, type WorkflowStateCategory, type WorkItemRow } from '@/lib/pm/work-items/types';
import { customFieldLaneKey } from '../fields/custom-field-format';

export const LANE_BY_VALUES = ['none', 'assignee', 'priority', 'type', 'label', 'project', 'cycle', 'milestone', 'waitingOn'] as const;

export type BuiltInLaneBy = (typeof LANE_BY_VALUES)[number];

/** A built-in grouping, or a custom field's (`cf:<fieldId>`, A5c3). */
export type LaneBy = BuiltInLaneBy | `cf:${string}`;

/**
 * Field types a board groups by: a select, a multi-select (by its first option
 * in option order, as labels), a person, a checkbox.
 */
export function isLaneableField(type: string): boolean {
    return type === 'SELECT' || type === 'MULTI_SELECT' || type === 'PERSON' || type === 'CHECKBOX';
}

/** A drop between a field's lanes sets the value for every laneable type but the multi-select. */
export function isMovableFieldLane(type: string): boolean {
    return type === 'SELECT' || type === 'PERSON' || type === 'CHECKBOX';
}

/** `cf:<id>` → `<id>`, or null for a built-in grouping. */
export function laneFieldId(laneBy: string): string | null {
    return laneBy.startsWith('cf:') ? laneBy.slice(3) : null;
}

/**
 * A stored lane name, read safely: a built-in grouping, or `cf:<id>` of a live
 * laneable field among `fields` (the page's); anything else is no lanes.
 */
export function laneByOf(value: string | null | undefined, fields: readonly Pick<ViewCustomField, 'id' | 'type' | 'archived'>[] = []): LaneBy {
    const v = value ?? '';
    const fieldId = laneFieldId(v);
    if (fieldId) return fields.some((f) => f.id === fieldId && !f.archived && isLaneableField(f.type)) ? (v as LaneBy) : 'none';
    return (LANE_BY_VALUES as readonly string[]).includes(v) ? (v as LaneBy) : 'none';
}

/** Built-in lanes whose value a drop may change (a field's: `isMovableFieldLane`). */
export const MOVABLE_LANES: ReadonlySet<LaneBy> = new Set<LaneBy>(['none', 'assignee', 'priority', 'type', 'cycle', 'milestone', 'waitingOn']);

/**
 * Whether a drop across lanes may change the lane's value on this board: a
 * milestone is one project's, so its lanes take drops only on a board of one
 * project (A7b; Islestone's `laneMovableInScope`).
 */
export function laneMovableInScope(laneBy: LaneBy, scope: { projectId?: string }): boolean {
    if (!MOVABLE_LANES.has(laneBy)) return false;
    if (laneBy === 'milestone') return !!scope.projectId && /^[^,]+$/.test(scope.projectId.trim());
    return true;
}

export interface BoardColumnDef {
    /** A state id, or a category for a cross-team board. */
    id: string;
    kind: 'state' | 'category';
    category: WorkflowStateCategory;
    /** The state's name; a category column's label is the caller's (i18n). */
    name: string | null;
    /** The list filter this column reads. */
    filter: { stateId: string } | { stateCategory: WorkflowStateCategory };
}

/** A project's board: its team's live states, grouped by category. */
export function stateColumns(states: readonly ViewState[]): BoardColumnDef[] {
    const rank = new Map<string, number>(WORKFLOW_STATE_CATEGORIES.map((c, i) => [c, i]));
    return states
        .map((s, i) => ({ s, i }))
        .sort((a, b) => (rank.get(a.s.category) ?? 0) - (rank.get(b.s.category) ?? 0) || a.i - b.i)
        .map(({ s }) => ({ id: s.id, kind: 'state' as const, category: s.category, name: s.name, filter: { stateId: s.id } }));
}

/** A board over several teams: one column per category. */
export function categoryColumns(): BoardColumnDef[] {
    return WORKFLOW_STATE_CATEGORIES.map((category) => ({
        id: category,
        kind: 'category' as const,
        category,
        name: null,
        filter: { stateCategory: category },
    }));
}

/**
 * The state a drop into `column` gives `row`: the column's state, or the
 * row's team's default state of the column's category (`undefined` when that
 * team has no live state of it; the drop is refused before any request).
 */
export function targetStateId(
    column: BoardColumnDef,
    row: Pick<WorkItemRow, 'teamId'>,
    defaultStateOf: (teamId: string, category: WorkflowStateCategory) => ViewState | undefined,
): string | undefined {
    if (column.kind === 'state') return column.id;
    return defaultStateOf(row.teamId, column.category)?.id;
}

export interface LaneContext {
    labelOrder: readonly string[];
    /** The page's custom fields, for `cf:<id>` lanes. */
    fields?: ReadonlyMap<string, Pick<ViewCustomField, 'type' | 'options'>>;
}

/** The lane a row sits in (`''` is "no value"). */
export function laneKeyOf(row: WorkItemRow, laneBy: LaneBy, ctx: LaneContext): string {
    const fieldId = laneFieldId(laneBy);
    if (fieldId) {
        const field = ctx.fields?.get(fieldId);
        return field ? customFieldLaneKey(field, row.customFields?.[fieldId]) : '';
    }
    switch (laneBy as BuiltInLaneBy) {
        case 'none':
            return '';
        case 'assignee':
            return row.assigneeId ?? '';
        case 'priority':
            return row.priority;
        case 'type':
            return row.typeId;
        case 'project':
            return row.projectId;
        case 'label':
            return ctx.labelOrder.find((id) => row.labelIds.includes(id)) ?? '';
        case 'cycle':
            return row.cycleId ?? '';
        case 'milestone':
            return row.milestoneId ?? '';
        case 'waitingOn':
            return waitingOnKeyOf(row) ?? '';
    }
}

/**
 * The lanes present among the loaded rows, in `order` (the config's order
 * for that field), with the "no value" lane last.
 */
export function lanesOf(rows: readonly WorkItemRow[], laneBy: LaneBy, ctx: LaneContext, order: readonly string[]): string[] {
    if (laneBy === 'none') return [''];
    const present = new Set(rows.map((r) => laneKeyOf(r, laneBy, ctx)));
    const known = order.filter((k) => present.has(k));
    const unknown = [...present].filter((k) => k !== '' && !order.includes(k)).sort();
    return [...known, ...unknown, ...(present.has('') ? [''] : [])];
}

/** Byte-wise `sortKey` order, then id. */
export function bySortKey(a: Pick<WorkItemRow, 'sortKey' | 'id'>, b: Pick<WorkItemRow, 'sortKey' | 'id'>): number {
    if (a.sortKey !== b.sortKey) return a.sortKey < b.sortKey ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export interface Placement {
    afterId?: string;
    beforeId?: string;
    /** The optimistic key, strictly between the neighbours sent. */
    sortKey?: string;
}

/**
 * Where a drop at `index` of `cell` (sorted, WITHOUT the moved row) puts
 * `row`. Anchors in another project are not sent: the server would refuse
 * them, and a cross-project column keeps each project's own order.
 */
export function placementFor(cell: readonly WorkItemRow[], index: number, row: Pick<WorkItemRow, 'projectId' | 'sortKey'>): Placement {
    const i = Math.max(0, Math.min(index, cell.length));
    const prev = cell[i - 1];
    const next = cell[i];
    const prevOk = prev && prev.projectId === row.projectId ? prev : undefined;
    const nextOk = next && next.projectId === row.projectId ? next : undefined;
    if (!prevOk && !nextOk) return {};
    let sortKey: string | undefined;
    try {
        const lo = prevOk?.sortKey ?? null;
        const hi = nextOk?.sortKey ?? null;
        sortKey = lo !== null && hi !== null && !(lo < hi) ? undefined : keyBetween(lo, hi);
    } catch {
        sortKey = undefined;
    }
    return prevOk ? { afterId: prevOk.id, sortKey } : { beforeId: nextOk!.id, sortKey };
}

// ─── Keyboard moves ───────────────────────────────────────────────────────

/** Where a picked-up card would land: a column, a lane and an index in that cell. */
export interface GrabTarget {
    column: number;
    lane: number;
    index: number;
}

export type GrabDirection = 'up' | 'down' | 'left' | 'right';

/**
 * The next target for an arrow key. `cellSize(column, lane)` is the number of
 * cards in a cell WITHOUT the picked-up card, so an index runs 0..size.
 * Up and down move within a cell and, past its edge, into the neighbouring
 * lane when lanes are movable; left and right keep the index, clamped.
 */
export function nextTarget(
    target: GrabTarget,
    direction: GrabDirection,
    dims: { columns: number; lanes: number; lanesMovable: boolean },
    cellSize: (column: number, lane: number) => number,
): GrabTarget {
    const { column, lane, index } = target;
    switch (direction) {
        case 'left':
        case 'right': {
            const c = Math.max(0, Math.min(dims.columns - 1, column + (direction === 'left' ? -1 : 1)));
            return { column: c, lane, index: Math.min(index, cellSize(c, lane)) };
        }
        case 'up':
            if (index > 0) return { column, lane, index: index - 1 };
            if (dims.lanesMovable && lane > 0) return { column, lane: lane - 1, index: cellSize(column, lane - 1) };
            return target;
        case 'down':
            if (index < cellSize(column, lane)) return { column, lane, index: index + 1 };
            if (dims.lanesMovable && lane < dims.lanes - 1) return { column, lane: lane + 1, index: 0 };
            return target;
    }
}

/** Insert `row` into `cell` (without it) at `index`: the keyboard's preview. */
export function withPreview<T extends { id: string }>(cell: readonly T[], row: T, index: number): T[] {
    const without = cell.filter((r) => r.id !== row.id);
    const i = Math.max(0, Math.min(index, without.length));
    return [...without.slice(0, i), row, ...without.slice(i)];
}
