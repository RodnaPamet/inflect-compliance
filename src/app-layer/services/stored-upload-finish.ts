/**
 * Turn a received upload into its record: join the parts, hash the file once,
 * and record it as the person who sent it, with their authority read again.
 *
 * Every step can be repeated. The parts join to one object however often it is
 * asked, and the record and the row's DONE commit together under the row's
 * lock, so a job that died, or ran twice, neither loses a record nor writes a
 * second. Only a few files are read at a time (`stored-upload-turn`); the rest
 * wait in the queue. A refusal that will not change ends the upload with its reason and
 * removes the bytes; anything else is thrown, and the queue tries again.
 *
 * @module app-layer/services/stored-upload-finish
 */
import { createHash } from 'node:crypto';
import type { Readable } from 'node:stream';
import type { StoredUpload } from '@prisma/client';
import { runInTenantContext, withTenantDb } from '@/lib/db-context';
import { failureCode } from '@/lib/errors/failure-code';
import { logger } from '@/lib/observability/logger';
import { PartsGoneError } from '@/lib/storage/types';
import type { StoredUploadFailure, StoredUploadPurpose } from '@/lib/upload/stored-upload';
import { resolveMemberContext } from '../context-system';
import type { RequestContext } from '../types';
import { refuseIfHashKnownInfected } from '../usecases/evidence';
import { uploadRefusal, uploadFailureOf } from './stored-upload-failure';
import { UPLOAD_PURPOSES } from './stored-upload-purposes';
import { subjectOf, type UploadRecorded } from './stored-upload-rules';
import { clearUploadBytes, storeNamed, type UploadBytes } from './stored-upload-store';
import { takeFinishingTurn } from './stored-upload-turn';

export interface FinishUploadResult {
    outcome: 'DONE' | 'FAILED' | 'NOT_RECEIVED' | 'WAITING';
    failureCode?: StoredUploadFailure;
    /** WAITING only: when to ask again. */
    waitMs?: number;
}

const SURFACE = { method: 'JOB', path: 'stored-upload-finish' } as const;

export async function finishStoredUpload({ tenantId, uploadId }: { tenantId: string; uploadId: string }): Promise<FinishUploadResult> {
    const upload = await withTenantDb(tenantId, (db) => db.storedUpload.findFirst({ where: { id: uploadId, tenantId } }));
    if (!upload) return { outcome: 'NOT_RECEIVED' };
    if (upload.status === 'DONE') {
        // Recorded by a run that died before it finished: do what follows again.
        const ctx = await uploaderContext(upload);
        if (ctx) await afterDone(ctx, upload, {
            recordId: upload.resultRecordId!, kind: upload.resultKind as UploadRecorded['kind'], bytesRedundant: !upload.storeClearedAt,
        });
        return { outcome: 'DONE' };
    }
    if (upload.status !== 'RECEIVED') return { outcome: 'NOT_RECEIVED' };

    const turn = await takeFinishingTurn(upload);
    if (!turn) return { outcome: 'NOT_RECEIVED' };
    if ('waitMs' in turn) return { outcome: 'WAITING', waitMs: turn.waitMs };
    try {
        const ctx = await uploaderContext(upload);
        if (!ctx) throw uploadRefusal('UPLOADER_LEFT');
        const recorded = await recordUpload(ctx, upload);
        // Another run settled it while this one was reading.
        if (!recorded) return { outcome: 'NOT_RECEIVED' };
        await afterDone(ctx, upload, recorded);
        return { outcome: 'DONE' };
    } catch (err) {
        const failure = uploadFailureOf(err);
        if (!failure) {
            await noteFault(upload);
            throw err;
        }
        return await failReceivedUpload(upload, failure);
    } finally {
        await turn.release();
    }
}

/** Say on the row since when saving it goes wrong, so its request does not wait for it for ever. */
async function noteFault(upload: StoredUpload): Promise<void> {
    try {
        await withTenantDb(upload.tenantId, (db) => db.storedUpload.updateMany({
            where: { id: upload.id, tenantId: upload.tenantId, status: 'RECEIVED', failingSince: null },
            data: { failingSince: new Date() },
        }));
    } catch (err) {
        // The fault being thrown is the one to report.
        logger.warn('A fault in saving an upload could not be noted on it', { component: 'stored-upload', uploadId: upload.id, code: failureCode(err) });
    }
}

/** End a received upload that will not become a record, and remove its bytes. */
export async function failReceivedUpload(upload: UploadBytes, failure: StoredUploadFailure): Promise<FinishUploadResult> {
    const { count } = await withTenantDb(upload.tenantId, (db) => db.storedUpload.updateMany({
        where: { id: upload.id, tenantId: upload.tenantId, status: 'RECEIVED' },
        data: { status: 'FAILED', failureCode: failure, endedAt: new Date(), finishingUntil: null },
    }));
    // Another run settled it first, one way or the other.
    if (count === 0) return { outcome: 'NOT_RECEIVED' };
    await clearUploadBytes(upload);
    return { outcome: 'FAILED', failureCode: failure };
}

/** The uploader as they stand now; `null` once they may send nothing here. */
async function uploaderContext(upload: StoredUpload): Promise<RequestContext | null> {
    if (!upload.uploadedByUserId) return null;
    const resolve = UPLOAD_PURPOSES[upload.uploadPurpose as StoredUploadPurpose].uploader ?? resolveMemberContext;
    return resolve({ tenantId: upload.tenantId, userId: upload.uploadedByUserId, job: 'stored-upload-finish', discriminator: upload.id });
}

async function recordUpload(ctx: RequestContext, upload: StoredUpload): Promise<UploadRecorded | null> {
    const rules = UPLOAD_PURPOSES[upload.uploadPurpose as StoredUploadPurpose];
    const subject = subjectOf(upload);
    const store = storeNamed(upload.storageProvider);
    await rules.authorize(ctx, subject, SURFACE);

    const sizeBytes = await joinWhole(upload);
    if (sizeBytes !== upload.sizeBytes) throw uploadRefusal('SIZE_MISMATCH');
    const sha256 = await sha256Of(store.readStream(upload.pathKey));
    await refuseIfHashKnownInfected(
        ctx, store, { sha256, sizeBytes },
        { pathKey: upload.pathKey, originalName: upload.originalName, via: upload.uploadPurpose === 'EVIDENCE_REPLACEMENT' ? 'replacement' : 're-upload' },
        { keepBytes: true },
    );

    // Hashing a large file takes minutes, in which the permission may have gone.
    const current = await uploaderContext(upload);
    if (!current) throw uploadRefusal('UPLOADER_LEFT');
    await rules.authorize(current, subject, SURFACE);

    return runInTenantContext(current, async (db) => {
        const [locked] = await db.$queryRaw<Array<{ status: string }>>`
            SELECT "status" FROM "StoredUpload" WHERE "id" = ${upload.id} AND "tenantId" = ${upload.tenantId} FOR UPDATE`;
        if (locked?.status !== 'RECEIVED') return null;
        const recorded = await rules.record(db, current, subject, {
            pathKey: upload.pathKey, originalName: upload.originalName, mimeType: upload.mimeType, sizeBytes, sha256, storageProvider: store.name,
        });
        const now = new Date();
        await db.storedUpload.update({
            where: { id: upload.id, tenantId: upload.tenantId },
            data: {
                status: 'DONE', endedAt: now, finishingUntil: null, resultRecordId: recorded.recordId, resultKind: recorded.kind,
                // The record's own file now, so nothing of this upload is left to clear.
                ...(recorded.bytesRedundant ? {} : { storeClearedAt: now }),
            },
        });
        return recorded;
    });
}

async function afterDone(ctx: RequestContext, upload: StoredUpload, recorded: UploadRecorded): Promise<void> {
    if (recorded.bytesRedundant) await clearUploadBytes(upload);
    await UPLOAD_PURPOSES[upload.uploadPurpose as StoredUploadPurpose].after(ctx, subjectOf(upload), recorded);
}

/** Make the object of its parts, and answer the size the store gives it. */
async function joinWhole(upload: StoredUpload): Promise<number> {
    const store = storeNamed(upload.storageProvider);
    try {
        if (!upload.storeUploadRef) throw new PartsGoneError();
        await store.joinParts({ pathKey: upload.pathKey, ref: upload.storeUploadRef }, upload);
    } catch (err) {
        if (err instanceof PartsGoneError) throw uploadRefusal('PARTS_LOST');
        throw err;
    }
    return (await store.head(upload.pathKey)).sizeBytes;
}

/** Read the object once, a chunk at a time, whatever its size. */
async function sha256Of(source: Readable): Promise<string> {
    const hash = createHash('sha256');
    for await (const chunk of source) hash.update(chunk as Buffer);
    return hash.digest('hex');
}
