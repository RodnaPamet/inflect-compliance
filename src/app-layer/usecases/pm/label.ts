/**
 * The PM module's labels: workspace labels, or labels limited to one team
 * (Islestone module A2; Islestone's `label.ts`, same licensor).
 *
 * Deleting a label marks it "being deleted" first, so a concurrent attach is
 * refused with 409, then detaches it from its items in batches, increasing
 * each item's version (a label is part of what an item shows), then deletes
 * it (Kaneo's resumable label deletion; pattern only, as Islestone recorded).
 */
import { logEvent } from '@/app-layer/events/audit';
import type { RequestContext } from '@/app-layer/types';
import { keyBetween } from '@/app-layer/domain/pm/fractional-index';
import { assertCanManageWorkConfig, assertCanReadWorkConfig } from '@/app-layer/policies/pm/work-config';
import { LabelRepository } from '@/app-layer/repositories/pm/LabelRepository';
import { TeamRepository } from '@/app-layer/repositories/pm/TeamRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import { ConflictError, badRequest, notFound } from '@/lib/errors/types';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { sanitizePlainText } from '@/lib/security/sanitize';

export async function listLabels(ctx: RequestContext, opts: { teamId?: string } = {}) {
    await assertCanReadWorkConfig(ctx);
    return runInPmReadContext(ctx, (db) => LabelRepository.list(db, ctx, opts));
}

export async function createLabel(ctx: RequestContext, input: { name: string; teamId?: string | null; color?: string | null }) {
    await assertCanManageWorkConfig(ctx);
    const name = sanitizePlainText(input.name).trim();
    if (!name) throw badRequest('A label needs a name.');
    const teamId = input.teamId ?? null;
    return runInPmContext(ctx, async (db) => {
        if (teamId && !(await TeamRepository.getById(db, ctx, teamId))) throw notFound('Team not found');
        if (await LabelRepository.nameTaken(db, ctx, teamId, name)) {
            throw new ConflictError(`A label named ${name} already exists here.`, { reason: 'LABEL_NAME_TAKEN' });
        }
        const sortKey = keyBetween(await LabelRepository.lastSortKey(db, ctx), null);
        const label = await LabelRepository.create(db, ctx, { teamId, name, color: input.color ?? null, sortKey });
        await logEvent(db, ctx, {
            action: 'LABEL_CREATED',
            entityType: 'Label',
            entityId: label.id,
            details: `Created label ${name}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'Label', operation: 'created' },
            metadata: { teamId },
        });
        return label;
    });
}

export async function updateLabel(ctx: RequestContext, labelId: string, input: { name?: string; color?: string | null }) {
    await assertCanManageWorkConfig(ctx);
    return runInPmContext(ctx, async (db) => {
        const label = await LabelRepository.getById(db, ctx, labelId);
        if (!label || label.deletionStartedAt) throw notFound('Label not found');
        const data: { name?: string; color?: string | null } = {};
        if (input.name !== undefined) {
            data.name = sanitizePlainText(input.name).trim();
            if (!data.name) throw badRequest('A label needs a name.');
            if (await LabelRepository.nameTaken(db, ctx, label.teamId, data.name, labelId)) {
                throw new ConflictError(`A label named ${data.name} already exists here.`, { reason: 'LABEL_NAME_TAKEN' });
            }
        }
        if (input.color !== undefined) data.color = input.color;
        if (Object.keys(data).length === 0) return label;
        await LabelRepository.update(db, ctx, labelId, data);
        await logEvent(db, ctx, {
            action: 'LABEL_UPDATED',
            entityType: 'Label',
            entityId: labelId,
            details: `Updated label ${label.name}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'Label', operation: 'updated', changedFields: Object.keys(data) },
        });
        return LabelRepository.getById(db, ctx, labelId);
    });
}

export async function deleteLabel(ctx: RequestContext, labelId: string) {
    await assertCanManageWorkConfig(ctx);
    return runInPmContext(ctx, async (db) => {
        const label = await LabelRepository.getById(db, ctx, labelId);
        if (!label) throw notFound('Label not found');
        await LabelRepository.markDeleting(db, ctx, labelId);
        let detached = 0;
        for (;;) {
            // guardrail-allow: n+1 — a batched drain: each pass reads one bounded batch and deletes it.
            const ids = await LabelRepository.attachedItemIds(db, ctx, labelId);
            if (ids.length === 0) break;
            // The batch locked in id order (batches ascend, so the whole drain does too), then detached and bumped.
            const locked = await WorkItemRepository.lockForWrite(db, ctx, ids);
            await LabelRepository.detachFrom(db, ctx, labelId, ids);
            await WorkItemRepository.bumpVersion(db, ctx, locked);
            detached += ids.length;
        }
        await LabelRepository.delete(db, ctx, labelId);
        await logEvent(db, ctx, {
            action: 'LABEL_DELETED',
            entityType: 'Label',
            entityId: labelId,
            details: `Deleted label ${label.name}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'Label', operation: 'deleted' },
            metadata: { detachedFrom: detached },
        });
        return { deleted: true, detachedFrom: detached };
    });
}
