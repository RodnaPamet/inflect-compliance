'use client';

/**
 * Drag to reorder in the checklist editor (Islestone module A33c; Islestone's
 * `use-checklist-dnd.ts`, its owner decision 527, same licensor), on the board's
 * library: each section and each check is dragged by its handle and is a drop target
 * with a closest edge; a section is also where a check lands when dropped on it and
 * not on one of its checks. One monitor resolves a drop and hands it to the editor.
 *
 * The library has no keyboard path: "Move up" and "Move down" stay beside every
 * handle, announced in the editor's live region.
 */
import { useEffect, type RefObject } from 'react';
import { combine } from '@atlaskit/pragmatic-drag-and-drop/combine';
import { draggable, dropTargetForElements, monitorForElements } from '@atlaskit/pragmatic-drag-and-drop/element/adapter';
import { attachClosestEdge } from '@atlaskit/pragmatic-drag-and-drop-hitbox/closest-edge/attach-closest-edge';
import { extractClosestEdge } from '@atlaskit/pragmatic-drag-and-drop-hitbox/closest-edge/extract-closest-edge';
import { autoScrollForElements } from '@atlaskit/pragmatic-drag-and-drop-auto-scroll/element';

import type { DropEdge } from './checklist-draft';

export const CHECKLIST_ROW_DRAG_TYPE = 'pm-checklist-row';

export type ChecklistRowKind = 'section' | 'check';

interface RowData {
    type: typeof CHECKLIST_ROW_DRAG_TYPE;
    kind: ChecklistRowKind;
    localId: string;
    [key: string | symbol]: unknown;
}

function isRowData(data: Record<string | symbol, unknown>): data is RowData {
    return data.type === CHECKLIST_ROW_DRAG_TYPE && (data.kind === 'section' || data.kind === 'check') && typeof data.localId === 'string';
}

/** What a drop resolved to. */
export type ChecklistDrop =
    | { kind: 'section'; fromId: string; toId: string; edge: DropEdge }
    | { kind: 'check'; checkId: string; target: { checkId: string; edge: DropEdge } | { sectionId: string } };

/** Resolve pdnd's drop targets (innermost first) to a move, or nothing. Pure, so the rule is tested without a pointer. */
export function resolveChecklistDrop(source: Record<string | symbol, unknown>, targets: ReadonlyArray<Record<string | symbol, unknown>>): ChecklistDrop | null {
    if (!isRowData(source)) return null;
    for (const target of targets) {
        if (!isRowData(target)) continue;
        const edge: DropEdge = extractClosestEdge(target) === 'bottom' ? 'bottom' : 'top';
        if (source.kind === 'section') {
            if (target.kind !== 'section') continue;
            return target.localId === source.localId ? null : { kind: 'section', fromId: source.localId, toId: target.localId, edge };
        }
        if (target.kind === 'check') return target.localId === source.localId ? null : { kind: 'check', checkId: source.localId, target: { checkId: target.localId, edge } };
        return { kind: 'check', checkId: source.localId, target: { sectionId: target.localId } };
    }
    return null;
}

/** Make a section's or a check's row draggable by its handle, and a drop target. */
export function useChecklistRow(ref: RefObject<HTMLElement | null>, handleRef: RefObject<HTMLElement | null>, kind: ChecklistRowKind, localId: string, enabled: boolean) {
    useEffect(() => {
        const element = ref.current;
        const handle = handleRef.current;
        if (!element || !handle || !enabled) return undefined;
        return combine(
            draggable({ element, dragHandle: handle, getInitialData: () => ({ type: CHECKLIST_ROW_DRAG_TYPE, kind, localId }) }),
            dropTargetForElements({
                element,
                // A section takes sections and checks; a check takes checks only.
                canDrop: ({ source }) => isRowData(source.data) && (kind === 'section' || source.data.kind === 'check'),
                getData: ({ input, element: el }) => attachClosestEdge({ type: CHECKLIST_ROW_DRAG_TYPE, kind, localId }, { input, element: el, allowedEdges: ['top', 'bottom'] }),
            }),
        );
    }, [ref, handleRef, kind, localId, enabled]);
}

/** One monitor for the editor: every drop of a checklist row, resolved. */
export function useChecklistDropMonitor(onDrop: (drop: ChecklistDrop) => void, scrollRef: RefObject<HTMLElement | null>, enabled: boolean) {
    useEffect(() => {
        if (!enabled) return undefined;
        const scroller = scrollRef.current?.closest('main') ?? null;
        return combine(
            monitorForElements({
                canMonitor: ({ source }) => isRowData(source.data),
                onDrop: ({ source, location }) => {
                    const drop = resolveChecklistDrop(
                        source.data,
                        location.current.dropTargets.map((t) => t.data),
                    );
                    if (drop) onDrop(drop);
                },
            }),
            ...(scroller ? [autoScrollForElements({ element: scroller as HTMLElement })] : []),
        );
    }, [onDrop, scrollRef, enabled]);
}
