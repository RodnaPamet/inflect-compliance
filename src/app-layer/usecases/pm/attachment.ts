/**
 * The files of items and comments, as people read, download and remove them
 * (Islestone module A31b; Islestone's `attachment.ts`, sub-phase 4.4b, same
 * licensor; its ADR 0017 and owner decisions 452 to 463). How a file gets here
 * is `./file-upload.ts` and `./file-check.ts`.
 *
 *   - What a file is attached to decides who reads it: an item in a project the
 *     reader does not see, or a comment that is gone, makes its file a 404.
 *   - Only an available file's bytes are served (`assertServable`): one still
 *     being checked is a 409, a held one a 403, to every role.
 *   - A download is audited and answered with a link that lives five minutes:
 *     the store's signed one, or a token of this person's for the local store.
 *   - A preview is an image's stripped copy, never the original, or a PDF; the
 *     app streams it, so the page's policy names no store.
 *   - A removal is soft; the nightly purge deletes it 30 days later.
 *   - A comment takes the files its author sent while writing it, in the
 *     transaction that writes it, all of them or none.
 */
import type { Readable } from 'node:stream';

import { logEvent } from '@/app-layer/events/audit';
import { mayAttachToComment, mayChangeItemFiles, mayRemoveCommentFile } from '@/app-layer/policies/pm/file';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { assertCanCommentOnWorkItems, assertCanEditWorkItems, assertCanReadWorkItems } from '@/app-layer/policies/pm/work-item';
import { FileRepository, type AttachmentReadRow } from '@/app-layer/repositories/pm/FileRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { CommentRepository } from '@/app-layer/repositories/pm/WorkItemCollabRepository';
import type { WorkItemGateRow } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { badRequest, ConflictError, forbidden, notFound, NotFoundError } from '@/lib/errors/types';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { previewKindOf, type AttachmentData, type FileReadAs, type WorkItemAttachmentsData } from '@/lib/pm/files/attachments';
import { isPmFilesOpen } from '@/lib/pm/files/config';
import { createDownloadToken, downloadTokenHolds } from '@/lib/pm/files/download-token';
import type { StreamedFile } from '@/lib/pm/files/http';
import { assertPmFileKey } from '@/lib/pm/files/keys';
import { assertServable, servableRefusal } from '@/lib/pm/files/servable';
import { configuredFileStore, providerOf } from '@/lib/pm/files/storage';
import { SIGNED_DOWNLOAD_URL_TTL_SECONDS } from '@/lib/storage/signed-url-policy';

import { attachFileInTx } from './file-upload';
import { refusePm } from './policy';
import { loadVisibleItem, loadWritableItem } from './work-item-shared';

// ─── What a reader sees ───────────────────────────────────────────────────

function stateOf(file: AttachmentReadRow['storedFile']): AttachmentData['state'] {
    const refusal = servableRefusal(file);
    if (refusal === null) return 'available';
    if (refusal === 'FILE_CHECKING') return 'checking';
    return file.check === 'QUARANTINED' ? 'quarantined' : 'unchecked';
}

function dataOf(row: AttachmentReadRow, names: ReadonlyMap<string, { name: string | null }>, removable: boolean): AttachmentData {
    const file = row.storedFile;
    const state = stateOf(file);
    const available = state === 'available';
    return {
        id: row.id,
        fileName: file.fileName,
        byteCount: Number(file.byteCount),
        state,
        preview: available ? previewKindOf(file.contentType) : null,
        thumbnail: available && file.thumbnailKey !== null,
        imageWidth: file.imageWidth,
        imageHeight: file.imageHeight,
        createdAt: row.createdAt.toISOString(),
        createdBy: { id: row.createdByUserId, name: names.get(row.createdByUserId)?.name ?? null },
        removable,
    };
}

const uploadersOf = (db: PrismaTx, ctx: RequestContext, rows: readonly AttachmentReadRow[]) => PmMemberRepository.partiesOf(db, ctx, rows.map((r) => r.createdByUserId));

/** An item's own files, and where the reader may attach. */
export async function listWorkItemAttachments(ctx: RequestContext, workItemId: string): Promise<WorkItemAttachmentsData> {
    await assertCanReadWorkItems(ctx, workItemId);
    return runInPmReadContext(ctx, async (db) => {
        const item = await loadVisibleItem(db, ctx, await visibleProjects(ctx, db), workItemId);
        const rows = await FileRepository.listItemAttachments(db, ctx, workItemId);
        const names = await uploadersOf(db, ctx, rows);
        const mayChange = mayChangeItemFiles(ctx, item);
        // Offered only where a start could succeed: a store, and the workspace's switch on.
        const open = configuredFileStore() !== null && ((await FileRepository.settings(db, ctx))?.attachmentsOn ?? true);
        return { attachments: rows.map((r) => dataOf(r, names, mayChange)), viewer: { attach: open && mayChange, attachToComment: open && mayAttachToComment(ctx, item) } };
    });
}

/** The files of one page of an item's comments, by comment. Nothing is read while `PM_FILES` is closed. */
export async function commentAttachmentsInTx(
    db: PrismaTx,
    ctx: RequestContext,
    item: WorkItemGateRow,
    comments: ReadonlyArray<{ id: string; authorUserId: string }>,
): Promise<Map<string, AttachmentData[]>> {
    const out = new Map<string, AttachmentData[]>();
    if (!isPmFilesOpen()) return out;
    const rows = await FileRepository.listCommentAttachments(db, ctx, item.id, comments.map((c) => c.id));
    if (rows.length === 0) return out;
    const names = await uploadersOf(db, ctx, rows);
    for (const comment of comments) {
        const removable = mayRemoveCommentFile(ctx, comment, item);
        const own = rows.filter((r) => r.commentId === comment.id).map((r) => dataOf(r, names, removable));
        if (own.length > 0) out.set(comment.id, own);
    }
    return out;
}

// ─── A comment's files ────────────────────────────────────────────────────

/**
 * The files the author sent while writing become the new comment's, in its
 * transaction: every id must be the caller's own finished upload for a comment
 * on this item, not yet taken, or the whole comment is refused.
 *
 * The usage row is locked first, as a check's promotion locks it: whichever of
 * the two comes second sees the other's write, so the file is audited once.
 * Called before the comment's audit entry, in the promotion's own order.
 */
export async function takeCommentUploadsInTx(db: PrismaTx, ctx: RequestContext, workItemId: string, commentId: string, uploadIds: readonly string[] = []): Promise<number> {
    const wanted = [...new Set(uploadIds)];
    if (wanted.length === 0) return 0;
    await FileRepository.lockUsage(db, ctx);
    const uploads = isPmFilesOpen() ? await FileRepository.lockCommentDrafts(db, ctx, workItemId, wanted) : [];
    if (uploads.length !== wanted.length) {
        const ready = new Set(uploads.map((u) => u.id));
        throw badRequest('Some files are still uploading, or are not yours to attach here.', { reason: 'UPLOADS_NOT_READY', uploadIds: wanted.filter((id) => !ready.has(id)) });
    }
    await FileRepository.bindCommentDrafts(db, ctx, wanted, commentId);
    for (const { storedFile } of uploads) {
        // guardrail-allow: n+1 — at most COMMENT_UPLOADS_MAX files a comment, each its own row and audit entry.
        if (storedFile) await attachFileInTx(db, ctx, storedFile, { parent: 'COMMENT', workItemId, commentId });
    }
    return uploads.length;
}

// ─── Removing ─────────────────────────────────────────────────────────────

async function removeInTx(db: PrismaTx, ctx: RequestContext, row: AttachmentReadRow): Promise<{ removed: true }> {
    await FileRepository.softDeleteAttachments(db, ctx, row.workItemId, { id: row.id }, new Date());
    await logEvent(db, ctx, {
        action: 'ATTACHMENT_REMOVED',
        entityType: 'Attachment',
        entityId: row.id,
        details: 'An attachment was removed',
        detailsJson: { category: 'entity_lifecycle', entityName: 'Attachment', operation: 'deleted' },
        metadata: { parent: row.parent, workItemId: row.workItemId, commentId: row.commentId, storedFileId: row.storedFile.id },
    });
    return { removed: true };
}

/** Remove one of an item's own files (`pm_work_items.edit`). */
export async function removeWorkItemAttachment(ctx: RequestContext, workItemId: string, attachmentId: string): Promise<{ removed: true }> {
    await assertCanEditWorkItems(ctx, workItemId);
    return runInPmContext(ctx, async (db) => {
        await loadWritableItem(db, ctx, await visibleProjects(ctx, db), workItemId);
        const row = await FileRepository.lockAttachment(db, ctx, attachmentId);
        if (!row || row.workItemId !== workItemId || row.parent !== 'WORK_ITEM') throw notFound('File not found');
        return removeInTx(db, ctx, row);
    });
}

/** Remove one of a comment's files: its author only, never from the item's marked answer. */
export async function removeCommentAttachment(ctx: RequestContext, workItemId: string, commentId: string, attachmentId: string): Promise<{ removed: true }> {
    await assertCanCommentOnWorkItems(ctx, workItemId);
    return runInPmContext(ctx, async (db) => {
        const item = await loadWritableItem(db, ctx, await visibleProjects(ctx, db), workItemId);
        const comment = await CommentRepository.get(db, ctx, workItemId, commentId);
        if (!comment) throw notFound('Comment not found');
        // State, not authority: refused, not audited (Islestone's decision 113).
        if (item.answerCommentId === commentId) throw new ConflictError("This comment is the work item's answer. Clear the answer first, then change its files.", { reason: 'ANSWER_LOCKED' });
        if (!mayRemoveCommentFile(ctx, comment, item)) await refusePm(ctx, 'PmComment', commentId, 'COMMENT_FILES_AUTHOR_ONLY', "Only the comment's author can remove its files.");
        const row = await FileRepository.lockAttachment(db, ctx, attachmentId);
        if (!row || row.workItemId !== workItemId || row.commentId !== commentId) throw notFound('File not found');
        return removeInTx(db, ctx, row);
    });
}

// ─── Reading a file ───────────────────────────────────────────────────────

/** What a read answers: the store's own link, a token for the local store's route, or bytes to stream. */
export type FileRead = { kind: 'link'; url: string } | { kind: 'token'; token: string } | ({ kind: 'stream' } & StreamedFile);

/** The attachment, when its item and its comment are the reader's to see; a 404 otherwise. */
async function readableAttachment(ctx: RequestContext, attachmentId: string): Promise<AttachmentReadRow> {
    await assertCanReadWorkItems(ctx);
    return runInPmReadContext(ctx, async (db) => {
        const row = await FileRepository.attachment(db, ctx, attachmentId);
        if (!row) throw notFound('File not found');
        await loadVisibleItem(db, ctx, await visibleProjects(ctx, db), row.workItemId).catch((error: unknown) => {
            throw error instanceof NotFoundError ? notFound('File not found') : error;
        });
        if (row.commentId !== null && !(await CommentRepository.get(db, ctx, row.workItemId, row.commentId))) throw notFound('File not found');
        return row;
    });
}

/** The bytes of one object of this workspace. */
function streamOf(ctx: RequestContext, file: AttachmentReadRow['storedFile'], key: string): Readable {
    assertPmFileKey(key, ctx.tenantId);
    return providerOf(file.provider).readStream(key);
}

/** Download, preview or thumbnail. A download is audited here, once a request. */
export async function readAttachmentFile(ctx: RequestContext, attachmentId: string, as: FileReadAs): Promise<FileRead> {
    const row = await readableAttachment(ctx, attachmentId);
    const file = row.storedFile;
    assertServable(file);
    if (as === 'download') return downloadOf(ctx, row, file);

    const kind = previewKindOf(file.contentType);
    if (kind === null || (kind === 'pdf' && as === 'thumbnail')) throw notFound('This file has no preview.');
    if (kind === 'pdf') return { kind: 'stream', body: streamOf(ctx, file, file.storageKey), contentType: 'application/pdf', byteCount: Number(file.byteCount), fileName: file.fileName, disposition: 'inline' };
    const key = as === 'thumbnail' ? file.thumbnailKey : file.previewKey;
    if (!key) throw new ConflictError('The preview is still being made.', { reason: 'PREVIEW_NOT_READY' });
    return { kind: 'stream', body: streamOf(ctx, file, key), contentType: as === 'thumbnail' ? 'image/webp' : file.contentType!, byteCount: null, fileName: file.fileName, disposition: 'inline' };
}

async function downloadOf(ctx: RequestContext, row: AttachmentReadRow, file: AttachmentReadRow['storedFile'] & { storageKey: string }): Promise<FileRead> {
    assertPmFileKey(file.storageKey, ctx.tenantId);
    await runInPmContext(ctx, (db) =>
        logEvent(db, ctx, {
            action: 'FILE_DOWNLOADED',
            entityType: 'Attachment',
            entityId: row.id,
            details: 'A file was downloaded',
            detailsJson: { category: 'access', event: 'file_downloaded' },
            metadata: { storedFileId: file.id, workItemId: row.workItemId },
        }),
    );
    if (file.provider === 'LOCAL') return { kind: 'token', token: createDownloadToken({ tenantId: ctx.tenantId, attachmentId: row.id, userId: ctx.userId }) };
    const url = await providerOf(file.provider).createSignedDownloadUrl(file.storageKey, { expiresIn: SIGNED_DOWNLOAD_URL_TTL_SECONDS, downloadFilename: file.fileName, downloadFilenameLetters: true });
    return { kind: 'link', url };
}

/** The local store's download behind its token, which is this person's, for this file, of the last five minutes; what the file is attached to is asked again. */
export async function readAttachmentContent(ctx: RequestContext, attachmentId: string, token: string): Promise<StreamedFile> {
    await assertCanReadWorkItems(ctx);
    if (!downloadTokenHolds(token, { tenantId: ctx.tenantId, attachmentId, userId: ctx.userId })) throw forbidden('This download link has expired. Download the file again.', { reason: 'DOWNLOAD_LINK_EXPIRED' });
    const { storedFile: file } = await readableAttachment(ctx, attachmentId);
    assertServable(file);
    return { body: streamOf(ctx, file, file.storageKey), contentType: 'application/octet-stream', byteCount: Number(file.byteCount), fileName: file.fileName, disposition: 'attachment' };
}
