/**
 * Shared Soft-Delete Operations Module
 *
 * Provides generic restoreEntity, purgeEntity functions for all soft-deletable models.
 * Avoids duplication across entity-specific usecase files.
 */
import { RequestContext } from '../types';
import { assertCanAdmin } from '../policies/common';
import { logEvent } from '../events/audit';
import { runInTenantContext } from '@/lib/db-context';
import { notFound } from '@/lib/errors/types';
import { withDeleted } from '@/lib/soft-delete';
import {
    getRestoreValidator,
    type RestorableModel,
} from '../domain/restore-validators';
import { claimUnheldFiles, releaseClaimedFiles, type FileClaim } from '../services/stored-file-release';
import { deleteKnowledgeOfPurgedRow } from '../services/knowledge-purge';

/** Minimal delegate interface for dynamic model access by string key */
interface ModelDelegate {
    findFirst(args: object): Promise<{ id: string; tenantId: string; deletedAt: Date | null; fileRecordId?: string | null } | null>;
    update(args: object): Promise<unknown>;
}

type SoftDeletableModel =
    | 'Asset' | 'Risk' | 'Control' | 'Evidence' | 'Policy'
    | 'Vendor' | 'FileRecord' | 'Task' | 'Finding'
    | 'Audit' | 'AuditCycle' | 'AuditPack';

/**
 * Restore a soft-deleted entity (set deletedAt = null).
 * ADMIN only.
 */
export async function restoreEntity(
    ctx: RequestContext,
    model: SoftDeletableModel,
    id: string,
) {
    assertCanAdmin(ctx);

    return runInTenantContext(ctx, async (db) => {
        // We need to find the record including deleted ones
        const delegate = (db as unknown as Record<string, ModelDelegate>)[model.charAt(0).toLowerCase() + model.slice(1)];

        // Find the record (including deleted, using withDeleted pattern)
        const record = await delegate.findFirst(withDeleted({
            where: { id, tenantId: ctx.tenantId },
        }));
        if (!record) throw notFound(`${model} not found`);
        if (!record.deletedAt) throw notFound(`${model} is not deleted`);

        // Audit Coherence S10 (2026-05-24) — entity-specific
        // precondition gate. Refuses restore that would create an
        // orphan (parent deleted) or violate an immutability
        // contract (e.g. AuditPack under a CLOSED cycle).
        const validator = getRestoreValidator(model as RestorableModel);
        await validator(ctx, db, record);

        // Restore: set deletedAt and deletedByUserId to null
        const restored = await delegate.update({
            where: { id },
            data: { deletedAt: null, deletedByUserId: null },
        });

        await logEvent(db, ctx, {
            action: 'ENTITY_RESTORED',
            entityType: model,
            entityId: id,
            details: `${model} restored from soft-delete`,
            detailsJson: {
                category: 'entity_lifecycle',
                entityName: model,
                operation: 'restored',
                before: { deletedAt: record.deletedAt.toISOString() },
                summary: `${model} restored from soft-delete`,
            },
            metadata: { previousDeletedAt: record.deletedAt },
        });

        return restored;
    });
}

/**
 * Permanently purge a soft-deleted entity (hard delete).
 * ADMIN only. Record must already be soft-deleted before purge.
 */
export async function purgeEntity(
    ctx: RequestContext,
    // A file is never purged by itself: it goes when its last holder does.
    model: Exclude<SoftDeletableModel, 'FileRecord'>,
    id: string,
) {
    assertCanAdmin(ctx);

    const files = await runInTenantContext(ctx, async (db): Promise<FileClaim | null> => {
        const delegate = (db as unknown as Record<string, ModelDelegate>)[model.charAt(0).toLowerCase() + model.slice(1)];

        // Find the record (including deleted)
        const record = await delegate.findFirst(withDeleted({
            where: { id, tenantId: ctx.tenantId },
        }));
        if (!record) throw notFound(`${model} not found`);
        if (!record.deletedAt) {
            throw notFound(`${model} must be soft-deleted before purging`);
        }

        // The row's knowledge chunks, which name it polymorphically and so
        // leave with no FK (services/knowledge-purge.ts). Before the DELETE: a
        // policy's versions cascade away with it and could not be named after.
        await deleteKnowledgeOfPurgedRow(db, model, ctx.tenantId, id);

        // Hard delete: use $executeRawUnsafe to bypass the soft-delete middleware
        await db.$executeRawUnsafe(
            `DELETE FROM "${model}" WHERE "id" = $1 AND "tenantId" = $2`,
            id,
            ctx.tenantId,
        );

        // Evidence is the one model here with a stored file. The file is only
        // claimed in this transaction; its bytes go after the commit.
        const claim = model === 'Evidence'
            ? await claimUnheldFiles(db, {
                tenantId: ctx.tenantId,
                fileRecordIds: [record.fileRecordId],
                removing: { Evidence: [id] },
                deletedByUserId: ctx.userId,
            })
            : null;

        await logEvent(db, ctx, {
            action: 'ENTITY_PURGED',
            entityType: model,
            entityId: id,
            details: `${model} permanently purged`,
            detailsJson: {
                category: 'data_lifecycle',
                operation: 'purged',
                model,
                reason: 'Manual purge via admin action',
                // What was decided about the file. That its bytes are gone is
                // the file's own DATA_PURGED row, written once they are.
                ...(claim ? { files: { released: claim.claimed.length, held: claim.held } } : {}),
            },
        });

        return claim;
    });
    if (files) await releaseClaimedFiles(files);

    return { success: true, purged: true };
}
