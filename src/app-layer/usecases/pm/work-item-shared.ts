/**
 * What every PM work-item usecase shares (Islestone module A2; Islestone's
 * `work-item-shared.ts`, same licensor; the notification emitters are
 * `./bells.ts`): the response shape, the write gate (the live, visible item in a
 * writable project), and the 404-versus-409 re-read after a versioned write.
 */
import type { RequestContext } from '@/app-layer/types';
import { reviewSummaryOf, type ReviewSummary } from '@/app-layer/domain/pm/review-steps';
import { formatKey } from '@/app-layer/domain/pm/work-item-key';
import { seesProject, type ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import type { CustomFieldValueRow } from '@/app-layer/repositories/pm/CustomFieldRepository';
import { DelegateRepository } from '@/app-layer/repositories/pm/DelegateRepository';
import { WorkItemRepository, type ListedWorkItemRow, type WorkItemGateRow, type WorkItemListRow } from '@/app-layer/repositories/pm/WorkItemRepository';
import { readModuleAgentNames } from '@/app-layer/usecases/module-agents';
import type { PrismaTx } from '@/lib/db-context';
import { onceInRead } from '@/lib/db/shared-read';
import { AppError, ConflictError, badRequest, notFound } from '@/lib/errors/types';
import type { DelegateGlance, LiveDelegateStatus } from '@/lib/pm/delegate/types';
import { isPmFilesOpen } from '@/lib/pm/files/config';
import type { CustomFieldValueData } from '@/lib/pm/work-items/custom-fields';

/** `YYYY-MM-DD` of a date-only column, or null. */
export function dateOnly(d: Date | null | undefined): string | null {
    return d ? d.toISOString().slice(0, 10) : null;
}

/** `YYYY-MM-DD` → the date-only value Prisma writes (UTC midnight). */
export function parseDateOnly(s: string | null | undefined): Date | null {
    return s ? new Date(`${s}T00:00:00.000Z`) : null;
}

/**
 * Which of these items stand in a project outside `v` now, deleted ones too (8.4b):
 * what was kept of an item somewhere else (a report's figures, a week's time, a
 * webhook's delivery) is told by where the item is today, since it may have moved or
 * its project been closed after that was written. Asks nothing of a caller who sees
 * every project. An item that is gone for good is in none.
 */
export async function itemsOutOfSight(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId'>, v: ProjectVisibility, ids: readonly string[]): Promise<ReadonlySet<string>> {
    if (v.kind === 'ALL') return new Set();
    const standsIn = await WorkItemRepository.projectIdsOf(db, ctx, [...new Set(ids)]);
    return new Set([...standsIn].flatMap(([id, projectId]) => (seesProject(v, projectId) ? [] : [id])));
}

/**
 * An item's custom-field values as the API returns them (A5a): field id → a string (text, URL),
 * a number, a `YYYY-MM-DD` date, `true`, an option id (select), option ids
 * (multi-select) or a user id (person).
 */
export function customFieldsOf(values: readonly CustomFieldValueRow[] | undefined): Record<string, CustomFieldValueData> {
    const out: Record<string, CustomFieldValueData> = {};
    for (const v of values ?? []) {
        switch (v.fieldType) {
            case 'TEXT':
            case 'URL':
                if (v.textValue !== null) out[v.fieldId] = v.textValue;
                break;
            case 'NUMBER':
                if (v.numberValue !== null) out[v.fieldId] = Number(v.numberValue);
                break;
            case 'DATE':
                if (v.dateValue) out[v.fieldId] = dateOnly(v.dateValue)!;
                break;
            case 'CHECKBOX':
                out[v.fieldId] = true;
                break;
            case 'SELECT':
                if (v.optionId) out[v.fieldId] = v.optionId;
                break;
            case 'MULTI_SELECT': {
                const held = out[v.fieldId];
                if (v.optionId) out[v.fieldId] = Array.isArray(held) ? [...held, v.optionId] : [v.optionId];
                break;
            }
            case 'PERSON':
                if (v.userId) out[v.fieldId] = v.userId;
                break;
        }
    }
    return out;
}

/** Where an item's review stands, from the rounds a list row reads (A13d). */
export function reviewSummaryOfRows(rounds: WorkItemListRow['reviewRounds']): ReviewSummary | null {
    return reviewSummaryOf(
        rounds.map((r) => ({
            number: r.number,
            status: r.status,
            stepCount: r.stepCount,
            steps: r.steps.map((s) => ({ name: s.name, dueOn: dateOnly(s.dueOn), pendingCount: s.pendingCount })),
        })),
    );
}

/** The list and response shape of a work item. */
export function toWorkItemDto(row: WorkItemListRow) {
    const { project, labels, startDate, dueDate, customFieldValues, occurrenceOn, repeat, reviewRounds, waitingOnFirm, glance: _glance, ...all } = row;
    // A row read with its description never carries the stored text out here:
    // the detail read answers the description as a document. Nor does the bare
    // id of its agent: `withDelegates` answers the agent, where a read shows it.
    const { description: _text, descriptionJson: _json, delegateAgentId: _agent, ...rest } = all as typeof all & { description?: unknown; descriptionJson?: unknown };
    void _text;
    void _json;
    void _agent;
    void _glance;
    return {
        ...rest,
        /** The firm it waits on (8.4h), by name: whoever sees the item sees whom it waits on, a guest too. */
        waitingOnFirm: waitingOnFirm ? { id: waitingOnFirm.id, name: waitingOnFirm.firmName } : null,
        key: formatKey(project.keyPrefix, row.number),
        labelIds: labels.map((l) => l.labelId),
        /** The row's custom-field values by field id, when the list read them (a one-project list, A5b). */
        ...(customFieldValues ? { customFields: customFieldsOf(customFieldValues) } : {}),
        startDate: dateOnly(startDate),
        dueDate: dateOnly(dueDate),
        /** The date of the occurrence this item is, when it is one (A7d). */
        occurrenceOn: dateOnly(occurrenceOn),
        /** The item has a repeat set on it (A7d). */
        repeats: repeat !== null,
        /** Where the item's review stands (A13d): the list's column and the board card's mark. */
        review: reviewSummaryOfRows(reviewRounds),
    };
}

export type WorkItemDto = ReturnType<typeof toWorkItemDto>;

/** A list's row: its agent (6.3b), and `attachmentCount`, the live files of its own, absent while `PM_FILES` is closed (A31b). */
export type WorkItemListDto = WorkItemDto & { delegate: DelegateGlance | null; attachmentCount?: number };

/** One page's rows as a list answers them. */
export async function toWorkItemListDtos(db: PrismaTx, ctx: RequestContext, rows: readonly ListedWorkItemRow[]): Promise<WorkItemListDto[]> {
    const dtos = await withDelegates(db, ctx, rows);
    if (!isPmFilesOpen()) return dtos;
    return dtos.map((dto, i) => ({ ...dto, attachmentCount: rows[i]!.glance.files }));
}

/** One row as its reader is answered it: a guest (8.4f) is told no cycle and no goal, since those stand in lists that are closed to them. */
export function answeredDto(ctx: Pick<RequestContext, 'projectGuest'>, row: WorkItemListRow): WorkItemDto {
    return { ...toWorkItemDto(row), ...(ctx.projectGuest ? { cycleId: null, goalId: null } : {}) };
}

/**
 * The rows with the agent each is handed to: its name in the register and where
 * its live session stands (6.3b). A read for the names, one for the sessions of
 * rows that a list did not bring (`WorkItemBesideRepository`), and none when no
 * row of it has an agent. A guest (8.4f) is told no agent either.
 */
export async function withDelegates(db: PrismaTx, ctx: RequestContext, rows: readonly WorkItemListRow[]): Promise<Array<WorkItemDto & { delegate: DelegateGlance | null }>> {
    if (ctx.projectGuest) return rows.map((r) => ({ ...answeredDto(ctx, r), delegate: null }));
    const delegated = rows.filter((r) => r.delegateAgentId !== null);
    if (delegated.length === 0) return rows.map((r) => ({ ...toWorkItemDto(r), delegate: null }));
    const agentIds = [...new Set(delegated.map((r) => r.delegateAgentId!))].sort();
    // A board asks for a list a column, and the same few agents stand in all of them.
    const names = await onceInRead(db, `agentNames:${agentIds.join()}`, () => readModuleAgentNames(db, ctx, agentIds));
    const unread = delegated.filter((r) => !r.glance);
    const statuses = unread.length === 0 ? new Map<string, LiveDelegateStatus>() : await DelegateRepository.liveStatusOfItems(db, ctx, unread.map((r) => r.id));
    return rows.map((r) => ({
        ...toWorkItemDto(r),
        delegate: r.delegateAgentId ? { agentId: r.delegateAgentId, name: names.get(r.delegateAgentId) ?? null, status: r.glance ? r.glance.agentStatus : (statuses.get(r.id) ?? null) } : null,
    }));
}

/**
 * The write gate: the live item, visible to the caller, in a project that is
 * not archived. A missing, deleted or invisible item (or one in a deleted
 * project) is a 404; an archived project's item is a 409.
 */
export async function loadWritableItem(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, id: string): Promise<WorkItemGateRow> {
    const item = await WorkItemRepository.findVisible(db, ctx, v, id);
    if (!item) throw notFound('Work item not found');
    assertProjectWritable(item.project);
    return item;
}

/** A visible item for a read, or a 404. */
export async function loadVisibleItem(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, id: string): Promise<WorkItemGateRow> {
    const item = await WorkItemRepository.findVisible(db, ctx, v, id);
    if (!item) throw notFound('Work item not found');
    return item;
}

export function assertProjectWritable(project: { archivedAt: Date | null }) {
    if (project.archivedAt) {
        throw new ConflictError('The project is archived; unarchive it to change its work items.', { reason: 'PROJECT_ARCHIVED' });
    }
}

/**
 * Start after due is refused on write: 400 `START_AFTER_DUE`, naming the items
 * a bulk change would reverse (`workItemIds`). Date-only values compare as
 * their `YYYY-MM-DD` keys.
 */
export function assertStartNotAfterDue(startDate: Date | string | null | undefined, dueDate: Date | string | null | undefined, workItemIds?: readonly string[]) {
    const start = typeof startDate === 'string' ? startDate : dateOnly(startDate);
    const due = typeof dueDate === 'string' ? dueDate : dateOnly(dueDate);
    if (start && due && start > due) {
        throw badRequest(`The start date (${start}) is after the due date (${due}).`, {
            reason: 'START_AFTER_DUE',
            ...(workItemIds ? { workItemIds: [...workItemIds] } : {}),
        });
    }
}

/** 428: a title or description write must carry the version it was based on. */
export function preconditionRequired(): AppError {
    return new AppError('Send the version you edited in an If-Match header: a title or description change must name it.', 'PRECONDITION_REQUIRED', 428);
}

/**
 * After a versioned `updateMany` matched nothing: no live visible row is a
 * 404; a row with another version is a 409 carrying the current version and
 * row, so the client can retry when none of its fields changed underneath it.
 */
export async function throwWriteConflict(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, id: string): Promise<never> {
    const current = await WorkItemRepository.getById(db, ctx, v, id);
    if (!current) throw notFound('Work item not found');
    throw new ConflictError('The work item changed since you read it.', { reason: 'VERSION_CONFLICT', version: current.version, item: answeredDto(ctx, current) });
}

/** The item's key from a gate row. */
export function keyOf(item: { number: number; project: { keyPrefix: string } }): string {
    return formatKey(item.project.keyPrefix, item.number);
}
