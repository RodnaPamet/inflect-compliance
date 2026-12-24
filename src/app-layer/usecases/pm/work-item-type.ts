/**
 * The PM module's work item types (Islestone module A2; Islestone's
 * `work-item-type.ts`, same licensor). A workspace is seeded with Feature, Bug
 * and Chore the first time it creates a team or a project, so every workspace
 * gets them without a hook into workspace creation. An archived type is
 * refused for new items and kept on existing ones. The Question preset
 * (`addQuestionType`, A10c) makes a type and its field set in one
 * transaction; it is offered, never seeded.
 */
import { logEvent } from '@/app-layer/events/audit';
import type { RequestContext } from '@/app-layer/types';
import { keyBetween, keysBetween } from '@/app-layer/domain/pm/fractional-index';
import { DEFAULT_WORK_ITEM_TYPES } from '@/app-layer/domain/pm/workflow-state';
import { assertCanManageWorkConfig, assertCanReadWorkConfig } from '@/app-layer/policies/pm/work-config';
import { FieldSetRepository } from '@/app-layer/repositories/pm/FieldSetRepository';
import { WorkItemTypeRepository } from '@/app-layer/repositories/pm/WorkItemTypeRepository';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError, badRequest, notFound } from '@/lib/errors/types';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { defaultRequirement } from '@/lib/pm/work-items/field-sets';
import { QUESTION_TYPE_PRESET } from '@/lib/pm/work-items/question-preset';
import { sanitizePlainText } from '@/lib/security/sanitize';

import { placeAmong, type Position } from './placement';

const typeNameTaken = (name: string) =>
    new ConflictError(`A type named ${name} already exists. Give it another name.`, { reason: 'TYPE_NAME_TAKEN' });

/** Seed the default types when the workspace has none (idempotent). */
export async function ensureDefaultWorkItemTypes(db: PrismaTx, ctx: RequestContext): Promise<void> {
    if ((await WorkItemTypeRepository.count(db, ctx)) > 0) return;
    const keys = keysBetween(null, null, DEFAULT_WORK_ITEM_TYPES.length);
    await WorkItemTypeRepository.createMany(
        db,
        ctx,
        DEFAULT_WORK_ITEM_TYPES.map((name, i) => ({ name, sortKey: keys[i]! })),
    );
}

export async function listWorkItemTypes(ctx: RequestContext, opts: { includeArchived?: boolean } = {}) {
    await assertCanReadWorkConfig(ctx);
    return runInPmReadContext(ctx, (db) => WorkItemTypeRepository.list(db, ctx, opts));
}

export async function createWorkItemType(ctx: RequestContext, input: { name: string; icon?: string | null; color?: string | null }) {
    await assertCanManageWorkConfig(ctx);
    const name = sanitizePlainText(input.name).trim();
    if (!name) throw badRequest('A type needs a name.');
    return runInPmContext(ctx, async (db) => {
        if (await WorkItemTypeRepository.nameTaken(db, ctx, name)) throw typeNameTaken(name);
        const sortKey = keyBetween(await WorkItemTypeRepository.lastSortKey(db, ctx), null);
        const type = await WorkItemTypeRepository.create(db, ctx, { name, icon: input.icon ?? null, color: input.color ?? null, sortKey });
        await logEvent(db, ctx, {
            action: 'WORK_ITEM_TYPE_CREATED',
            entityType: 'WorkItemType',
            entityId: type.id,
            details: `Created work item type ${name}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'WorkItemType', operation: 'created' },
        });
        return type;
    });
}

/**
 * "Add the Question type" (A10c; Islestone's owner decision 116): a type,
 * named Question unless the administrator gives another name, with its field
 * set (due date and waiting on required, the answer shown), in one
 * transaction. A name already taken is a 409 `TYPE_NAME_TAKEN`. The type is an
 * ordinary one afterwards.
 */
export async function addQuestionType(ctx: RequestContext, input: { name?: string } = {}) {
    await assertCanManageWorkConfig(ctx);
    const name = sanitizePlainText(input.name ?? QUESTION_TYPE_PRESET.name).trim();
    if (!name) throw badRequest('A type needs a name.');
    return runInPmContext(ctx, async (db) => {
        if (await WorkItemTypeRepository.nameTaken(db, ctx, name)) throw typeNameTaken(name);
        const sortKey = keyBetween(await WorkItemTypeRepository.lastSortKey(db, ctx), null);
        const type = await WorkItemTypeRepository.create(db, ctx, { name, icon: null, color: null, sortKey });
        await logEvent(db, ctx, {
            action: 'WORK_ITEM_TYPE_CREATED',
            entityType: 'WorkItemType',
            entityId: type.id,
            details: `Created work item type ${name} from the Question preset`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'WorkItemType', operation: 'created' },
            metadata: { preset: 'question' },
        });
        for (const { field, requirement } of QUESTION_TYPE_PRESET.fields) {
            // guardrail-allow: n+1 — the preset's three rules, each a delete then an insert.
            await FieldSetRepository.setBuiltIn(db, ctx, type.id, field, requirement === defaultRequirement(field) ? null : requirement);
            await logEvent(db, ctx, {
                action: 'WORK_ITEM_TYPE_FIELD_SET',
                entityType: 'WorkItemType',
                entityId: type.id,
                details: `Set ${field} to ${requirement} for the type ${name}`,
                detailsJson: { category: 'entity_lifecycle', entityName: 'WorkItemTypeField', operation: 'updated', changedFields: ['requirement'] },
                metadata: { field, requirement, preset: 'question' },
            });
        }
        return type;
    });
}

export async function updateWorkItemType(
    ctx: RequestContext,
    typeId: string,
    input: { name?: string; icon?: string | null; color?: string | null; archived?: boolean; position?: Position },
) {
    await assertCanManageWorkConfig(ctx);
    return runInPmContext(ctx, async (db) => {
        const type = await WorkItemTypeRepository.getById(db, ctx, typeId);
        if (!type) throw notFound('Work item type not found');
        const data: { name?: string; icon?: string | null; color?: string | null; sortKey?: string; archivedAt?: Date | null } = {};
        if (input.name !== undefined) {
            data.name = sanitizePlainText(input.name).trim();
            if (!data.name) throw badRequest('A type needs a name.');
            if (await WorkItemTypeRepository.nameTaken(db, ctx, data.name, typeId)) throw typeNameTaken(data.name);
        }
        if (input.icon !== undefined) data.icon = input.icon;
        if (input.color !== undefined) data.color = input.color;
        if (input.archived === true && !type.archivedAt) data.archivedAt = new Date();
        if (input.archived === false && type.archivedAt) data.archivedAt = null;
        if (input.position && (input.position.afterId || input.position.beforeId)) {
            const others = (await WorkItemTypeRepository.list(db, ctx, { includeArchived: true })).filter((t) => t.id !== typeId);
            data.sortKey = placeAmong(others, input.position, 'The position names an unknown type.');
        }
        const changed = Object.keys(data);
        if (changed.length === 0) return type;
        await WorkItemTypeRepository.update(db, ctx, typeId, data);
        await logEvent(db, ctx, {
            action: 'WORK_ITEM_TYPE_UPDATED',
            entityType: 'WorkItemType',
            entityId: typeId,
            details: `Updated work item type ${type.name}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'WorkItemType', operation: 'updated', changedFields: changed },
        });
        return WorkItemTypeRepository.getById(db, ctx, typeId);
    });
}
