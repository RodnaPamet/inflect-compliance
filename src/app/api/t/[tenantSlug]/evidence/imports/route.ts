/**
 * POST /api/t/[tenantSlug]/evidence/imports — Epic 43.3
 *
 * Stages an uploaded ZIP archive in tenant-scoped storage and
 * enqueues the `evidence-import` BullMQ job to extract its contents
 * into individual evidence rows.
 *
 * Why HTTP doesn't extract synchronously: ZIP archives can hold
 * hundreds of files and decompressing them inside the request would
 * stall the runtime for minutes. The handler's contract is just
 * "accept + stage + enqueue"; the worker does the actual work.
 *
 * Tenant scoping + permission gating: same as the single-file
 * upload route. We require the request's resolved context (already
 * tenant-checked by `getTenantCtx`) plus `evidence.upload`. The
 * worker re-asserts the same permission when building its own
 * RequestContext, so a permission revocation between accept-time
 * and run-time still bounces the import.
 *
 * A request made with an API key hands the job the key's id. The
 * worker then runs as the key AND its user rather than as the user
 * alone, and refuses when the key was revoked or expired while the
 * import was queued (#4369).
 */

import { NextRequest } from 'next/server';
import { Readable } from 'node:stream';

import { getTenantCtx } from '@/app-layer/context';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';
import { readUploadForm } from '@/lib/http/read-upload-form';
import { getStorageProvider, buildTenantObjectKey } from '@/lib/storage';
import { FileRepository } from '@/app-layer/repositories/FileRepository';
import { runWithWrittenFile } from '@/app-layer/services/written-file';
import { MAX_UPLOAD_FILE_BYTES } from '@/lib/upload-size';
import { env } from '@/env';
import { enqueue } from '@/app-layer/jobs/queue';
import { assertMayChangeEvidenceControlLinks } from '@/app-layer/usecases/evidence-control-links';
import { logger } from '@/lib/observability/logger';

// Cap on staged ZIP size: what one request can carry (`@/lib/upload-size`).
// It said 100 MB, which no request ever delivered. The worker's safety guards
// still re-check after extraction begins.
const MAX_ARCHIVE_BYTES = MAX_UPLOAD_FILE_BYTES;

const ALLOWED_ARCHIVE_MIMES = new Set([
    'application/zip',
    'application/x-zip-compressed',
    'application/octet-stream', // some browsers flag .zip this way
]);

export const POST = withApiErrorHandling(
    async (req: NextRequest, { params: paramsPromise }: { params: Promise<{ tenantSlug: string }> }) => {
        const params = await paramsPromise;
        const ctx = await getTenantCtx(params, req);

        if (!ctx.appPermissions.evidence.upload) {
            return jsonResponse(
                { error: 'evidence.upload permission required' },
                { status: 403 },
            );
        }

        const formData = await readUploadForm(req);

        // A default control links every record the import creates to it, so
        // it takes the same rule as any other evidence-to-control link: the
        // coarse write tier AND `controls.edit` (#4326, owner decision). Asked
        // HERE, before the archive is staged. The worker asks it again, under
        // the initiator's custom role (#4362), but a refusal there arrives as
        // a per-file error after the request has been accepted.
        const controlId =
            (formData.get('controlId') as string | null) || null;
        if (controlId) {
            await assertMayChangeEvidenceControlLinks(ctx, {
                method: req.method,
                path: req.nextUrl.pathname,
            });
        }

        const file = formData.get('file');
        if (!file || !(file instanceof File)) {
            return jsonResponse(
                { error: 'Missing or invalid file in form data' },
                { status: 400 },
            );
        }

        // Cheap up-front guards — sized + extension + MIME. Each one
        // gives the operator a clearer 4xx than waiting for the
        // worker to bounce the archive.
        if (file.size === 0) {
            return jsonResponse(
                { error: 'Archive is empty' },
                { status: 400 },
            );
        }
        if (file.size > MAX_ARCHIVE_BYTES) {
            return jsonResponse(
                {
                    error: `Archive exceeds the ${MAX_ARCHIVE_BYTES / 1024 / 1024} MB cap`,
                },
                { status: 413 },
            );
        }
        const lowerName = (file.name || '').toLowerCase();
        if (!lowerName.endsWith('.zip')) {
            return jsonResponse(
                { error: 'Only .zip archives are accepted' },
                { status: 415 },
            );
        }
        if (file.type && !ALLOWED_ARCHIVE_MIMES.has(file.type.toLowerCase())) {
            return jsonResponse(
                { error: `Archive MIME "${file.type}" is not accepted` },
                { status: 415 },
            );
        }

        // ── Stage to storage ───────────────────────────────────────
        const storage = getStorageProvider();
        const originalName = file.name || 'bundle.zip';
        const pathKey = buildTenantObjectKey(
            ctx.tenantId,
            'temp',
            `evidence-import-${Date.now()}-${originalName}`,
        );
        const buffer = Buffer.from(await file.arrayBuffer());
        const writeResult = await storage.write(
            pathKey,
            Readable.from(buffer),
            { mimeType: file.type || 'application/zip' },
        );

        // Track the staging upload as a FileRecord so cleanup +
        // observability stay consistent with every other ingest path.
        const fileRecord = await runWithWrittenFile(ctx, { storage, pathKey }, async (db) => {
            const fr = await FileRepository.createPending(db, ctx, {
                pathKey,
                originalName,
                mimeType: file.type || 'application/zip',
                sizeBytes: writeResult.sizeBytes,
                sha256: writeResult.sha256,
                storageProvider: storage.name,
                bucket: env.S3_BUCKET || null,
                domain: 'temp',
            });
            await FileRepository.markStored(db, ctx, fr.id);
            return fr;
        });

        // ── Optional metadata applies to every extracted file ──────
        // (`controlId` is read, and checked, above.)
        const retentionUntil =
            (formData.get('retentionUntil') as string | null) || null;
        const category = (formData.get('category') as string | null) || null;
        // The modal has always posted this. Nothing read it, so the folder an
        // operator typed WAS discarded on every import — fixed by this line
        // plus the `folder` passed to the job below. Stated in the past tense
        // deliberately: while it read as a live defect, an audit grepping for
        // "discarded on every import" re-reported it as one.
        const folder = (formData.get('folder') as string | null) || null;

        // ── Enqueue the worker ─────────────────────────────────────
        const job = await enqueue('evidence-import', {
            tenantId: ctx.tenantId,
            initiatedByUserId: ctx.userId,
            stagingPathKey: pathKey,
            stagingFileRecordId: fileRecord.id,
            controlId,
            retentionUntilIso: retentionUntil,
            category,
            folder,
            requestId: ctx.requestId,
            // The key a key-authenticated request was made with, so the
            // worker acts as the key and not as its user's whole membership.
            ...(ctx.apiKeyId ? { apiKeyId: ctx.apiKeyId } : {}),
        });

        logger.info('evidence-import.enqueued', {
            component: 'evidence-import-route',
            tenantId: ctx.tenantId,
            stagingPathKey: pathKey,
            jobId: job.id,
            sizeBytes: writeResult.sizeBytes,
        });

        return jsonResponse(
            {
                jobId: job.id,
                stagingFileRecordId: fileRecord.id,
                sizeBytes: writeResult.sizeBytes,
                status: 'queued',
            },
            { status: 202 },
        );
    },
);
