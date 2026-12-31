/**
 * The files of items and comments, as people read, download and remove them
 * (Islestone modules A31b and A32a; Islestone's `attachment.ts`, sub-phases 4.4b
 * and 4.4c, same licensor; its ADR 0017 and owner decisions 452 to 463). How a
 * file gets here is `./file-upload.ts` and `./file-check.ts`; a page's files are
 * `./page-attachment.ts`, which reads them through the same functions.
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
 *   - The workspace's owner takes them away through the Platform's export
 *     (`readExportedFile`, 8.1b), which stays open when the module's routes close.
 */
import type { Readable } from 'node:stream';

import { logEvent } from '@/app-layer/events/audit';
import { mayAllowFiles, mayAttachToComment, mayChangeItemFiles, mayRemoveCommentFile } from '@/app-layer/policies/pm/file';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { assertCanCommentOnWorkItems, assertCanEditWorkItems, assertCanReadWorkItems } from '@/app-layer/policies/pm/work-item';
import { AttachmentSearchVectorRepository } from '@/app-layer/repositories/pm/AttachmentSearchVectorRepository';
import { FileRepository, placeOf, type AttachmentReadRow, type FilePlace } from '@/app-layer/repositories/pm/FileRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { CommentRepository } from '@/app-layer/repositories/pm/WorkItemCollabRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { badRequest, ConflictError, forbidden, notFound, NotFoundError } from '@/lib/errors/types';
import type { ModuleExportedBytes } from '@/lib/modules/export-types';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { previewKindOf, type AttachmentData, type FileReadAs, type WorkItemAttachmentsData } from '@/lib/pm/files/attachments';
import { isPmFilesOpen } from '@/lib/pm/files/config';
import { createDownloadToken, downloadTokenHolds } from '@/lib/pm/files/download-token';
import type { FileRead, StreamedFile } from '@/lib/pm/files/http';
import { assertPmFileKey } from '@/lib/pm/files/keys';
import { assertServable, servableRefusal } from '@/lib/pm/files/servable';
import { configuredFileStore, providerOf } from '@/lib/pm/files/storage';
import { SIGNED_DOWNLOAD_URL_TTL_SECONDS } from '@/lib/storage/signed-url-policy';

import { attachFileInTx, placeIds } from './file-upload';
import { offeredIn } from './guest-offers';
import { refusePm } from './policy';
import { loadVisibleItem, loadWritableItem } from './work-item-shared';

// ─── What a reader sees ───────────────────────────────────────────────────

/** A key and an agent act for nobody here: neither allows a file nor asks for a re-check (`assertActingAsPerson`). */
const isPerson = (ctx: RequestContext) => !ctx.apiKeyId && !ctx.agentId;

function stateOf(file: AttachmentReadRow['storedFile']): AttachmentData['state'] {
    const refusal = servableRefusal(file);
    if (refusal === null) return 'available';
    if (refusal === 'FILE_CHECKING') return 'checking';
    return file.check === 'QUARANTINED' ? 'quarantined' : 'unchecked';
}

export function attachmentDataOf(ctx: RequestContext, row: AttachmentReadRow, names: ReadonlyMap<string, { name: string | null }>, removable: boolean): AttachmentData {
    const file = row.storedFile;
    const state = stateOf(file);
    const available = state === 'available';
    const held = state === 'quarantined' || state === 'unchecked';
    return {
        id: row.id,
        fileName: file.fileName,
        byteCount: Number(file.byteCount),
        state,
        preview: available && file.check === 'CLEAN' ? previewKindOf(file.contentType) : null,
        thumbnail: available && file.thumbnailKey !== null,
        imageWidth: file.imageWidth,
        imageHeight: file.imageHeight,
        createdAt: row.createdAt.toISOString(),
        createdBy: { id: row.createdByUserId, name: names.get(row.createdByUserId)?.name ?? null },
        ...(row.placement === 'GENERATED' ? { generated: true as const } : {}),
        removable,
        allowed: file.allowedAt !== null,
        allowable: held && isPerson(ctx) && mayAllowFiles(ctx),
        recheckable: held && isPerson(ctx),
    };
}

export const uploadersOf = (db: PrismaTx, ctx: RequestContext, rows: readonly AttachmentReadRow[]) => PmMemberRepository.partiesOf(db, ctx, rows.map((r) => r.createdByUserId));

/** Offered only where a start could succeed: a store, and the workspace's switch on. */
export const attachingIsOpen = async (db: PrismaTx, ctx: RequestContext): Promise<boolean> => configuredFileStore() !== null && ((await FileRepository.settings(db, ctx))?.attachmentsOn ?? true);

/** An item's own files, and where the reader may attach. */
export async function listWorkItemAttachments(ctx: RequestContext, workItemId: string): Promise<WorkItemAttachmentsData> {
    await assertCanReadWorkItems(ctx, workItemId);
    return runInPmReadContext(ctx, async (db) => {
        const item = await loadVisibleItem(db, ctx, await visibleProjects(ctx, db), workItemId);
        const rows = await FileRepository.listItemAttachments(db, ctx, workItemId);
        const names = await uploadersOf(db, ctx, rows);
        const mayChange = mayChangeItemFiles(await offeredIn(db, ctx, item.projectId), item);
        const open = await attachingIsOpen(db, ctx);
        // A guest sends files where they may change the item, to a comment too (`PM_GUEST_API`, 8.4g).
        const mayAttach = ctx.projectGuest ? mayChange : mayAttachToComment(ctx, item);
        return { attachments: rows.map((r) => attachmentDataOf(ctx, r, names, mayChange)), viewer: { attach: open && mayChange, attachToComment: open && mayAttach } };
    });
}

/** The files of one read of an item's or a page's comments, by comment. Nothing is read while `PM_FILES` is closed. */
export async function commentAttachmentsInTx<C extends { id: string; authorUserId: string }>(
    db: PrismaTx,
    ctx: RequestContext,
    place: FilePlace,
    comments: readonly C[],
    mayRemove: (comment: C) => boolean,
): Promise<Map<string, AttachmentData[]>> {
    const out = new Map<string, AttachmentData[]>();
    if (!isPmFilesOpen()) return out;
    const rows = await FileRepository.listCommentAttachments(db, ctx, place, comments.map((c) => c.id));
    if (rows.length === 0) return out;
    const names = await uploadersOf(db, ctx, rows);
    for (const comment of comments) {
        const removable = mayRemove(comment);
        const own = rows.filter((r) => r.commentId === comment.id).map((r) => attachmentDataOf(ctx, r, names, removable));
        if (own.length > 0) out.set(comment.id, own);
    }
    return out;
}

// ─── A comment's files ────────────────────────────────────────────────────

/**
 * The files the author sent while writing become the new comment's, in its
 * transaction: every id must be the caller's own finished upload for a comment
 * on this item or page, not yet taken, or the whole comment is refused.
 *
 * The usage row is locked first, as a check's promotion locks it: whichever of
 * the two comes second sees the other's write, so the file is audited once.
 * Called before the comment's audit entry, in the promotion's own order.
 */
export async function takeCommentUploadsInTx(db: PrismaTx, ctx: RequestContext, place: FilePlace, commentId: string, uploadIds: readonly string[] = []): Promise<number> {
    const wanted = [...new Set(uploadIds)];
    if (wanted.length === 0) return 0;
    await FileRepository.lockUsage(db, ctx);
    const uploads = isPmFilesOpen() ? await FileRepository.lockCommentDrafts(db, ctx, place, wanted) : [];
    if (uploads.length !== wanted.length) {
        const ready = new Set(uploads.map((u) => u.id));
        throw badRequest('Some files are still uploading, or are not yours to attach here.', { reason: 'UPLOADS_NOT_READY', uploadIds: wanted.filter((id) => !ready.has(id)) });
    }
    await FileRepository.bindCommentDrafts(db, ctx, wanted, commentId);
    for (const { storedFile } of uploads) {
        // guardrail-allow: n+1 — at most COMMENT_UPLOADS_MAX files a comment, each its own row and audit entry.
        if (storedFile) await attachFileInTx(db, ctx, storedFile, { parent: 'COMMENT', ...place, commentId, placement: 'LISTED' });
    }
    return uploads.length;
}

// ─── Removing ─────────────────────────────────────────────────────────────

/** Remove one attachment the caller has locked and may remove. */
export async function removeInTx(db: PrismaTx, ctx: RequestContext, row: AttachmentReadRow): Promise<{ removed: true }> {
    await FileRepository.softDeleteAttachments(db, ctx, placeOf(row), { id: row.id }, new Date());
    await AttachmentSearchVectorRepository.removeForAttachments(db, ctx, [row.id]);
    await logEvent(db, ctx, {
        action: 'ATTACHMENT_REMOVED',
        entityType: 'Attachment',
        entityId: row.id,
        details: 'An attachment was removed',
        detailsJson: { category: 'entity_lifecycle', entityName: 'Attachment', operation: 'deleted' },
        metadata: { parent: row.parent, ...placeIds(row), commentId: row.commentId, storedFileId: row.storedFile.id },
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

/**
 * Whose files a route reads (A32a): the key that reads the place, and whether
 * this row is one of its files and the reader sees it. The items' routes never
 * serve a page's file, nor a page's an item's or another page's.
 */
export interface FileReadScope {
    assertRead: (ctx: RequestContext) => Promise<unknown>;
    /** Resolves when the reader may see the row's place; a `NotFoundError` or `false` is one 404. */
    shows: (db: PrismaTx, ctx: RequestContext, row: AttachmentReadRow) => Promise<boolean>;
}

/** A work item's own files and its comments'. */
export const ITEM_FILES: FileReadScope = {
    assertRead: (ctx) => assertCanReadWorkItems(ctx),
    shows: async (db, ctx, row) => {
        if (row.workItemId === null) return false;
        await loadVisibleItem(db, ctx, await visibleProjects(ctx, db), row.workItemId);
        return row.commentId === null || (await CommentRepository.get(db, ctx, row.workItemId, row.commentId)) !== null;
    },
};

/** The attachment, when its place and its comment are the reader's to see; a 404 otherwise. */
export async function readableAttachment(ctx: RequestContext, attachmentId: string, scope: FileReadScope): Promise<AttachmentReadRow> {
    await scope.assertRead(ctx);
    return runInPmReadContext(ctx, async (db) => {
        const row = await FileRepository.attachment(db, ctx, attachmentId);
        const shown = row !== null && (await scope.shows(db, ctx, row).catch((error: unknown) => {
            if (error instanceof NotFoundError) return false;
            throw error;
        }));
        if (!row || !shown) throw notFound('File not found');
        return row;
    });
}

/** The bytes of one object of this workspace. */
function streamOf(ctx: Pick<RequestContext, 'tenantId'>, file: AttachmentReadRow['storedFile'], key: string): Readable {
    assertPmFileKey(key, ctx.tenantId);
    return providerOf(file.provider).readStream(key);
}

/** Download, preview or thumbnail. A download is audited here, once a request. */
export async function readAttachmentFile(ctx: RequestContext, attachmentId: string, as: FileReadAs, scope: FileReadScope = ITEM_FILES): Promise<FileRead> {
    const row = await readableAttachment(ctx, attachmentId, scope);
    const file = row.storedFile;
    assertServable(file);
    if (as === 'download') return downloadOf(ctx, row, file);

    // An allowed file was not found clean: it is downloaded only (A32b).
    const kind = file.check === 'CLEAN' ? previewKindOf(file.contentType) : null;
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
            metadata: { storedFileId: file.id, ...placeIds(row) },
        }),
    );
    if (file.provider === 'LOCAL') return { kind: 'token', token: createDownloadToken({ tenantId: ctx.tenantId, attachmentId: row.id, userId: ctx.userId }) };
    const url = await providerOf(file.provider).createSignedDownloadUrl(file.storageKey, { expiresIn: SIGNED_DOWNLOAD_URL_TTL_SECONDS, downloadFilename: file.fileName, downloadFilenameLetters: true });
    return { kind: 'link', url };
}

/** The local store's download behind its token, which is this person's, for this file, of the last five minutes; what the file is attached to is asked again. */
export async function readAttachmentContent(ctx: RequestContext, attachmentId: string, token: string, scope: FileReadScope = ITEM_FILES): Promise<StreamedFile> {
    await scope.assertRead(ctx);
    if (!downloadTokenHolds(token, { tenantId: ctx.tenantId, attachmentId, userId: ctx.userId })) throw forbidden('This download link has expired. Download the file again.', { reason: 'DOWNLOAD_LINK_EXPIRED' });
    const { storedFile: file } = await readableAttachment(ctx, attachmentId, scope);
    assertServable(file);
    return { body: streamOf(ctx, file, file.storageKey), contentType: 'application/octet-stream', byteCount: Number(file.byteCount), fileName: file.fileName, disposition: 'attachment' };
}

/**
 * A file the workspace's owner takes away with the module's records (8.1b). Whether the
 * export names it, and who asks, is the caller's (`findPmExportFile`, the Platform's owner
 * export), which records it. The bytes of the local store are streamed in the same answer:
 * the route that takes a token is the module's own, and may be closed.
 */
export async function readExportedFile(ctx: Pick<RequestContext, 'tenantId'>, file: AttachmentReadRow['storedFile']): Promise<ModuleExportedBytes> {
    assertServable(file);
    assertPmFileKey(file.storageKey, ctx.tenantId);
    if (file.provider === 'LOCAL') return { kind: 'stream', body: streamOf(ctx, file, file.storageKey), byteCount: Number(file.byteCount), fileName: file.fileName };
    const url = await providerOf(file.provider).createSignedDownloadUrl(file.storageKey, { expiresIn: SIGNED_DOWNLOAD_URL_TTL_SECONDS, downloadFilename: file.fileName, downloadFilenameLetters: true });
    return { kind: 'link', url };
}
