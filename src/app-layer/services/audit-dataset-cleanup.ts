/**
 * Deleting the lines of a dataset that is over (Infleqt Audit 6a): failed,
 * cancelled or deleted, or complete with its lines removed by a person (6d). A
 * deleted one's summaries go too; the others keep theirs. Small transactions as
 * the owning role, because `app_user` holds no DELETE and three million lines in
 * one would hold it for seconds. A stop half-way is no harm: the lines cannot be
 * read, `rowsClearedAt` stays empty so they still count towards the workspace, and
 * it goes on when asked again.
 */
import { runInGlobalContext } from '@/lib/db-context';
import { prisma } from '@/lib/prisma';
import type { DatasetKind } from '@/lib/audit-datasets/kinds';
import { AuditDatasetRepository } from '../repositories/AuditDatasetRepository';
import { AuditDatasetSummaryRepository, SUMMARIES_IN_CLEARING_ORDER, type SummaryPlace } from '../repositories/AuditDatasetSummaryRepository';

const STEP = { maxWait: 10_000, timeout: 60_000 };

/** Returns whether every line is gone. `forMs` bounds it where a person waits. */
export async function clearDatasetLines(tenantId: string, dataset: { id: string; kind: DatasetKind }, options: { forMs?: number } = {}): Promise<boolean> {
    const until = options.forMs === undefined ? Infinity : Date.now() + options.forMs;
    return runInGlobalContext(async (owner) => {
        let after: number | null = 0;
        do {
            if (Date.now() >= until) return false;
            const from: number = after;
            after = await prisma.$transaction((tx) => AuditDatasetRepository.clearNextLines(tx, { tenantId }, dataset, from), STEP);
        } while (after !== null);
        // Asked after the lines are gone, so one deleted meanwhile is seen; the sweep takes one deleted later.
        const deleted = await AuditDatasetSummaryRepository.isDeleted(owner, { tenantId }, dataset.id);
        for (const table of deleted ? SUMMARIES_IN_CLEARING_ORDER : []) {
            let place: SummaryPlace | null = null;
            do {
                if (Date.now() >= until) return false;
                const from: SummaryPlace | null = place;
                place = await prisma.$transaction((tx) => AuditDatasetSummaryRepository.clearNext(tx, { tenantId }, dataset.id, table, from), STEP);
            } while (place !== null);
        }
        return AuditDatasetRepository.markLinesCleared(owner, { tenantId }, dataset);
    });
}
