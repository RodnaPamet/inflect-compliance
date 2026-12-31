'use client';

/**
 * A PM work item's detail reads and the writes of its sub-resources
 * (Islestone module A3; Islestone's `use-work-item-collab.ts`, same licensor,
 * cut to A2's surfaces): comments, watchers, labels, relations, links and files,
 * each read on its own key so a write re-reads only what changed. Every write
 * is optimistic and rolled back on refusal; every removal goes through the
 * undo toast and is sent when its window closes.
 */
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import useSWRInfinite from 'swr/infinite';

import { useToast, useToastWithUndo } from '@/components/ui/hooks';
import { takeBackRemoval } from '@/components/ui/hooks/use-toast-with-undo';
import { apiGet, type ApiClientError } from '@/lib/api-client';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { pmSend } from '@/lib/pm/data/api-client';
import type { AttachmentData, WorkItemAttachmentsData } from '@/lib/pm/files/attachments';
import type { WorkItemAncestry } from '@/lib/pm/goals/types';
import type { ItemTextDocument } from '@/lib/pm/item-text';
import type { RecipientListData, RecipientListWatchersResult } from '@/lib/pm/recipient-lists/types';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import type { ActivityPage, CommentsPage, LinkRow, RelationRow, RelationsData, WatcherRow, WorkItemDetailData, WorkItemRelationType } from '@/lib/pm/work-items/types';

import { useRefusalText } from './use-field-sets';
import { useLiveWorkItems } from './use-live-work-items';
import { useWorkItemCache, workItemDetailPath } from './work-item-cache';

export const itemPaths = (id: string) => {
    const base = workItemDetailPath(id);
    return {
        item: base,
        comments: `${base}/comments`,
        watchers: `${base}/watchers`,
        relations: `${base}/relations`,
        links: `${base}/links`,
        pages: `${base}/pages`,
        activity: `${base}/activity`,
        labels: `${base}/labels`,
        ancestry: `${base}/ancestry`,
        attachments: `${base}/attachments`,
        importedChanges: `${base}/imported-changes`,
    };
};

/** A relation as the undo window names it, the same from either end; `RELATES` has no direction. */
export const relationSubject = (type: WorkItemRelationType, fromId: string, toId: string) =>
    `/pm/work-items/relations/${type}/${(type === 'RELATES' ? [fromId, toId].sort() : [fromId, toId]).join('/')}`;

/** The detail read (the page and the sheet), read again when the item or a part of it changes (A28b). */
export function useWorkItem(id: string | null) {
    useLiveWorkItems(id !== null);
    return useTenantSWR<WorkItemDetailData>(id ? itemPaths(id).item : null);
}

/** Why the item exists (A16c): the breadcrumb's one read. */
export function useWorkItemAncestry(id: string | null) {
    return useTenantSWR<WorkItemAncestry>(id ? itemPaths(id).ancestry : null);
}

export function useWorkItemComments(id: string) {
    return useTenantSWR<CommentsPage>(itemPaths(id).comments);
}

export function useWorkItemWatchers(id: string) {
    return useTenantSWR<WatcherRow[]>(itemPaths(id).watchers);
}

export function useWorkItemRelations(id: string) {
    return useTenantSWR<RelationsData>(itemPaths(id).relations);
}

export function useWorkItemLinks(id: string) {
    return useTenantSWR<LinkRow[]>(itemPaths(id).links);
}

/**
 * An item's Activity, newest first: its first page under a key that every write
 * and notice reads again, and the older pages somebody asked for after it. Those
 * start where the first one ends, so they are read again when it moves.
 */
export function useWorkItemActivity(id: string) {
    const path = itemPaths(id).activity;
    const apiUrl = useTenantApiUrl();
    const { data: first, error } = useTenantSWR<ActivityPage>(path);
    const [open, setOpen] = useState(false);
    const keyOf = (index: number, before: ActivityPage | null) => {
        const cursor = (index === 0 ? first : before)?.pageInfo.nextCursor;
        return open && cursor ? apiUrl(`${path}?cursor=${encodeURIComponent(cursor)}`) : null;
    };
    const older = useSWRInfinite<ActivityPage, ApiClientError | Error>(keyOf, (url: string) => apiGet<ActivityPage>(url), {
        revalidateFirstPage: false,
        persistSize: true,
        keepPreviousData: true,
    });
    const pages = open ? (older.data ?? []) : [];
    const shown = new Set(first?.items.map((e) => e.id));
    return {
        items: [...(first?.items ?? []), ...pages.flatMap((p) => p.items).filter((e) => !shown.has(e.id))],
        error: error ?? (open ? older.error : undefined),
        hasOlder: (pages.at(-1) ?? first)?.pageInfo.hasNextPage ?? false,
        loadingOlder: open && !older.error && pages.length < older.size,
        showOlder: () => (open ? void older.setSize(pages.length + 1) : setOpen(true)),
    };
}

export function useWorkItemCollab(id: string) {
    const cache = useWorkItemCache();
    const apiUrl = useTenantApiUrl();
    const toast = useToast();
    const triggerUndo = useToastWithUndo();
    const t = useTranslations('modules.pm.workItems.toast');
    const refusalText = useRefusalText();

    return useMemo(() => {
        const paths = itemPaths(id);
        const reason = (err: unknown) => refusalText(err, t('failed'));
        const fail = (err: unknown) => toast.error(reason(err));
        const revalidateWatching = () => cache.revalidateLists((f) => !!f.watching);

        /** An optimistic edit of one key, rolled back to its prior value on failure. */
        async function optimistic<T>(path: string, change: (current: T | undefined) => T | undefined, send: () => Promise<unknown>) {
            let previous: T | undefined;
            await cache.setPath<T>(path, (current) => {
                previous = current;
                return change(current);
            });
            try {
                await send();
                void cache.revalidatePath(path);
                return true;
            } catch (err) {
                await cache.setPath<T>(path, () => previous);
                fail(err);
                return false;
            }
        }

        /** A removal through the undo toast: left out of what `path` shows now, sent when the window closes. */
        function removeWithUndo<T>(path: string, without: (current: T) => T, message: string, send: () => Promise<unknown>, after?: () => void, subject?: string) {
            triggerUndo({ message, subject, undoMessage: t('undo'), removedFrom: [{ key: apiUrl(path), without }], action: send, onCommit: after, onError: fail });
        }

        return {
            /** A comment's text, as the editor's document, with the files sent for it (A31c); the server validates it and records whom it mentions. */
            addComment(body: ItemTextDocument, uploadIds: readonly string[] = []) {
                return optimistic<CommentsPage>(paths.comments, (c) => c, () => pmSend('POST', apiUrl(paths.comments), uploadIds.length > 0 ? { body, uploadIds } : { body })).then((ok) => {
                    if (ok) {
                        void cache.revalidateItem(id);
                        void cache.revalidatePath(paths.activity);
                    }
                    return ok;
                });
            },
            editComment(commentId: string, body: ItemTextDocument) {
                return optimistic<CommentsPage>(paths.comments, (c) => c, () => pmSend('PATCH', apiUrl(`${paths.comments}/${commentId}`), { body }));
            },
            deleteComment(commentId: string) {
                removeWithUndo<CommentsPage>(
                    paths.comments,
                    (c) => ({ ...c, items: c.items.filter((x) => x.id !== commentId) }),
                    t('commentDeleted'),
                    () => pmSend('DELETE', apiUrl(`${paths.comments}/${commentId}`)),
                    () => void cache.revalidateItem(id),
                );
            },
            /** The item's own file (A31c). Lists count these, so they are read again. */
            removeAttachment(file: AttachmentData) {
                removeWithUndo<WorkItemAttachmentsData>(
                    paths.attachments,
                    (d) => ({ ...d, attachments: d.attachments.filter((a) => a.id !== file.id) }),
                    t('fileRemoved', { name: file.fileName }),
                    () => pmSend('DELETE', apiUrl(`${paths.attachments}/${encodeURIComponent(file.id)}`)),
                    () => cache.revalidateLists(),
                );
            },
            removeCommentAttachment(commentId: string, file: AttachmentData) {
                removeWithUndo<CommentsPage>(
                    paths.comments,
                    (c) => ({ ...c, items: c.items.map((x) => (x.id === commentId ? { ...x, attachments: x.attachments?.filter((a) => a.id !== file.id) } : x)) }),
                    t('fileRemoved', { name: file.fileName }),
                    () => pmSend('DELETE', apiUrl(`${paths.comments}/${commentId}/attachments/${encodeURIComponent(file.id)}`)),
                );
            },

            watch(userId: string, self: boolean) {
                takeBackRemoval(`${paths.watchers}/${userId}`);
                return optimistic<WatcherRow[]>(
                    paths.watchers,
                    (w) => [...(w ?? []).filter((x) => x.userId !== userId), { userId, createdAt: new Date().toISOString() }],
                    () => pmSend('POST', apiUrl(self ? paths.watchers : `${paths.watchers}/${userId}`)),
                ).then((ok) => {
                    if (ok && self) revalidateWatching();
                    return ok;
                });
            },
            /** Copy a recipient list's people onto the watchers (A12g2); the server says who. */
            async addRecipientList(list: Pick<RecipientListData, 'id' | 'memberUserIds'>) {
                for (const userId of list.memberUserIds) takeBackRemoval(`${paths.watchers}/${userId}`);
                try {
                    const { added, skipped } = await pmSend<RecipientListWatchersResult>('POST', apiUrl(`${paths.watchers}/recipient-list`), { listId: list.id });
                    toast.success(skipped > 0 ? t('watchersAddedSome', { count: added.length, skipped }) : t('watchersAdded', { count: added.length }));
                } catch (err) {
                    fail(err);
                }
                await cache.revalidatePath(paths.watchers);
                revalidateWatching();
            },
            removeWatcher(userId: string, self: boolean) {
                removeWithUndo<WatcherRow[]>(
                    paths.watchers,
                    (w) => w.filter((x) => x.userId !== userId),
                    t('watcherRemoved'),
                    () => pmSend('DELETE', apiUrl(self ? paths.watchers : `${paths.watchers}/${userId}`)),
                    self ? revalidateWatching : undefined,
                    `${paths.watchers}/${userId}`,
                );
            },

            addLabels(labelIds: string[]) {
                for (const labelId of labelIds) takeBackRemoval(`${paths.labels}/${labelId}`);
                return optimistic<WorkItemDetailData>(
                    paths.item,
                    (d) => d && { ...d, labelIds: [...new Set([...d.labelIds, ...labelIds])] },
                    () => pmSend('POST', apiUrl(paths.labels), { labelIds }),
                ).then((ok) => {
                    cache.revalidateLists();
                    return ok;
                });
            },
            removeLabel(labelId: string) {
                removeWithUndo<WorkItemDetailData>(
                    paths.item,
                    (d) => ({ ...d, labelIds: d.labelIds.filter((x) => x !== labelId), labels: d.labels.filter((l) => l.id !== labelId) }),
                    t('labelRemoved'),
                    () => pmSend('DELETE', apiUrl(`${paths.labels}/${labelId}`)),
                    () => cache.revalidateLists(),
                    `${paths.labels}/${labelId}`,
                );
            },

            async addRelation(type: WorkItemRelationType, toId: string) {
                // Not yet removed on the server, which refuses to make it twice.
                if (takeBackRemoval(relationSubject(type, id, toId))) return true;
                return optimistic<RelationsData>(paths.relations, (r) => r, () => pmSend('POST', apiUrl(paths.relations), { type, toId })).then((ok) => {
                    // A duplicate is moved to its team's cancelled state by the server.
                    if (ok && type === 'DUPLICATES') void cache.revalidateItem(id);
                    return ok;
                });
            },
            /** "This item is blocked by `blockerId`": written from the blocker, as "it blocks this item". */
            async addBlockedBy(blockerId: string) {
                if (takeBackRemoval(relationSubject('BLOCKS', blockerId, id))) return true;
                return optimistic<RelationsData>(paths.relations, (r) => r, () => pmSend('POST', apiUrl(itemPaths(blockerId).relations), { type: 'BLOCKS', toId: id }));
            },
            removeRelation(relation: RelationRow, direction: 'outgoing' | 'incoming') {
                removeWithUndo<RelationsData>(
                    paths.relations,
                    (r) => ({ outgoing: r.outgoing.filter((x) => x.id !== relation.id), incoming: r.incoming.filter((x) => x.id !== relation.id) }),
                    t('relationRemoved'),
                    () => pmSend('DELETE', apiUrl(`${paths.relations}/${relation.id}`)),
                    undefined,
                    direction === 'outgoing' ? relationSubject(relation.type, id, relation.item.id) : relationSubject(relation.type, relation.item.id, id),
                );
            },

            addLink(location: string, title: string | null) {
                return optimistic<LinkRow[]>(paths.links, (l) => l, () => pmSend('POST', apiUrl(paths.links), { type: 'URL', location, ...(title ? { title } : {}) }));
            },
            /** Link a page the caller can read (A26c); its title is read each time, never stored. */
            async addPageLink(pageId: string) {
                // The server would answer with the link that waits to be removed.
                if (takeBackRemoval(`${paths.links}/${pageId}`)) return true;
                return optimistic<LinkRow[]>(paths.links, (l) => l, () => pmSend('POST', apiUrl(paths.links), { type: 'PAGE', location: pageId }));
            },
            removeLink(link: Pick<LinkRow, 'id' | 'location'>) {
                removeWithUndo<LinkRow[]>(
                    paths.links,
                    (l) => l.filter((x) => x.id !== link.id),
                    t('linkRemoved'),
                    () => pmSend('DELETE', apiUrl(`${paths.links}/${link.id}`)),
                    undefined,
                    `${paths.links}/${link.location}`,
                );
            },
        };
    }, [id, cache, apiUrl, toast, triggerUndo, t, refusalText]);
}
