/**
 * The PM public API v1's serializer (Islestone module A37b; Islestone's
 * `src/lib/api/v1/serialize.ts`, same licensor). The only place a model's name
 * becomes a public name: a workflow state is a **status** (`stateId` →
 * `statusId`, `stateCategory` → `statusCategory`), a creator or author is
 * `createdById` / `authorId`, a person waited on is `waitingOnId`; `tenantId`
 * is never sent. Each function takes the DTO the module's own usecase answers
 * and picks the public fields named in `schemas.ts`, so a column added to a
 * model never reaches v1 by accident.
 *
 * Date-only fields are already `YYYY-MM-DD` in the DTOs (never through a
 * zone); times are sent as ISO-8601 UTC.
 */
import type { WritingAgent } from '@/lib/pm/delegate/types';
import type { ItemTextDocument } from '@/lib/pm/item-text';
import { itemTextPlainText } from '@/lib/pm/item-text';
import type { z } from 'zod';

import type { CreateWorkItemRequest, UpdateWorkItemRequest, WorkItemListQueryInput } from './schemas';

type DateLike = Date | string | null | undefined;

/** A time as ISO-8601 UTC, or null. */
export function isoTime(value: DateLike): string | null {
    if (value === null || value === undefined) return null;
    return (value instanceof Date ? value : new Date(value)).toISOString();
}

function requiredTime(value: Date | string): string {
    return isoTime(value)!;
}

// ─── Workspace configuration ────────────────────────────────────────

export function serializeProject(p: {
    id: string;
    name: string;
    keyPrefix: string;
    teamId: string;
    dueDate: string | null;
    archivedAt: DateLike;
    version: number;
    createdAt: Date | string;
    updatedAt: Date | string;
}) {
    return {
        id: p.id,
        name: p.name,
        keyPrefix: p.keyPrefix,
        teamId: p.teamId,
        dueDate: p.dueDate,
        archivedAt: isoTime(p.archivedAt),
        version: p.version,
        createdAt: requiredTime(p.createdAt),
        updatedAt: requiredTime(p.updatedAt),
    };
}

export function serializeMilestone(m: {
    id: string;
    projectId: string;
    name: string;
    dueDate: string | null;
    progress: { scope: number; done: number };
    late: boolean;
}) {
    return { id: m.id, projectId: m.projectId, name: m.name, dueDate: m.dueDate, progress: { scope: m.progress.scope, done: m.progress.done }, late: m.late };
}

export function serializeCustomField(f: {
    id: string;
    projectId: string;
    name: string;
    type: string;
    archived: boolean;
    options: ReadonlyArray<{ id: string; name: string; color: string | null; archived: boolean }>;
}) {
    return {
        id: f.id,
        projectId: f.projectId,
        name: f.name,
        type: f.type,
        archived: f.archived,
        options: f.options.map((o) => ({ id: o.id, name: o.name, color: o.color, archived: o.archived })),
    };
}

export function serializeTeam(t: { id: string; name: string; createdAt: Date | string; updatedAt: Date | string }) {
    return { id: t.id, name: t.name, createdAt: requiredTime(t.createdAt), updatedAt: requiredTime(t.updatedAt) };
}

/** A workflow state is a status. */
export function serializeStatus(s: { id: string; teamId: string; name: string; category: string; isDefault: boolean; archivedAt: DateLike }, position: number) {
    return { id: s.id, teamId: s.teamId, name: s.name, category: s.category, isDefault: s.isDefault, position, archivedAt: isoTime(s.archivedAt) };
}

export function serializeWorkItemType(t: { id: string; name: string; icon: string | null; color: string | null; archivedAt: DateLike }) {
    return { id: t.id, name: t.name, icon: t.icon, color: t.color, archivedAt: isoTime(t.archivedAt) };
}

export function serializeLabel(l: { id: string; teamId: string | null; name: string; color: string | null }) {
    return { id: l.id, teamId: l.teamId, name: l.name, color: l.color };
}

export function serializeCycle(c: {
    id: string;
    teamId: string;
    number: number;
    name: string | null;
    startsOn: string;
    endsOn: string;
    status: string;
    completedAt: string | null;
    counts: { scope: number; started: number; completed: number };
}) {
    return {
        id: c.id,
        teamId: c.teamId,
        number: c.number,
        name: c.name,
        startsOn: c.startsOn,
        endsOn: c.endsOn,
        status: c.status,
        completedAt: isoTime(c.completedAt),
        counts: { scope: c.counts.scope, started: c.counts.started, completed: c.counts.completed },
    };
}

export function serializeMember(m: { id: string; name: string | null; email: string; role: string }) {
    return { id: m.id, name: m.name, email: m.email, role: m.role };
}

// ─── Work items ─────────────────────────────────────────────────────

export interface WorkItemDtoLike {
    id: string;
    key: string;
    number: number;
    title: string;
    projectId: string;
    teamId: string;
    typeId: string;
    stateId: string;
    stateCategory: string;
    priority: string;
    assigneeId: string | null;
    waitingOnUserId: string | null;
    waitingOnFirm: { id: string; name: string } | null;
    parentId: string | null;
    cycleId: string | null;
    milestoneId: string | null;
    labelIds: string[];
    /** Read by a one-project list and by the detail. */
    customFields?: Record<string, string | number | boolean | string[]>;
    startDate: string | null;
    dueDate: string | null;
    startedAt: DateLike;
    completedAt: DateLike;
    cancelledAt: DateLike;
    createdByUserId: string;
    version: number;
    createdAt: Date | string;
    updatedAt: Date | string;
}

export function serializeWorkItemSummary(w: WorkItemDtoLike) {
    return {
        id: w.id,
        key: w.key,
        number: w.number,
        title: w.title,
        projectId: w.projectId,
        teamId: w.teamId,
        typeId: w.typeId,
        statusId: w.stateId,
        statusCategory: w.stateCategory,
        priority: w.priority,
        assigneeId: w.assigneeId,
        waitingOnId: w.waitingOnUserId,
        waitingOnFirm: w.waitingOnFirm && { id: w.waitingOnFirm.id, name: w.waitingOnFirm.name },
        parentId: w.parentId,
        cycleId: w.cycleId,
        milestoneId: w.milestoneId,
        labelIds: [...w.labelIds],
        ...(w.customFields ? { customFields: { ...w.customFields } } : {}),
        startDate: w.startDate,
        dueDate: w.dueDate,
        startedAt: isoTime(w.startedAt),
        completedAt: isoTime(w.completedAt),
        cancelledAt: isoTime(w.cancelledAt),
        createdById: w.createdByUserId,
        version: w.version,
        createdAt: requiredTime(w.createdAt),
        updatedAt: requiredTime(w.updatedAt),
    };
}

/** The agent that wrote something with nobody approving it (6.3e), beside the person it wrote for; null for a person's own act, which what they approved is too. */
const writtenByAgent = (byAgent: WritingAgent | null | undefined) => (byAgent ? { id: byAgent.id, name: byAgent.name } : null);

/** The detail: the description as the document and as its plain-text projection. */
export function serializeWorkItem(w: WorkItemDtoLike & { description: ItemTextDocument | null; byAgent?: WritingAgent | null }) {
    return {
        ...serializeWorkItemSummary(w),
        customFields: { ...w.customFields },
        description: w.description,
        descriptionText: w.description ? itemTextPlainText(w.description) : null,
        writtenByAgent: writtenByAgent(w.byAgent),
    };
}

type RelationEnd = { id: string; hidden: boolean; key?: string; title?: string; stateCategory?: string };

export function serializeRelations(r: {
    outgoing: ReadonlyArray<{ id: string; type: string; createdAt: Date | string; item: RelationEnd }>;
    incoming: ReadonlyArray<{ id: string; type: string; createdAt: Date | string; item: RelationEnd }>;
}) {
    const one = (direction: 'outgoing' | 'incoming') => (rel: { id: string; type: string; createdAt: Date | string; item: RelationEnd }) => ({
        id: rel.id,
        type: rel.type,
        direction,
        createdAt: requiredTime(rel.createdAt),
        workItem: rel.item.hidden
            ? { id: rel.item.id, hidden: true }
            : { id: rel.item.id, hidden: false, key: rel.item.key, title: rel.item.title, statusCategory: rel.item.stateCategory },
    });
    return [...r.outgoing.map(one('outgoing')), ...r.incoming.map(one('incoming'))];
}

export function serializeLink(l: { id: string; type: string; location: string; title: string | null; createdByUserId: string; createdAt: Date | string }) {
    return { id: l.id, type: l.type, location: l.location, title: l.title, createdById: l.createdByUserId, createdAt: requiredTime(l.createdAt) };
}

export function serializeComment(c: {
    id: string;
    workItemId: string | null;
    authorUserId: string;
    body: ItemTextDocument | null;
    /** Absent on the answer to a comment that a person has just written. */
    byAgent?: WritingAgent | null;
    editedAt: DateLike;
    createdAt: Date | string;
}, workItemId: string) {
    return {
        id: c.id,
        workItemId: c.workItemId ?? workItemId,
        authorId: c.authorUserId,
        writtenByAgent: writtenByAgent(c.byAgent),
        body: c.body,
        bodyText: c.body ? itemTextPlainText(c.body) : '',
        editedAt: isoTime(c.editedAt),
        createdAt: requiredTime(c.createdAt),
    };
}

/** A keyset page's info, unchanged. */
export function serializePageInfo(p: { hasNextPage: boolean; nextCursor?: string | null }) {
    return p.hasNextPage && p.nextCursor ? { hasNextPage: true, nextCursor: p.nextCursor } : { hasNextPage: false };
}

// ─── Requests ───────────────────────────────────────────────────────

/** The public list query in the list's own names (`statusId` → `stateId`, `statusCategory` → `stateCategory`). */
export function toListQuery(q: WorkItemListQueryInput) {
    const { statusId, statusCategory, includeArchived, ...rest } = q;
    return {
        ...rest,
        ...(statusId !== undefined ? { stateId: statusId } : {}),
        ...(statusCategory !== undefined ? { stateCategory: statusCategory } : {}),
        includeArchived: includeArchived === 'true',
    };
}

// ─── Write requests ──────────────────────────────────────────

type CreateRequest = z.infer<typeof CreateWorkItemRequest>;
type UpdateRequest = z.infer<typeof UpdateWorkItemRequest>;

/** A create in the usecase's names (`statusId` → `stateId`, `waitingOnId` → `waitingOnUserId`). */
export function toCreateInput(r: CreateRequest) {
    const { statusId, waitingOnId, ...rest } = r;
    return {
        ...rest,
        ...(statusId !== undefined ? { stateId: statusId } : {}),
        ...(waitingOnId !== undefined ? { waitingOnUserId: waitingOnId } : {}),
    };
}

/** A change split into its fields and its status (`statusId` → `stateId`), which is a write of its own. */
export function toUpdateInput(r: UpdateRequest): { fields: Omit<UpdateRequest, 'statusId'>; stateId: string | undefined } {
    const { statusId, ...fields } = r;
    return { fields, stateId: statusId };
}
