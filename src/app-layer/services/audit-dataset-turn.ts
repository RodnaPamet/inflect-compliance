/**
 * WHOSE TURN IT IS TO IMPORT (Infleqt Audit 6b). One import runs at a time in the
 * whole deployment: it reads and writes for minutes, and beside another it would
 * slow the whole product. The others go back to the queue and ask again. Nobody
 * has a turn in the quiet hours.
 *
 * A large calculation of the inventory work (7c) is as heavy. It has no lease and
 * takes its own place, and whichever of the two comes second sees the first
 * (`services/audit-inventory-calculation-turn.ts`).
 *
 * A turn is a lease on the dataset's own row, moved on while its lines go by, so
 * a worker that died gives its turn back within two minutes. That one is
 * counted. Waiting never is: it is written down as `nextTryAt` and nothing else.
 */
import { randomUUID } from 'node:crypto';
import type { PrismaTx } from '@/lib/db-context';
import { prisma } from '@/lib/prisma';
import { DATASET_ASK_AGAIN_MS, DATASET_ASK_AGAIN_PER_WAITING_MS } from '@/lib/audit-datasets/limits';
import { AuditDatasetRepository } from '../repositories/AuditDatasetRepository';
import { pausedUntil } from './audit-dataset-pause';

export interface DatasetTurn {
    holder: string;
    /** Runs in a row that ended without storing one batch more. */
    restarts: number;
}

/**
 * When to ask again, or null when nobody is at work and nothing holds work back
 * now. `needMs` is how long the asker cannot stop for once it began.
 */
export async function nextTurnAt(owner: PrismaTx, needMs = 0): Promise<Date | null> {
    const paused = pausedUntil(needMs);
    if (paused) return paused;
    const { working, waiting } = await AuditDatasetRepository.countTurns(owner);
    // The more that wait, the longer each does: together they ask six times a minute.
    return working === 0 && (await AuditDatasetRepository.takeCalculationPlace(owner)) ? null : new Date(Date.now() + Math.max(DATASET_ASK_AGAIN_MS, waiting * DATASET_ASK_AGAIN_PER_WAITING_MS));
}

/** A turn for this dataset, how long to wait before asking again, or null when it is no longer to be imported. */
export async function takeDatasetTurn({ id, tenantId }: { id: string; tenantId: string }): Promise<DatasetTurn | { waitMs: number } | null> {
    return prisma.$transaction(async (owner) => {
        await AuditDatasetRepository.lockTurns(owner);
        const until = await nextTurnAt(owner);
        if (until) {
            await AuditDatasetRepository.waitUntil(owner, { tenantId }, id, until);
            return { waitMs: until.getTime() - Date.now() };
        }
        const holder = randomUUID();
        const taken = await AuditDatasetRepository.takeLease(owner, { tenantId }, id, holder);
        return taken && { holder, restarts: taken.restarts };
    });
}
