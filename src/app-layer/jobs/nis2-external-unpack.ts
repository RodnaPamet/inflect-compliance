/**
 * nis2-external-unpack: open one ZIP uploaded into an external NIS2 assessment
 * and take each document in it into the assessment (#6294). The work is
 * `services/archive-import.ts`; this finds the archive's import and wraps it in
 * the job runner's request context and span.
 */
import { runJob } from '@/lib/observability/job-runner';
import { runArchiveImport, type ArchiveImportRun } from '@/app-layer/services/archive-import';
import { importOfNis2Archive } from '@/app-layer/services/nis2-external-unpack';
import type { Nis2ExternalUnpackPayload } from './types';

export function runNis2ExternalUnpackJob({ tenantId, archiveId }: Nis2ExternalUnpackPayload): Promise<ArchiveImportRun> {
    return runJob('nis2-external-unpack', async () => {
        const importId = await importOfNis2Archive({ tenantId, archiveId });
        return importId ? runArchiveImport({ tenantId, importId }) : { outcome: 'NOT_RUNNING', entries: 0, imported: 0, leftOut: 0 };
    }, { tenantId });
}
