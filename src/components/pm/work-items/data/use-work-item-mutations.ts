'use client';

/**
 * Every PM work-item write the views make, each optimistic with rollback
 * (Islestone module A3; Islestone's `use-work-item-mutations.ts`, same
 * licensor, cut to A2's writes):
 *
 *   1. the change is applied to every view at once (`useWorkItemCache`);
 *   2. the request goes out, with `If-Match` naming the version the person saw
 *      for every versioned write;
 *   3. on success the server's row replaces the optimistic one, so the
 *      server's `sortKey` and `version` win;
 *   4. on a 409 `VERSION_CONFLICT`, the write is retried once with the current
 *      version when none of the fields it changes moved on the server;
 *      otherwise every view shows the server's row and the person is told;
 *   5. on any other refusal the previous row is put back and the server's
 *      reason is shown (a field set's, worded with its fields' names, A10b).
 *
 * Writes for one item are serialised (`item-write-queue.ts`). Destructive
 * verbs go through the undo toast: the row leaves every view at once and the
 * request is sent only when the undo window closes.
 */
import { useTranslations } from 'next-intl';
import { useMemo } from 'react';

import { useToast, useToastWithUndo } from '@/components/ui/hooks';
import { takeBackRemoval } from '@/components/ui/hooks/use-toast-with-undo';
import { ApiClientError, pmSend, refusalReasonOf } from '@/lib/pm/data/api-client';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { waitingOnColumns } from '@/lib/pm/firms/firm';
import type { ItemTextDocument } from '@/lib/pm/item-text';
import type { CustomFieldValueData } from '@/lib/pm/work-items/custom-fields';
import { estimateColumnOf, type EstimateUnitValue } from '@/lib/pm/work-items/estimate';
import type { WorkItemDetailData, WorkItemRow, WorkflowStateCategory } from '@/lib/pm/work-items/types';

import { enqueueItemWrite } from './item-write-queue';
import { waitsOnMe } from './list-filters';
import { useRefusalText } from './use-field-sets';
import { useWorkConfig, type WorkConfigIndex } from './use-work-config';
import { itemPaths } from './use-work-item-collab';
import { itemsLeftOut, useWorkItemCache, workItemDetailPath, type WorkItemCache } from './work-item-cache';

/** The row fields of a detail (or a row) answer. */
export function toRow(item: WorkItemRow): WorkItemRow {
    return {
        id: item.id,
        key: item.key,
        number: item.number,
        title: item.title,
        projectId: item.projectId,
        teamId: item.teamId,
        typeId: item.typeId,
        stateId: item.stateId,
        stateCategory: item.stateCategory,
        priority: item.priority,
        assigneeId: item.assigneeId,
        createdByUserId: item.createdByUserId,
        parentId: item.parentId,
        cycleId: item.cycleId ?? null,
        milestoneId: item.milestoneId ?? null,
        goalId: item.goalId ?? null,
        waitingOnUserId: item.waitingOnUserId ?? null,
        waitingOnFirm: item.waitingOnFirm ?? null,
        answerCommentId: item.answerCommentId ?? null,
        recurrenceId: item.recurrenceId ?? null,
        occurrenceOn: item.occurrenceOn ?? null,
        repeats: item.repeats ?? false,
        // The estimate's two columns (A19b): the list and the card read the counted one.
        estimatePoints: item.estimatePoints ?? null,
        estimateMinutes: item.estimateMinutes ?? null,
        sortKey: item.sortKey,
        startDate: item.startDate,
        dueDate: item.dueDate,
        version: item.version,
        labelIds: item.labelIds,
        // The review at a glance (A13d): the column and the card read it.
        review: item.review ?? null,
        // The agent (6.3b), only when the answer carried it.
        ...(item.delegate !== undefined ? { delegate: item.delegate } : {}),
        // Only when the answer carried them (A5c): a row from a list across
        // projects has none, and must not clear a detail's values.
        ...(item.customFields ? { customFields: item.customFields } : {}),
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
    };
}

/** The detail fields a row change implies (the state's name, the labels). */
export function detailExtrasFor(config: WorkConfigIndex, row: WorkItemRow): Partial<WorkItemDetailData> {
    const state = config.stateById.get(row.stateId);
    return {
        ...(state ? { state: { id: state.id, name: state.name, category: state.category } } : {}),
        labels: row.labelIds.flatMap((id) => {
            const label = config.labelById.get(id);
            return label ? [{ id: label.id, name: label.name, color: label.color }] : [];
        }),
    };
}

function sameValue(a: unknown, b: unknown): boolean {
    return JSON.stringify(a) === JSON.stringify(b);
}

export interface ConflictDetails {
    version: number;
    item: WorkItemRow;
}

export function conflictOf(err: unknown): ConflictDetails | null {
    if (!(err instanceof ApiClientError) || err.status !== 409 || refusalReasonOf(err) !== 'VERSION_CONFLICT') return null;
    const d = err.details as Partial<ConflictDetails> | undefined;
    if (!d || typeof d.version !== 'number' || !d.item) return null;
    return { version: d.version, item: d.item };
}

/** The one versioned write path. `fields` are the row fields this write changes; `send(version)` performs it with that `If-Match`. */
async function versionedWrite(
    cache: WorkItemCache,
    config: WorkConfigIndex,
    messages: { conflict: string; refusal: (err: unknown) => string },
    notify: (message: string) => void,
    before: WorkItemRow,
    fields: Partial<WorkItemRow>,
    send: (version: number) => Promise<WorkItemDetailData>,
    canRetry = true,
): Promise<WorkItemDetailData | null> {
    const optimistic = { ...before, ...fields };
    cache.applyRow(optimistic, detailExtrasFor(config, optimistic));
    return enqueueItemWrite(before.id, async () => {
        let version = before.version;
        for (let attempt = 0; attempt < 2; attempt++) {
            try {
                const saved = await send(version);
                cache.applyRow(toRow(saved), saved);
                return saved;
            } catch (err) {
                const conflict = conflictOf(err);
                if (conflict) {
                    const untouched = (Object.keys(fields) as Array<keyof WorkItemRow>).every((k) => sameValue(conflict.item[k], before[k]));
                    if (canRetry && untouched && attempt === 0) {
                        version = conflict.version;
                        continue;
                    }
                    cache.applyRow(conflict.item, detailExtrasFor(config, conflict.item));
                    void cache.revalidateItem(before.id);
                    notify(messages.conflict);
                    return null;
                }
                cache.applyRow(before, detailExtrasFor(config, before));
                void cache.revalidateItem(before.id);
                notify(messages.refusal(err));
                return null;
            }
        }
        return null;
    });
}

export interface BoardMove {
    stateId: string;
    afterId?: string;
    beforeId?: string;
    /** The client's key between the neighbours; the server's wins on answer. */
    sortKey?: string;
}

export interface BulkResult {
    count: number;
    results: Array<{ id: string; status: 'ok' | 'not_found' }>;
}

/**
 * The row fields a move into `state` changes besides the state: its category
 * and, into a closed one, waiting on (cleared by the server, A10a).
 */
function stateRowFields(state: { category: WorkflowStateCategory } | undefined): Partial<WorkItemRow> {
    if (!state) return {};
    const closed = state.category === 'DONE' || state.category === 'CANCELLED';
    return { stateCategory: state.category, ...(closed ? { waitingOnUserId: null, waitingOnFirm: null } : {}) };
}

export function useWorkItemMutations() {
    const cache = useWorkItemCache();
    const config = useWorkConfig();
    const apiUrl = useTenantApiUrl();
    const toast = useToast();
    const triggerUndo = useToastWithUndo();
    const t = useTranslations('modules.pm.workItems.toast');
    const refusalText = useRefusalText();

    return useMemo(() => {
        const notify = (message: string) => {
            toast.error(message);
        };
        const reason = (err: unknown) => refusalText(err, t('failed'));
        const messages = { conflict: t('conflict'), refusal: reason };
        const url = (path: string) => apiUrl(`/pm/work-items${path}`);
        const write = (before: WorkItemRow, fields: Partial<WorkItemRow>, send: (version: number) => Promise<WorkItemDetailData>, canRetry = true) =>
            versionedWrite(cache, config, messages, notify, before, fields, send, canRetry);

        async function bulkSend(items: WorkItemRow[], verb: 'state' | 'assign', body: Record<string, unknown>) {
            try {
                const result = await pmSend<BulkResult>('POST', url(`/bulk/${verb}`), { workItemIds: items.map((i) => i.id), ...body });
                const failed = new Set(result.results.filter((r) => r.status !== 'ok').map((r) => r.id));
                for (const item of items) if (failed.has(item.id)) cache.applyRow(item);
                if (failed.size > 0) toast.warning(t('bulkPartial', { done: result.count, total: items.length }));
                cache.revalidateLists();
                return result;
            } catch (err) {
                for (const item of items) cache.applyRow(item, detailExtrasFor(config, item));
                notify(reason(err));
                return null;
            }
        }

        return {
            /** Edit title, description, priority, type or dates (`PATCH`, `If-Match`). */
            updateFields(item: WorkItemRow, patch: Partial<Pick<WorkItemRow, 'title' | 'priority' | 'typeId' | 'dueDate' | 'startDate'>> & { description?: ItemTextDocument | string | null }) {
                const { description, ...rowFields } = patch;
                // A description edit is never retried on its own: the conflict
                // answer carries no description, so the client cannot tell
                // whether someone else changed it.
                return write(item, rowFields, (version) => pmSend<WorkItemDetailData>('PATCH', url(`/${item.id}`), patch, { ifMatch: version }), description === undefined).then((saved) => {
                    if (saved && description !== undefined) void cache.revalidateItem(item.id);
                    // Another type may show or hide the answer: what its comments offer follows (A10c).
                    if (saved && patch.typeId !== undefined) void cache.revalidatePath(itemPaths(item.id).comments);
                    return saved;
                });
            },

            /**
             * Mark a comment as the item's answer (A10c; `PUT`, `If-Match`).
             * An open item moves to `stateId`, a Done state of its team, in
             * the same write; a closed one keeps its state. The answer brings
             * the pinned comment; the comments are read again for what each
             * then offers.
             */
            markAnswer(item: WorkItemRow, commentId: string, stateId: string | null) {
                // Of whichever comment: a clearing sent after this write would clear it.
                takeBackRemoval(url(`/${item.id}/answer`));
                const state = stateId ? config.stateById.get(stateId) : undefined;
                const fields: Partial<WorkItemRow> = { answerCommentId: commentId, ...(state ? { stateId: state.id, ...stateRowFields(state) } : {}) };
                return write(item, fields, (version) =>
                    pmSend<WorkItemDetailData>('PUT', url(`/${item.id}/answer`), { commentId, ...(stateId ? { stateId } : {}) }, { ifMatch: version }),
                ).then((saved) => {
                    void cache.revalidatePath(itemPaths(item.id).comments);
                    return saved;
                });
            },

            /**
             * Clear the answer (A10c): the state stays. A removal, so it
             * leaves the detail at once and is sent when the undo window
             * closes, unless another comment was marked meanwhile.
             */
            clearAnswer(item: WorkItemRow) {
                const cleared = (detail: WorkItemDetailData | undefined) => detail?.answerCommentId === item.answerCommentId;
                triggerUndo({
                    message: t('answerCleared', { key: item.key }),
                    subject: url(`/${item.id}/answer`),
                    undoMessage: t('undo'),
                    removedFrom: [{ key: url(`/${item.id}`), without: (detail: WorkItemDetailData) => (cleared(detail) ? { ...detail, answerCommentId: null, answer: null } : detail) }],
                    action: async () => {
                        // None in the cache is no reason to stop: another field saved meanwhile writes there the row it was given, which lacks this answer.
                        const now = cache.held<WorkItemDetailData>(workItemDetailPath(item.id))?.answerCommentId;
                        if (!now || now === item.answerCommentId) await pmSend('DELETE', url(`/${item.id}/answer`));
                    },
                    onCommit: () => {
                        void cache.revalidateItem(item.id);
                        void cache.revalidatePath(itemPaths(item.id).comments);
                    },
                    onError: (err) => {
                        void cache.revalidateItem(item.id);
                        notify(reason(err));
                    },
                });
            },

            /** Move to another state of the item's team (`If-Match`). */
            setState(item: WorkItemRow, stateId: string) {
                const state = config.stateById.get(stateId);
                return write(item, { stateId, ...stateRowFields(state) }, (version) =>
                    pmSend<WorkItemDetailData>('POST', url(`/${item.id}/state`), { stateId }, { ifMatch: version }),
                );
            },

            /** Assign or clear (`If-Match`). */
            assign(item: WorkItemRow, assigneeId: string | null) {
                return write(item, { assigneeId }, (version) => pmSend<WorkItemDetailData>('POST', url(`/${item.id}/assign`), { assigneeId }, { ifMatch: version }));
            },

            /**
             * Set the estimate in the item's team's unit, or clear it (A19b;
             * `PUT`, `If-Match`): `unit` is the unit the value was typed in,
             * so a team that changed its unit meanwhile refuses it.
             */
            setEstimate(item: WorkItemRow, unit: EstimateUnitValue, value: number | null) {
                return write(item, { [estimateColumnOf(unit)]: value }, (version) =>
                    pmSend<WorkItemDetailData>('PUT', url(`/${item.id}/estimate`), { value, unit }, { ifMatch: version }),
                );
            },

            /** Put the item in a cycle of its team, or take it out (A6c; `PUT`, `If-Match`). */
            setCycle(item: WorkItemRow, cycleId: string | null) {
                return write(item, { cycleId }, (version) => pmSend<WorkItemDetailData>('PUT', url(`/${item.id}/cycle`), { cycleId }, { ifMatch: version }));
            },

            /** Aim the item at a milestone of its project, or clear it (A7b; `PUT`, `If-Match`). */
            setMilestone(item: WorkItemRow, milestoneId: string | null) {
                return write(item, { milestoneId }, (version) => pmSend<WorkItemDetailData>('PUT', url(`/${item.id}/milestone`), { milestoneId }, { ifMatch: version }));
            },

            /** Name the item's own goal, or clear it (A16c; `PUT`, `If-Match`); its ancestry is read again. */
            setGoal(item: WorkItemRow, goalId: string | null) {
                return write(item, { goalId }, (version) => pmSend<WorkItemDetailData>('PUT', url(`/${item.id}/goal`), { goalId }, { ifMatch: version })).then((saved) => {
                    if (saved) void cache.revalidatePath(itemPaths(item.id).ancestry);
                    return saved;
                });
            },

            /** Name whom the open item waits on: a person's id, a firm's key (8.4h), or nobody (A10a; `PUT`, `If-Match`). */
            setWaitingOn(item: WorkItemRow, key: string | null) {
                const { waitingOnUserId, waitingOnFirmId } = waitingOnColumns(key);
                const firm = waitingOnFirmId === null ? null : { id: waitingOnFirmId, name: config.firms?.find((f) => f.id === waitingOnFirmId)?.name ?? '' };
                return write(item, { waitingOnUserId, waitingOnFirm: firm }, (version) =>
                    pmSend<WorkItemDetailData>('PUT', url(`/${item.id}/waiting-on`), firm ? { firmId: firm.id } : { userId: waitingOnUserId }, { ifMatch: version }),
                ).then((saved) => {
                    // "Waiting on me" lists cannot place the row on the client (A12a): read them again.
                    if (saved) cache.revalidateLists(waitsOnMe);
                    return saved;
                });
            },

            /**
             * Set or clear one custom field's value (A5c; `PUT`, `If-Match`),
             * optimistic over the row's `customFields`.
             */
            setCustomField(item: WorkItemRow, fieldId: string, value: CustomFieldValueData | null) {
                const next = { ...(item.customFields ?? {}) };
                const empty = value === null || value === false || (Array.isArray(value) && value.length === 0) || value === '';
                if (empty) delete next[fieldId];
                else next[fieldId] = value;
                return write(item, { customFields: next }, (version) =>
                    pmSend<WorkItemDetailData>('PUT', url(`/${item.id}/custom-fields/${encodeURIComponent(fieldId)}`), { value: empty ? null : value }, { ifMatch: version }),
                );
            },

            /** A board drop: the state and the place among the column's neighbours, in one request (`POST /move`). */
            moveOnBoard(item: WorkItemRow, move: BoardMove) {
                const state = config.stateById.get(move.stateId);
                const fields: Partial<WorkItemRow> = { stateId: move.stateId, ...stateRowFields(state), ...(move.sortKey ? { sortKey: move.sortKey } : {}) };
                const position = move.afterId ? { afterId: move.afterId } : move.beforeId ? { beforeId: move.beforeId } : undefined;
                return write(item, fields, (version) =>
                    pmSend<WorkItemDetailData>('POST', url(`/${item.id}/move`), { stateId: move.stateId, ...(position ? { position } : {}) }, { ifMatch: version }),
                );
            },

            /** Delete with undo: the row leaves every view now, the request goes when the window closes. */
            remove(item: WorkItemRow, onDeleted?: () => void) {
                onDeleted?.();
                triggerUndo({
                    message: t('deleted', { key: item.key }),
                    undoMessage: t('undo'),
                    removedFrom: [itemsLeftOut(url(''), [item.id])],
                    action: () => pmSend('DELETE', url(`/${item.id}`)).then(() => cache.removeRow(item.id)),
                    onCommit: () => cache.revalidateLists(),
                    onError: (err) => notify(reason(err)),
                });
            },

            /** Restore a deleted item (and its deletion group) from the Deleted view. */
            async restore(item: WorkItemRow) {
                try {
                    await pmSend('POST', url(`/${item.id}/restore`));
                    cache.revalidateLists();
                    void cache.revalidatePath('/pm/work-items/deleted');
                    toast.success(t('restored', { key: item.key }));
                    return true;
                } catch (err) {
                    notify(reason(err));
                    return false;
                }
            },

            /** Bulk state (a state of one team, or a category across teams). */
            async bulkState(items: WorkItemRow[], target: { stateId: string } | { stateCategory: WorkflowStateCategory }) {
                for (const item of items) {
                    const state = 'stateId' in target ? config.stateById.get(target.stateId) : config.defaultStateOf(item.teamId, target.stateCategory);
                    const next = state ? { ...item, stateId: state.id, ...stateRowFields(state) } : item;
                    cache.applyRow(next, detailExtrasFor(config, next));
                }
                return bulkSend(items, 'state', { ...target });
            },

            async bulkAssign(items: WorkItemRow[], assigneeId: string | null) {
                for (const item of items) cache.applyRow({ ...item, assigneeId });
                return bulkSend(items, 'assign', { assigneeId });
            },

            /** Bulk delete with undo. */
            bulkRemove(items: WorkItemRow[]) {
                const ids = items.map((i) => i.id);
                triggerUndo({
                    message: t('bulkDeleted', { count: items.length }),
                    undoMessage: t('undo'),
                    removedFrom: [itemsLeftOut(url(''), ids)],
                    action: () =>
                        pmSend<BulkResult>('POST', url('/bulk/delete'), { workItemIds: ids }).then(() => {
                            for (const id of ids) cache.removeRow(id);
                        }),
                    onCommit: () => cache.revalidateLists(),
                    onError: (err) => notify(reason(err)),
                });
            },

            /** Create; the new row appears in every list it matches when the server answers. */
            async create(body: Record<string, unknown>): Promise<WorkItemDetailData | ApiClientError> {
                try {
                    const created = await pmSend<WorkItemDetailData>('POST', url(''), body);
                    cache.applyRow(toRow(created), created);
                    cache.revalidateLists();
                    return created;
                } catch (err) {
                    return err instanceof ApiClientError ? err : new ApiClientError(t('failed'), 'UNKNOWN', 0);
                }
            },
        };
    }, [cache, config, apiUrl, toast, triggerUndo, t, refusalText]);
}

export type WorkItemMutations = ReturnType<typeof useWorkItemMutations>;
