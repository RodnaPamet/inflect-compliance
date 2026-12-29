/**
 * WHAT A LOST IMPORT LEAVES (Infleqt Audit 6b), every ten minutes over every
 * workspace: ask again for the ones whose job is gone, and for summaries that
 * were not made (6d), those of datasets older than the summaries among them;
 * and clear the lines of the ones that ended while nobody cleared them. It
 * counts nothing against an import and ends none.
 *
 * Each stands alone: one that fails waits for the next run and holds back no
 * other.
 */
import { prisma } from '@/lib/prisma';
import { failureCode } from '@/lib/errors/failure-code';
import { logger } from '@/lib/observability/logger';
import { isDatasetKind } from '@/lib/audit-datasets/kinds';
import { scheduledJobId } from '../jobs/fan-out';
import { enqueue } from '../jobs/queue';
import { AuditDatasetRepository, type WaitingDataset } from '../repositories/AuditDatasetRepository';
import { AuditDatasetSummaryRepository } from '../repositories/AuditDatasetSummaryRepository';
import { clearDatasetLines } from './audit-dataset-cleanup';
import { askToSummarise } from './audit-dataset-summary';

/** Silent this long past when it should have run: its job is lost. */
const LOST_AFTER_MS = 5 * 60_000;
const BATCH = 100;

/** Queue an import, one job at a time per dataset. A queue that is away loses nothing: the sweep asks again. */
export async function askToImport({ id, tenantId, createdAt }: WaitingDataset): Promise<boolean> {
    try {
        await enqueue('audit-dataset-import', { tenantId, datasetId: id }, { jobId: scheduledJobId('audit-dataset-import', id, createdAt.getTime()) });
        return true;
    } catch (err) {
        logger.warn('audit dataset: its import could not be queued', { component: 'audit-datasets', tenantId, datasetId: id, code: failureCode(err) });
        return false;
    }
}

/** Over every workspace, or the one named. */
export async function sweepDatasets({ tenantId, now = new Date() }: { tenantId?: string; now?: Date } = {}): Promise<{ askedAgain: number; cleared: number; notCleared: number }> {
    const result = { askedAgain: 0, cleared: 0, notCleared: 0 };
    const before = new Date(now.getTime() - LOST_AFTER_MS);
    const [silent, notSummarised, uncleared] = await prisma.$transaction(async (db) => [
        await AuditDatasetRepository.findSilent(db, { tenantId }, before, BATCH),
        await AuditDatasetSummaryRepository.findSilent(db, { tenantId }, before, BATCH),
        await AuditDatasetRepository.findUncleared(db, { tenantId }, BATCH),
    ]);
    for (const dataset of silent) if (await askToImport(dataset)) result.askedAgain += 1;
    for (const dataset of notSummarised) if (await askToSummarise({ tenantId: dataset.tenantId, datasetId: dataset.id })) result.askedAgain += 1;
    for (const { id, tenantId: owner, datasetKind } of uncleared) {
        if (!isDatasetKind(datasetKind)) continue;
        try {
            if (await clearDatasetLines(owner, { id, kind: datasetKind })) result.cleared += 1;
        } catch (err) {
            result.notCleared += 1;
            logger.warn('audit dataset: its lines were not all cleared', { component: 'audit-datasets', tenantId: owner, datasetId: id, code: failureCode(err) });
        }
    }
    return result;
}
