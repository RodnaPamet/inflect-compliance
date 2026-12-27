/**
 * The daily tidying of uploads in pieces, over every workspace: remove what an
 * erased person left, end the ones
 * nobody sent anything to for 48 hours, remove what ended uploads left at the
 * store, ask again for sealed ones whose job never ran, and drop old rows.
 *
 * Each row stands alone: one the store refuses waits for tomorrow and holds
 * back no other. What the person wrote beside the file is never read here: one
 * that no longer decrypts would stop the sweep for every workspace.
 *
 * @module app-layer/services/stored-upload-sweep
 */
import { failureCode } from '@/lib/errors/failure-code';
import { logger } from '@/lib/observability/logger';
import { prisma } from '@/lib/prisma';
import { failReceivedUpload } from './stored-upload-finish';
import { askToFinish, clearUploadBytes, UPLOAD_BYTES_SELECT } from './stored-upload-store';

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
/** A sealed upload this old has lost its job. */
const UNFINISHED_AFTER_MS = HOUR_MS;
/** A sealed upload the job could not finish in this long is ended. */
const GIVE_UP_AFTER_MS = 7 * DAY_MS;
/** How long the row of an ended upload is kept. */
const KEEP_ENDED_ROWS_MS = 30 * DAY_MS;
const BATCH = 500;

export interface StoredUploadSweepResult {
    expired: number;
    cleared: number;
    askedAgain: number;
    givenUp: number;
    rowsDeleted: number;
    /** Ended uploads the store did not let go of; tomorrow's run tries again. */
    notCleared: number;
}

/**
 * End, clear and forget the uploads whose sender's account was erased. Their
 * rows stay only while the store holds bytes nothing else names. Run right
 * after an erasure and by the daily sweep, which tries again what the store
 * did not let go of.
 */
export async function removeUploadsWithoutSender(scope: { tenantId?: string } = {}): Promise<{ cleared: number; notCleared: number }> {
    const orphaned = { ...scope, uploadedByUserId: null };
    await prisma.storedUpload.updateMany({
        where: { ...orphaned, status: { in: ['OPEN', 'RECEIVED'] } },
        data: { status: 'FAILED', failureCode: 'UPLOADER_LEFT', endedAt: new Date(), finishingUntil: null },
    });
    const uncleared = await prisma.storedUpload.findMany({
        where: { ...orphaned, storeClearedAt: null },
        orderBy: [{ endedAt: 'desc' }, { id: 'asc' }],
        take: BATCH,
        select: UPLOAD_BYTES_SELECT,
    });
    let cleared = 0;
    for (const upload of uncleared) if (await clearUploadBytes(upload)) cleared++;
    await prisma.storedUpload.deleteMany({ where: { ...orphaned, storeClearedAt: { not: null } } });
    return { cleared, notCleared: uncleared.length - cleared };
}

export async function sweepStoredUploads({ tenantId, now = new Date() }: { tenantId?: string; now?: Date } = {}): Promise<StoredUploadSweepResult> {
    const scope = tenantId ? { tenantId } : {};
    const before = (ms: number) => new Date(now.getTime() - ms);
    const result: StoredUploadSweepResult = {
        expired: 0, askedAgain: 0, givenUp: 0, rowsDeleted: 0, ...(await removeUploadsWithoutSender(scope)),
    };

    ({ count: result.expired } = await prisma.storedUpload.updateMany({
        where: { ...scope, status: 'OPEN', expiresAt: { lte: now } },
        data: { status: 'EXPIRED', endedAt: now },
    }));

    const unfinished = await prisma.storedUpload.findMany({
        where: {
            ...scope, status: 'RECEIVED', receivedAt: { lte: before(UNFINISHED_AFTER_MS) },
            // Not one being read at this moment.
            OR: [{ finishingUntil: null }, { finishingUntil: { lte: now } }],
        },
        orderBy: [{ receivedAt: 'asc' }, { id: 'asc' }],
        take: BATCH,
        select: { ...UPLOAD_BYTES_SELECT, receivedAt: true },
    });
    for (const upload of unfinished) {
        if (upload.receivedAt! > before(GIVE_UP_AFTER_MS)) {
            await askToFinish(upload);
            result.askedAgain++;
            continue;
        }
        try {
            if ((await failReceivedUpload(upload, 'FINISHING_FAILED')).outcome === 'FAILED') result.givenUp++;
        } catch (err) {
            logger.error('A received upload could not be ended; the next daily run tries again', {
                component: 'stored-upload', uploadId: upload.id, code: failureCode(err),
            });
        }
    }

    const uncleared = await prisma.storedUpload.findMany({
        where: { ...scope, uploadedByUserId: { not: null }, endedAt: { not: null }, storeClearedAt: null },
        orderBy: [{ endedAt: 'desc' }, { id: 'asc' }],
        take: BATCH,
        select: UPLOAD_BYTES_SELECT,
    });
    for (const upload of uncleared) {
        if (await clearUploadBytes(upload)) result.cleared++;
        else result.notCleared++;
    }

    ({ count: result.rowsDeleted } = await prisma.storedUpload.deleteMany({
        where: { ...scope, storeClearedAt: { not: null }, endedAt: { lte: before(KEEP_ENDED_ROWS_MS) } },
    }));
    return result;
}
