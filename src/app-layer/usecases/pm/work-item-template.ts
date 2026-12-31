/**
 * The PM module's item templates (Islestone module A7c1; Islestone's
 * `usecases/work-item-template.ts`, same licensor; its owner decisions 71, 73
 * and, for the estimate (A19a), 258).
 *
 * - A template belongs to one project: a name (unique in the project) and
 *   what a new item starts from: title, description (ENCRYPTED, sanitised
 *   before it is stored), type, priority, labels, assignee, "due in N days", an
 *   estimate, custom-field values and sub-items.
 * - Read under `pm_projects.view`, managed under `pm_projects.edit`; an
 *   archived project's templates are read-only.
 * - Everything is checked against the project at save, and again at use by
 *   `templateToCreateInput` (the ONE projection from a template to an item):
 *   what no longer fits is skipped and named. A create with `templateId`
 *   (`createWorkItem`) is the only path from a template to an item, and its
 *   `WORK_ITEM_CREATED` entry records the template.
 *
 * Every write is audited (`logEvent`, with the transaction client), naming
 * fields, never a description's text.
 */
import { Prisma } from '@prisma/client';

import { logEvent } from '@/app-layer/events/audit';
import type { RequestContext } from '@/app-layer/types';
import { keyBetween } from '@/app-layer/domain/pm/fractional-index';
import type { TemplateItemSource, TemplateUseContext } from '@/app-layer/domain/pm/work-item-template';
import { visibleProjects, type ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import { assertCanManageItemTemplates, assertCanReadItemTemplates } from '@/app-layer/policies/pm/template';
import { CustomFieldRepository } from '@/app-layer/repositories/pm/CustomFieldRepository';
import { LabelRepository } from '@/app-layer/repositories/pm/LabelRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import {
    WorkItemTemplateRepository,
    type WorkItemTemplateColumns,
    type WorkItemTemplateRow,
} from '@/app-layer/repositories/pm/WorkItemTemplateRepository';
import { TeamRepository } from '@/app-layer/repositories/pm/TeamRepository';
import { WorkItemTypeRepository } from '@/app-layer/repositories/pm/WorkItemTypeRepository';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError, badRequest, notFound } from '@/lib/errors/types';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { TEMPLATE_LIMITS } from '@/lib/pm/work-items/templates';
import type { WorkItemPriority, WorkItemTemplateData } from '@/lib/pm/work-items/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { auditWords } from './audit-words';
import { checkCustomFieldValues } from './custom-field';
import { cycleToday } from './cycle';
import { itemTextFromInput, itemTextFromStored, NO_MENTIONS, type ItemTextInput } from './item-text';
import { refuseForSeat } from './person-refusal';
import { assertLabelsUsable } from './work-item';
import { estimateWriteFor } from './work-item-estimate';
import { assertProjectWritable } from './work-item-shared';

function asRecord(v: Prisma.JsonValue | null): Record<string, unknown> {
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function asSubItems(v: Prisma.JsonValue | null): Array<{ title: string }> {
    if (!Array.isArray(v)) return [];
    return v.flatMap((s) => (s && typeof s === 'object' && !Array.isArray(s) && typeof s.title === 'string' ? [{ title: s.title }] : []));
}

export function toWorkItemTemplateData(row: WorkItemTemplateRow): WorkItemTemplateData {
    return {
        id: row.id,
        projectId: row.projectId,
        name: row.name,
        title: row.title,
        // The document while it is current, else the text converted; templates record no mentions.
        description: itemTextFromStored(row.description, row.descriptionJson),
        typeId: row.typeId,
        priority: row.priority,
        labelIds: row.labels.map((l) => l.labelId),
        assigneeId: row.assigneeId,
        dueInDays: row.dueInDays,
        estimatePoints: row.estimatePoints,
        estimateMinutes: row.estimateMinutes,
        customFields: asRecord(row.customFieldValuesJson),
        subItems: asSubItems(row.subItemsJson),
        archived: row.archivedAt !== null,
    };
}

/** What a template says a new item should be (for `templateToCreateInput`). */
export function templateSource(row: WorkItemTemplateRow): TemplateItemSource {
    const data = toWorkItemTemplateData(row);
    return {
        templateId: row.id,
        title: data.title,
        description: data.description,
        typeId: data.typeId,
        priority: data.priority,
        labelIds: data.labelIds,
        assigneeId: data.assigneeId,
        dueInDays: data.dueInDays,
        estimatePoints: data.estimatePoints,
        estimateMinutes: data.estimateMinutes,
        customFields: data.customFields,
        subItems: data.subItems,
    };
}

/**
 * The project as a template is used against it: usable labels, the active
 * members among the people it names, live fields and options, and today.
 */
export async function templateUseContextInTx(
    db: PrismaTx,
    ctx: RequestContext,
    project: { id: string; teamId: string },
    peopleNamed: readonly string[],
): Promise<TemplateUseContext> {
    const [labels, fields, estimateUnit] = await Promise.all([
        LabelRepository.list(db, ctx, { teamId: project.teamId }),
        CustomFieldRepository.listFields(db, ctx, project.id),
        TeamRepository.estimateUnitOf(db, ctx, project.teamId),
    ]);
    // Read unlocked: a create locks each person it names after its own rows (a removal's order),
    // and one who leaves in between is left out all the same (`againWithoutWhoLeft`).
    const active = await PmMemberRepository.activeUserIds(db, ctx, project.id, peopleNamed);
    return {
        today: cycleToday(),
        usableLabelIds: new Set(labels.map((l) => l.id)),
        activeMemberIds: active,
        liveFields: new Map(fields.map((f) => [f.id, { type: f.type, liveOptionIds: new Set(f.options.filter((o) => !o.archivedAt).map((o) => o.id)) }])),
        estimateUnit: estimateUnit ?? null,
    };
}

/** The people a template names (its assignee and person-field values), to check they are still members. */
export function peopleNamedBy(source: TemplateItemSource): string[] {
    const out = source.assigneeId ? [source.assigneeId] : [];
    for (const v of Object.values(source.customFields)) if (typeof v === 'string') out.push(v);
    return [...new Set(out)];
}

/** A live template of the project, or a 404; an archived one is a 409. */
export async function loadUsableTemplate(db: PrismaTx, ctx: RequestContext, projectId: string, templateId: string): Promise<WorkItemTemplateRow> {
    const row = await WorkItemTemplateRepository.getById(db, ctx, templateId);
    if (!row || row.projectId !== projectId) throw notFound('Template not found');
    if (row.archivedAt) throw new ConflictError(`The template ${row.name} is archived.`, { reason: 'TEMPLATE_ARCHIVED' });
    return row;
}

async function loadProject(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, projectId: string) {
    const project = await ProjectRepository.getVisible(db, ctx, v, projectId);
    if (!project) throw notFound('Project not found');
    return project;
}

async function loadTemplate(db: PrismaTx, ctx: RequestContext, projectId: string, id: string) {
    const row = await WorkItemTemplateRepository.getById(db, ctx, id);
    if (!row || row.projectId !== projectId) throw notFound('Template not found');
    return row;
}

function cleanName(raw: string): string {
    const name = sanitizePlainText(raw).replace(/[\r\n\t]+/g, ' ').trim();
    if (!name) throw badRequest('A template needs a name.');
    if (name.length > TEMPLATE_LIMITS.nameLength) throw badRequest(`A template name is at most ${TEMPLATE_LIMITS.nameLength} characters.`);
    return name;
}

function cleanTitle(raw: string): string {
    const title = sanitizePlainText(raw).trim();
    if (!title) throw badRequest('A template needs a title for its items.');
    return title;
}

function nameTaken(name: string): never {
    throw new ConflictError(`This project already has a template named ${name}.`, { reason: 'TEMPLATE_NAME_TAKEN' });
}

export interface ItemTemplateInput {
    name?: string;
    title?: string;
    /** An item-text document or a plain string; a template's tokens name nobody. */
    description?: ItemTextInput;
    typeId?: string | null;
    priority?: WorkItemPriority;
    labelIds?: string[];
    assigneeId?: string | null;
    dueInDays?: number | null;
    /** The new item's estimate (A19a), in the column of the project's team's unit. */
    estimatePoints?: number | null;
    estimateMinutes?: number | null;
    customFields?: Readonly<Record<string, unknown>>;
    subItems?: Array<{ title: string }>;
}

/** Check and clean what a save names, against the project as it is now. The assignee it has (`assigneeNow`) stays, also when they may not be chosen any more (8.1d): the form sends every field, and a new item leaves them out. */
async function checkedColumns(
    db: PrismaTx,
    ctx: RequestContext,
    project: { id: string; teamId: string },
    input: ItemTemplateInput,
    assigneeNow: string | null = null,
): Promise<{ data: Partial<WorkItemTemplateColumns>; labelIds?: string[] }> {
    const data: Partial<WorkItemTemplateColumns> = {};
    if (input.name !== undefined) data.name = cleanName(input.name);
    if (input.title !== undefined) data.title = cleanTitle(input.title);
    if (input.description !== undefined) {
        // A template records no mentions: its tokens stay text.
        const text = itemTextFromInput(input.description, { field: 'description', mentions: NO_MENTIONS });
        data.description = text?.plainText ?? null;
        data.descriptionJson = text?.json ?? null;
    }
    if (input.typeId !== undefined) {
        if (input.typeId) {
            const type = await WorkItemTypeRepository.getById(db, ctx, input.typeId);
            if (!type) throw notFound('Work item type not found');
            if (type.archivedAt) throw badRequest(`The type ${type.name} is archived.`);
        }
        data.typeId = input.typeId;
    }
    if (input.priority !== undefined) data.priority = input.priority;
    if (input.assigneeId !== undefined) {
        if (input.assigneeId) {
            // `FOR KEY SHARE`, after the template's own row: a member's removal
            // past its membership lock is waited for and the assignee refused;
            // one that comes later clears it again.
            const active = await PmMemberRepository.lockActiveUserIds(db, ctx, project.id, [input.assigneeId]);
            const stays = active.size > 0 || (input.assigneeId === assigneeNow && (await PmMemberRepository.lockMembers(db, ctx, [input.assigneeId])).size > 0);
            if (!stays) await refuseForSeat(db, ctx, [input.assigneeId], { reason: 'NOT_A_MEMBER' });
            if (!stays) throw badRequest('The assignee must be an active member who can see this project.', { reason: 'NOT_A_MEMBER' });
        }
        data.assigneeId = input.assigneeId;
    }
    if (input.dueInDays !== undefined) data.dueInDays = input.dueInDays;
    if (input.estimatePoints !== undefined || input.estimateMinutes !== undefined) {
        // One estimate per template, in the team's unit at the save: the other
        // column is cleared, so a template never carries a hidden one.
        const points = input.estimatePoints ?? null;
        const minutes = input.estimateMinutes ?? null;
        if (points !== null && minutes !== null) throw badRequest('Give the estimate in one unit.', { reason: 'ESTIMATE_UNIT' });
        const value = points ?? minutes;
        const patch = value === null ? {} : estimateWriteFor((await TeamRepository.estimateUnitOf(db, ctx, project.teamId)) ?? null, value, points !== null ? 'POINTS' : 'HOURS');
        data.estimatePoints = patch.estimatePoints ?? null;
        data.estimateMinutes = patch.estimateMinutes ?? null;
    }
    if (input.customFields !== undefined) {
        const values = await checkCustomFieldValues(db, ctx, project.id, input.customFields);
        data.customFieldValuesJson = Object.keys(values).length > 0 ? (values as Prisma.InputJsonValue) : Prisma.DbNull;
    }
    if (input.subItems !== undefined) {
        const subs = input.subItems.map((s) => ({ title: cleanTitle(s.title) }));
        data.subItemsJson = subs.length > 0 ? subs : Prisma.DbNull;
    }
    let labelIds: string[] | undefined;
    if (input.labelIds !== undefined) {
        labelIds = [...new Set(input.labelIds)];
        if (labelIds.length > 0) await assertLabelsUsable(db, ctx, labelIds, project.teamId);
    }
    return { data, labelIds };
}

// ─── Reads ────────────────────────────────────────────────────────────────

export async function listWorkItemTemplates(ctx: RequestContext, projectId: string, opts: { includeArchived?: boolean } = {}): Promise<WorkItemTemplateData[]> {
    await assertCanReadItemTemplates(ctx, projectId);
    return runInPmReadContext(ctx, async (db) => {
        const project = await loadProject(db, ctx, await visibleProjects(ctx, db), projectId);
        return (await WorkItemTemplateRepository.list(db, ctx, project.id, opts)).map(toWorkItemTemplateData);
    });
}

// ─── Writes ───────────────────────────────────────────────────────────────

export async function createWorkItemTemplate(
    ctx: RequestContext,
    projectId: string,
    input: ItemTemplateInput & { name: string; title: string },
): Promise<WorkItemTemplateData> {
    await assertCanManageItemTemplates(ctx, projectId);
    return runInPmContext(ctx, async (db) => {
        const project = await loadProject(db, ctx, await visibleProjects(ctx, db), projectId);
        assertProjectWritable(project);
        // The project row lock serialises template creates (the name and the order).
        await ProjectRepository.lock(db, ctx, project.id);
        const { data, labelIds } = await checkedColumns(db, ctx, project, input);
        if (await WorkItemTemplateRepository.nameTaken(db, ctx, project.id, data.name!)) nameTaken(data.name!);
        const sortKey = keyBetween(await WorkItemTemplateRepository.lastSortKey(db, ctx, project.id), null);
        const row = await WorkItemTemplateRepository.create(db, ctx, {
            name: data.name!,
            title: data.title!,
            description: data.description ?? null,
            descriptionJson: data.descriptionJson ?? null,
            typeId: data.typeId ?? null,
            priority: data.priority ?? 'NONE',
            assigneeId: data.assigneeId ?? null,
            dueInDays: data.dueInDays ?? null,
            estimatePoints: data.estimatePoints ?? null,
            estimateMinutes: data.estimateMinutes ?? null,
            customFieldValuesJson: data.customFieldValuesJson ?? Prisma.DbNull,
            subItemsJson: data.subItemsJson ?? Prisma.DbNull,
            projectId: project.id,
            sortKey,
            labelIds: labelIds ?? [],
        });
        const say = await auditWords(db, ctx, project.id);
        await logEvent(db, ctx, {
            action: 'ITEM_TEMPLATE_CREATED',
            entityType: 'WorkItemTemplate',
            entityId: row.id,
            details: `Created item template ${say(row.name)} in ${project.keyPrefix}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'WorkItemTemplate', operation: 'created', summary: 'ITEM_TEMPLATE_CREATED' },
            metadata: { projectId: project.id },
        });
        return toWorkItemTemplateData(row);
    });
}

export async function updateWorkItemTemplate(
    ctx: RequestContext,
    projectId: string,
    templateId: string,
    input: ItemTemplateInput & { archived?: boolean; position?: { afterId?: string; beforeId?: string } },
): Promise<WorkItemTemplateData> {
    await assertCanManageItemTemplates(ctx, templateId);
    return runInPmContext(ctx, async (db) => {
        const project = await loadProject(db, ctx, await visibleProjects(ctx, db), projectId);
        assertProjectWritable(project);
        await ProjectRepository.lock(db, ctx, project.id);
        // The template's row before any person it names (Islestone's issue #113).
        await WorkItemTemplateRepository.lock(db, ctx, templateId);
        const row = await loadTemplate(db, ctx, project.id, templateId);
        const { data, labelIds } = await checkedColumns(db, ctx, project, input, row.assigneeId);
        if (data.name !== undefined && data.name !== row.name && (await WorkItemTemplateRepository.nameTaken(db, ctx, project.id, data.name, row.id))) {
            nameTaken(data.name);
        }
        const extra: { sortKey?: string; archivedAt?: Date | null } = {};
        if (input.archived !== undefined && input.archived !== (row.archivedAt !== null)) extra.archivedAt = input.archived ? new Date() : null;
        if (input.position) {
            const anchorId = (input.position.afterId ?? input.position.beforeId)!;
            if (anchorId === row.id) throw badRequest('A template cannot be placed next to itself.');
            const anchor = await WorkItemTemplateRepository.getById(db, ctx, anchorId);
            if (!anchor || anchor.projectId !== project.id) throw badRequest('The position names a template that is not in this project.');
            const side = input.position.afterId ? 'after' : 'before';
            const neighbour = await WorkItemTemplateRepository.neighbour(db, ctx, project.id, anchor, side, row.id);
            extra.sortKey = side === 'after' ? keyBetween(anchor.sortKey, neighbour?.sortKey ?? null) : keyBetween(neighbour?.sortKey ?? null, anchor.sortKey);
        }
        // The document and its projection are one field, named `description`.
        const changedFields = [...Object.keys(data).filter((k) => k !== 'descriptionJson'), ...Object.keys(extra), ...(labelIds !== undefined ? ['labelIds'] : [])];
        if (changedFields.length > 0) {
            await WorkItemTemplateRepository.update(db, ctx, row.id, { ...data, ...extra }, labelIds);
            const action =
                changedFields.length === 1 && extra.archivedAt !== undefined
                    ? extra.archivedAt
                        ? 'ITEM_TEMPLATE_ARCHIVED'
                        : 'ITEM_TEMPLATE_RESTORED'
                    : 'ITEM_TEMPLATE_UPDATED';
            const say = await auditWords(db, ctx, project.id);
            await logEvent(db, ctx, {
                action,
                entityType: 'WorkItemTemplate',
                entityId: row.id,
                // Field names only, never the description's text.
                details: `Changed item template ${say(data.name ?? row.name)} in ${project.keyPrefix}`,
                detailsJson: { category: 'entity_lifecycle', entityName: 'WorkItemTemplate', operation: 'updated', changedFields },
                metadata: { projectId: project.id, changedFields },
            });
        }
        return toWorkItemTemplateData((await WorkItemTemplateRepository.getById(db, ctx, row.id))!);
    });
}

export async function deleteWorkItemTemplate(ctx: RequestContext, projectId: string, templateId: string): Promise<{ deleted: true }> {
    await assertCanManageItemTemplates(ctx, templateId);
    return runInPmContext(ctx, async (db) => {
        const project = await loadProject(db, ctx, await visibleProjects(ctx, db), projectId);
        assertProjectWritable(project);
        const row = await loadTemplate(db, ctx, project.id, templateId);
        await WorkItemTemplateRepository.delete(db, ctx, row.id);
        const say = await auditWords(db, ctx, project.id);
        await logEvent(db, ctx, {
            action: 'ITEM_TEMPLATE_DELETED',
            entityType: 'WorkItemTemplate',
            entityId: row.id,
            details: `Deleted item template ${say(row.name)} in ${project.keyPrefix}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'WorkItemTemplate', operation: 'deleted', summary: 'ITEM_TEMPLATE_DELETED' },
            metadata: { projectId: project.id },
        });
        return { deleted: true as const };
    });
}
