'use client';

/**
 * The PM board (Islestone module A3c; Islestone's `board/WorkItemBoard.tsx`,
 * same licensor, cut to A2's fields: no estimate, review, cycle, milestone,
 * waiting-on or custom-field lanes until their areas arrive). Columns by
 * workflow state (grouped by category) for a project, or by category across
 * teams; swimlanes by assignee, priority, type, label or project; columns
 * virtualised when they are long; cards moved by pointer
 * (pragmatic-drag-and-drop) or by keyboard, every keyboard move announced
 * through a live region; and a per-card "Move to…" menu, the non-drag path.
 *
 * Each column reads the shared list query with its own filter
 * (`useWorkItemList`), so a move made here is in the list and the detail at
 * once, and theirs are here. A drop calls the move route with the neighbour
 * it landed beside; the client's fractional key shows the card in place
 * until the server's answer replaces it, and a refused move rolls back with
 * the server's reason.
 */
import { Hourglass, MoreHorizontal, Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

import { Eyebrow, Heading } from '@inflect/ui/components/ui/typography';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { useToast } from '@/components/ui/hooks';
import { InitialsAvatar } from '@/components/ui/initials-avatar';
import { VirtualizedList, type VirtualizedListHandle } from '@/components/ui/virtualized-list';
import { formatDate } from '@inflect/ui/lib/format-date';
import { firmKey, firmOfKey } from '@/lib/pm/firms/firm';
import { countedEstimate } from '@/lib/pm/work-items/estimate';
import type { ViewProject, WorkItemRow } from '@/lib/pm/work-items/types';

import { useProjectLabel } from '../../projects/access/PrivateMark';
import { DelegateCardBadge, PriorityBadge, ReviewBadge } from '../badges';
import type { WorkItemListFilters } from '../data/list-filters';
import { memberLabel, useAwayWords, useMembers, useWorkConfig } from '../data/use-work-config';
import { useWorkItemList, type WorkItemListResult } from '../data/use-work-item-list';
import { useWorkItemMutations } from '../data/use-work-item-mutations';
import { EstimateText } from '../fields/EstimateInput';
import { PRIORITY_ORDER } from '../presentation';
import {
    laneMovableInScope,
    isMovableFieldLane,
    laneFieldId,
    laneKeyOf,
    lanesOf,
    nextTarget,
    placementFor,
    targetStateId,
    withPreview,
    type BoardColumnDef,
    type GrabDirection,
    type GrabTarget,
    type BuiltInLaneBy,
    type LaneBy,
} from './board-model';
import { useBoardMonitor, useDraggableCard, useDropCell, type PointerDrop } from './use-board-dnd';

/** Past this many cards a column (with no lanes) renders through `VirtualizedList`. */
export const VIRTUALIZE_COLUMN_AT = 40;
const CARD_HEIGHT = 96;

type ColumnState = Pick<WorkItemListResult, 'items' | 'hasMore' | 'isLoading' | 'error'>;

/** One column's query; it renders nothing and reports its rows to the board. */
function ColumnQuery({
    column,
    scope,
    onData,
    registerLoader,
}: {
    column: BoardColumnDef;
    scope: WorkItemListFilters;
    onData: (id: string, state: ColumnState) => void;
    registerLoader: (id: string, loadMore: () => void) => void;
}) {
    const filters = useMemo(() => ({ ...scope, ...column.filter, order: 'manual' as const }), [scope, column.filter]);
    const result = useWorkItemList(filters, { limit: 50 });
    useEffect(() => {
        registerLoader(column.id, result.loadMore);
    });
    const { items, hasMore, isLoading, error } = result;
    useEffect(() => {
        onData(column.id, { items, hasMore, isLoading, error });
    }, [column.id, items, hasMore, isLoading, error, onData]);
    return null;
}

interface CardProps {
    row: WorkItemRow;
    column: number;
    lane: number;
    grabbed: boolean;
    dndEnabled: boolean;
    canDropFromLane: (lane: number) => boolean;
    columnNames: string[];
    canMove: boolean;
    register: (id: string, el: HTMLElement | null) => void;
    onOpen: (row: WorkItemRow) => void;
    onKey: (e: KeyboardEvent<HTMLElement>, row: WorkItemRow, column: number, lane: number) => void;
    onMoveTo: (row: WorkItemRow, column: number) => void;
    assigneeName: string | null;
}

function BoardCard(props: CardProps) {
    const { row, column, lane, grabbed, dndEnabled, canDropFromLane, columnNames, canMove, register, onOpen, onKey, onMoveTo, assigneeName } = props;
    const tCard = useTranslations('modules.pm.workItems');
    const ref = useRef<HTMLDivElement | null>(null);
    const [dragging, setDragging] = useState(false);
    useDraggableCard(ref, { itemId: row.id, column, lane }, { enabled: dndEnabled, canDropFromLane, onDragging: setDragging });
    // The estimate (A19b), in the item's team's unit.
    const estimateUnit = useWorkConfig().estimateUnitOfTeam(row.teamId);
    const estimate = countedEstimate(estimateUnit, row);
    const moveOptions = columnNames.map((name, i) => ({ value: String(i), label: name })).filter((o) => o.value !== String(column));
    return (
        <div
            ref={ref}
            // `relative` holds the card's words for screen readers, which are placed absolutely: outside a positioned card they leave the board's scroller and widen the page.
            className={`relative rounded-md border bg-bg-default p-2 ${grabbed ? 'border-border-emphasis ring-2 ring-[var(--ring)]' : 'border-border-subtle'} ${dragging ? 'opacity-40' : ''}`}
            data-work-item-card={row.id}
        >
            <div className="flex items-start gap-tight">
                <div
                    ref={(el) => register(row.id, el)}
                    role="button"
                    tabIndex={0}
                    aria-describedby="pm-work-item-board-instructions"
                    aria-pressed={grabbed}
                    aria-label={tCard('board.cardLabel', { key: row.key, title: row.title })}
                    className="min-w-0 flex-1 cursor-pointer rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
                    onClick={() => onOpen(row)}
                    onKeyDown={(e) => onKey(e, row, column, lane)}
                >
                    <p className="font-mono text-xs text-content-muted">{row.key}</p>
                    {/* A space between key and title, so the visible text reads as the
                        name says it (WCAG 2.5.3, label in name). */}{' '}
                    <p className="line-clamp-2 text-sm text-content-emphasis">{row.title}</p>
                </div>
                {canMove && moveOptions.length > 0 && (
                    <Combobox
                        selected={null}
                        setSelected={(o) => o && onMoveTo(row, Number(o.value))}
                        options={moveOptions}
                        hideSearch
                        trigger={
                            <button
                                type="button"
                                aria-label={tCard('board.moveTo', { key: row.key })}
                                className="flex min-h-6 min-w-6 items-start justify-center rounded-sm text-content-muted hover:text-content-emphasis focus-visible:ring-2 focus-visible:ring-[var(--ring)] pointer-coarse:min-h-11 pointer-coarse:min-w-11"
                            >
                                <MoreHorizontal className="size-4" aria-hidden />
                            </button>
                        }
                    />
                )}
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-tight">
                <PriorityBadge priority={row.priority} />
                <ReviewBadge review={row.review} compact />
                <DelegateCardBadge delegate={row.delegate} />
                {row.dueDate && <span className="whitespace-nowrap text-xs text-content-muted">{tCard('board.due', { date: formatDate(row.dueDate) })}</span>}
                {row.waitingOnFirm && (
                    <span className="inline-flex min-w-0 max-w-full items-center gap-0.5 text-xs text-content-muted" title={tCard('board.waitingOn', { name: row.waitingOnFirm.name })}>
                        <Hourglass className="size-3 shrink-0" aria-hidden="true" />
                        <span className="sr-only">{tCard('board.waitingOn', { name: row.waitingOnFirm.name })}</span>
                        <span aria-hidden="true" className="truncate">{row.waitingOnFirm.name}</span>
                    </span>
                )}
                {estimate !== null && (
                    <span className="whitespace-nowrap rounded border border-border-subtle px-1 text-xs text-content-muted">
                        <span className="sr-only">{tCard('estimate.cardPrefix')} </span>
                        <EstimateText unit={estimateUnit} value={estimate} />
                    </span>
                )}
                {assigneeName && (
                    <span className="ml-auto">
                        <span className="sr-only">{tCard('board.assignedTo', { name: assigneeName })}</span>
                        <InitialsAvatar value={assigneeName} size="sm" />
                    </span>
                )}
            </div>
        </div>
    );
}

function BoardCell({
    column,
    lane,
    rows,
    virtualize,
    canDropFromLane,
    label,
    focusIndex,
    children,
}: {
    column: number;
    lane: number;
    rows: WorkItemRow[];
    virtualize: boolean;
    canDropFromLane: (lane: number) => boolean;
    label: string;
    /** The index of the card that should hold focus, when it is in this cell (else -1). */
    focusIndex: number;
    children: (row: WorkItemRow, index: number) => ReactNode;
}) {
    const ref = useRef<HTMLDivElement | null>(null);
    const listRef = useRef<VirtualizedListHandle | null>(null);
    useDropCell(ref, { column, lane }, canDropFromLane);
    // A virtualised list renders only the rows in view: scroll the card that should hold
    // focus into the window, so it mounts and the board can focus it.
    useEffect(() => {
        if (virtualize && focusIndex >= 0) listRef.current?.scrollToItem(focusIndex, 'smart');
    }, [virtualize, focusIndex]);
    if (virtualize) {
        return (
            <div ref={ref} role="list" aria-label={label} className="min-h-0 flex-1" data-board-cell={`${column}:${lane}`}>
                <VirtualizedList
                    ref={listRef}
                    role="presentation"
                    itemCount={rows.length}
                    itemSize={CARD_HEIGHT}
                    itemKey={(i) => rows[i]?.id ?? i}
                    renderItem={({ index, style }) => (
                        <div style={style} className="pb-2" role="listitem">
                            {rows[index] ? children(rows[index], index) : null}
                        </div>
                    )}
                />
            </div>
        );
    }
    return (
        <div ref={ref} className="min-h-12 flex-1 overflow-y-auto" data-board-cell={`${column}:${lane}`}>
            <ul className="space-y-tight" aria-label={label}>
                {rows.map((row, i) => (
                    <li key={row.id}>{children(row, i)}</li>
                ))}
            </ul>
        </div>
    );
}

export interface WorkItemBoardProps {
    /** The view's filters (project, assignee, …), without state. */
    scope: WorkItemListFilters;
    columns: BoardColumnDef[];
    laneBy: LaneBy;
    onOpen: (row: WorkItemRow) => void;
    /** A column's "+": `stateId` is the column's state for a project board. */
    onCreate?: (stateId: string | undefined) => void;
    canEdit: boolean;
    canAssign: boolean;
}

export function WorkItemBoard({ scope, columns, laneBy, onOpen, onCreate, canEdit, canAssign }: WorkItemBoardProps) {
    const tBoard = useTranslations('modules.pm.workItems');
    const config = useWorkConfig();
    // Every lane's name and place, those who may not be chosen any more included (8.1d).
    const { named, byId: memberById } = useMembers();
    const awayWords = useAwayWords();
    const mutations = useWorkItemMutations();
    const toast = useToast();
    const scrollRef = useRef<HTMLDivElement | null>(null);
    const loaders = useRef<Record<string, () => void>>({});
    const cardEls = useRef(new Map<string, HTMLElement>());
    const [columnData, setColumnData] = useState<Record<string, ColumnState>>({});
    const [grab, setGrab] = useState<{ itemId: string; target: GrabTarget } | null>(null);
    const [announcement, setAnnouncement] = useState('');
    const [focusId, setFocusId] = useState<string | null>(null);
    /** "Load more" pressed in a column: focus goes to the first card it brings (the button may go). */
    const [loadFocus, setLoadFocus] = useState<{ columnId: string; from: number } | null>(null);
    const loadedFirstId = loadFocus ? (columnData[loadFocus.columnId]?.items[loadFocus.from]?.id ?? null) : null;
    /** The card that holds focus after a move or a "Load more", until the person moves focus. */
    const heldId = loadedFirstId ?? focusId;
    /** The card that should hold focus: the one picked up, else the one held. */
    const focusTarget = grab?.itemId ?? heldId;
    /** A focus target whose card was not mounted when the board last rendered (a virtualised row out of view). */
    const pendingFocus = useRef<string | null>(null);

    const registerLoader = useCallback((id: string, loadMore: () => void) => {
        loaders.current[id] = loadMore;
    }, []);
    const onData = useCallback((id: string, state: ColumnState) => {
        setColumnData((prev) => (prev[id] === state ? prev : { ...prev, [id]: state }));
    }, []);

    const columnName = useCallback((c: BoardColumnDef) => c.name ?? tBoard(`category.${c.category}`), [tBoard]);
    const columnNames = useMemo(() => columns.map(columnName), [columns, columnName]);

    const laneField = useMemo(() => {
        const id = laneFieldId(laneBy);
        return id ? (config.customFields.find((f) => f.id === id) ?? null) : null;
    }, [laneBy, config]);
    const laneCtx = useMemo(() => ({ labelOrder: config.labels.map((l) => l.id), fields: new Map(config.customFields.map((f) => [f.id, f])) }), [config]);
    const allRows = useMemo(() => columns.flatMap((c) => columnData[c.id]?.items ?? []), [columns, columnData]);
    const laneOrder = useMemo(() => {
        if (laneField) {
            if (laneField.type === 'PERSON') return named.map((m) => m.id);
            if (laneField.type === 'CHECKBOX') return ['checked'];
            return laneField.options.map((o) => o.id);
        }
        switch (laneBy) {
            case 'assignee':
                return named.map((m) => m.id);
            case 'waitingOn':
                return [...named.map((m) => m.id), ...(config.firms ?? []).map((f) => firmKey(f.id))];
            case 'priority':
                return [...PRIORITY_ORDER];
            case 'type':
                return config.types.map((x) => x.id);
            case 'label':
                return config.labels.map((x) => x.id);
            case 'project':
                return config.projects.map((x) => x.id);
            case 'cycle':
                // Oldest first, as a team plans them (the configuration lists newest first).
                return [...config.cycles].reverse().map((x) => x.id);
            case 'milestone':
                // Each project's in its order, as the configuration lists them.
                return config.milestones.map((x) => x.id);
            default:
                return [];
        }
    }, [laneBy, named, config, laneField]);
    const lanes = useMemo(() => lanesOf(allRows, laneBy, laneCtx, laneOrder), [allRows, laneBy, laneCtx, laneOrder]);
    const labelOf = useProjectLabel();
    /** A lane's name is plain text, so a private project's says so in words. */
    const laneProject = (p: ViewProject | undefined) => (p?.isPrivate ? labelOf(p) : p?.name);
    const lanesMovable = laneField ? isMovableFieldLane(laneField.type) && canEdit : laneMovableInScope(laneBy, scope) && (laneBy !== 'assignee' || canAssign);

    const personLane = (id: string): string => {
        const person = memberById.get(id);
        return awayWords(memberLabel(person) ?? tBoard('detail.formerMember'), person?.away);
    };
    const laneLabel = (key: string): string => {
        if (laneField) {
            if (!key) return tBoard('customFields.noValue');
            if (laneField.type === 'PERSON') return personLane(key);
            if (laneField.type === 'CHECKBOX') return tBoard('customFields.checked');
            return laneField.options.find((o) => o.id === key)?.name ?? tBoard('board.noValue');
        }
        switch (laneBy as BuiltInLaneBy) {
            case 'none':
                return '';
            case 'assignee':
                return key ? personLane(key) : tBoard('board.noAssignee');
            case 'priority':
                return tBoard(`priority.${key}`);
            case 'type':
                return config.typeById.get(key)?.name ?? tBoard('board.noValue');
            case 'label':
                return key ? (config.labelById.get(key)?.name ?? tBoard('board.noValue')) : tBoard('board.noLabel');
            case 'project':
                return laneProject(config.projectById.get(key)) ?? tBoard('board.noValue');
            case 'cycle': {
                if (!key) return tBoard('board.noCycle');
                const cycle = config.cycleById.get(key);
                return cycle ? cycle.name?.trim() || tBoard('cycle.numbered', { number: cycle.number }) : tBoard('board.noValue');
            }
            case 'milestone':
                return key ? (config.milestoneById.get(key)?.name ?? tBoard('board.noValue')) : tBoard('board.noMilestone');
            case 'waitingOn': {
                // A firm's name comes with the cards of its lane: a guest's page holds no list of firms.
                const firmId = firmOfKey(key);
                if (firmId) return allRows.find((r) => r.waitingOnFirm?.id === firmId)?.waitingOnFirm?.name ?? config.firms?.find((f) => f.id === firmId)?.name ?? tBoard('board.noValue');
                return key ? personLane(key) : tBoard('board.noWaitingOn');
            }
        }
    };

    /** The rows of a cell as the server ordered them (the grabbed card excluded when asked). */
    const cellRows = useCallback(
        (column: number, lane: number, excludeId?: string) => {
            const col = columns[column];
            if (!col) return [];
            const laneKey = lanes[lane] ?? '';
            return (columnData[col.id]?.items ?? []).filter((r) => r.id !== excludeId && laneKeyOf(r, laneBy, laneCtx) === laneKey);
        },
        [columns, columnData, lanes, laneBy, laneCtx],
    );

    const rowById = useMemo(() => new Map(allRows.map((r) => [r.id, r])), [allRows]);

    const describe = (column: number, lane: number, index: number, size: number) => {
        const where = tBoard('board.position', { column: columnNames[column] ?? '', position: index + 1, total: size + 1 });
        return laneBy === 'none' ? where : `${where} ${tBoard('board.inLane', { lane: laneLabel(lanes[lane] ?? '') })}`;
    };

    /** A drop's announcement: the card, the column, the position and, on a board with lanes, the lane. */
    const dropped = (row: WorkItemRow, column: number, lane: number, index: number) => {
        const where = tBoard('board.dropped', { key: row.key, column: columnNames[column] ?? '', position: index + 1 });
        return laneBy === 'none' ? where : `${where} ${tBoard('board.inLane', { lane: laneLabel(lanes[lane] ?? '') })}`;
    };

    const commitMove = (row: WorkItemRow, column: number, lane: number, index: number) => {
        const col = columns[column];
        if (!col) return;
        const stateId = targetStateId(col, row, config.defaultStateOf);
        if (!stateId) {
            toast.error(tBoard('board.teamLacksState', { column: columnName(col) }));
            return;
        }
        const cell = cellRows(column, lane, row.id);
        const currentLane = lanes.indexOf(laneKeyOf(row, laneBy, laneCtx));
        const currentColumn = columns.findIndex((c) => (c.kind === 'state' ? c.id === row.stateId : c.category === row.stateCategory));
        const currentIndex = cellRows(currentColumn, currentLane).findIndex((r) => r.id === row.id);
        if (column === currentColumn && lane === currentLane && index === currentIndex) return;
        const placement = placementFor(cell, index, row);
        void mutations.moveOnBoard(row, { stateId, ...placement });
        // Placed after the last card loaded while the column has more pages: the list
        // leaves such a row for the next page to bring, so bring it now, or the card
        // (and the focus it holds) would leave the board.
        const loaded = columnData[col.id];
        if (loaded?.hasMore && placement.afterId && loaded.items[loaded.items.length - 1]?.id === placement.afterId) loaders.current[col.id]?.();
        const laneKey = lanes[lane] ?? '';
        if (lane !== currentLane && lanesMovable) {
            const moved = { ...row, stateId, ...(placement.sortKey ? { sortKey: placement.sortKey } : {}) };
            if (laneField) void mutations.setCustomField(moved, laneField.id, laneField.type === 'CHECKBOX' ? laneKey === 'checked' : laneKey || null);
            else if (laneBy === 'assignee') void mutations.assign(moved, laneKey || null);
            else if (laneBy === 'priority') void mutations.updateFields(moved, { priority: laneKey as WorkItemRow['priority'] });
            else if (laneBy === 'type' && laneKey) void mutations.updateFields(moved, { typeId: laneKey });
            else if (laneBy === 'cycle') void mutations.setCycle(moved, laneKey || null);
            else if (laneBy === 'milestone') void mutations.setMilestone(moved, laneKey || null);
            else if (laneBy === 'waitingOn' && col.category !== 'DONE' && col.category !== 'CANCELLED') {
                // A closed column waits on nobody (A10a): the move clears it, so no lane is set there.
                void mutations.setWaitingOn(moved, laneKey || null);
            }
        }
    };

    const onPointerDrop = useCallback(
        (drop: PointerDrop) => {
            const row = rowById.get(drop.itemId);
            if (!row) return;
            const cell = cellRows(drop.column, drop.lane, row.id);
            let index = cell.length;
            if (drop.beside) {
                const i = cell.findIndex((r) => r.id === drop.beside!.itemId);
                if (i !== -1) index = drop.beside.edge === 'top' ? i : i + 1;
            }
            commitMove(row, drop.column, drop.lane, index);
            setFocusId(row.id);
        },
        // commitMove reads the same state the deps name.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [rowById, cellRows, columns, lanes, laneBy],
    );
    useBoardMonitor(scrollRef, onPointerDrop);

    // Keep keyboard focus on the moved card: it re-mounts in its new cell.
    useEffect(() => {
        const el = focusTarget ? cardEls.current.get(focusTarget) : undefined;
        pendingFocus.current = focusTarget && !el ? focusTarget : null;
        if (el && document.activeElement !== el) el.focus();
    });

    // A card carried within its cell keeps its element, and React restores its focus
    // without scrolling: bring it into view on every keyboard step.
    useEffect(() => {
        if (!grab) return;
        cardEls.current.get(grab.itemId)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    }, [grab]);

    // The moved card holds focus only until the person moves it: focus anywhere else
    // ends the hold, so a later re-render never takes focus back.
    useEffect(() => {
        if (!focusId && !loadFocus) return;
        const release = (e: FocusEvent) => {
            if (heldId && e.target === cardEls.current.get(heldId)) return;
            pendingFocus.current = null;
            setFocusId(null);
            setLoadFocus(null);
        };
        document.addEventListener('focusin', release);
        return () => document.removeEventListener('focusin', release);
    }, [focusId, loadFocus, heldId]);

    const register = useCallback((id: string, el: HTMLElement | null) => {
        if (el) {
            cardEls.current.set(id, el);
            // A card that mounts later (a virtualised row scrolled into view) takes the focus it is owed.
            if (pendingFocus.current === id) {
                pendingFocus.current = null;
                if (document.activeElement !== el) el.focus();
            }
        } else cardEls.current.delete(id);
    }, []);

    const onKey = (e: KeyboardEvent<HTMLElement>, row: WorkItemRow, column: number, lane: number) => {
        const isGrabbed = grab?.itemId === row.id;
        if (!isGrabbed) {
            if (e.key === ' ') {
                e.preventDefault();
                if (!canEdit) {
                    setAnnouncement(tBoard('board.cannotMove'));
                    return;
                }
                const index = cellRows(column, lane).findIndex((r) => r.id === row.id);
                setGrab({ itemId: row.id, target: { column, lane, index: Math.max(0, index) } });
                setAnnouncement(`${tBoard('board.pickedUp', { key: row.key })} ${describe(column, lane, Math.max(0, index), cellRows(column, lane, row.id).length)}`);
            } else if (e.key === 'Enter') {
                e.preventDefault();
                onOpen(row);
            }
            return;
        }
        const directions: Record<string, GrabDirection> = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' };
        const direction = directions[e.key];
        if (direction) {
            e.preventDefault();
            const next = nextTarget(grab.target, direction, { columns: columns.length, lanes: lanes.length, lanesMovable }, (c, l) => cellRows(c, l, row.id).length);
            setGrab({ itemId: row.id, target: next });
            setAnnouncement(`${tBoard('board.moving', { key: row.key })} ${describe(next.column, next.lane, next.index, cellRows(next.column, next.lane, row.id).length)}`);
            return;
        }
        if (e.key === ' ' || e.key === 'Enter') {
            e.preventDefault();
            const { column: c, lane: l, index } = grab.target;
            setGrab(null);
            setFocusId(row.id);
            commitMove(row, c, l, index);
            setAnnouncement(dropped(row, c, l, index));
            return;
        }
        if (e.key === 'Escape' || e.key === 'Tab') {
            if (e.key === 'Escape') e.preventDefault();
            setGrab(null);
            setFocusId(row.id);
            setAnnouncement(tBoard('board.cancelled', { key: row.key }));
        }
    };

    const onMoveTo = (row: WorkItemRow, column: number) => {
        const lane = Math.max(0, lanes.indexOf(laneKeyOf(row, laneBy, laneCtx)));
        commitMove(row, column, lane, cellRows(column, lane, row.id).length);
        setAnnouncement(dropped(row, column, lane, cellRows(column, lane, row.id).length));
    };

    // A card may cross lanes only where the lane's field is one a drop may
    // change (assignee, priority, type); one rule per lane, memoised so the
    // drop targets are not re-registered on every render.
    const laneDropRules = useMemo(() => lanes.map((_, lane) => (fromLane: number) => lanesMovable || fromLane === lane), [lanes, lanesMovable]);

    const grabbedRow = grab ? rowById.get(grab.itemId) : undefined;
    const rowsFor = (column: number, lane: number) => {
        const base = cellRows(column, lane, grabbedRow?.id);
        if (grab && grabbedRow && grab.target.column === column && grab.target.lane === lane) return withPreview(base, grabbedRow, grab.target.index);
        if (grab) return base;
        return cellRows(column, lane);
    };

    return (
        <div className="flex min-h-0 flex-1 flex-col" data-testid="pm-work-item-board">
            {columns.map((c) => (
                <ColumnQuery key={c.id} column={c} scope={scope} onData={onData} registerLoader={registerLoader} />
            ))}
            <p id="pm-work-item-board-instructions" className="sr-only">
                {canEdit ? tBoard('board.instructions') : tBoard('board.instructionsReadOnly')}
            </p>
            <div role="status" aria-live="polite" aria-label={tBoard('board.announcements')} className="sr-only">
                {announcement}
            </div>
            <div
                ref={scrollRef}
                // Inline, so the auto-scroller sees a scroll container even
                // where no stylesheet is loaded (it checks computed style).
                style={{ overflowX: 'auto', overflowY: 'auto' }}
                className="min-h-0 flex-1"
                role="region"
                aria-label={tBoard('board.label')}
            >
                {lanes.map((laneKey, lane) => (
                    <div key={laneKey || 'none'} className="mb-section">
                        {laneBy !== 'none' && (
                            <Heading level={3} as="h2" className="mb-2">
                                {laneLabel(laneKey)}
                            </Heading>
                        )}
                        <div className="flex gap-default">
                            {columns.map((col, column) => {
                                const state = columnData[col.id];
                                const rows = rowsFor(column, lane);
                                const name = columnName(col);
                                const firstOfCategory = column === 0 || columns[column - 1]?.category !== col.category;
                                return (
                                    <section
                                        key={col.id}
                                        aria-label={name}
                                        className="flex h-[min(70vh,48rem)] w-72 shrink-0 flex-col rounded-lg bg-bg-subtle p-2"
                                        data-board-column={col.id}
                                    >
                                        {lane === 0 && (
                                            <header className="mb-2">
                                                {col.kind === 'state' && firstOfCategory && <Eyebrow>{tBoard(`category.${col.category}`)}</Eyebrow>}
                                                <div className="flex items-center justify-between gap-tight">
                                                    <Heading level={3} as="h2">
                                                        {name}{' '}
                                                        <span className="font-normal text-content-muted">
                                                            {/* No count until the column's first answer: a 0 would say it is empty. */}
                                                            {state && !state.isLoading && (state.hasMore ? tBoard('board.countMore', { count: state.items.length }) : state.items.length)}
                                                        </span>
                                                    </Heading>
                                                    {onCreate && (
                                                        <Button
                                                            variant="ghost"
                                                            size="icon"
                                                            icon={<Plus className="size-4" aria-hidden />}
                                                            aria-label={tBoard('board.addIn', { column: name })}
                                                            onClick={() => onCreate(col.kind === 'state' ? col.id : undefined)}
                                                        />
                                                    )}
                                                </div>
                                            </header>
                                        )}
                                        {state?.error && <p role="alert">{tBoard('list.loadFailed')}</p>}
                                        <BoardCell
                                            column={column}
                                            lane={lane}
                                            rows={rows}
                                            label={laneBy === 'none' ? name : `${name}, ${laneLabel(laneKey)}`}
                                            virtualize={laneBy === 'none' && rows.length > VIRTUALIZE_COLUMN_AT && !grab}
                                            focusIndex={focusTarget ? rows.findIndex((r) => r.id === focusTarget) : -1}
                                            canDropFromLane={laneDropRules[lane]!}
                                        >
                                            {(row) => (
                                                <BoardCard
                                                    row={row}
                                                    column={column}
                                                    lane={lane}
                                                    grabbed={grab?.itemId === row.id}
                                                    dndEnabled={canEdit}
                                                    canDropFromLane={laneDropRules[lane]!}
                                                    columnNames={columnNames}
                                                    canMove={canEdit}
                                                    register={register}
                                                    onOpen={onOpen}
                                                    onKey={onKey}
                                                    onMoveTo={onMoveTo}
                                                    assigneeName={row.assigneeId ? memberLabel(memberById.get(row.assigneeId)) : null}
                                                />
                                            )}
                                        </BoardCell>
                                        {lane === lanes.length - 1 && state?.hasMore && (
                                            <Button
                                                variant="ghost"
                                                size="sm"
                                                text={tBoard('list.loadMore')}
                                                onClick={() => {
                                                    setFocusId(null);
                                                    setLoadFocus({ columnId: col.id, from: state.items.length });
                                                    loaders.current[col.id]?.();
                                                }}
                                            />
                                        )}
                                    </section>
                                );
                            })}
                        </div>
                    </div>
                ))}
            </div>
        </div>
    );
}
