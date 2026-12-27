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
 *   upload ──► storeUpload (type, size, known-infected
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
 * A ZIP (#6294) is stored as it is (size-checked) and recorded PENDING on
 * `Nis2ExternalAssessmentArchive`; the `nis2-external-unpack` job opens it and
 * takes each document through `takeNis2ExternalAssessmentFile`, the same
 * intake as an upload, so a document from an archive passes every check a
 * document uploaded on its own does and counts against the same cap.
 *
 * @module app-layer/usecases/nis2-external-assessment
 */
import type { ArchiveImport } from '@prisma/client';
import { z } from 'zod';
import type { RequestContext } from '../types';
import { assertCanRead } from '../policies/common';
import { assertCanRunNis2ExternalAssessment } from '../policies/nis2-external-assessment.policies';
import { logEvent } from '../events/audit';
import { FileRepository } from '../repositories/FileRepository';
import { storeUpload } from '../services/stored-upload';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { failureCode } from '@/lib/errors/failure-code';
import { AppError, badRequest, conflict, ConflictError, notFound } from '@/lib/errors/types';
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

/** The media types a browser sends a ZIP under. */
const ZIP_MIME_TYPES: ReadonlySet<string> = new Set(['application/zip', 'application/x-zip-compressed']);
/** What an archive is stored as before it is unpacked. */
const ARCHIVE_STORE_TYPES: ReadonlySet<string> = new Set(['application/zip']);
/** How many archives a person may have waiting to be unpacked. Each one that waits makes the others ask for their turn less often. */
const MAX_WAITING_ARCHIVES = 10;
/** An archive nobody said anything of for this long is asked for again. */
const ARCHIVE_SILENCE_MS = 2 * 60_000;
/** How many archives the detail view lists, newest first. */
export const MAX_ARCHIVES_LISTED = 100;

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

export type Nis2ExternalArchiveStatus = 'PENDING' | 'UNPACKED' | 'FAILED';

/** Why one entry of an archive was not taken. */
export type ArchiveEntryRefusalCode =
    | UploadRefusalCode
    /** A path that could escape its folder: `..`, absolute, a drive, a backslash. */
    | 'UNSAFE_PATH'
    /** Compressed more than 100:1: read as a ZIP bomb, never inflated. */
    | 'ZIP_BOMB_RATIO'
    /** An archive inside the archive. Only one level is unpacked. */
    | 'NESTED_ARCHIVE'
    /** A link or another thing that is no file. */
    | 'NOT_A_FILE'
    /** Locked with a password. */
    | 'ENCRYPTED'
    /** Packed in a way only a few tools can undo. */
    | 'UNKNOWN_COMPRESSION'
    /** A later entry of the archive has the same path, and is the one taken. */
    | 'DUPLICATE_NAME'
    /** Its bytes are not what the archive says they are. */
    | 'ENTRY_UNREADABLE';

/** One entry of an unpacked archive, by its path inside the archive. */
export interface Nis2ExternalArchiveEntry {
    name: string;
    outcome: 'ADDED' | 'DUPLICATE' | 'REFUSED';
    code?: ArchiveEntryRefusalCode;
}

export interface Nis2ExternalAssessmentArchiveRow {
    id: string;
    originalName: string;
    status: Nis2ExternalArchiveStatus;
    statusReason: string | null;
    entryCount: number;
    addedCount: number;
    duplicateCount: number;
    refusedCount: number;
    /** Every entry the unpacking reported; empty while PENDING. */
    entries: Nis2ExternalArchiveEntry[];
    /** While PENDING, how many of its files were looked at; null until its list of files was read. */
    progress: { done: number; total: number } | null;
    /** It goes on by itself once the server has room for the next file, and ends if it has none for a day. */
    waitsForRoom: boolean;
    createdAt: Date;
    finishedAt: Date | null;
}

export interface Nis2ExternalAssessmentDetail {
    id: string;
    title: string;
    status: string;
    createdAt: Date;
    files: Nis2ExternalAssessmentFileRow[];
    archives: Nis2ExternalAssessmentArchiveRow[];
}

/** Why one file of an upload was not taken. */
export type UploadRefusalCode =
    | 'FILE_TYPE_NOT_ALLOWED'
    | 'FILE_TOO_LARGE'
    | 'FILE_INFECTED'
    | 'EMPTY_FILE'
    | 'ASSESSMENT_FULL'
    /** The person has ten archives that wait to be unpacked. */
    | 'TOO_MANY_WAITING'
    | 'STORE_FAILED';

export interface UploadResult {
    added: Array<{ id: string; originalName: string }>;
    /** Files whose bytes this assessment already holds. Nothing new was written. */
    duplicates: Array<{ originalName: string }>;
    refused: Array<{ originalName: string; code: UploadRefusalCode }>;
    /** ZIP archives stored and queued for unpacking; their entries are reported on the assessment. */
    archives: Array<{ id: string; originalName: string }>;
}

const REFUSAL_CODES = new Set<UploadRefusalCode>(['FILE_TYPE_NOT_ALLOWED', 'FILE_TOO_LARGE', 'FILE_INFECTED']);

/** The name a file is shown and cited under: sanitised, never empty. */
export function displayName(file: { name: string }): string {
    const clean = sanitizePlainText(file.name || '').trim();
    return (clean || 'unnamed').slice(0, 255);
}

/** The stored entry list, or none when it is absent or not the shape written. */
export function readArchiveEntries(json: string | null): Nis2ExternalArchiveEntry[] {
    if (!json) return [];
    try {
        const parsed: unknown = JSON.parse(json);
        if (!Array.isArray(parsed)) return [];
        return parsed.filter(
            (e): e is Nis2ExternalArchiveEntry =>
                typeof e === 'object' && e !== null &&
                typeof (e as { name?: unknown }).name === 'string' &&
                ['ADDED', 'DUPLICATE', 'REFUSED'].includes((e as { outcome?: unknown }).outcome as string),
        );
    } catch {
        return [];
    }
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
    const { detail, imports } = await runInTenantContext(ctx, async (db) => {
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
                archives: {
                    orderBy: { createdAt: 'desc' },
                    take: MAX_ARCHIVES_LISTED,
                    select: {
                        id: true,
                        originalName: true,
                        status: true,
                        statusReason: true,
                        entryCount: true,
                        addedCount: true,
                        duplicateCount: true,
                        refusedCount: true,
                        entriesJson: true,
                        createdAt: true,
                        finishedAt: true,
                    },
                },
            },
        });
        if (!row) throw notFound('External assessment not found');
        const imports = await readImportsOf(db, ctx, row.archives.filter((a) => a.status === 'PENDING').map((a) => a.id));
        const detail: Nis2ExternalAssessmentDetail = {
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
            archives: row.archives.map((a) => ({
                id: a.id,
                originalName: a.originalName,
                status: a.status as Nis2ExternalArchiveStatus,
                statusReason: a.statusReason,
                entryCount: a.entryCount,
                addedCount: a.addedCount,
                duplicateCount: a.duplicateCount,
                refusedCount: a.refusedCount,
                entries: readArchiveEntries(a.entriesJson),
                progress: progressOf(imports.get(a.id)),
                waitsForRoom: Boolean(imports.get(a.id)?.roomShortSince),
                createdAt: a.createdAt,
                finishedAt: a.finishedAt,
            })),
        };
        return { detail, imports };
    });
    await askForQuietArchives(ctx, detail.archives, imports);
    return detail;
}

type UnpackingState = Pick<ArchiveImport, 'entryCount' | 'nextEntry' | 'roomShortSince' | 'updatedAt'>;

/** How the unpacking of each of these archives stands, by the archive's id. */
async function readImportsOf(db: PrismaTx, ctx: RequestContext, archiveIds: string[]): Promise<ReadonlyMap<string, UnpackingState>> {
    if (archiveIds.length === 0) return new Map();
    const rows = await db.archiveImport.findMany({
        where: { tenantId: ctx.tenantId, importKind: 'NIS2_EXTERNAL', targetId: { in: archiveIds } },
        orderBy: { id: 'asc' },
        take: archiveIds.length,
        select: { targetId: true, entryCount: true, nextEntry: true, roomShortSince: true, updatedAt: true },
    });
    return new Map(rows.map(({ targetId, ...state }) => [targetId!, state]));
}

function progressOf(state: UnpackingState | undefined): { done: number; total: number } | null {
    return state && state.entryCount !== null ? { done: state.nextEntry, total: state.entryCount } : null;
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

/** Who may add a file to this assessment, and whether it still takes one. */
export async function assertMayAddNis2ExternalFile(ctx: RequestContext, assessmentId: string): Promise<void> {
    assertCanRunNis2ExternalAssessment(ctx);
    await assertCollecting(ctx, assessmentId);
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

/** True when an upload is a ZIP archive, by its media type or its name. */
export function isZipUpload(file: { name: string; type: string }): boolean {
    return ZIP_MIME_TYPES.has(file.type) || /\.zip$/i.test(file.name || '');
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

    const result: UploadResult = { added: [], duplicates: [], refused: [], archives: [] };
    const toExtract: string[] = [];
    const toUnpack: string[] = [];

    for (const file of files) { // guardrail-allow: n+1 — each file is stored before its row is checked; at most MAX_FILES_PER_UPLOAD
        const originalName = displayName(file);
        if (isZipUpload(file)) {
            const staged = await stageArchive(ctx, assessmentId, file, originalName);
            if (staged.kind === 'refused') result.refused.push({ originalName, code: staged.code });
            else if (staged.kind === 'duplicate') result.duplicates.push({ originalName });
            else {
                result.archives.push({ id: staged.id, originalName });
                toUnpack.push(staged.id);
            }
            continue;
        }
        const outcome = await takeNis2ExternalAssessmentFile(ctx, assessmentId, file, originalName);
        if (outcome.kind === 'duplicate') result.duplicates.push({ originalName });
        else if (outcome.kind === 'refused') result.refused.push({ originalName, code: outcome.code });
        else {
            result.added.push({ id: outcome.id, originalName });
            toExtract.push(outcome.id);
        }
    }

    // After every row has committed: each job reads the row it is given.
    for (const fileId of toExtract) {
        await enqueueNis2ExternalExtraction(ctx, fileId);
    }
    for (const archiveId of toUnpack) {
        await enqueueNis2ExternalUnpack(ctx, archiveId);
    }
    return result;
}

export type TakeFileOutcome =
    | { kind: 'added'; id: string }
    | { kind: 'duplicate'; id: string }
    | { kind: 'refused'; code: UploadRefusalCode };

/**
 * Take one document into the assessment: store it (type, size,
 * known-infected hash, SHA-256 dedup), then write its row unless the
 * assessment already holds those bytes or is full. Shared by an upload and by
 * the unpacking of an archive, so a file from a ZIP passes exactly the checks
 * a file uploaded on its own does. The caller enqueues the extraction after
 * the row has committed.
 */
export async function takeNis2ExternalAssessmentFile(
    ctx: RequestContext,
    assessmentId: string,
    file: File,
    originalName: string,
    via?: { archiveId: string },
): Promise<TakeFileOutcome> {
    if (file.size === 0) return { kind: 'refused', code: 'EMPTY_FILE' };
    let stored;
    try {
        stored = await storeUpload(ctx, file, EXTERNAL_ASSESSMENT_MIME_TYPES);
    } catch (err) {
        return { kind: 'refused', code: storeRefusalCode(err, assessmentId) };
    }

    return runInTenantContext(ctx, (db) => recordNis2ExternalFileInTx(db, ctx, assessmentId, stored, originalName, via));
}

/**
 * Write one stored file's row, unless the assessment already holds those bytes
 * or is full, in the caller's transaction.
 */
export async function recordNis2ExternalFileInTx(
    db: PrismaTx,
    ctx: RequestContext,
    assessmentId: string,
    stored: { fileRecordId: string; sizeBytes: number },
    originalName: string,
    via?: { archiveId: string },
): Promise<TakeFileOutcome> {
    // An identical upload's stored record may have been deleted since.
    if (!(await FileRepository.holdForAttach(db, ctx.tenantId, [stored.fileRecordId]))) {
        return { kind: 'refused', code: 'STORE_FAILED' };
    }
    const already = await db.nis2ExternalAssessmentFile.findFirst({
        where: { tenantId: ctx.tenantId, assessmentId, fileRecordId: stored.fileRecordId },
        select: { id: true },
    });
    if (already) return { kind: 'duplicate', id: already.id };
    const count = await db.nis2ExternalAssessmentFile.count({
        where: { tenantId: ctx.tenantId, assessmentId },
    });
    if (count >= MAX_FILES_PER_ASSESSMENT) return { kind: 'refused', code: 'ASSESSMENT_FULL' };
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
            ...(via ? { archiveId: via.archiveId } : {}),
        },
    });
    return { kind: 'added', id: row.id };
}

/**
 * The upload path's own refusals are reported per file; anything else is a
 * fault in storage and is named as one, never swallowed into "not allowed".
 */
function storeRefusalCode(err: unknown, assessmentId: string): UploadRefusalCode {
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
    return code;
}

/**
 * Store a ZIP as uploaded (size-checked, like any upload) and record it
 * PENDING for the `nis2-external-unpack` job. Nothing is unpacked here: a
 * large archive would hold the request for minutes. An archive whose bytes
 * this assessment already holds is a duplicate, not a second unpacking.
 */
async function stageArchive(
    ctx: RequestContext,
    assessmentId: string,
    file: File,
    originalName: string,
): Promise<{ kind: 'staged' | 'duplicate'; id: string } | { kind: 'refused'; code: UploadRefusalCode }> {
    if (file.size === 0) return { kind: 'refused', code: 'EMPTY_FILE' };
    if (await hasTooManyWaiting(ctx)) return { kind: 'refused', code: 'TOO_MANY_WAITING' };
    // Browsers name a ZIP several ways (application/x-zip-compressed on
    // Windows, nothing at all elsewhere); it is stored under the one name the
    // storage allowlist carries.
    const zip = file.type === 'application/zip' ? file : new File([file], file.name || 'archive.zip', { type: 'application/zip' });
    let stored;
    try {
        stored = await storeUpload(ctx, zip, ARCHIVE_STORE_TYPES);
    } catch (err) {
        return { kind: 'refused', code: storeRefusalCode(err, assessmentId) };
    }
    return runInTenantContext(ctx, (db) => recordNis2ExternalArchiveInTx(db, ctx, assessmentId, stored, originalName));
}

async function hasTooManyWaiting(ctx: RequestContext): Promise<boolean> {
    return (await runInTenantContext(ctx, (db) => db.nis2ExternalAssessmentArchive.count({
        where: { tenantId: ctx.tenantId, uploadedById: ctx.userId, status: 'PENDING' },
    }))) >= MAX_WAITING_ARCHIVES;
}

/** Asked before the first piece of an archive is sent. */
export async function assertMayAddNis2ExternalArchive(ctx: RequestContext): Promise<void> {
    if (await hasTooManyWaiting(ctx)) {
        throw new ConflictError('You already have ten ZIP archives that wait to be unpacked. Try again when some of them are done.', { reason: 'TOO_MANY_WAITING' });
    }
}

/**
 * Ask again for the archives whose unpacking said nothing for a while: a job
 * that two restarts met is gone from the queue. Asking for one that is still
 * there adds nothing.
 */
async function askForQuietArchives(
    ctx: RequestContext,
    archives: ReadonlyArray<{ id: string; status: string; createdAt: Date }>,
    imports: ReadonlyMap<string, UnpackingState>,
): Promise<void> {
    const before = new Date(Date.now() - ARCHIVE_SILENCE_MS);
    const quiet = archives.filter(({ id, status, createdAt }) => status === 'PENDING' && (imports.get(id)?.updatedAt ?? createdAt) < before);
    try {
        for (const { id } of quiet) await enqueue('nis2-external-unpack', { tenantId: ctx.tenantId, archiveId: id }, { jobId: unpackJobId(id) });
    } catch (err) {
        // Nothing is lost: the next look, or the daily sweep, asks again.
        logger.warn('nis2-external: a quiet archive could not be asked for again', { component: 'nis2-external-assessment', code: failureCode(err) });
    }
}

/** Write a stored archive's row, unless the assessment already took an archive of those bytes, in the caller's transaction. */
export async function recordNis2ExternalArchiveInTx(
    db: PrismaTx,
    ctx: RequestContext,
    assessmentId: string,
    stored: { fileRecordId: string; sizeBytes: number },
    originalName: string,
): Promise<{ kind: 'staged' | 'duplicate'; id: string } | { kind: 'refused'; code: 'STORE_FAILED' }> {
    if (!(await FileRepository.holdForAttach(db, ctx.tenantId, [stored.fileRecordId]))) {
        return { kind: 'refused', code: 'STORE_FAILED' };
    }
    const already = await db.nis2ExternalAssessmentArchive.findFirst({
        // One that could not be unpacked may be uploaded again.
        where: { tenantId: ctx.tenantId, assessmentId, fileRecordId: stored.fileRecordId, status: { not: 'FAILED' } },
        select: { id: true },
    });
    if (already) return { kind: 'duplicate', id: already.id };
    const row = await db.nis2ExternalAssessmentArchive.create({
        data: {
            tenantId: ctx.tenantId,
            assessmentId,
            fileRecordId: stored.fileRecordId,
            originalName,
            uploadedById: ctx.userId,
        },
        select: { id: true },
    });
    await logEvent(db, ctx, {
        action: 'NIS2_EXTERNAL_ASSESSMENT_ARCHIVE_ADDED',
        entityType: 'Nis2ExternalAssessment',
        entityId: assessmentId,
        detailsJson: {
            category: 'custom',
            event: 'nis2_external_assessment_archive_added',
            archiveId: row.id,
            fileRecordId: stored.fileRecordId,
            sizeBytes: stored.sizeBytes,
        },
    });
    return { kind: 'staged', id: row.id };
}

/** The archive's own job, so a second ask while one waits or runs adds none. */
export function unpackJobId(archiveId: string): string {
    return `nis2-external-unpack-${archiveId}`;
}

/**
 * Queue one archive's unpacking. A queue that refuses leaves no PENDING
 * archive behind that nothing will ever unpack: it is marked FAILED with
 * `ENQUEUE_FAILED`, and uploading it again stages it afresh.
 */
export async function enqueueNis2ExternalUnpack(ctx: RequestContext, archiveId: string): Promise<void> {
    try {
        await enqueue('nis2-external-unpack', { tenantId: ctx.tenantId, archiveId }, { jobId: unpackJobId(archiveId) });
    } catch (err) {
        logger.error('nis2-external: enqueueing an archive unpack failed', {
            component: 'nis2-external-assessment',
            archiveId,
            error: err instanceof Error ? err.message : String(err),
        });
        await runInTenantContext(ctx, (db) =>
            db.nis2ExternalAssessmentArchive.updateMany({
                where: { id: archiveId, tenantId: ctx.tenantId, status: 'PENDING' },
                data: { status: 'FAILED', statusReason: 'ENQUEUE_FAILED', finishedAt: new Date() },
            }),
        );
    }
}

/**
 * Queue one file's text extraction. A queue that refuses leaves no PENDING row
 * behind that nothing will ever read: the file is marked FAILED with
 * `ENQUEUE_FAILED`, which the page shows and "Read again" clears.
 */
export async function enqueueNis2ExternalExtraction(ctx: RequestContext, fileId: string): Promise<void> {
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
    await enqueueNis2ExternalExtraction(ctx, fileId);
    return { queued: true as const };
}
