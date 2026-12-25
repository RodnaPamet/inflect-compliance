'use client';

/**
 * The PM pages' reads and writes (Islestone module A24; Islestone's
 * `components/pages/use-pages.ts`, sub-phase 4.1a, same licensor): a tree's
 * children, a page with its breadcrumb, a tree's Deleted list and the title
 * search, read through `use-tenant-swr.ts` at the routes' own paths; writes
 * through `pmSend`, then every pages read is read again. A rename sends the
 * version it was based on (`If-Match`). Deleting a page goes through the undo
 * toast: the DELETE is sent when the window closes. A tree's reads are made
 * again when that tree changes, and a page's when it is deleted, moved or
 * changes tree (A28b); its content is the editor's.
 */
import { useTranslations } from 'next-intl';
import { useCallback, useMemo } from 'react';
import { useSWRConfig } from 'swr';

import { useLiveRevalidate } from '@/components/pm/live/live-updates';
import { useToast, useToastWithUndo } from '@/components/ui/hooks';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { ApiClientError, pmSend } from '@/lib/pm/data/api-client';
import type { CanvasPageKind } from '@/lib/pm/canvas/kind';
import { pageOpTouchesAccess, type ChangeNotice } from '@/lib/pm/live/notice-schema';
import { PAGE_SEARCH_MIN, type DeletedPageData, type PageChildren, type PageData, type PageDetail, type PageKindValue, type PageSearchHit, type PageTreeKey } from '@/lib/pm/pages/types';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

const treeQuery = (tree: PageTreeKey): string => (tree.kind === 'workspace' ? 'scope=workspace' : `projectId=${encodeURIComponent(tree.projectId)}`);

export const PAGE_PATHS = {
    root: '/pm/pages',
    children: (tree: PageTreeKey, parentId?: string | null, after?: string | null) =>
        `/pm/pages?${treeQuery(tree)}${parentId ? `&parentId=${encodeURIComponent(parentId)}` : ''}${after ? `&after=${encodeURIComponent(after)}` : ''}`,
    one: (id: string) => `/pm/pages/${encodeURIComponent(id)}`,
    collaborationToken: (id: string) => `/pm/pages/${encodeURIComponent(id)}/collaboration-token`,
    content: (id: string) => `/pm/pages/${encodeURIComponent(id)}/content`,
    comments: (id: string) => `/pm/pages/${encodeURIComponent(id)}/comments`,
    attachments: (id: string) => `/pm/pages/${encodeURIComponent(id)}/attachments`,
    mentions: (id: string) => `/pm/pages/${encodeURIComponent(id)}/mentions`,
    watch: (id: string) => `/pm/pages/${encodeURIComponent(id)}/watch`,
    export: (id: string) => `/pm/pages/${encodeURIComponent(id)}/export?format=md`,
    move: (id: string) => `/pm/pages/${encodeURIComponent(id)}/move`,
    restore: (id: string) => `/pm/pages/${encodeURIComponent(id)}/restore`,
    deleted: (tree: PageTreeKey) => `/pm/pages/deleted?${treeQuery(tree)}`,
    search: (q: string, tree: PageTreeKey | null) => `/pm/pages/search?q=${encodeURIComponent(q)}${tree ? `&${treeQuery(tree)}` : ''}`,
} as const;

/** Does a `pageTree` notice name this tree (none: the workspace's)? */
export function pageTreeNoticeNames(notice: ChangeNotice, tree: PageTreeKey): boolean {
    if (notice.kind !== 'pageTree') return false;
    return tree.kind === 'workspace' ? notice.projectId === undefined : notice.projectId === tree.projectId;
}

const TREE_KINDS = ['pageTree'] as const;
const PAGE_KINDS = ['page', 'pageTree'] as const;

/** A tree's children: the top level (`parentId` null) or a page's subpages, a page at a time. Read again when the tree changes. */
export function usePageChildren(tree: PageTreeKey, parentId: string | null, opts: { fallback?: PageChildren; after?: string | null } = {}) {
    const path = PAGE_PATHS.children(tree, parentId, opts.after);
    useLiveRevalidate(TREE_KINDS, (notice) => (pageTreeNoticeNames(notice, tree) ? [`${path}$`] : null));
    return useTenantSWR<PageChildren>(path, opts.fallback ? { fallbackData: opts.fallback } : {});
}

/**
 * A page with its breadcrumb and its first subpages, read again when it is
 * deleted, moved or changes tree, and when its tree changes (a rename of it or
 * of an ancestor).
 */
export function usePage(id: string, fallback?: PageDetail) {
    const path = PAGE_PATHS.one(id);
    const read = useTenantSWR<PageDetail>(path, fallback ? { fallbackData: fallback } : {});
    const scope = read.data?.scope;
    useLiveRevalidate(PAGE_KINDS, (notice) => {
        if (notice.kind === 'page') return notice.pageId === id && pageOpTouchesAccess(notice.op) ? [`${path}$`] : null;
        if (!scope) return null;
        return pageTreeNoticeNames(notice, scope.kind === 'workspace' ? { kind: 'workspace' } : { kind: 'project', projectId: scope.projectId }) ? [`${path}$`] : null;
    });
    return read;
}

/** A tree's Deleted list, read again when the tree changes. */
export function useDeletedPages(tree: PageTreeKey) {
    const path = PAGE_PATHS.deleted(tree);
    useLiveRevalidate(TREE_KINDS, (notice) => (pageTreeNoticeNames(notice, tree) ? [`${path}$`] : null));
    return useTenantSWR<{ pages: DeletedPageData[] }>(path);
}

/** The pages of a tree (or, with `null`, of every tree the reader sees) whose title holds `q`; nothing is asked before {@link PAGE_SEARCH_MIN} characters. */
export function usePageSearch(q: string, tree: PageTreeKey | null) {
    const text = q.trim();
    return useTenantSWR<{ pages: PageSearchHit[] }>(text.length >= PAGE_SEARCH_MIN ? PAGE_PATHS.search(text, tree) : null);
}

/** The refusal a person reads: the server's sentence, or `fallback`. */
export function pageRefusal(err: unknown, fallback: string): string {
    return err instanceof ApiClientError && err.reason ? err.reason : fallback;
}

export interface PagePlacement {
    afterId?: string;
    beforeId?: string;
}

export function usePageWrites() {
    const apiUrl = useTenantApiUrl();
    const { mutate } = useSWRConfig();
    const triggerUndo = useToastWithUndo();
    const toast = useToast();
    const t = useTranslations('modules.pm.pages');
    const root = apiUrl(PAGE_PATHS.root);

    /** Every pages read again: a tree, a page, a Deleted list, a search. */
    const revalidate = useCallback(() => mutate((key) => typeof key === 'string' && key.startsWith(root)), [mutate, root]);

    const remove = useCallback(
        (page: Pick<PageData, 'id' | 'title'>, onGone?: () => void) => {
            triggerUndo({
                message: t('deletedToast', { title: page.title }),
                undoMessage: t('undo'),
                action: () => pmSend('DELETE', apiUrl(PAGE_PATHS.one(page.id))),
                onCommit: () => {
                    void revalidate();
                    onGone?.();
                },
                onError: (err) => {
                    void revalidate();
                    toast.error(pageRefusal(err, t('failed')));
                },
            });
        },
        [apiUrl, revalidate, toast, triggerUndo, t],
    );

    return useMemo(
        () => ({
            create: async (input: { projectId: string | null; parentId: string | null; title?: string; kind?: PageKindValue; canvasKind?: CanvasPageKind }) => {
                const created = await pmSend<PageData>('POST', root, input);
                await revalidate();
                return created;
            },
            rename: async (page: Pick<PageData, 'id' | 'version'>, title: string) => {
                const saved = await pmSend<PageData>('PATCH', apiUrl(PAGE_PATHS.one(page.id)), { title }, { ifMatch: page.version });
                await revalidate();
                return saved;
            },
            move: async (page: Pick<PageData, 'id'>, input: { projectId: string | null; parentId: string | null }) => {
                const moved = await pmSend<PageData>('POST', apiUrl(PAGE_PATHS.move(page.id)), input);
                await revalidate();
                return moved;
            },
            /** Move up or down among its siblings; a refusal is a toast. */
            reorder: async (page: Pick<PageData, 'id' | 'projectId' | 'parentId'>, place: PagePlacement) => {
                try {
                    await pmSend<PageData>('POST', apiUrl(PAGE_PATHS.move(page.id)), { projectId: page.projectId, parentId: page.parentId, ...place });
                } catch (err) {
                    toast.error(pageRefusal(err, t('failed')));
                }
                await revalidate();
            },
            restore: async (page: Pick<DeletedPageData, 'id'>) => {
                try {
                    await pmSend<PageData>('POST', apiUrl(PAGE_PATHS.restore(page.id)));
                    toast.success(t('restored'));
                } catch (err) {
                    toast.error(pageRefusal(err, t('failed')));
                }
                await revalidate();
            },
            remove,
        }),
        [apiUrl, remove, revalidate, root, toast, t],
    );
}
