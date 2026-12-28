/**
 * Uploads in pieces: a file of any size sent as parts, straight to the bucket
 * or, on a local store, through the API.
 *
 * Every call reads the person's own upload again and asks what the ordinary
 * upload of that purpose asks (its door's rules, `stored-upload-rules`). Nothing is trusted
 * from an earlier call: not the permission, not the target, and not the
 * browser's word for which parts arrived. A complete upload is only sealed
 * here; `stored-upload-finish` turns it into a record.
 *
 * Each audience has its own `UploadDoor`: the staff's (`STAFF_UPLOADS`), a
 * Client's (`CLIENT_UPLOADS`) and the audit firm's for a request's templates
 * (`REQUEST_TEMPLATE_UPLOADS`). A door has its own routes, context builder and
 * rules over these same functions, and an upload of another door is not here.
 *
 * @module app-layer/usecases/stored-uploads
 */
import type { Readable } from 'node:stream';
import type { StoredUpload } from '@prisma/client';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { buildTenantObjectKey, getStorageProvider } from '@/lib/storage';
import { PartLengthError, PartsGoneError } from '@/lib/storage/types';
import { MAX_PARTS, multipartPartSize, partBytes } from '@/lib/storage/part-size';
import { AppError, badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { logger } from '@/lib/observability/logger';
import { failureCode } from '@/lib/errors/failure-code';
import { normaliseUploadType } from '@/lib/upload/upload-type';
import {
    MAX_OPEN_UPLOADS_PER_PERSON,
    MAX_OPEN_UPLOADS_PER_WORKSPACE,
    PART_URL_TTL_SECONDS,
    UPLOAD_IDLE_MS,
    type StoredUploadFailure,
    type StoredUploadPurpose,
    type StoredUploadResultKind,
    type StoredUploadStatus,
} from '@/lib/upload/stored-upload';
import { assertCanRead } from '../policies/common';
import { assertActingAsPerson } from '../policies/person-only.policies';
import { storedUploadFailureMessage, uploadRefusal } from '../services/stored-upload-failure';
import { subjectOf, type UploadDoor, type UploadPurposeRules, type UploadSubject } from '../services/stored-upload-rules';
import { askToFinish, clearUploadBytes, storeNamed } from '../services/stored-upload-store';
import { hasRoomForPart, hasRoomForUpload } from '../services/upload-disk-room';
import type { RequestContext } from '../types';

export interface StartUploadInput {
    readonly purpose: StoredUploadPurpose;
    readonly targetId?: string;
    readonly fileName: string;
    readonly mimeType: string;
    readonly sizeBytes: number;
    readonly fileModifiedAt?: number;
    readonly details?: unknown;
}

/** Where an upload stands, for the person sending it. */
export interface StoredUploadView {
    id: string;
    purpose: string;
    targetId: string | null;
    fileName: string;
    mimeType: string;
    sizeBytes: number;
    fileModifiedAt: number | null;
    partSizeBytes: number;
    partCount: number;
    status: StoredUploadStatus;
    expiresAt: Date;
    /** The record the file became. */
    result: { recordId: string; kind: StoredUploadResultKind } | null;
    failure: { code: string; message: string } | null;
}

export interface UploadPartAddress {
    partNumber: number;
    sizeBytes: number;
    method: 'PUT';
    url: string;
}

const SURFACE = { method: 'POST', path: '/api/t/[tenantSlug]/uploads' } as const;
/** A finishing job that said nothing for this long is asked for again. */
const FINISH_SILENCE_MS = 2 * 60_000;
/** How long a failure stays in the person's list. */
const FAILURES_SHOWN_MS = 48 * 60 * 60_000;

const notOpen = () => new ConflictError('This upload is no longer open. Start it again.', { reason: 'UPLOAD_NOT_OPEN' });
const noSpace = () => new ConflictError(
    'There is not enough free space on the server for this file. Ask your administrator.',
    { reason: 'UPLOAD_NO_SPACE' },
);

/**
 * The floor under every act: a person, never a key or an agent, who reads this
 * workspace and whom the door lets in. A Client holds no permission key, only
 * the authority `getClientCtx` put on the context, so its own door decides.
 */
async function assertMaySend(ctx: RequestContext, door: UploadDoor): Promise<void> {
    assertActingAsPerson(ctx, 'Uploading a file in pieces');
    if (!ctx.client) assertCanRead(ctx);
    await door.assertMayEnter(ctx);
}

function rulesOf(door: UploadDoor, purpose: string): UploadPurposeRules {
    const rules = Object.hasOwn(door.purposes, purpose) ? door.purposes[purpose as StoredUploadPurpose] : undefined;
    if (!rules) throw notFound('Upload not found');
    return rules;
}

function toView(row: StoredUpload): StoredUploadView {
    return {
        id: row.id,
        purpose: row.uploadPurpose,
        targetId: row.targetId,
        fileName: row.originalName,
        mimeType: row.mimeType,
        sizeBytes: row.sizeBytes,
        fileModifiedAt: row.fileModifiedAt?.getTime() ?? null,
        partSizeBytes: row.partSizeBytes,
        partCount: row.partCount,
        status: row.status as StoredUploadStatus,
        expiresAt: row.expiresAt,
        result: row.resultRecordId ? { recordId: row.resultRecordId, kind: row.resultKind as StoredUploadResultKind } : null,
        failure: row.failureCode
            ? { code: row.failureCode, message: storedUploadFailureMessage(row.failureCode as StoredUploadFailure) }
            : null,
    };
}

async function readOwn(ctx: RequestContext, door: UploadDoor, uploadId: string): Promise<StoredUpload> {
    await assertMaySend(ctx, door);
    const row = await runInTenantContext(ctx, (db) => db.storedUpload.findFirst({
        where: { id: uploadId, tenantId: ctx.tenantId, uploadedByUserId: ctx.userId },
    }));
    // Somebody else's upload, and one of another door, are not here.
    if (!row) throw notFound('Upload not found');
    rulesOf(door, row.uploadPurpose);
    return row;
}

const isOpen = (row: StoredUpload) => row.status === 'OPEN' && row.expiresAt > new Date();

/** The person's own open upload, with everything its purpose asks asked again. */
async function readSendable(ctx: RequestContext, door: UploadDoor, uploadId: string): Promise<StoredUpload & { storeUploadRef: string }> {
    const row = await readOwn(ctx, door, uploadId);
    if (!isOpen(row) || !row.storeUploadRef) throw notOpen();
    if (!(await isStillTaken(ctx, door, row))) throw notOpen();
    return { ...row, storeUploadRef: row.storeUploadRef };
}

/**
 * Ask again what the file's purpose asks, and throw its refusal. A refusal the
 * person may outlive, such as a request submitted meanwhile, leaves the upload
 * open. A record that is gone ends it, and this answers false: nothing would
 * take the file, and the person has only three places.
 */
async function isStillTaken(
    ctx: RequestContext,
    door: UploadDoor,
    row: StoredUpload,
    ask: (rules: UploadPurposeRules) => Promise<void> = (rules) => rules.authorize(ctx, subjectOf(row), SURFACE),
): Promise<boolean> {
    try {
        await ask(rulesOf(door, row.uploadPurpose));
        return true;
    } catch (err) {
        if (!(err instanceof AppError) || err.status !== 404) throw err;
        await failOpen(ctx, row, 'TARGET_GONE');
        return false;
    }
}

/** Every use keeps an upload open for another 48 hours. */
async function touch(ctx: RequestContext, row: StoredUpload): Promise<void> {
    const { count } = await runInTenantContext(ctx, (db) => db.storedUpload.updateMany({
        where: { id: row.id, tenantId: ctx.tenantId, status: 'OPEN' },
        data: { expiresAt: new Date(Date.now() + UPLOAD_IDLE_MS) },
    }));
    if (count === 0) throw notOpen();
}

export async function startStoredUpload(ctx: RequestContext, door: UploadDoor, input: StartUploadInput): Promise<StoredUploadView> {
    await assertMaySend(ctx, door);
    const rules = rulesOf(door, input.purpose);
    const subject: UploadSubject = { targetId: input.targetId ?? null, details: input.details ?? null };
    await rules.authorize(ctx, subject, SURFACE);

    const mimeType = normaliseUploadType(input.mimeType) || 'application/octet-stream';
    if (!rules.accepts({ name: input.fileName, type: mimeType })) {
        throw badRequest('FILE_TYPE_NOT_ALLOWED', `MIME type "${mimeType}" is not allowed`);
    }
    await rules.mayStart?.(ctx);

    const store = getStorageProvider();
    const partSizeBytes = multipartPartSize(input.sizeBytes);
    const pathKey = buildTenantObjectKey(ctx.tenantId, 'evidence', input.fileName);
    const expiresAt = new Date(Date.now() + UPLOAD_IDLE_MS);
    // An archive that could never be unpacked is refused now, not after hours of sending.
    const takesBytes = rules.isUnpacked ? input.sizeBytes * 2 : input.sizeBytes;
    if (!(await hasRoomForUpload(store, ctx.userId, takesBytes))) throw noSpace();

    const row = await runInTenantContext(ctx, async (db) => {
        // Counted and added in one turn, so two starts at once cannot both be the last allowed.
        await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`stored-upload:${ctx.tenantId}`}))`;
        // One waiting to be finished counts too: the worker has it still to read.
        const open = { tenantId: ctx.tenantId, OR: [{ status: 'OPEN', expiresAt: { gt: new Date() } }, { status: 'RECEIVED' }] };
        if ((await db.storedUpload.count({ where: { ...open, uploadedByUserId: ctx.userId } })) >= MAX_OPEN_UPLOADS_PER_PERSON) {
            throw new ConflictError(
                'You already have three unfinished uploads. Wait until one is saved, or cancel one that is still being sent.',
                { reason: 'TOO_MANY_OPEN_UPLOADS' },
            );
        }
        if ((await db.storedUpload.count({ where: open })) >= MAX_OPEN_UPLOADS_PER_WORKSPACE) {
            throw new ConflictError(
                'This workspace already has twenty unfinished uploads. Try again when some of them have finished.',
                { reason: 'WORKSPACE_TOO_MANY_OPEN_UPLOADS' },
            );
        }
        return db.storedUpload.create({
            data: {
                tenantId: ctx.tenantId,
                uploadedByUserId: ctx.userId,
                uploadPurpose: input.purpose,
                targetId: subject.targetId,
                uploadDetails: subject.details ? JSON.stringify(subject.details) : null,
                originalName: input.fileName,
                mimeType,
                sizeBytes: input.sizeBytes,
                fileModifiedAt: input.fileModifiedAt === undefined ? null : new Date(input.fileModifiedAt),
                partSizeBytes,
                partCount: Math.ceil(input.sizeBytes / partSizeBytes),
                pathKey,
                storageProvider: store.name,
                expiresAt,
            },
        });
    });

    // The row first, so an upload at the store has a row to name it.
    let ref: string | null = null;
    try {
        ref = await store.startParts(pathKey, { mimeType });
        const { count } = await runInTenantContext(ctx, (db) => db.storedUpload.updateMany({
            where: { id: row.id, tenantId: ctx.tenantId, status: 'OPEN' },
            data: { storeUploadRef: ref },
        }));
        if (count > 0) return toView({ ...row, storeUploadRef: ref });
    } catch (err) {
        logger.error('The file storage did not start an upload', { component: 'stored-upload', uploadId: row.id, code: failureCode(err) });
        // Now, because the database that would remember it may be what is away.
        if (ref) await dropStarted(row, ref);
        await failOpen(ctx, { ...row, storeUploadRef: ref }, 'STORE_UNAVAILABLE');
        throw uploadRefusal('STORE_UNAVAILABLE');
    }
    // Cancelled while the store was starting it.
    await dropStarted(row, ref);
    throw notOpen();
}

/** Let go of an upload the store has started and no row names yet. */
async function dropStarted(row: StoredUpload, ref: string): Promise<void> {
    try {
        await storeNamed(row.storageProvider).dropParts({ pathKey: row.pathKey, ref });
    } catch (err) {
        logger.warn('An upload the store started was not dropped', { component: 'stored-upload', uploadId: row.id, code: failureCode(err) });
    }
}

async function failOpen(ctx: RequestContext, row: StoredUpload, code: StoredUploadFailure): Promise<void> {
    const { count } = await runInTenantContext(ctx, (db) => db.storedUpload.updateMany({
        where: { id: row.id, tenantId: ctx.tenantId, status: 'OPEN' },
        data: { status: 'FAILED', failureCode: code, endedAt: new Date(), storeUploadRef: row.storeUploadRef },
    }));
    if (count > 0) await clearUploadBytes(row);
}

/** The person's own unfinished uploads, so a closed page can go on, and what failed lately. */
export async function listStoredUploads(ctx: RequestContext, door: UploadDoor): Promise<StoredUploadView[]> {
    await assertMaySend(ctx, door);
    const now = Date.now();
    const rows = await runInTenantContext(ctx, (db) => db.storedUpload.findMany({
        where: {
            tenantId: ctx.tenantId,
            uploadedByUserId: ctx.userId,
            uploadPurpose: { in: Object.keys(door.purposes) },
            OR: [
                { status: 'OPEN', expiresAt: { gt: new Date(now) } },
                { status: 'RECEIVED' },
                { status: 'FAILED', endedAt: { gt: new Date(now - FAILURES_SHOWN_MS) } },
            ],
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        take: 50,
    }));
    return rows.map(toView);
}

/** Where to send up to eight parts. Each address works for 15 minutes and takes exactly its part's length. */
export async function addressUploadParts(ctx: RequestContext, door: UploadDoor, uploadId: string, partNumbers: readonly number[]): Promise<UploadPartAddress[]> {
    const row = await readSendable(ctx, door, uploadId);
    if (partNumbers.some((n) => n > row.partCount || n > MAX_PARTS)) {
        throw badRequest('This upload has no such part.', { reason: 'NO_SUCH_PART', partCount: row.partCount });
    }
    await touch(ctx, row);
    const store = storeNamed(row.storageProvider);
    return Promise.all(partNumbers.map(async (partNumber) => {
        const part = { partNumber, sizeBytes: partBytes(row.sizeBytes, row.partSizeBytes, partNumber) };
        const url = store.name === 'local'
            ? door.partPath(ctx, row.id, partNumber)
            : await store.signPart({ pathKey: row.pathKey, ref: row.storeUploadRef }, part, PART_URL_TTL_SECONDS);
        return { ...part, method: 'PUT' as const, url };
    }));
}

/** Take one part into a local store. A bucket takes its parts itself. */
export async function receiveUploadPart(ctx: RequestContext, door: UploadDoor, uploadId: string, partNumber: number, body: Readable): Promise<void> {
    const row = await readSendable(ctx, door, uploadId);
    const store = storeNamed(row.storageProvider);
    if (store.name !== 'local') {
        throw new ConflictError('This file goes to the file storage directly, at the address given for the part.', { reason: 'PARTS_GO_TO_STORE' });
    }
    if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > row.partCount) {
        throw badRequest('This upload has no such part.', { reason: 'NO_SUCH_PART', partCount: row.partCount });
    }
    const sizeBytes = partBytes(row.sizeBytes, row.partSizeBytes, partNumber);
    if (!(await hasRoomForPart(store, sizeBytes))) throw noSpace();
    await touch(ctx, row);
    try {
        await store.writePart({ pathKey: row.pathKey, ref: row.storeUploadRef }, { partNumber, sizeBytes }, body);
    } catch (err) {
        if (err instanceof PartsGoneError) throw notOpen();
        if (!(err instanceof PartLengthError)) throw err;
        throw badRequest('The part does not have its declared length. Send it again.', { reason: 'PART_LENGTH', sizeBytes });
    }
}

/**
 * Seal an upload whose every part is at the store, by the store's own list,
 * and hand it to the finishing job. Repeating it is harmless.
 */
export async function completeStoredUpload(ctx: RequestContext, door: UploadDoor, uploadId: string): Promise<StoredUploadView> {
    const row = await readOwn(ctx, door, uploadId);
    if (row.status === 'RECEIVED') {
        await askToFinish(row);
        return toView(row);
    }
    if (row.status === 'DONE' || row.status === 'FAILED') return toView(row);
    if (!isOpen(row) || !row.storeUploadRef) throw notOpen();
    if (!(await isStillTaken(ctx, door, row))) return toView(await readOwn(ctx, door, uploadId));

    const held = await storeNamed(row.storageProvider).listParts({ pathKey: row.pathKey, ref: row.storeUploadRef });
    if (!held) {
        // Another complete may have sealed it meanwhile, and its job joined the parts.
        await failOpen(ctx, row, 'PARTS_LOST');
        return toView(await readOwn(ctx, door, uploadId));
    }
    const sizes = new Map(held.map((part) => [part.partNumber, part.sizeBytes]));
    const missing: number[] = [];
    for (let n = 1; n <= row.partCount; n++) {
        if (sizes.get(n) !== partBytes(row.sizeBytes, row.partSizeBytes, n)) missing.push(n);
    }
    if (missing.length > 0 || held.length > row.partCount) {
        // Sealed by another request meanwhile, whose job is already joining the parts.
        const now = await readOwn(ctx, door, uploadId);
        if (now.status !== 'OPEN') return toView(now);
        throw new ConflictError('Some parts of the file have not arrived. Send them and finish again.', {
            reason: 'UPLOAD_PARTS_MISSING', missingParts: missing,
        });
    }

    await isStillTaken(ctx, door, row, (rules) => runInTenantContext(ctx, (db) => sealInTx(db, ctx, row, rules)));
    const sealed = await readOwn(ctx, door, uploadId);
    if (sealed.status === 'RECEIVED') await askToFinish(sealed);
    return toView(sealed);
}

/** Take the whole file, unless the upload ended or its record closed since it was last asked. */
async function sealInTx(db: PrismaTx, ctx: RequestContext, row: StoredUpload, rules: UploadPurposeRules): Promise<void> {
    // The upload's row before the record's, as the finishing job takes them.
    const [locked] = await db.$queryRaw<Array<{ status: string }>>`
        SELECT "status" FROM "StoredUpload" WHERE "id" = ${row.id} AND "tenantId" = ${ctx.tenantId} FOR UPDATE`;
    if (locked?.status !== 'OPEN') return;
    await rules.assertTakenInTx?.(db, ctx, subjectOf(row));
    await db.storedUpload.updateMany({
        where: { id: row.id, tenantId: ctx.tenantId, status: 'OPEN' },
        data: { status: 'RECEIVED', receivedAt: new Date() },
    });
}

export async function getStoredUpload(ctx: RequestContext, door: UploadDoor, uploadId: string): Promise<StoredUploadView & { sentParts?: number[] }> {
    const row = await readOwn(ctx, door, uploadId);
    if (isOpen(row) && row.storeUploadRef) {
        if (!(await isStillTaken(ctx, door, row))) return toView(await readOwn(ctx, door, uploadId));
        const held = await storeNamed(row.storageProvider).listParts({ pathKey: row.pathKey, ref: row.storeUploadRef });
        const whole = (held ?? []).filter((part) => part.sizeBytes === partBytes(row.sizeBytes, row.partSizeBytes, part.partNumber));
        return { ...toView(row), sentParts: whole.map((part) => part.partNumber) };
    }
    if (row.status === 'RECEIVED' && row.receivedAt && Date.now() - row.receivedAt.getTime() > FINISH_SILENCE_MS) await askToFinish(row);
    return toView(row);
}

/** Stop an upload and remove what arrived. The person's own, whatever they may still do. */
export async function cancelStoredUpload(ctx: RequestContext, door: UploadDoor, uploadId: string): Promise<StoredUploadView> {
    const row = await readOwn(ctx, door, uploadId);
    const { count } = await runInTenantContext(ctx, (db) => db.storedUpload.updateMany({
        where: { id: row.id, tenantId: ctx.tenantId, status: 'OPEN' },
        data: { status: 'CANCELLED', endedAt: new Date() },
    }));
    if (count > 0) await clearUploadBytes(row);
    const after = await readOwn(ctx, door, uploadId);
    if (after.status === 'RECEIVED' || after.status === 'DONE') {
        throw new ConflictError('The whole file has arrived, so the upload can no longer be cancelled.', { reason: 'UPLOAD_ALREADY_RECEIVED' });
    }
    return toView(after);
}
