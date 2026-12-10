/**
 * External (evidence-based) NIS2 gap assessment, step 1: runs and evidence
 * intake (#6287, epic #6286).
 *
 * A self-assessment asks people the 116 gap questions. An external one takes
 * the client's evidence documents and, in step 2, judges them against the same
 * questions. This module creates an assessment, takes files into it and lists
 * what it holds. Reading each file's text is the `nis2-external-extract` job's
 * work, enqueued here after the file is stored.
 *
 *   upload ──► storeScannedUpload (type, size, virus scan, known-infected
 *   hash, SHA-256 dedup) ──► one Nis2ExternalAssessmentFile per file, PENDING
 *   ──► enqueue nis2-external-extract ──► READY / UNREADABLE / WITHHELD / FAILED
 *
 * The files are the assessment's own (owner decision 2 of #6286): no Evidence
 * row is written, so a raw dump never lands in the evidence register.
 *
 * Several files in one request are taken one at a time, and a file that is
 * refused (wrong type, too large, infected) is reported by name and code
 * without stopping the others: one bad file in a folder of forty must not lose
 * the other thirty-nine.
 *
 * @module app-layer/usecases/nis2-external-assessment
 */
import { z } from 'zod';
import type { RequestContext } from '../types';
import { assertCanRead } from '../policies/common';
import { assertCanRunNis2ExternalAssessment } from '../policies/nis2-external-assessment.policies';
import { logEvent } from '../events/audit';
import { storeScannedUpload } from '../services/scanned-upload';
import { runInTenantContext } from '@/lib/db-context';
import { AppError, badRequest, conflict, notFound } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { enqueue } from '@/app-layer/jobs/queue';
import { logger } from '@/lib/observability/logger';

/** How many files one request may carry. A larger dump goes in several. */
export const MAX_FILES_PER_UPLOAD = 50;
/** How many files one assessment may hold. Bounds every read of its files. */
export const MAX_FILES_PER_ASSESSMENT = 500;
/** How many assessments the list returns, newest first. */
export const MAX_ASSESSMENTS_LISTED = 100;

/**
 * The document types an external assessment reads: those the parser turns
 * into text. Images and spreadsheets are allowed as evidence uploads but
 * carry no text the evaluation could cite, so they are refused here by name
 * rather than accepted and then never read.
 */
export const EXTERNAL_ASSESSMENT_MIME_TYPES: ReadonlySet<string> = new Set([
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'text/plain',
    'text/csv',
]);

export const CreateNis2ExternalAssessmentSchema = z
    .object({ title: z.string().trim().min(1).max(200) })
    .strict();

export type Nis2ExternalFileStatus = 'PENDING' | 'READY' | 'UNREADABLE' | 'WITHHELD' | 'FAILED';

export interface Nis2ExternalAssessmentSummary {
    id: string;
    title: string;
    status: string;
    createdAt: Date;
    fileCount: number;
}

export interface Nis2ExternalAssessmentFileRow {
    id: string;
    originalName: string;
    status: Nis2ExternalFileStatus;
    statusReason: string | null;
    chunkCount: number;
    charCount: number;
    sizeBytes: number;
    extractedAt: Date | null;
    createdAt: Date;
}

export interface Nis2ExternalAssessmentDetail {
    id: string;
    title: string;
    status: string;
    createdAt: Date;
    files: Nis2ExternalAssessmentFileRow[];
}

/** Why one file of an upload was not taken. */
export type UploadRefusalCode =
    | 'FILE_TYPE_NOT_ALLOWED'
    | 'FILE_TOO_LARGE'
    | 'FILE_INFECTED'
    | 'EMPTY_FILE'
    | 'ASSESSMENT_FULL'
    | 'STORE_FAILED';

export interface UploadResult {
    added: Array<{ id: string; originalName: string }>;
    /** Files whose bytes this assessment already holds. Nothing new was written. */
    duplicates: Array<{ originalName: string }>;
    refused: Array<{ originalName: string; code: UploadRefusalCode }>;
}

const REFUSAL_CODES = new Set<UploadRefusalCode>(['FILE_TYPE_NOT_ALLOWED', 'FILE_TOO_LARGE', 'FILE_INFECTED']);

/** The name a file is shown and cited under: sanitised, never empty. */
function displayName(file: File): string {
    const clean = sanitizePlainText(file.name || '').trim();
    return (clean || 'unnamed').slice(0, 255);
}

export async function listNis2ExternalAssessments(
    ctx: RequestContext,
): Promise<Nis2ExternalAssessmentSummary[]> {
    assertCanRead(ctx);
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.nis2ExternalAssessment.findMany({
            where: { tenantId: ctx.tenantId },
            orderBy: { createdAt: 'desc' },
            take: MAX_ASSESSMENTS_LISTED,
            select: { id: true, title: true, status: true, createdAt: true, _count: { select: { files: true } } },
        });
        return rows.map((r) => ({
            id: r.id,
            title: r.title,
            status: r.status,
            createdAt: r.createdAt,
            fileCount: r._count.files,
        }));
    });
}

export async function getNis2ExternalAssessment(
    ctx: RequestContext,
    assessmentId: string,
): Promise<Nis2ExternalAssessmentDetail> {
    assertCanRead(ctx);
    return runInTenantContext(ctx, async (db) => {
        const row = await db.nis2ExternalAssessment.findFirst({
            where: { id: assessmentId, tenantId: ctx.tenantId },
            select: {
                id: true,
                title: true,
                status: true,
                createdAt: true,
                files: {
                    orderBy: { createdAt: 'asc' },
                    take: MAX_FILES_PER_ASSESSMENT,
                    select: {
                        id: true,
                        originalName: true,
                        status: true,
                        statusReason: true,
                        chunkCount: true,
                        charCount: true,
                        extractedAt: true,
                        createdAt: true,
                        fileRecord: { select: { sizeBytes: true } },
                    },
                },
            },
        });
        if (!row) throw notFound('External assessment not found');
        return {
            id: row.id,
            title: row.title,
            status: row.status,
            createdAt: row.createdAt,
            files: row.files.map((f) => ({
                id: f.id,
                originalName: f.originalName,
                status: f.status as Nis2ExternalFileStatus,
                statusReason: f.statusReason,
                chunkCount: f.chunkCount,
                charCount: f.charCount,
                sizeBytes: f.fileRecord.sizeBytes,
                extractedAt: f.extractedAt,
                createdAt: f.createdAt,
            })),
        };
    });
}

export async function createNis2ExternalAssessment(
    ctx: RequestContext,
    input: z.input<typeof CreateNis2ExternalAssessmentSchema>,
): Promise<{ id: string }> {
    assertCanRunNis2ExternalAssessment(ctx);
    const parsed = CreateNis2ExternalAssessmentSchema.parse(input);
    const title = sanitizePlainText(parsed.title).trim();
    if (!title) throw badRequest('A title is required', { reason: 'TITLE_REQUIRED' });
    return runInTenantContext(ctx, async (db) => {
        const created = await db.nis2ExternalAssessment.create({
            data: { tenantId: ctx.tenantId, title, createdById: ctx.userId ?? null },
            select: { id: true },
        });
        await logEvent(db, ctx, {
            action: 'NIS2_EXTERNAL_ASSESSMENT_CREATED',
            entityType: 'Nis2ExternalAssessment',
            entityId: created.id,
            detailsJson: { category: 'custom', event: 'nis2_external_assessment_created' },
        });
        return created;
    });
}

/** The assessment must exist in this tenant and still be collecting evidence. */
async function assertCollecting(ctx: RequestContext, assessmentId: string): Promise<void> {
    const row = await runInTenantContext(ctx, (db) =>
        db.nis2ExternalAssessment.findFirst({
            where: { id: assessmentId, tenantId: ctx.tenantId },
            select: { status: true },
        }),
    );
    if (!row) throw notFound('External assessment not found');
    if (row.status !== 'DRAFT') {
        throw conflict('Evidence can be added or removed only before the assessment is evaluated.');
    }
}

export async function addNis2ExternalAssessmentFiles(
    ctx: RequestContext,
    assessmentId: string,
    files: readonly File[],
): Promise<UploadResult> {
    assertCanRunNis2ExternalAssessment(ctx);
    if (files.length === 0) throw badRequest('No file was uploaded', { reason: 'NO_FILES' });
    if (files.length > MAX_FILES_PER_UPLOAD) {
        throw badRequest(`Upload at most ${MAX_FILES_PER_UPLOAD} files at a time`, { reason: 'TOO_MANY_FILES' });
    }
    await assertCollecting(ctx, assessmentId);

    const result: UploadResult = { added: [], duplicates: [], refused: [] };
    const toExtract: string[] = [];

    for (const file of files) { // guardrail-allow: n+1 — each file is stored before its row is checked; at most MAX_FILES_PER_UPLOAD
        const originalName = displayName(file);
        if (file.size === 0) {
            result.refused.push({ originalName, code: 'EMPTY_FILE' });
            continue;
        }
        let stored;
        try {
            stored = await storeScannedUpload(ctx, file, EXTERNAL_ASSESSMENT_MIME_TYPES);
        } catch (err) {
            // The upload path's own refusals are reported per file; anything
            // else is a fault in storage and is named as one, never swallowed
            // into "not allowed".
            const code = err instanceof AppError && REFUSAL_CODES.has(err.message as UploadRefusalCode)
                ? (err.message as UploadRefusalCode)
                : 'STORE_FAILED';
            if (code === 'STORE_FAILED') {
                logger.error('nis2-external: storing an uploaded file failed', {
                    component: 'nis2-external-assessment',
                    assessmentId,
                    error: err instanceof Error ? err.message : String(err),
                });
            }
            result.refused.push({ originalName, code });
            continue;
        }

        const outcome = await runInTenantContext(ctx, async (db) => {
            const already = await db.nis2ExternalAssessmentFile.findFirst({
                where: { tenantId: ctx.tenantId, assessmentId, fileRecordId: stored.fileRecordId },
                select: { id: true },
            });
            if (already) return { kind: 'duplicate' as const };
            const count = await db.nis2ExternalAssessmentFile.count({
                where: { tenantId: ctx.tenantId, assessmentId },
            });
            if (count >= MAX_FILES_PER_ASSESSMENT) return { kind: 'full' as const };
            const row = await db.nis2ExternalAssessmentFile.create({
                data: {
                    tenantId: ctx.tenantId,
                    assessmentId,
                    fileRecordId: stored.fileRecordId,
                    originalName,
                    uploadedById: ctx.userId ?? null,
                },
                select: { id: true },
            });
            await logEvent(db, ctx, {
                action: 'NIS2_EXTERNAL_ASSESSMENT_FILE_ADDED',
                entityType: 'Nis2ExternalAssessment',
                entityId: assessmentId,
                detailsJson: {
                    category: 'custom',
                    event: 'nis2_external_assessment_file_added',
                    fileId: row.id,
                    fileRecordId: stored.fileRecordId,
                    sizeBytes: stored.sizeBytes,
                },
            });
            return { kind: 'added' as const, id: row.id };
        });

        if (outcome.kind === 'duplicate') result.duplicates.push({ originalName });
        else if (outcome.kind === 'full') result.refused.push({ originalName, code: 'ASSESSMENT_FULL' });
        else {
            result.added.push({ id: outcome.id, originalName });
            toExtract.push(outcome.id);
        }
    }

    // After every row has committed: the job reads the row it is given.
    for (const fileId of toExtract) {
        await enqueueExtraction(ctx, fileId);
    }
    return result;
}

/**
 * Queue one file's text extraction. A queue that refuses leaves no PENDING row
 * behind that nothing will ever read: the file is marked FAILED with
 * `ENQUEUE_FAILED`, which the page shows and "Read again" clears.
 */
async function enqueueExtraction(ctx: RequestContext, fileId: string): Promise<void> {
    try {
        await enqueue('nis2-external-extract', {
            tenantId: ctx.tenantId,
            fileId,
            requestId: ctx.requestId,
        });
    } catch (err) {
        logger.error('nis2-external: enqueueing text extraction failed', {
            component: 'nis2-external-assessment',
            fileId,
            error: err instanceof Error ? err.message : String(err),
        });
        await runInTenantContext(ctx, (db) =>
            db.nis2ExternalAssessmentFile.updateMany({
                where: { id: fileId, tenantId: ctx.tenantId, status: 'PENDING' },
                data: { status: 'FAILED', statusReason: 'ENQUEUE_FAILED' },
            }),
        );
    }
}

export async function removeNis2ExternalAssessmentFile(
    ctx: RequestContext,
    assessmentId: string,
    fileId: string,
): Promise<{ removed: true }> {
    assertCanRunNis2ExternalAssessment(ctx);
    await assertCollecting(ctx, assessmentId);
    return runInTenantContext(ctx, async (db) => {
        // The row and its chunks go; the FileRecord stays, because uploads
        // deduplicate by hash and the same bytes may back evidence.
        const deleted = await db.nis2ExternalAssessmentFile.deleteMany({
            where: { id: fileId, assessmentId, tenantId: ctx.tenantId },
        });
        if (deleted.count === 0) throw notFound('File not found in this assessment');
        await logEvent(db, ctx, {
            action: 'NIS2_EXTERNAL_ASSESSMENT_FILE_REMOVED',
            entityType: 'Nis2ExternalAssessment',
            entityId: assessmentId,
            detailsJson: { category: 'custom', event: 'nis2_external_assessment_file_removed', fileId },
        });
        return { removed: true as const };
    });
}

/**
 * Read a file again after its read FAILED or it was UNREADABLE — the parser
 * was down, or storage did not answer. A WITHHELD file is not offered: the
 * guard would hold the same text again, and the way past it is a different
 * document. A READY file has text already.
 */
export const REREADABLE_STATUSES: ReadonlySet<Nis2ExternalFileStatus> = new Set(['FAILED', 'UNREADABLE']);

export async function rereadNis2ExternalAssessmentFile(
    ctx: RequestContext,
    assessmentId: string,
    fileId: string,
): Promise<{ queued: true }> {
    assertCanRunNis2ExternalAssessment(ctx);
    await assertCollecting(ctx, assessmentId);
    const reset = await runInTenantContext(ctx, (db) =>
        db.nis2ExternalAssessmentFile.updateMany({
            where: {
                id: fileId,
                assessmentId,
                tenantId: ctx.tenantId,
                status: { in: [...REREADABLE_STATUSES] },
            },
            data: { status: 'PENDING', statusReason: null, extractedAt: null },
        }),
    );
    if (reset.count === 0) {
        throw conflict('Only a file whose read failed can be read again.');
    }
    await enqueueExtraction(ctx, fileId);
    return { queued: true as const };
}
