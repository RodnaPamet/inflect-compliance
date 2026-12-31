'use client';

/**
 * The timeline's writes (Islestone module A15; Islestone's
 * `use-timeline-writes.ts`, same licensor; its ADR 0010 §6 and owner
 * decisions 194 and 195), in the data folder like every other work-item
 * write:
 *
 *   - **One item's dates** (the confirmation unticked): `PATCH
 *     /pm/work-items/:id { startDate, dueDate }` with `If-Match`, the write
 *     the detail makes, so its field-set, permission and audit rules are the
 *     API's. Optimistic over the cached timelines with rollback; the answer is
 *     placed in every mounted view (`applyRow`). A 409 shows "changed by
 *     someone else" and reads the timelines again.
 *   - **With the items it pushes later** (ticked; decision 194): the new bars
 *     show at once and the write is held behind the undo toast, then sent from
 *     its action as `POST /pm/work-items/bulk/dates`, each item's version in
 *     the body. Undo sends nothing and puts the bars back. Any refusal (a 409
 *     when someone changed an item meanwhile) refuses the whole change: the
 *     timeline is read again and the reason shown.
 *   - **A dependency** (decision 195): added through the relation route
 *     (`POST /pm/work-items/:id/relations { type: 'BLOCKS' }`), whose graph
 *     lock refuses a cycle; the caller shows the refusal. It appears only
 *     after the server accepts (the timeline is read again). Removing one goes
 *     through the undo toast (`DELETE …/relations/:relationId`).
 */
import { useTranslations } from 'next-intl';
import { useMemo } from 'react';

import { useToast, useToastWithUndo } from '@/components/ui/hooks';
import { takeBackRemoval } from '@/components/ui/hooks/use-toast-with-undo';
import { pmSend, refusalReasonOf } from '@/lib/pm/data/api-client';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { withCalendarDates } from '@/lib/pm/work-items/calendar';
import { withoutEdge, withRowDates, type TimelineEdge, type TimelineRow } from '@/lib/pm/work-items/timeline';
import type { ItemDates, PushedItem } from '@/lib/pm/work-items/reschedule';
import type { WorkItemDetailData } from '@/lib/pm/work-items/types';

import { useRefusalText } from './use-field-sets';
import { relationSubject } from './use-work-item-collab';
import { toRow } from './use-work-item-mutations';
import { inEveryView, useWorkItemCache } from './work-item-cache';

/** What a confirmation sends: the changed item and, when ticked, the items it pushes. */
export interface DateChangeRequest {
    row: TimelineRow;
    to: ItemDates;
    pushed: readonly PushedItem[];
}

export function useTimelineWrites() {
    const cache = useWorkItemCache();
    const apiUrl = useTenantApiUrl();
    const toast = useToast();
    const triggerUndo = useToastWithUndo();
    const t = useTranslations('modules.pm.workItems.toast');
    const tTimeline = useTranslations('modules.pm.workItems.timeline.change');

    const refusalText = useRefusalText();

    return useMemo(() => {
        const reasonOf = (err: unknown) => (refusalReasonOf(err) === 'VERSION_CONFLICT' ? t('conflict') : refusalText(err, t('failed')));
        const refused = (err: unknown) => {
            cache.revalidateTimelines();
            toast.error(reasonOf(err));
        };

        return {
            /** One item's dates (`PATCH`, `If-Match`): resolves `true` once the server has them. */
            async changeDates(row: TimelineRow, to: ItemDates): Promise<boolean> {
                cache.placeDates([{ id: row.id, ...to }]);
                try {
                    const saved = await pmSend<WorkItemDetailData>('PATCH', apiUrl(`/pm/work-items/${row.id}`), { startDate: to.startDate, dueDate: to.dueDate }, { ifMatch: row.version });
                    cache.applyRow(toRow(saved), saved);
                    return true;
                } catch (err) {
                    refused(err);
                    return false;
                }
            },

            /**
             * The changed item and the items it pushes later (decision 194):
             * shown now, sent when the undo window closes.
             */
            reschedule({ row, to, pushed }: DateChangeRequest): void {
                const forward = [{ id: row.id, ...to }, ...pushed.map((p) => ({ id: p.id, ...p.to }))];
                const versions = new Map([row, ...pushed].map((item) => [item.id, item.version]));
                /** The dates still to come: an item changed meanwhile shows what it has now, since the server refuses this for it. */
                const coming = (rows: ReadonlyArray<{ id: string; version: number }>) => {
                    const asSent = new Set(rows.filter((r) => versions.get(r.id) === r.version).map((r) => r.id));
                    return forward.filter((change) => asSent.has(change.id));
                };
                triggerUndo({
                    message: tTimeline('moving', { key: row.key, count: pushed.length }),
                    undoMessage: t('undo'),
                    // Not a removal: every timeline and calendar shows the new dates for as long as they can be taken back.
                    removedFrom: [inEveryView(apiUrl('/pm/work-items'), { page: (page) => page, timeline: (data) => withRowDates(data, coming(data.rows)), calendar: (data) => withCalendarDates(data, coming(data.items)) })],
                    action: () =>
                        pmSend<{ items: Array<{ id: string; version: number; startDate: string | null; dueDate: string | null }> }>('POST', apiUrl('/pm/work-items/bulk/dates'), {
                            dragged: { id: row.id, version: row.version, startDate: to.startDate, dueDate: to.dueDate },
                            pushed: pushed.map((p) => ({ id: p.id, version: p.version, startDate: p.to.startDate, dueDate: p.to.dueDate })),
                        }),
                    onCommit: (result) => {
                        cache.placeDates(result.items);
                        // Lists and details hold these rows too: read them again.
                        cache.revalidateLists();
                        for (const item of result.items) void cache.revalidateItem(item.id);
                    },
                    onError: refused,
                });
            },

            /** "WEB-1 blocks WEB-2": the relation route; a refusal (a cycle) is thrown for the caller to show. */
            async addDependency(fromId: string, toId: string): Promise<void> {
                // Not yet removed on the server, which refuses to make it twice.
                if (takeBackRemoval(relationSubject('BLOCKS', fromId, toId))) return;
                await pmSend('POST', apiUrl(`/pm/work-items/${fromId}/relations`), { type: 'BLOCKS', toId });
                cache.revalidateTimelines();
                void cache.revalidatePath(`/pm/work-items/${fromId}/relations`);
                void cache.revalidatePath(`/pm/work-items/${toId}/relations`);
            },

            /** Remove a dependency: it leaves the chart now and is deleted when the undo window closes. */
            removeDependency(edge: TimelineEdge, label: string): void {
                triggerUndo({
                    message: tTimeline('dependencyRemoved', { label }),
                    subject: relationSubject('BLOCKS', edge.fromId, edge.toId),
                    undoMessage: t('undo'),
                    removedFrom: [inEveryView(apiUrl('/pm/work-items'), { page: (page) => page, timeline: (data) => withoutEdge(data, edge.id), calendar: (data) => data })],
                    action: () => pmSend('DELETE', apiUrl(`/pm/work-items/${edge.fromId}/relations/${edge.id}`)),
                    onCommit: () => {
                        cache.revalidateTimelines();
                        void cache.revalidatePath(`/pm/work-items/${edge.fromId}/relations`);
                        void cache.revalidatePath(`/pm/work-items/${edge.toId}/relations`);
                    },
                    onError: refused,
                });
            },
        };
    }, [cache, apiUrl, toast, triggerUndo, t, tTimeline, refusalText]);
}
