/**
 * An upload, from its start to its file (Islestone modules A31a and A32a; Islestone's
 * `file-upload.ts`, `attachment-bind.ts` and the upload half of `attachment.ts`,
 * sub-phases 4.4a to 4.4c, same licensor; its ADR 0017 and owner decisions
 * 450 to 456).
 *
 *   - `startUpload`: a tus creation. What the file is attached to decides who
 *     may (`assertCanAttach`); the store, the scanner and the workspace's
 *     switch must be on; the bytes are reserved on the workspace's counter
 *     under its lock, so two uploads that together pass the total leave exactly
 *     one reserved. A page's starts in `./page-attachment.ts`, through the same
 *     `startUploadInTx`.
 *   - `assertOwnUpload`: a chunk or a resume probe reaches only the caller's own
 *     live upload, through the routes of the place it was started for; anyone
 *     else's is the same 404. So is one's own once its place is closed to them
 *     (8.4b): an upload lives a day, and who may put a file somewhere is asked
 *     with each request and as the file is attached, not only as it began.
 *   - `finishUpload`: the last byte arrived. The pending file is made and,
 *     unless it waits for a comment, attached, in one transaction; its check is
 *     queued after the commit (the sweep queues it again when that fails).
 *   - `cancelUpload`: the person stops an unfinished one; its reservation
 *     comes back and its chunks go.
 *
 * A name is sanitised, NFC and at most 255 characters, encrypted by the
 * manifest, and in no log and no audit entry.
 */
import { unlink } from 'node:fs/promises';

import type { AttachmentParent, FileStore } from '@prisma/client';

import { logEvent } from '@/app-layer/events/audit';
import { assertCanAttach } from '@/app-layer/policies/pm/file';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { assertCanReadPages } from '@/app-layer/policies/pm/page';
import { assertCanReadChecklists } from '@/app-layer/policies/pm/checklist';
import { assertCanReadWorkItems } from '@/app-layer/policies/pm/work-item';
import { AttachmentSearchVectorRepository, placeOfName } from '@/app-layer/repositories/pm/AttachmentSearchVectorRepository';
import { FileRepository, onItem, placeOf, type FileParent, type FilePlace, type FileUploadRow, type PlaceColumns, type StoredFileRow } from '@/app-layer/repositories/pm/FileRepository';
import { PageRepository } from '@/app-layer/repositories/pm/PageRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { AppError, badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { logger } from '@/lib/observability/logger';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { ATTACHMENTS_PER_PARENT, COMMENT_UPLOADS_MAX, EMBEDDED_PER_PAGE, EVIDENCE_PER_CHECK_RESULT } from '@/lib/pm/files/attachments';
import { fileCeilings, stagedUploadPath } from '@/lib/pm/files/config';
import { effectiveLimits, release, reserve } from '@/lib/pm/files/limits';
import { scannerAnswers } from '@/lib/pm/files/scanner';
import { configuredFileStore } from '@/lib/pm/files/storage';
import { guestFileAllowance } from '@/lib/pm/guests/config';
import { sanitizePlainText } from '@/lib/security/sanitize';

import { loadWritableItem } from './work-item-shared';

/** The longest stored file name, after NFC. */
export const FILE_NAME_MAX = 255;
/** An upload nothing finished in this long is ended by the sweep. */
export const UPLOAD_LIFETIME_MS = 24 * 60 * 60 * 1000;

/** A stored file's name: sanitised, NFC, without control characters, at most 255 characters, never empty. */
export function cleanFileName(raw: string): string {
    const clean = sanitizePlainText(raw)
        .normalize('NFC')
        .replace(/[\u0000-\u001f\u007f]/g, '')
        .trim();
    const cut = Array.from(clean).slice(0, FILE_NAME_MAX).join('');
    return cut.length > 0 ? cut : 'file';
}

export const storageOff = () => new AppError('File storage is not set up on this deployment.', 'SERVICE_UNAVAILABLE', 503, true, { reason: 'FILE_STORAGE_OFF' });
export const checksUnavailable = () => new AppError('Files cannot be checked for malware right now. Try again later.', 'SERVICE_UNAVAILABLE', 503, true, { reason: 'FILE_CHECKS_UNAVAILABLE' });
const tooMany = (limit: number) => new ConflictError(`At most ${limit} files can be attached here.`, { reason: 'TOO_MANY_ATTACHMENTS', limit });

export interface StartUploadInput {
    parent: 'WORK_ITEM' | 'COMMENT';
    workItemId: string;
    fileName: string;
    byteCount: bigint;
}

/** Whose routes an upload is reached through: the work items', one page's (A32a), or one check result's (A32d). */
export type UploadSurface = 'items' | { pageId: string } | { checkResultId: string };

/** A new upload: what it is for, its name and its length. */
export interface NewUpload {
    parent: AttachmentParent;
    place: FilePlace;
    /** EMBEDDED: an image of the page's text or canvas (A32h). */
    placement?: 'EMBEDDED';
    fileName: string;
    byteCount: bigint;
}

/** Reserve the bytes on the workspace's counter and write the row, or refuse with the limit it passed. */
async function reserveInTx(db: PrismaTx, ctx: RequestContext, input: NewUpload, now: Date): Promise<FileUploadRow> {
    const settings = await FileRepository.settings(db, ctx);
    if (settings && !settings.attachmentsOn) throw new ConflictError('Attachments are turned off in this workspace.', { reason: 'ATTACHMENTS_OFF' });
    const limits = effectiveLimits(fileCeilings(), settings);
    const outcome = reserve(await FileRepository.lockUsage(db, ctx), limits, input.byteCount);
    if (!outcome.ok) {
        throw outcome.reason === 'TOO_LARGE'
            ? new AppError('This file is larger than the workspace allows.', 'PAYLOAD_TOO_LARGE', 413, true, { reason: 'FILE_TOO_LARGE' })
            : new AppError('The workspace has no room for this file.', 'PAYLOAD_TOO_LARGE', 413, true, { reason: 'FILE_LIMIT_REACHED' });
    }
    // A guest has a share of the space, so none of them can fill it for the workspace's own people.
    if (ctx.projectGuest && (await FileRepository.bytesOf(db, ctx, ctx.userId)) + input.byteCount > guestFileAllowance(limits.maxWorkspaceBytes)) {
        throw new AppError('You have used the file space that a guest has in this workspace.', 'PAYLOAD_TOO_LARGE', 413, true, { reason: 'GUEST_FILE_LIMIT_REACHED' });
    }
    await FileRepository.setUsage(db, ctx, outcome.usage);
    return FileRepository.createUpload(db, ctx, {
        parent: input.parent,
        ...input.place,
        commentId: null,
        placement: input.placement ?? 'LISTED',
        uploadedByUserId: ctx.userId,
        fileName: cleanFileName(input.fileName),
        byteCount: input.byteCount,
        expiresAt: new Date(now.getTime() + UPLOAD_LIFETIME_MS),
    });
}

/** What every start needs before it reserves anything: some bytes, a store and a scanner that answers. */
export async function assertUploadable(byteCount: bigint): Promise<void> {
    if (byteCount <= BigInt(0)) throw badRequest('An empty file cannot be attached.', { reason: 'FILE_EMPTY' });
    if (!configuredFileStore()) throw storageOff();
    if (!(await scannerAnswers())) throw checksUnavailable();
}

/** The upload's row, its bytes reserved and its place's cap held. The caller has loaded the place as one the person may change. */
export async function startUploadInTx(db: PrismaTx, ctx: RequestContext, input: NewUpload, now: Date): Promise<{ id: string }> {
    // The counter's lock is taken with the reservation, so the caps below
    // are read under it: two starts never both take the last place.
    const upload = await reserveInTx(db, ctx, input, now);
    const ownCap = input.placement === 'EMBEDDED' ? EMBEDDED_PER_PAGE : input.parent === 'CHECK_RESULT' ? EVIDENCE_PER_CHECK_RESULT : ATTACHMENTS_PER_PARENT;
    const [held, cap] =
        input.parent === 'COMMENT'
            ? [await FileRepository.countCommentDrafts(db, ctx, input.place, now), COMMENT_UPLOADS_MAX]
            : [await FileRepository.countOwn(db, ctx, input.place, input.placement ?? 'LISTED', now), ownCap];
    if (held > cap) throw tooMany(cap);
    await logEvent(db, ctx, {
        action: 'FILE_UPLOAD_STARTED',
        entityType: 'FileUpload',
        entityId: upload.id,
        details: 'An upload was started',
        detailsJson: { category: 'entity_lifecycle', entityName: 'FileUpload', operation: 'created' },
        metadata: { parent: input.parent, ...placeIds(input.place), byteCount: Number(input.byteCount) },
    });
    return { id: upload.id };
}

/** The one id an audit entry names a file's place by. */
export function placeIds(row: PlaceColumns): { workItemId: string | null } | { pageId: string } | { checkResultId: string } | { checklistRecordId: string } {
    if (row.checklistRecordId !== null) return { checklistRecordId: row.checklistRecordId };
    if (row.checkResultId !== null) return { checkResultId: row.checkResultId };
    return row.pageId === null ? { workItemId: row.workItemId } : { pageId: row.pageId };
}

/** A tus creation: the row it returns names the upload, never tus. */
export async function startUpload(ctx: RequestContext, input: StartUploadInput, now: Date = new Date()): Promise<{ id: string }> {
    await assertCanReadWorkItems(ctx, input.workItemId);
    await assertCanAttach(ctx, input.parent, input.workItemId);
    await assertUploadable(input.byteCount);
    return runInPmContext(ctx, async (db) => {
        await loadWritableItem(db, ctx, await visibleProjects(ctx, db), input.workItemId);
        return startUploadInTx(db, ctx, { parent: input.parent, place: onItem(input.workItemId), fileName: input.fileName, byteCount: input.byteCount }, now);
    });
}

/** The key that reads the place: the work items', the pages', or the checklists'. */
function assertCanReach(ctx: RequestContext, surface: UploadSurface): Promise<void> {
    if (surface === 'items') return assertCanReadWorkItems(ctx);
    return 'pageId' in surface ? assertCanReadPages(ctx, surface.pageId) : assertCanReadChecklists(ctx);
}
/** An upload is reached only through the routes of the place it was started for, whose keys they carry. */
function reachedBy(upload: PlaceColumns, surface: UploadSurface): boolean {
    if (surface === 'items') return upload.workItemId !== null;
    return 'pageId' in surface ? upload.pageId === surface.pageId : upload.checkResultId === surface.checkResultId;
}

/**
 * Whether the place an upload is for is there and closed to the caller by now: its
 * project was made private or they were taken out of it, it moved into one they do not
 * see, or a guest's level there is below what the request asks. A place that is gone is
 * the check's to find. A check result is asked by its own routes (`evidenceUploadsOf`).
 */
async function isClosedTo(db: PrismaTx, ctx: RequestContext, upload: FileUploadRow): Promise<boolean> {
    const v = await visibleProjects(ctx, db);
    if (upload.workItemId !== null && (await WorkItemRepository.findVisible(db, ctx, v, upload.workItemId))) return false;
    if (upload.pageId !== null && (await PageRepository.refsByIds(db, ctx, v, [upload.pageId])).length > 0) return false;
    return (upload.workItemId ?? upload.pageId) !== null && (await FileRepository.parentIsLive(db, ctx, upload));
}

const uploadNotFound = () => notFound('Upload not found');

/** The caller's own live upload, or the one 404 for anyone else's, another place's, an expired one and a refused one. */
async function ownUpload(db: PrismaTx, ctx: RequestContext, uploadId: string, surface: UploadSurface, now: Date): Promise<FileUploadRow> {
    const upload = await FileRepository.upload(db, ctx, uploadId);
    if (!upload || !reachedBy(upload, surface) || upload.uploadedByUserId !== ctx.userId || upload.expiresAt <= now || (upload.failure !== null && upload.storedFileId === null)) throw uploadNotFound();
    return upload;
}

/** The caller's own live upload for a place that is still open to them, or the one 404. */
export async function assertOwnUpload(ctx: RequestContext, uploadId: string, surface: UploadSurface = 'items', now: Date = new Date()): Promise<void> {
    await assertCanReach(ctx, surface);
    await runInPmReadContext(ctx, async (db) => {
        if (await isClosedTo(db, ctx, await ownUpload(db, ctx, uploadId, surface, now))) throw uploadNotFound();
    });
}

/** A comment's file, sent before the comment is. */
export const isCommentDraft = (upload: Pick<FileUploadRow, 'parent' | 'commentId'>): boolean => upload.parent === 'COMMENT' && upload.commentId === null;

/**
 * Attach a file to its parent. A file already CLEAN (a comment sent after its
 * check) is audited here; otherwise the check's answer writes the entry. A listed
 * file of an item, a page or a comment of either is found by its name (A32g).
 */
export async function attachFileInTx(db: PrismaTx, ctx: RequestContext, file: Pick<StoredFileRow, 'id' | 'check' | 'byteCount' | 'uploadedByUserId' | 'fileName'>, parent: FileParent): Promise<{ id: string }> {
    const row = await FileRepository.createAttachment(db, ctx, {
        parent: parent.parent,
        ...placeOf(parent),
        commentId: parent.commentId,
        placement: parent.placement,
        storedFileId: file.id,
        createdByUserId: file.uploadedByUserId,
    });
    const named = parent.placement === 'LISTED' ? placeOfName(parent) : null;
    if (named) await AttachmentSearchVectorRepository.replaceForAttachment(db, ctx, row.id, named, file.fileName);
    if (file.check === 'CLEAN') await auditAttached(db, ctx, { id: row.id, parent: parent.parent }, file);
    return row;
}

/** `ATTACHMENT_ADDED`: ids and the byte count, never the name, the type or the hash. */
export async function auditAttached(db: PrismaTx, ctx: RequestContext, attachment: { id: string; parent: AttachmentParent }, file: Pick<StoredFileRow, 'id' | 'byteCount' | 'uploadedByUserId'>): Promise<void> {
    await logEvent(db, ctx, {
        action: 'ATTACHMENT_ADDED',
        entityType: 'Attachment',
        entityId: attachment.id,
        details: 'An attachment was added',
        detailsJson: { category: 'entity_lifecycle', entityName: 'Attachment', operation: 'created' },
        metadata: { parent: attachment.parent, storedFileId: file.id, byteCount: Number(file.byteCount), uploadedByUserId: file.uploadedByUserId },
    });
}

/** The pending file of a finished upload, attached unless it waits for a comment; null when another run claimed it. */
export async function makeFileInTx(db: PrismaTx, ctx: RequestContext, upload: FileUploadRow, store: FileStore, nextCheckAt: Date): Promise<{ file: StoredFileRow; attachmentId: string | null } | null> {
    const file = await FileRepository.claimUpload(db, ctx, upload, store, nextCheckAt);
    if (!file) return null;
    if (isCommentDraft(upload)) return { file, attachmentId: null };
    return { file, attachmentId: (await attachFileInTx(db, ctx, file, upload)).id };
}

/** Queue one upload's check. Never throws: the sweep queues it within a quarter of an hour. */
export async function queueFileCheck(tenantId: string, uploadId: string, delay = 0): Promise<void> {
    try {
        const { enqueue } = await import('@/app-layer/jobs/queue');
        await enqueue('pm-file-check', { tenantId, uploadId }, delay > 0 ? { delay } : undefined);
    } catch (err) {
        logger.warn('a file check could not be queued; the sweep will queue it', { component: 'pm-files', err: err instanceof Error ? err : new Error(String(err)) });
    }
}

/** The last byte arrived. What the file is attached to may be gone by now: the check finds that and returns the bytes. */
export async function finishUpload(ctx: RequestContext, uploadId: string, surface: UploadSurface = 'items', now: Date = new Date()): Promise<{ attachmentId: string | null }> {
    await assertCanReach(ctx, surface);
    const store = configuredFileStore();
    if (!store) throw storageOff();
    const attachmentId = await runInPmContext(ctx, async (db) => {
        const upload = await FileRepository.lockUpload(db, ctx, uploadId);
        if (!upload || !reachedBy(upload, surface) || upload.uploadedByUserId !== ctx.userId) throw uploadNotFound();
        if (upload.storedFileId === null && (await isClosedTo(db, ctx, upload))) throw uploadNotFound();
        if (upload.completedAt === null) await FileRepository.completeUpload(db, ctx, upload.id, now);
        if (upload.storedFileId !== null || upload.failure !== null || !(await FileRepository.parentIsLive(db, ctx, upload))) return null;
        return (await makeFileInTx(db, ctx, upload, store, now))?.attachmentId ?? null;
    });
    await queueFileCheck(ctx.tenantId, uploadId);
    return { attachmentId };
}

/** An ended upload's staged bytes, and tus's record of it beside them. */
export async function removeStagedUpload(uploadId: string): Promise<void> {
    const path = stagedUploadPath(uploadId);
    for (const p of [path, `${path}.json`]) {
        await unlink(p).catch((err: NodeJS.ErrnoException) => {
            if (err.code !== 'ENOENT') logger.warn('a staged upload was not deleted', { component: 'pm-files', code: err.code });
        });
    }
}

/** The person stops an unfinished upload, wherever it was for; a finished one is the check's and is not stopped. */
export async function cancelUpload(ctx: RequestContext, uploadId: string, surface: UploadSurface = 'items', now: Date = new Date()): Promise<{ cancelled: boolean }> {
    await assertCanReach(ctx, surface);
    await runInPmReadContext(ctx, (db) => ownUpload(db, ctx, uploadId, surface, now));
    const cancelled = await runInPmContext(ctx, async (db) => {
        const usage = await FileRepository.lockUsage(db, ctx);
        const upload = await FileRepository.lockUpload(db, ctx, uploadId);
        if (!upload || upload.completedAt !== null) return false;
        await FileRepository.setUsage(db, ctx, release(usage, upload.byteCount));
        await FileRepository.deleteUploads(db, ctx, [upload.id]);
        await logEvent(db, ctx, {
            action: 'FILE_UPLOAD_CANCELLED',
            entityType: 'FileUpload',
            entityId: upload.id,
            details: 'An upload was stopped',
            detailsJson: { category: 'entity_lifecycle', entityName: 'FileUpload', operation: 'deleted' },
            metadata: { parent: upload.parent, ...placeIds(upload), byteCount: Number(upload.byteCount) },
        });
        return true;
    });
    if (cancelled) await removeStagedUpload(uploadId);
    return { cancelled };
}
