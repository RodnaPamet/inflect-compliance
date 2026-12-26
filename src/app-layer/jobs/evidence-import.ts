/**
 * evidence-import: unpack one ZIP into evidence. The work is
 * `services/archive-import.ts`; this wraps it in the job runner's request
 * context and span.
 */
import { runJob } from '@/lib/observability/job-runner';
import { withTenantDb } from '@/lib/db-context';
import { runArchiveImport, type ArchiveImportRun } from '@/app-layer/services/archive-import';
import { claimUnheldFiles, releaseClaimedFiles } from '@/app-layer/services/stored-file-release';
import type { EvidenceImportPayload } from './types';

/** What a job queued before imports had rows names instead (2026-12). */
interface QueuedWithoutImport {
    stagingFileRecordId?: string;
}

export function runEvidenceImport(payload: EvidenceImportPayload & QueuedWithoutImport): Promise<ArchiveImportRun> {
    const { tenantId, importId, stagingFileRecordId } = payload;
    return runJob('evidence-import', async () => {
        if (importId) return runArchiveImport({ tenantId, importId });
        // How far it had come is not known, so it is not begun again: that would add its files twice.
        const claim = await withTenantDb(tenantId, (db) => claimUnheldFiles(db, { tenantId, fileRecordIds: [stagingFileRecordId] }));
        await releaseClaimedFiles(claim);
        return { outcome: 'NOT_RUNNING', entries: 0, imported: 0, leftOut: 0 };
    }, { tenantId });
}
