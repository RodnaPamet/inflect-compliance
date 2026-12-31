/**
 * The ONE projection from a template to a work item's create input
 * (Islestone module A7c; Islestone's `domain/work-item-template.ts`, same
 * licensor, without the goal, which arrives with goals, A16; the estimate
 * joined with A19a). Every caller that makes an item from a template goes through
 * `templateToCreateInput`: a create with `templateId` and, from A7c2, a
 * project template's starter items.
 *
 * Pure. The request body wins over the template for every field it names.
 * What no longer fits the project is skipped and named in `skipped`, never
 * silently dropped: a label the item cannot carry, an assignee who is no
 * longer an active member, a field or option that is archived or gone, an
 * estimate in another unit than the team's.
 */
import type { CustomFieldType, WorkItemPriority } from '@prisma/client';

import type { ItemTextDocument } from '@/lib/pm/item-text';

import { addDays, dayKey } from './cycle';

/**
 * A description as a template or a request carries it: an item-text
 * document, a plain string, or nothing. The create converts and validates it.
 */
export type TemplateItemText = string | ItemTextDocument | Readonly<Record<string, unknown>> | null;

/** A sub-item a source brings along. */
export interface TemplateSubItem {
    title: string;
    /** It copies an item whose words came from outside (6.3e2). */
    fromOutside?: boolean;
}

/** What a template (or a starter item) says a new item should be. */
export interface TemplateItemSource {
    templateId: string | null;
    title: string;
    description: TemplateItemText;
    typeId: string | null;
    priority: WorkItemPriority;
    labelIds: readonly string[];
    assigneeId: string | null;
    dueInDays: number | null;
    /** The estimate's two columns (A19a; Islestone's decision 258): an item template's, a starter item's or a repeat source's. */
    estimatePoints?: number | null;
    estimateMinutes?: number | null;
    milestoneId?: string | null;
    /** The goal the source names (A16b): a repeat source's only; no template carries one. */
    goalId?: string | null;
    customFields: Readonly<Record<string, unknown>>;
    subItems: ReadonlyArray<TemplateSubItem>;
}

/** The fields of a create a request may name, each overriding the template's. */
export interface TemplateOverrides {
    title?: string;
    description?: TemplateItemText;
    typeId?: string;
    priority?: WorkItemPriority;
    labelIds?: string[];
    assigneeId?: string | null;
    dueDate?: string | null;
    milestoneId?: string | null;
    estimatePoints?: number | null;
    estimateMinutes?: number | null;
    customFields?: Readonly<Record<string, unknown>>;
}

/** The project as it is when the template is used. */
export interface TemplateUseContext {
    /** Today, date-only. */
    today: Date;
    /** Labels an item of the project may carry (live, the workspace's or its team's). */
    usableLabelIds: ReadonlySet<string>;
    /** Active members' user ids among the people the template names. */
    activeMemberIds: ReadonlySet<string>;
    /** The project's live (not archived) fields, with their live options. */
    liveFields: ReadonlyMap<string, { type: CustomFieldType; liveOptionIds: ReadonlySet<string> }>;
    /**
     * The project's team's estimate unit now (A19a): the copy keeps the
     * source's estimate in that unit's column only; `null` (the team does not
     * estimate) or a value only in the other column is skipped as
     * `estimate:unit`. Absent: treated as `null`.
     */
    estimateUnit?: 'POINTS' | 'HOURS' | null;
    /**
     * The source's goal as it is now (A16b): `live`, `archived`, or
     * `unreadable` (the person the copy is made as may not read goals); a goal
     * not in the map is deleted or gone. Only a repeat's source names a goal.
     */
    goalStates?: ReadonlyMap<string, 'live' | 'archived' | 'unreadable'>;
}

export interface TemplateProjection {
    title: string;
    description: TemplateItemText;
    typeId: string | null;
    priority: WorkItemPriority;
    labelIds: string[];
    assigneeId: string | null;
    dueDate: string | null;
    milestoneId: string | null;
    goalId: string | null;
    /** At most one is set, unless the request named both: the column of the team's current unit. */
    estimatePoints: number | null;
    estimateMinutes: number | null;
    customFields: Record<string, unknown>;
    subItems: TemplateSubItem[];
    /** What the template held that the project no longer takes (`label:<id>`, `assignee:<id>`, `field:<id>`, `goal:<why>`, `estimate:unit`). */
    skipped: string[];
}

function projectFieldValue(
    field: { type: CustomFieldType; liveOptionIds: ReadonlySet<string> },
    value: unknown,
    activeMemberIds: ReadonlySet<string>,
): { keep: boolean; value: unknown } {
    if (field.type === 'SELECT') return { keep: typeof value === 'string' && field.liveOptionIds.has(value), value };
    if (field.type === 'MULTI_SELECT') {
        if (!Array.isArray(value)) return { keep: false, value };
        const live = value.filter((v): v is string => typeof v === 'string' && field.liveOptionIds.has(v));
        return { keep: live.length > 0 && live.length === value.length, value: live };
    }
    if (field.type === 'PERSON') return { keep: typeof value === 'string' && activeMemberIds.has(value), value };
    return { keep: value !== null && value !== undefined, value };
}

export function templateToCreateInput(source: TemplateItemSource, body: TemplateOverrides, use: TemplateUseContext): TemplateProjection {
    const skipped: string[] = [];

    let labelIds: string[];
    if (body.labelIds !== undefined) labelIds = [...body.labelIds];
    else {
        labelIds = [];
        for (const id of source.labelIds) {
            if (use.usableLabelIds.has(id)) labelIds.push(id);
            else skipped.push(`label:${id}`);
        }
    }

    let assigneeId: string | null;
    if (body.assigneeId !== undefined) assigneeId = body.assigneeId;
    else if (source.assigneeId && !use.activeMemberIds.has(source.assigneeId)) {
        skipped.push(`assignee:${source.assigneeId}`);
        assigneeId = null;
    } else assigneeId = source.assigneeId;

    const customFields: Record<string, unknown> = {};
    for (const [fieldId, value] of Object.entries(source.customFields)) {
        if (body.customFields && fieldId in body.customFields) continue;
        const field = use.liveFields.get(fieldId);
        const projected = field ? projectFieldValue(field, value, use.activeMemberIds) : { keep: false, value };
        if (projected.keep) customFields[fieldId] = projected.value;
        else skipped.push(`field:${fieldId}`);
    }
    Object.assign(customFields, body.customFields ?? {});

    // A goal no longer linkable is skipped and named, never a refusal (A16b):
    // `goal:deleted`, `goal:archived`, `goal:unreadable`.
    let goalId: string | null = null;
    if (source.goalId) {
        const state = use.goalStates?.get(source.goalId);
        if (state === 'live') goalId = source.goalId;
        else skipped.push(`goal:${state ?? 'deleted'}`);
    }

    // The estimate (A19a; Islestone's decision 258): the request's wins; else
    // the source's value in the column of the team's CURRENT unit. A source
    // whose only value is in the other column (or a team that does not
    // estimate) is skipped and named; a hidden value beside a counted one was
    // not the source's estimate and is not copied.
    let estimatePoints: number | null = null;
    let estimateMinutes: number | null = null;
    if (body.estimatePoints !== undefined || body.estimateMinutes !== undefined) {
        estimatePoints = body.estimatePoints ?? null;
        estimateMinutes = body.estimateMinutes ?? null;
    } else {
        const unit = use.estimateUnit ?? null;
        const points = source.estimatePoints ?? null;
        const minutes = source.estimateMinutes ?? null;
        if (unit === 'POINTS' && points !== null) estimatePoints = points;
        else if (unit === 'HOURS' && minutes !== null) estimateMinutes = minutes;
        else if (points !== null || minutes !== null) skipped.push('estimate:unit');
    }

    const dueDate = body.dueDate !== undefined ? body.dueDate : source.dueInDays !== null ? dayKey(addDays(use.today, source.dueInDays)) : null;

    return {
        title: body.title ?? source.title,
        description: body.description !== undefined ? body.description : source.description,
        typeId: body.typeId ?? source.typeId,
        priority: body.priority ?? source.priority,
        labelIds,
        assigneeId,
        dueDate,
        milestoneId: body.milestoneId !== undefined ? body.milestoneId : (source.milestoneId ?? null),
        goalId,
        estimatePoints,
        estimateMinutes,
        customFields,
        subItems: source.subItems.map((s) => ({ title: s.title, ...(s.fromOutside === undefined ? {} : { fromOutside: s.fromOutside }) })),
        skipped,
    };
}
