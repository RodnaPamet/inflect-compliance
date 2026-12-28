/**
 * WHOSE TURN IT IS TO IMPORT (Infleqt Audit 6b). One import runs at a time in the
 * whole deployment: it reads and writes for minutes, and beside another it would
 * slow the whole product. The others go back to the queue and ask again.
 *
 * A turn is a lease on the dataset's own row, moved on while its lines go by, so
 * a worker that died gives its turn back within two minutes. That one is
 * counted. Waiting never is: it is written down as `nextTryAt` and nothing else.
 */
import { randomUUID } from 'node:crypto';
import { prisma } from '@/lib/prisma';
import { DATASET_ASK_AGAIN_MS, DATASET_ASK_AGAIN_PER_WAITING_MS } from '@/lib/audit-datasets/limits';
import { AuditDatasetRepository } from '../repositories/AuditDatasetRepository';

export interface DatasetTurn {
    holder: string;
    /** Runs in a row that ended without storing one batch more. */
    restarts: number;
}

/** A turn for this dataset, how long to wait before asking again, or null when it is no longer to be imported. */
export async function takeDatasetTurn({ id, tenantId }: { id: string; tenantId: string }): Promise<DatasetTurn | { waitMs: number } | null> {
    return prisma.$transaction(async (owner) => {
        await AuditDatasetRepository.lockTurns(owner);
        const { working, waiting } = await AuditDatasetRepository.countTurns(owner);
        if (working > 0) {
            // The more that wait, the longer each does: together they ask six times a minute.
            const waitMs = Math.max(DATASET_ASK_AGAIN_MS, waiting * DATASET_ASK_AGAIN_PER_WAITING_MS);
            await AuditDatasetRepository.waitUntil(owner, { tenantId }, id, new Date(Date.now() + waitMs));
            return { waitMs };
        }
        const holder = randomUUID();
        const taken = await AuditDatasetRepository.takeLease(owner, { tenantId }, id, holder);
        return taken && { holder, restarts: taken.restarts };
    });
}
