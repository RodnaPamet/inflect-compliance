/**
 * Store one uploaded file as a `FileRecord`, the way every upload is.
 *
 * The same sequence as `uploadEvidenceFile`, without the Evidence row: the type
 * check, the write, the known-infected-hash refusal
 * (`refuseIfHashKnownInfected`), and the SHA-256 dedup that reuses a STORED
 * record of the same bytes. Used by the external NIS2 assessment (#6286), whose
 * files are kept apart from the evidence register but must not be any less
 * checked.
 *
 * Returns the record's id and whether it was a dedup. Throws the upload path's
 * own errors (`FILE_TYPE_NOT_ALLOWED`, `FILE_INFECTED`), so a
 * caller handling several files can report each refusal by its code.
 *
 * @module app-layer/services/stored-upload
 */
import { Readable } from 'node:stream';
import type { RequestContext } from '../types';
import { FileRepository } from '../repositories/FileRepository';
import { refuseIfHashKnownInfected } from '../usecases/evidence';
import { runWithWrittenFile, type StoredBytes } from './written-file';
import type { PrismaTx } from '@/lib/db-context';
import {
    buildTenantObjectKey,
    getStorageProvider,
    isAllowedMime,
} from '@/lib/storage';
import { normaliseUploadType } from '@/lib/upload/upload-type';
import { badRequest } from '@/lib/errors/types';
import { env } from '@/env';

export interface RecordedUpload {
    readonly fileRecordId: string;
    /** True when a STORED record of the same bytes already existed and was reused. */
    readonly deduplicated: boolean;
    readonly sizeBytes: number;
}

interface UploadWrite {
    readonly pathKey: string;
    readonly originalName: string;
    readonly mimeType: string;
    readonly written: { sha256: string; sizeBytes: number };
    readonly storage: ReturnType<typeof getStorageProvider>;
}

/** Everything before a record: type, the write, the known-infected hash. */
async function checkAndWrite(ctx: RequestContext, file: File, accept?: ReadonlySet<string>): Promise<UploadWrite> {
    const mimeType = normaliseUploadType(file.type) || 'application/octet-stream';
    if (!isAllowedMime(mimeType) || (accept && !accept.has(mimeType))) {
        throw badRequest('FILE_TYPE_NOT_ALLOWED', `MIME type "${mimeType}" is not allowed`);
    }
    if (file.size === 0) throw badRequest('The file is empty.', { reason: 'EMPTY_FILE' });

    const storage = getStorageProvider();
    const originalName = file.name || 'unnamed';
    const pathKey = buildTenantObjectKey(ctx.tenantId, 'evidence', originalName);
    const buffer = Buffer.from(await file.arrayBuffer());

    const written = await storage.write(pathKey, Readable.from(buffer), { mimeType });

    // A hash that was ever quarantined stays refused.
    await refuseIfHashKnownInfected(
        ctx,
        storage,
        { sha256: written.sha256, sizeBytes: written.sizeBytes },
        { pathKey, originalName, via: 're-upload' },
    );
    return { pathKey, originalName, mimeType, written, storage };
}

export async function storeUpload(
    ctx: RequestContext,
    file: File,
    /** MIME types this caller accepts, a subset of the deployment's allowlist. */
    accept?: ReadonlySet<string>,
): Promise<RecordedUpload> {
    const { pathKey, originalName, mimeType, written, storage } = await checkAndWrite(ctx, file, accept);

    const recorded = await runWithWrittenFile(ctx, { storage, pathKey }, (db) => recordStoredFileInTx(
        db,
        ctx,
        { pathKey, originalName, mimeType, sizeBytes: written.sizeBytes, sha256: written.sha256, storageProvider: storage.name },
    ));
    if (recorded.deduplicated) {
        try { await storage.delete(pathKey); } catch { /* best-effort orphan cleanup, as in uploadEvidenceFile */ }
    }
    return recorded;
}

/**
 * Name stored bytes in a `FileRecord`, in the caller's transaction: the one
 * that already holds the same bytes (`deduplicated`, and the caller then drops
 * the copy after the commit), or a new one. The caller has refused a hash found
 * infected.
 */
export async function recordStoredFileInTx(db: PrismaTx, ctx: RequestContext, stored: StoredBytes): Promise<RecordedUpload> {
    const { sizeBytes, sha256 } = stored;
    const existing = await FileRepository.findBySha256(db, ctx.tenantId, sha256);
    if (existing && existing.status === 'STORED') return { fileRecordId: existing.id, deduplicated: true, sizeBytes };
    const record = await FileRepository.createPending(db, ctx, { ...stored, bucket: env.S3_BUCKET || null, domain: 'evidence' });
    await FileRepository.markStored(db, ctx, record.id);
    return { fileRecordId: record.id, deduplicated: false, sizeBytes };
}

/**
 * The same checks as `storeUpload`, and ALWAYS a record of its own: the
 * SHA-256 dedup is skipped, so the record holds only these bytes for this
 * caller. A Client's upload to an evidence request (Infleqt Audit 3b) uses it,
 * because the person who added it may remove it and a removal deletes the
 * file: a record shared with somebody's Evidence would be deleted under them.
 * `db` is the caller's transaction, so the record and what holds it commit
 * together. The bytes are already written, so the caller opens that transaction
 * with `runWithWrittenFile(ctx, write, …)`, which drops them when it refuses.
 */
export async function storeUploadAlone(
    ctx: RequestContext,
    file: File,
    accept?: ReadonlySet<string>,
): Promise<{ write: UploadWrite; create: (db: PrismaTx) => Promise<RecordedUpload> }> {
    const write = await checkAndWrite(ctx, file, accept);
    return {
        write,
        create: (db) => recordStoredFileAloneInTx(db, ctx, {
            pathKey: write.pathKey,
            originalName: write.originalName,
            mimeType: write.mimeType,
            sizeBytes: write.written.sizeBytes,
            sha256: write.written.sha256,
            storageProvider: write.storage.name,
        }),
    };
}

/** Name stored bytes in a `FileRecord` of their own, whatever else holds the same bytes. */
export async function recordStoredFileAloneInTx(db: PrismaTx, ctx: RequestContext, stored: StoredBytes): Promise<RecordedUpload> {
    const record = await FileRepository.createPending(db, ctx, { ...stored, bucket: env.S3_BUCKET || null, domain: 'evidence' });
    await FileRepository.markStored(db, ctx, record.id);
    return { fileRecordId: record.id, deduplicated: false, sizeBytes: stored.sizeBytes };
}
