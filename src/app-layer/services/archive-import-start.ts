/**
 * Beginning a ZIP import: the row that names the stored archive, and the job
 * that works through it.
 *
 * @module app-layer/services/archive-import-start
 */
import type { ArchiveImport } from '@prisma/client';
import { env } from '@/env';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { failureCode } from '@/lib/errors/failure-code';
import { ConflictError } from '@/lib/errors/types';
import { logger } from '@/lib/observability/logger';
import { enqueue } from '../jobs/queue';
import { FileRepository } from '../repositories/FileRepository';
import type { EvidenceArchiveDetails } from '../schemas/stored-upload.schemas';
import type { RequestContext } from '../types';
import { unpackJobId } from '../usecases/nis2-external-assessment';
import { isLargeArchive } from './archive-import-kind';
import type { StoredBytes } from './written-file';

/** Imports a person may have unfinished. Each one that waits makes the others ask for their turn less often. */
const MAX_UNFINISHED_IMPORTS = 10;

/** Asked before an archive is stored, and before the first piece of one is sent. */
export async function assertMayStartImport(ctx: RequestContext): Promise<void> {
    const unfinished = await runInTenantContext(ctx, (db) => db.archiveImport.count({
        where: { tenantId: ctx.tenantId, startedByUserId: ctx.userId, importKind: 'EVIDENCE', endedAt: null },
    }));
    if (unfinished >= MAX_UNFINISHED_IMPORTS) {
        throw new ConflictError('You already have ten unfinished ZIP imports. Try again when some of them have finished.', { reason: 'TOO_MANY_IMPORTS' });
    }
}

/** Name a stored archive and its import, in the caller's transaction. The caller has asked who may, and asks for the job after the commit. */
export async function recordEvidenceArchiveInTx(db: PrismaTx, ctx: RequestContext, stored: StoredBytes, options: EvidenceArchiveDetails): Promise<ArchiveImport> {
    // A record of its own, whatever else holds the same bytes: the import removes it when it ends.
    const file = await FileRepository.createPending(db, ctx, { ...stored, bucket: env.S3_BUCKET || null, domain: 'temp' });
    await FileRepository.markStored(db, ctx, file.id);
    return db.archiveImport.create({
        data: {
            tenantId: ctx.tenantId, importKind: 'EVIDENCE', startedByUserId: ctx.userId, apiKeyId: ctx.apiKeyId ?? null,
            archiveFileRecordId: file.id, archiveName: stored.originalName, importOptions: JSON.stringify(options),
            isLarge: isLargeArchive({ packedBytes: stored.sizeBytes }),
        },
    });
}

/** The import's own job, so a second ask while one waits or runs adds none. */
function importJobId(id: string): string {
    return `evidence-import-${id}`;
}

/**
 * Queue the import's job, one at a time per import. A queue that cannot be
 * reached loses nothing: the next look at the import, or the daily sweep, asks
 * again.
 */
export async function askToImport({ id, tenantId, importKind, targetId }: Pick<ArchiveImport, 'id' | 'tenantId' | 'importKind' | 'targetId'>): Promise<void> {
    try {
        if (importKind === 'NIS2_EXTERNAL') {
            await enqueue('nis2-external-unpack', { tenantId, archiveId: targetId! }, { jobId: unpackJobId(targetId!) });
        } else {
            await enqueue('evidence-import', { tenantId, importId: id }, { jobId: importJobId(id) });
        }
    } catch (err) {
        logger.warn('A ZIP import could not be queued', { component: 'archive-import', importId: id, code: failureCode(err) });
    }
}
