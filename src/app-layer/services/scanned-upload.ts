/**
 * Store one uploaded file as a `FileRecord`, scanned, the way every upload is.
 *
 * The same sequence as `uploadEvidenceFile`, without the Evidence row: the MIME
 * and size checks, the virus scan BEFORE the write, the write, the
 * known-infected-hash refusal (`refuseIfHashKnownInfected`, one helper for
 * every path that accepts bytes), and the SHA-256 dedup that reuses a STORED
 * record of the same bytes. Used by the external NIS2 assessment (#6286),
 * whose files are kept apart from the evidence register but must not be any
 * less checked.
 *
 * Returns the record's id and whether it was a dedup. Throws the upload path's
 * own errors (`FILE_TYPE_NOT_ALLOWED`, `FILE_TOO_LARGE`, `FILE_INFECTED`), so a
 * caller handling several files can report each refusal by its code.
 *
 * @module app-layer/services/scanned-upload
 */
import { Readable } from 'node:stream';
import type { RequestContext } from '../types';
import { FileRepository } from '../repositories/FileRepository';
import { scanUploadOrRefuse } from './file-scan';
import { refuseIfHashKnownInfected } from '../usecases/evidence';
import { runInTenantContext } from '@/lib/db-context';
import {
    buildTenantObjectKey,
    FILE_MAX_SIZE_BYTES,
    getStorageProvider,
    isAllowedMime,
    isAllowedSize,
} from '@/lib/storage';
import { badRequest } from '@/lib/errors/types';
import { env } from '@/env';

export interface ScannedUpload {
    readonly fileRecordId: string;
    /** True when a STORED record of the same bytes already existed and was reused. */
    readonly deduplicated: boolean;
    readonly sizeBytes: number;
}

export async function storeScannedUpload(
    ctx: RequestContext,
    file: File,
    /** MIME types this caller accepts, a subset of the deployment's allowlist. */
    accept?: ReadonlySet<string>,
): Promise<ScannedUpload> {
    const mimeType = file.type || 'application/octet-stream';
    if (!isAllowedMime(mimeType) || (accept && !accept.has(mimeType))) {
        throw badRequest('FILE_TYPE_NOT_ALLOWED', `MIME type "${mimeType}" is not allowed`);
    }
    if (!isAllowedSize(file.size)) {
        throw badRequest('FILE_TOO_LARGE', `File exceeds maximum size of ${FILE_MAX_SIZE_BYTES} bytes`);
    }

    const storage = getStorageProvider();
    const originalName = file.name || 'unnamed';
    const pathKey = buildTenantObjectKey(ctx.tenantId, 'evidence', originalName);
    const buffer = Buffer.from(await file.arrayBuffer());

    // Scan BEFORE the write: an infected payload never reaches storage.
    const scan = await scanUploadOrRefuse(ctx, buffer, {
        originalName,
        mimeType,
        sizeBytes: buffer.length,
    });

    const written = await storage.write(pathKey, Readable.from(buffer), { mimeType });

    // A hash that was ever quarantined stays refused, whatever the scan said now.
    await refuseIfHashKnownInfected(
        ctx,
        storage,
        { sha256: written.sha256, sizeBytes: written.sizeBytes },
        { pathKey, originalName, via: 're-upload' },
    );

    return runInTenantContext(ctx, async (db) => {
        const existing = await FileRepository.findBySha256(db, ctx.tenantId, written.sha256);
        if (existing && existing.status === 'STORED') {
            // Same bytes already stored: reuse the record and drop this copy.
            try { await storage.delete(pathKey); } catch { /* best-effort orphan cleanup, as in uploadEvidenceFile */ }
            if (scan) {
                await db.fileRecord.updateMany({
                    where: { id: existing.id, tenantId: ctx.tenantId, scanStatus: 'PENDING' },
                    data: {
                        scanStatus: scan.scanStatus,
                        scanDetails: scan.scanDetails ?? null,
                        scannedAt: scan.scannedAt ?? new Date(),
                    },
                });
            }
            return { fileRecordId: existing.id, deduplicated: true, sizeBytes: written.sizeBytes };
        }
        const record = await FileRepository.createPending(db, ctx, {
            pathKey,
            originalName,
            mimeType,
            sizeBytes: written.sizeBytes,
            sha256: written.sha256,
            storageProvider: storage.name,
            bucket: env.S3_BUCKET || null,
            domain: 'evidence',
        });
        await FileRepository.markStored(db, ctx, record.id, scan);
        return { fileRecordId: record.id, deduplicated: false, sizeBytes: written.sizeBytes };
    });
}
