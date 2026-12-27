/**
 * Whose turn it is to be finished. Reading a file of many gigabytes holds one
 * of the worker's five places for minutes, so two are read at once in the whole
 * deployment and one of a workspace. The others go back to the queue and ask
 * again, and the places left keep every other job running.
 *
 * A turn is a time on the upload's own row, moved on while its job works, so a
 * worker that died gives its turn back within two minutes. One that has to wait
 * marks its row each time it asks, so the row says whether a job still has it.
 *
 * @module app-layer/services/stored-upload-turn
 */
import type { StoredUpload } from '@prisma/client';
import { failureCode } from '@/lib/errors/failure-code';
import { logger } from '@/lib/observability/logger';
import { prisma } from '@/lib/prisma';

const FINISHING_AT_ONCE = 2;
const HOLD_MS = 2 * 60_000;
const RENEW_EVERY_MS = 30_000;
const ASK_AGAIN_MS = 30_000;
/** The more that wait, the longer each does: together they ask six times a minute, whatever their number. */
const ASK_AGAIN_PER_WAITING_MS = 10_000;
/** But never so long that a waiting one looks forgotten (`assertNoFileOnItsWay`). */
const ASK_AGAIN_AT_MOST_MS = 15 * 60_000;

export interface FinishingTurn {
    /** Give the turn back. Never throws: one that stays held lapses. */
    release(): Promise<void>;
}

/** A turn for this upload, how long to wait before asking again, or `null` when it is no longer waiting to be finished. */
export async function takeFinishingTurn(upload: Pick<StoredUpload, 'id' | 'tenantId'>): Promise<FinishingTurn | { waitMs: number } | null> {
    const taken = await prisma.$transaction(async (tx): Promise<{ until: Date } | { waitMs: number } | null> => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('stored-upload-finishing'))`;
        const now = new Date();
        const held = await tx.storedUpload.findMany({
            where: { status: 'RECEIVED', finishingUntil: { gt: now } },
            orderBy: { id: 'asc' },
            take: FINISHING_AT_ONCE,
            select: { tenantId: true },
        });
        if (held.length >= FINISHING_AT_ONCE || held.some((other) => other.tenantId === upload.tenantId)) {
            const waiting = await tx.storedUpload.count({
                where: { status: 'RECEIVED', OR: [{ finishingUntil: null }, { finishingUntil: { lte: now } }] },
            });
            await tx.storedUpload.updateMany({
                where: { id: upload.id, tenantId: upload.tenantId, status: 'RECEIVED' },
                data: { updatedAt: now },
            });
            return { waitMs: Math.min(ASK_AGAIN_AT_MOST_MS, Math.max(ASK_AGAIN_MS, waiting * ASK_AGAIN_PER_WAITING_MS)) };
        }
        const until = new Date(now.getTime() + HOLD_MS);
        const { count } = await tx.storedUpload.updateMany({
            where: { id: upload.id, tenantId: upload.tenantId, status: 'RECEIVED' },
            data: { finishingUntil: until },
        });
        return count === 0 ? null : { until };
    });
    return taken && 'until' in taken ? holdTurn(upload, taken.until) : taken;
}

function holdTurn({ id, tenantId }: Pick<StoredUpload, 'id' | 'tenantId'>, first: Date): FinishingTurn {
    let until = first;
    let moving = Promise.resolve();
    /** Only the turn this run holds: one that lapsed may be another's by now. */
    const move = async (next: Date | null) => {
        try {
            const { count } = await prisma.storedUpload.updateMany({
                where: { id, tenantId, status: 'RECEIVED', finishingUntil: until },
                data: { finishingUntil: next },
            });
            if (count > 0 && next) until = next;
        } catch (err) {
            logger.warn('The turn of an upload being finished could not be moved; it lapses by itself', {
                component: 'stored-upload', uploadId: id, code: failureCode(err),
            });
        }
    };
    const timer = setInterval(() => { moving = moving.then(() => move(new Date(Date.now() + HOLD_MS))); }, RENEW_EVERY_MS);
    timer.unref();
    return {
        release: async () => {
            clearInterval(timer);
            await moving;
            await move(null);
        },
    };
}
