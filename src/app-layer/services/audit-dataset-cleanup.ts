/**
 * Deleting the lines of a dataset that is over (Infleqt Audit 6a): failed,
 * cancelled or deleted. Small transactions as the owning role, because `app_user`
 * holds no DELETE and three million lines in one would hold it for seconds. A
 * stop half-way is no harm: the lines cannot be read, `rowsClearedAt` stays
 * empty so they still count towards the workspace, and it goes on when asked again.
 */
import { runInGlobalContext } from '@/lib/db-context';
import { prisma } from '@/lib/prisma';
import type { DatasetKind } from '@/lib/audit-datasets/kinds';
import { AuditDatasetRepository } from '../repositories/AuditDatasetRepository';

/** Returns whether every line is gone. `forMs` bounds it where a person waits. */
export async function clearDatasetLines(tenantId: string, dataset: { id: string; kind: DatasetKind }, options: { forMs?: number } = {}): Promise<boolean> {
    const until = options.forMs === undefined ? Infinity : Date.now() + options.forMs;
    return runInGlobalContext(async (owner) => {
        let after: number | null = 0;
        do {
            if (Date.now() >= until) return false;
            const from: number = after;
            after = await prisma.$transaction((tx) => AuditDatasetRepository.clearNextLines(tx, { tenantId }, dataset, from), { maxWait: 10_000, timeout: 60_000 });
        } while (after !== null);
        return AuditDatasetRepository.markLinesCleared(owner, { tenantId }, dataset);
    });
}
