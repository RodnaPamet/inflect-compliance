/**
 * The turn to finish an upload: two files are read at once in the whole
 * deployment and one of a workspace (`work-turn`). One that has to wait marks
 * its row each time it asks, so the row says whether a job still has it
 * (`assertNoFileOnItsWay`).
 *
 * @module app-layer/services/stored-upload-turn
 */
import type { StoredUpload } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { takeTurn, type WorkTurn } from './work-turn';

const FINISHING_AT_ONCE = 2;

/** A turn for this upload, how long to wait before asking again, or `null` when it is no longer waiting to be finished. */
export function takeFinishingTurn({ id, tenantId }: Pick<StoredUpload, 'id' | 'tenantId'>): Promise<WorkTurn | { waitMs: number } | null> {
    const mine = { id, tenantId, status: 'RECEIVED' };
    return takeTurn({
        name: 'stored-upload-finishing',
        mayStart: async (db, now) => {
            const held = await db.storedUpload.findMany({
                where: { status: 'RECEIVED', finishingUntil: { gt: now } },
                orderBy: { id: 'asc' },
                take: FINISHING_AT_ONCE,
                select: { tenantId: true },
            });
            return held.length < FINISHING_AT_ONCE && held.every((other) => other.tenantId !== tenantId);
        },
        markWaiting: async (db, now) => { await db.storedUpload.updateMany({ where: mine, data: { updatedAt: now } }); },
        waiting: (db, now) => db.storedUpload.count({
            where: { status: 'RECEIVED', OR: [{ finishingUntil: null }, { finishingUntil: { lte: now } }] },
        }),
        start: async (db, until) => (await db.storedUpload.updateMany({ where: mine, data: { finishingUntil: until } })).count > 0,
        move: async (from, to) => (await prisma.storedUpload.updateMany({ where: { ...mine, finishingUntil: from }, data: { finishingUntil: to } })).count > 0,
    });
}
