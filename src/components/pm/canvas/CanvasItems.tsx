'use client';

/**
 * Work items on a canvas, everything but tldraw (Islestone module A30a;
 * Islestone's `components/canvas/CanvasItems.tsx`, sub-phase 4.2c, same
 * licensor; its owner decisions 392 to 394). Part of the editor's own chunk:
 *
 *   - `CanvasItemsProvider`: one read of every item the canvas's shapes name
 *     (`useWorkItemRefs`, live), handed to the cards through context, since
 *     tldraw draws its shapes inside the editor's React tree;
 *   - `WorkItemCard`: the item as this reader may see it now, or "No access",
 *     the same for a missing, deleted or invisible item, with nothing in the
 *     page that tells them apart;
 *   - `CanvasItemsBar`: "Add work item", "Create work items" and "Make it a
 *     dependency", above the canvas (never over its bottom-right corner), each
 *     where `canvasAffordances` offered it; and a link to the selected item,
 *     the keyboard's way to what a card's own link opens.
 */
import { useTranslations } from 'next-intl';
import { createContext, useContext, useMemo, type ReactNode } from 'react';

import Link from '@/components/pm/links';
import { useWorkItemRefs } from '@/components/pm/pages/editor/use-page-references';
import { StateBadge } from '@/components/pm/work-items/badges';
import { memberLabel, useMembers } from '@/components/pm/work-items/data/use-work-config';
import { Button } from '@/components/ui/button';
import { buttonVariants } from '@/components/ui/button-variants';
import type { CanvasAffordances } from '@/lib/pm/canvas/work-items';
import type { WorkItemRef } from '@/lib/pm/work-items/refs';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { formatDate } from '@inflect/ui/lib/format-date';

interface CanvasItemsData {
    refs: ReadonlyMap<string, WorkItemRef>;
    people: ReadonlyMap<string, string>;
}

const CanvasItemsContext = createContext<CanvasItemsData>({ refs: new Map(), people: new Map() });

/** The answers for every card under it; `ids` are the work items the canvas's shapes name. */
export function CanvasItemsProvider({ ids, children }: { ids: readonly string[]; children: ReactNode }) {
    const refs = useWorkItemRefs(ids);
    const assigned = useMemo(() => [...refs.values()].some((r) => r.access === 'read' && r.assigneeId !== null), [refs]);
    const { named } = useMembers(assigned);
    const people = useMemo(() => new Map(named.flatMap((m): Array<[string, string]> => {
        const label = memberLabel(m);
        return label ? [[m.id, label]] : [];
    })), [named]);
    const value = useMemo(() => ({ refs, people }), [refs, people]);
    return <CanvasItemsContext.Provider value={value}>{children}</CanvasItemsContext.Provider>;
}

/** The items' answers, for the bar, the dependency question and the shapes' names. */
export function useCanvasItemRefs(): ReadonlyMap<string, WorkItemRef> {
    return useContext(CanvasItemsContext).refs;
}

const itemHref = (key: string): `/${string}` => `/pm/work-items/${encodeURIComponent(key)}`;

/**
 * One work item shape's face: a title of two lines, the state, the assignee and the due date fit the shape's own size.
 * A press on its link is the link's, never the start of a drag.
 */
export function WorkItemCard({ workItemId }: { workItemId: string }) {
    const tCard = useTranslations('modules.pm.pages');
    const tenantHref = useTenantHref();
    const { refs, people } = useContext(CanvasItemsContext);
    const ref = refs.get(workItemId);
    return (
        <div
            className="flex h-full w-full flex-col gap-1 overflow-hidden rounded-md border border-border-emphasis bg-bg-default p-1.5 text-left text-xs text-content-default"
            data-testid="pm-canvas-item"
            data-access={ref?.access ?? 'loading'}
        >
            {!ref ? (
                <p className="text-content-muted">{tCard('editor.refs.loading')}</p>
            ) : ref.access === 'none' ? (
                <p className="text-content-muted">{tCard('editor.refs.noAccess')}</p>
            ) : (
                <>
                    <Link
                        href={tenantHref(itemHref(ref.key))}
                        prefetch={false}
                        draggable={false}
                        className="line-clamp-2 shrink-0 text-sm leading-tight font-medium text-content-emphasis hover:underline"
                        onPointerDown={(e) => e.stopPropagation()}
                    >
                        <span className="font-mono text-content-muted">{ref.key}</span> {ref.title}
                    </Link>
                    <span className="flex flex-wrap items-center gap-x-default gap-y-1 text-content-muted">
                        <StateBadge name={ref.stateName} category={ref.stateCategory} />
                        <span>{ref.assigneeId ? (people.get(ref.assigneeId) ?? tCard('editor.refs.somebody')) : tCard('editor.refs.unassigned')}</span>
                        {ref.dueDate && <span>{tCard('editor.refs.due', { date: formatDate(ref.dueDate) })}</span>}
                    </span>
                </>
            )}
        </div>
    );
}

export interface CanvasItemsSelection {
    /** The selected stickies, text and drawn shapes that have words, in the order they were selected. */
    convertible: Array<{ shapeId: string; title: string }>;
    /** The one selected connector's items, when both its ends are work item shapes. */
    connector: { fromItemId: string; toItemId: string } | null;
    /** The item of the one selected work item shape. */
    itemId: string | null;
    /** How many shapes are selected, and how many of them are no connector: what "Export" and "Tidy up" act on. */
    count: { all: number; movable: number };
}

export const NO_CANVAS_SELECTION: CanvasItemsSelection = { convertible: [], connector: null, itemId: null, count: { all: 0, movable: 0 } };

export function CanvasItemsBar({
    affordances,
    editable,
    selection,
    onAdd,
    onCreate,
    onDependency,
}: {
    affordances: CanvasAffordances;
    /** The canvas takes this person's edits now. */
    editable: boolean;
    selection: CanvasItemsSelection;
    onAdd: () => void;
    onCreate: () => void;
    onDependency: () => void;
}) {
    const tBar = useTranslations('modules.pm.pages.canvas.items');
    const tenantHref = useTenantHref();
    const refs = useCanvasItemRefs();
    const reads = (id: string | undefined) => id !== undefined && refs.get(id)?.access === 'read';
    const selected = selection.itemId ? refs.get(selection.itemId) : undefined;
    const link = selected?.access === 'read' ? selected : null;
    if (!affordances.placeItems && !affordances.createWorkItems && !affordances.addDependencies && !link) return null;
    return (
        <div role="group" aria-label={tBar('bar')} className="flex flex-wrap items-center gap-tight" data-testid="pm-canvas-items-bar">
            {affordances.placeItems && <Button variant="secondary" size="sm" text={tBar('add')} disabled={!editable} onClick={onAdd} />}
            {affordances.createWorkItems && (
                <Button
                    variant="secondary"
                    size="sm"
                    text={selection.convertible.length > 0 ? tBar('createCount', { count: selection.convertible.length }) : tBar('create')}
                    disabled={!editable || selection.convertible.length === 0}
                    onClick={onCreate}
                />
            )}
            {affordances.addDependencies && (
                <Button
                    variant="secondary"
                    size="sm"
                    text={tBar('dependency')}
                    disabled={!reads(selection.connector?.fromItemId) || !reads(selection.connector?.toItemId)}
                    onClick={onDependency}
                />
            )}
            {link && (
                <Link href={tenantHref(itemHref(link.key))} prefetch={false} className={buttonVariants({ variant: 'secondary', size: 'sm' })}>
                    {tBar('open', { key: link.key })}
                </Link>
            )}
        </div>
    );
}
