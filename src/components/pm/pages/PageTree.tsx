'use client';

/**
 * A PM page tree, one parent's children at a time (Islestone module A24;
 * Islestone's `components/pages/PageTree.tsx`, sub-phase 4.1a, same licensor;
 * its owner decision 341): each row links to its page, shows "Expand" when it
 * has subpages (read when opened, a page at a time with "Load more"), and,
 * where the server offered the writes, "New subpage", "Rename", "Move…", "Up",
 * "Down" and "Delete" (through the undo toast). Nested lists with disclosure
 * buttons: every control is a button or a link the keyboard reaches.
 */
import { ChevronDown, ChevronRight } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { subpageFits } from '@/app-layer/domain/pm/page-tree';
import Link from '@/components/pm/links';
import { Button } from '@/components/ui/button';
import type { PageAffordances, PageChildren, PageData, PageNode, PageTreeKey } from '@/lib/pm/pages/types';
import { useTenantHref } from '@/lib/tenant-context-provider';

import { usePageChildren, usePageWrites } from './use-pages';

export interface PageTreeActions {
    onNewSubpage: (parent: PageData) => void;
    onRename: (page: PageData) => void;
    onMove: (page: PageData) => void;
}

interface TreeProps {
    tree: PageTreeKey;
    parentId: string | null;
    /** The parent's level in its tree: 0 for a tree's top level (rows below it are one deeper). */
    level: number;
    affordances: PageAffordances;
    actions: PageTreeActions;
    /** The server's first page of the list. */
    fallback?: PageChildren;
}

export function PageTreeList({ nested = false, label, ...props }: TreeProps & { nested?: boolean; label: string }) {
    // One cursor per loaded page of children: the first is null, each later one the previous page's last row.
    const [cursors, setCursors] = useState<Array<string | null>>([null]);
    return (
        <ul aria-label={label} className={nested ? 'ml-5 space-y-px border-l border-border-subtle pl-3' : 'space-y-px'}>
            {cursors.map((after, i) => (
                <PageTreeChunk
                    key={after ?? 'first'}
                    {...props}
                    after={after}
                    fallback={i === 0 ? props.fallback : undefined}
                    onMore={i === cursors.length - 1 ? (next) => setCursors((c) => [...c, next]) : undefined}
                />
            ))}
        </ul>
    );
}

/** One page of a parent's children: the first, or the one after `after`. */
function PageTreeChunk({ after, fallback, onMore, ...props }: TreeProps & { after: string | null; onMore?: (next: string) => void }) {
    const tChunk = useTranslations('modules.pm.pages.tree');
    const { data } = usePageChildren(props.tree, props.parentId, { fallback, after });
    const rows = data?.pages ?? [];
    const nextAfter = data?.nextAfter ?? null;
    return (
        <>
            {rows.map((page, i) => (
                <PageTreeRow key={page.id} {...props} page={page} previous={rows[i - 1] ?? null} next={rows[i + 1] ?? null} />
            ))}
            {onMore && nextAfter && (
                <li>
                    <Button variant="ghost" size="sm" text={tChunk('loadMore')} onClick={() => onMore(nextAfter)} />
                </li>
            )}
        </>
    );
}

function PageTreeRow({ page, previous, next, tree, level, affordances, actions }: TreeProps & { page: PageNode; previous: PageNode | null; next: PageNode | null }) {
    const tRow = useTranslations('modules.pm.pages.tree');
    const tenantHref = useTenantHref();
    const writes = usePageWrites();
    const [open, setOpen] = useState(false);
    const own = level + 1;
    const named = { title: page.title };
    const hasChildren = page.childCount > 0;
    return (
        <li data-testid={`pm-page-row-${page.id}`}>
            <div className="flex flex-wrap items-center gap-tight rounded-md px-1 py-1 hover:bg-bg-muted">
                {/* One width with and without the chevron, so the titles line up. */}
                <span className="flex w-10 shrink-0 justify-center pointer-coarse:w-11">
                    {hasChildren && (
                        <Button
                            variant="ghost"
                            size="sm"
                            icon={open ? <ChevronDown className="size-4" aria-hidden /> : <ChevronRight className="size-4" aria-hidden />}
                            aria-expanded={open}
                            aria-label={open ? tRow('collapseNamed', named) : tRow('expandNamed', { ...named, count: page.childCount })}
                            onClick={() => setOpen((o) => !o)}
                        />
                    )}
                </span>
                <Link href={tenantHref(`/pm/pages/${encodeURIComponent(page.id)}`)} className="min-w-0 flex-1 truncate py-0.5 text-sm text-content-emphasis hover:underline pointer-coarse:py-3">
                    {page.title}
                </Link>
                {/* A phone's row keeps the order's two; the page itself offers the other four. */}
                {(affordances.create || affordances.edit || affordances.delete) && (
                    <div className="flex flex-wrap items-center gap-tight">
                        {affordances.create && subpageFits(own) && (
                            <Button variant="ghost" size="sm" className="max-sm:hidden" text={tRow('newSubpage')} aria-label={tRow('newSubpageNamed', named)} onClick={() => actions.onNewSubpage(page)} />
                        )}
                        {affordances.edit && (
                            <>
                                <Button variant="ghost" size="sm" className="max-sm:hidden" text={tRow('rename')} aria-label={tRow('renameNamed', named)} onClick={() => actions.onRename(page)} />
                                <Button variant="ghost" size="sm" className="max-sm:hidden" text={tRow('move')} aria-label={tRow('moveNamed', named)} onClick={() => actions.onMove(page)} />
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    className="pointer-coarse:min-w-11"
                                    text={tRow('moveUp')}
                                    aria-label={tRow('moveUpNamed', named)}
                                    disabled={previous === null}
                                    onClick={() => previous && void writes.reorder(page, { beforeId: previous.id })}
                                />
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    className="pointer-coarse:min-w-11"
                                    text={tRow('moveDown')}
                                    aria-label={tRow('moveDownNamed', named)}
                                    disabled={next === null}
                                    onClick={() => next && void writes.reorder(page, { afterId: next.id })}
                                />
                            </>
                        )}
                        {affordances.delete && (
                            <Button variant="ghost" size="sm" className="max-sm:hidden" text={tRow('delete')} aria-label={tRow('deleteNamed', named)} onClick={() => writes.remove(page)} />
                        )}
                    </div>
                )}
            </div>
            {open && hasChildren && (
                <PageTreeList nested tree={tree} parentId={page.id} level={own} affordances={affordances} actions={actions} label={tRow('subpagesOf', named)} />
            )}
        </li>
    );
}
