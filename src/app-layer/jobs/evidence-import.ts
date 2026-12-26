/**
 * evidence-import: unpack one ZIP into evidence. The work is
 * `services/archive-import.ts`; this wraps it in the job runner's request
 * context and span.
 */
import { runJob } from '@/lib/observability/job-runner';
import { withTenantDb } from '@/lib/db-context';
import { runArchiveImport, type ArchiveImportRun } from '@/app-layer/services/archive-import';
import { isLargeArchive } from '@/app-layer/services/archive-import-kind';
import { claimUnheldFiles, releaseClaimedFiles } from '@/app-layer/services/stored-file-release';
import type { EvidenceArchiveDetails } from '@/app-layer/schemas/stored-upload.schemas';
import type { EvidenceImportPayload } from './types';

/** What a job queued before imports had rows (2026-12) says instead of naming one. */
interface QueuedWithoutImport {
    initiatedByUserId?: string;
    apiKeyId?: string;
    stagingFileRecordId?: string;
    controlId?: string | null;
    retentionUntilIso?: string | null;
    category?: string | null;
    folder?: string | null;
}

export function runEvidenceImport(payload: EvidenceImportPayload & QueuedWithoutImport, neverRanBefore = false): Promise<ArchiveImportRun> {
    const { tenantId, stagingFileRecordId } = payload;
    return runJob('evidence-import', async () => {
        const importId = payload.importId ?? (await importOfQueued(payload, neverRanBefore));
        if (importId) return runArchiveImport({ tenantId, importId });
        const claim = await withTenantDb(tenantId, (db) => claimUnheldFiles(db, { tenantId, fileRecordIds: [stagingFileRecordId] }));
        await releaseClaimedFiles(claim);
        return { outcome: 'NOT_RUNNING', entries: 0, imported: 0, leftOut: 0 };
    }, { tenantId });
}

/**
 * The import of a job queued without one, made when no worker had the job yet.
 * `null` when one had: how far it came is not known, so its archive is not begun
 * again, which would add its files twice.
 */
async function importOfQueued(queued: Omit<EvidenceImportPayload, 'importId'> & QueuedWithoutImport, neverRanBefore: boolean): Promise<string | null> {
    const { tenantId, stagingFileRecordId: archiveFileRecordId, initiatedByUserId, apiKeyId } = queued;
    if (!archiveFileRecordId) return null;
    return withTenantDb(tenantId, async (db) => {
        const made = await db.archiveImport.findFirst({ where: { tenantId, archiveFileRecordId }, select: { id: true } });
        if (made || !neverRanBefore) return made?.id ?? null;
        const archive = await db.fileRecord.findFirst({ where: { id: archiveFileRecordId, tenantId, status: 'STORED' }, select: { originalName: true, sizeBytes: true } });
        const starter = await db.user.findFirst({ where: { id: initiatedByUserId ?? '' }, select: { id: true } });
        if (!archive || !starter) return null;
        const options: EvidenceArchiveDetails = {
            controlId: queued.controlId ?? undefined, category: queued.category ?? undefined, folder: queued.folder ?? undefined,
            retentionUntil: queued.retentionUntilIso ?? undefined,
        };
        const { id } = await db.archiveImport.create({
            data: {
                tenantId, importKind: 'EVIDENCE', startedByUserId: starter.id, apiKeyId: apiKeyId ?? null, archiveFileRecordId,
                archiveName: archive.originalName, importOptions: JSON.stringify(options), isLarge: isLargeArchive({ packedBytes: archive.sizeBytes }),
            },
            select: { id: true },
        });
        return id;
    });
}
