/**
 * Files of the PM module (Islestone module A31; Islestone's `FileRepository.ts`,
 * sub-phases 4.4a and 4.4b, same licensor; its ADR 0017): stored files,
 * attachments, uploads, the workspace's usage counter and file settings, and
 * the removal queue. Every query names the workspace on top of row-level
 * security.
 *
 * Locks, in order: the usage row (`lockUsage`), then upload or stored-file
 * rows. Every path that moves bytes between "reserved" and "stored", or out of
 * the workspace, holds the usage row first.
 */
import { randomUUID } from 'node:crypto';

import type { AttachmentParent, FileCheck, FileStore, FileUploadFailure, Prisma } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { ATTACHMENTS_PER_ITEM, COMMENT_UPLOADS_MAX } from '@/lib/pm/files/attachments';
import type { FileUsage } from '@/lib/pm/files/limits';
import { recordNotice, rowNotices, type RowResolver } from '@/lib/pm/live/collector';

import { itemPartNotices } from './work-item-notices';

type Ctx = Pick<RequestContext, 'tenantId'>;

/** The most rows one page of a sweep or the purge reads, and one page of the removal drain. */
export const FILE_SWEEP_PAGE = 500;
export const FILE_REMOVAL_PAGE = 200;

/** What an upload or an attachment is attached to (the CHECKs hold the shape). */
export interface FileParent {
    parent: AttachmentParent;
    workItemId: string;
    /** The comment it belongs to; null for the item's own, and for a comment's file until the comment is sent. */
    commentId: string | null;
}

const settingsSelect = { maxFileBytes: true, maxWorkspaceBytes: true, attachmentsOn: true, version: true } satisfies Prisma.TenantFileSettingsSelect;
export type FileSettingsRow = Prisma.TenantFileSettingsGetPayload<{ select: typeof settingsSelect }>;

const uploadSelect = {
    id: true,
    uploadedByUserId: true,
    parent: true,
    workItemId: true,
    commentId: true,
    fileName: true,
    byteCount: true,
    completedAt: true,
    expiresAt: true,
    storedFileId: true,
    failure: true,
} satisfies Prisma.FileUploadSelect;
export type FileUploadRow = Prisma.FileUploadGetPayload<{ select: typeof uploadSelect }>;

const storedFileSelect = {
    id: true,
    storageKey: true,
    provider: true,
    byteCount: true,
    contentType: true,
    check: true,
    checkAttempts: true,
    thumbnailKey: true,
    uploadedByUserId: true,
    createdAt: true,
} satisfies Prisma.StoredFileSelect;
export type StoredFileRow = Prisma.StoredFileGetPayload<{ select: typeof storedFileSelect }>;

/** What an attachment and its file show (A31b). The keys stay on the server; the hash is never read here. */
const attachmentReadSelect = {
    id: true,
    parent: true,
    workItemId: true,
    commentId: true,
    createdByUserId: true,
    createdAt: true,
    storedFile: {
        select: {
            id: true,
            fileName: true,
            byteCount: true,
            contentType: true,
            check: true,
            allowedAt: true,
            storageKey: true,
            thumbnailKey: true,
            previewKey: true,
            imageWidth: true,
            imageHeight: true,
            provider: true,
        },
    },
} satisfies Prisma.AttachmentSelect;
export type AttachmentReadRow = Prisma.AttachmentGetPayload<{ select: typeof attachmentReadSelect }>;

export type ExpiredUploadRow = Pick<FileUploadRow, 'id' | 'storedFileId' | 'byteCount' | 'failure'>;

export interface RemovalRow {
    id: bigint;
    storageKey: string;
    provider: FileStore;
}

/** A file whose check ended (or whose thumbnail was made) changes the attachments of the items that show it. */
const ITEMS_OF_FILES: RowResolver = async (db, tenantId, fileIds) => {
    const rows = (await (db as unknown as PrismaTx).$queryRaw`
        SELECT DISTINCT w."id", w."projectId"
          FROM "pm"."Attachment" a
          JOIN "pm"."WorkItem" w ON w."id" = a."workItemId" AND w."tenantId" = a."tenantId"
         WHERE a."tenantId" = ${tenantId} AND a."storedFileId" = ANY(${[...fileIds]}::text[])`) as Array<{ id: string; projectId: string }>;
    return rows.map((r) => ({ kind: 'workItemPart' as const, id: r.id, projectId: r.projectId, part: 'attachments' as const }));
};

export class FileRepository {
    // ─── Settings ────────────────────────────────────────────────────

    static async settings(db: PrismaTx, ctx: Ctx): Promise<FileSettingsRow | null> {
        return db.tenantFileSettings.findUnique({ where: { tenantId: ctx.tenantId }, select: settingsSelect });
    }

    static async createSettings(db: PrismaTx, ctx: Ctx, data: Omit<FileSettingsRow, 'version'>): Promise<FileSettingsRow> {
        return db.tenantFileSettings.create({ data: { tenantId: ctx.tenantId, ...data }, select: settingsSelect });
    }

    /** One write naming the version read: 0 rows when it moved. */
    static async updateSettings(db: PrismaTx, ctx: Ctx, version: number, data: Omit<FileSettingsRow, 'version'>): Promise<number> {
        const r = await db.tenantFileSettings.updateMany({ where: { tenantId: ctx.tenantId, version }, data: { ...data, version: { increment: 1 } } });
        return r.count;
    }

    // ─── Usage ───────────────────────────────────────────────────────

    static async usage(db: PrismaTx, ctx: Ctx): Promise<FileUsage> {
        const row = await db.tenantFileUsage.findUnique({ where: { tenantId: ctx.tenantId }, select: { byteCount: true, reservedByteCount: true } });
        return row ?? { byteCount: BigInt(0), reservedByteCount: BigInt(0) };
    }

    /** The counter row, created when missing and locked: the first lock every reservation, promotion and removal takes. */
    static async lockUsage(db: PrismaTx, ctx: Ctx): Promise<FileUsage> {
        await db.$executeRaw`INSERT INTO "pm"."TenantFileUsage" ("tenantId", "updatedAt") VALUES (${ctx.tenantId}, now()) ON CONFLICT ("tenantId") DO NOTHING`;
        const [row] = await db.$queryRaw<FileUsage[]>`
            SELECT "byteCount", "reservedByteCount" FROM "pm"."TenantFileUsage" WHERE "tenantId" = ${ctx.tenantId} FOR UPDATE`;
        if (!row) throw new Error('TenantFileUsage row missing after insert');
        return row;
    }

    /** Write the counters the caller computed under `lockUsage`. */
    static async setUsage(db: PrismaTx, ctx: Ctx, usage: FileUsage): Promise<void> {
        await db.tenantFileUsage.update({ where: { tenantId: ctx.tenantId }, data: { byteCount: usage.byteCount, reservedByteCount: usage.reservedByteCount } });
    }

    // ─── Uploads ─────────────────────────────────────────────────────

    static async createUpload(db: PrismaTx, ctx: Ctx, data: FileParent & { uploadedByUserId: string; fileName: string; byteCount: bigint; expiresAt: Date }): Promise<FileUploadRow> {
        return db.fileUpload.create({ data: { tenantId: ctx.tenantId, ...data }, select: uploadSelect });
    }

    static async upload(db: PrismaTx, ctx: Ctx, id: string): Promise<FileUploadRow | null> {
        return db.fileUpload.findFirst({ where: { id, tenantId: ctx.tenantId }, select: uploadSelect });
    }

    /** Lock one upload and read it (its name decrypted). */
    static async lockUpload(db: PrismaTx, ctx: Ctx, id: string): Promise<FileUploadRow | null> {
        await db.$queryRaw`SELECT 1 FROM "pm"."FileUpload" WHERE "tenantId" = ${ctx.tenantId} AND "id" = ${id} FOR UPDATE`;
        return FileRepository.upload(db, ctx, id);
    }

    /** The last byte arrived. */
    static async completeUpload(db: PrismaTx, ctx: Ctx, id: string, now: Date): Promise<number> {
        const r = await db.fileUpload.updateMany({ where: { id, tenantId: ctx.tenantId, completedAt: null, failure: null }, data: { completedAt: now } });
        return r.count;
    }

    /** End an upload with a refusal that made no file. */
    static async failUpload(db: PrismaTx, ctx: Ctx, id: string, failure: Exclude<FileUploadFailure, 'QUARANTINED' | 'UNCHECKED'>): Promise<void> {
        await db.fileUpload.updateMany({ where: { id, tenantId: ctx.tenantId }, data: { failure, storedFileId: null } });
    }

    /**
     * Let go of an upload whose bytes were lost: its file can then be removed
     * without the cascade taking this row, and the sweep ends it as expired,
     * which returns its reservation.
     */
    static async releaseLostUpload(db: PrismaTx, ctx: Ctx, id: string, now: Date): Promise<void> {
        await db.fileUpload.updateMany({ where: { id, tenantId: ctx.tenantId }, data: { storedFileId: null, expiresAt: now } });
    }

    /** Mark the uploads of a held file, so the uploader can be told which. */
    static async markUploadsHeld(db: PrismaTx, ctx: Ctx, storedFileId: string, failure: 'QUARANTINED' | 'UNCHECKED'): Promise<void> {
        await db.fileUpload.updateMany({ where: { tenantId: ctx.tenantId, storedFileId }, data: { failure } });
    }

    static async deleteUploads(db: PrismaTx, ctx: Ctx, ids: readonly string[]): Promise<number> {
        const r = await db.fileUpload.deleteMany({ where: { tenantId: ctx.tenantId, id: { in: [...ids] } } });
        return r.count;
    }

    /** The item's own files, and the ones on their way to it (the per-item cap). */
    static async countOnItem(db: PrismaTx, ctx: Ctx, workItemId: string, now: Date): Promise<number> {
        const own = { tenantId: ctx.tenantId, workItemId, parent: 'WORK_ITEM' as const };
        const attached = await db.attachment.count({ where: { ...own, deletedAt: null } });
        const inFlight = await db.fileUpload.count({ where: { ...own, storedFileId: null, failure: null, expiresAt: { gt: now } } });
        return attached + inFlight;
    }

    /** The caller's files waiting for a comment on this item (the per-comment cap). */
    static async countCommentDrafts(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId' | 'userId'>, workItemId: string, now: Date): Promise<number> {
        return db.fileUpload.count({
            where: { tenantId: ctx.tenantId, workItemId, parent: 'COMMENT', commentId: null, uploadedByUserId: ctx.userId, failure: null, expiresAt: { gt: now } },
        });
    }

    // ─── Stored files ────────────────────────────────────────────────

    /** The pending file of a finished upload, named on it; null when another claim won. */
    static async claimUpload(db: PrismaTx, ctx: Ctx, upload: FileUploadRow, provider: FileStore, nextCheckAt: Date): Promise<StoredFileRow | null> {
        const file = await db.storedFile.create({
            data: { tenantId: ctx.tenantId, provider, fileName: upload.fileName, byteCount: upload.byteCount, uploadedByUserId: upload.uploadedByUserId, nextCheckAt },
            select: storedFileSelect,
        });
        const r = await db.fileUpload.updateMany({
            where: { id: upload.id, tenantId: ctx.tenantId, storedFileId: null, failure: null, completedAt: { not: null } },
            data: { storedFileId: file.id },
        });
        if (r.count === 1) return file;
        await db.storedFile.deleteMany({ where: { id: file.id, tenantId: ctx.tenantId } });
        return null;
    }

    static async file(db: PrismaTx, ctx: Ctx, id: string): Promise<StoredFileRow | null> {
        return db.storedFile.findFirst({ where: { id, tenantId: ctx.tenantId }, select: storedFileSelect });
    }

    /** Take a PENDING file's check until `leaseUntil`: one conditional write, so two runs never check one file at once. */
    static async leaseCheck(db: PrismaTx, ctx: Ctx, id: string, now: Date, leaseUntil: Date): Promise<number> {
        const r = await db.storedFile.updateMany({
            where: { id, tenantId: ctx.tenantId, check: 'PENDING', OR: [{ nextCheckAt: null }, { nextCheckAt: { lte: now } }] },
            data: { nextCheckAt: leaseUntil },
        });
        return r.count;
    }

    /** An attempt that gave no answer: count it and say when the next is due. */
    static async recordCheckRetry(db: PrismaTx, ctx: Ctx, id: string, nextCheckAt: Date): Promise<number> {
        const r = await db.storedFile.updateMany({ where: { id, tenantId: ctx.tenantId, check: 'PENDING' }, data: { checkAttempts: { increment: 1 }, nextCheckAt } });
        return r.count;
    }

    /** The check's answer, written once, only while the file is still PENDING. */
    static async finishCheck(
        db: PrismaTx,
        ctx: Ctx,
        id: string,
        data: { check: Exclude<FileCheck, 'PENDING'>; storageKey: string; sha256: string; contentType: string; checkEngine: string; checkedAt: Date },
    ): Promise<number> {
        const r = await db.storedFile.updateMany({ where: { id, tenantId: ctx.tenantId, check: 'PENDING' }, data: { ...data, nextCheckAt: null } });
        if (r.count > 0) recordNotice(db, ctx.tenantId, ...rowNotices(ITEMS_OF_FILES, [id]));
        return r.count;
    }

    // ─── Attachments ─────────────────────────────────────────────────

    static async createAttachment(db: PrismaTx, ctx: Ctx, data: FileParent & { storedFileId: string; createdByUserId: string }): Promise<{ id: string }> {
        const row = await db.attachment.create({ data: { tenantId: ctx.tenantId, ...data }, select: { id: true } });
        recordNotice(db, ctx.tenantId, ...itemPartNotices('attachments', [data.workItemId]));
        return row;
    }

    /** An item's own live files, oldest first. */
    static async listItemAttachments(db: PrismaTx, ctx: Ctx, workItemId: string): Promise<AttachmentReadRow[]> {
        return db.attachment.findMany({
            where: { tenantId: ctx.tenantId, workItemId, parent: 'WORK_ITEM', deletedAt: null },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take: ATTACHMENTS_PER_ITEM,
            select: attachmentReadSelect,
        });
    }

    /** The live files of one page of an item's comments, in one read. */
    static async listCommentAttachments(db: PrismaTx, ctx: Ctx, workItemId: string, commentIds: readonly string[]): Promise<AttachmentReadRow[]> {
        if (commentIds.length === 0) return [];
        return db.attachment.findMany({
            where: { tenantId: ctx.tenantId, workItemId, commentId: { in: [...commentIds] }, deletedAt: null },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take: commentIds.length * COMMENT_UPLOADS_MAX,
            select: attachmentReadSelect,
        });
    }

    /**
     * How many live files of its own (never a comment's) each item of one page
     * of a list holds: one grouped read after the page (Islestone's decision
     * 517). An item with none is absent.
     */
    static async countListedByItems(db: PrismaTx, ctx: Ctx, workItemIds: readonly string[]): Promise<Map<string, number>> {
        if (workItemIds.length === 0) return new Map();
        const groups = await db.attachment.groupBy({
            by: ['workItemId'],
            where: { tenantId: ctx.tenantId, workItemId: { in: [...workItemIds] }, parent: 'WORK_ITEM', deletedAt: null },
            _count: { _all: true },
        });
        return new Map(groups.map((g) => [g.workItemId, g._count._all]));
    }

    /** One live attachment with its file; the caller asks what it is attached to. */
    static async attachment(db: PrismaTx, ctx: Ctx, id: string): Promise<AttachmentReadRow | null> {
        return db.attachment.findFirst({ where: { id, tenantId: ctx.tenantId, deletedAt: null }, select: attachmentReadSelect });
    }

    /** Lock one live attachment and read it; null when it is gone. */
    static async lockAttachment(db: PrismaTx, ctx: Ctx, id: string): Promise<AttachmentReadRow | null> {
        await db.$queryRaw`SELECT 1 FROM "pm"."Attachment" WHERE "tenantId" = ${ctx.tenantId} AND "id" = ${id} AND "deletedAt" IS NULL FOR UPDATE`;
        return FileRepository.attachment(db, ctx, id);
    }

    /** Remove one live attachment, or every one of a comment being deleted (`commentId`), as one deletion group; the nightly purge deletes them later. */
    static async softDeleteAttachments(db: PrismaTx, ctx: Ctx, workItemId: string, which: { id: string } | { commentId: string }, now: Date): Promise<number> {
        const r = await db.attachment.updateMany({ where: { ...which, workItemId, tenantId: ctx.tenantId, deletedAt: null }, data: { deletedAt: now, deletionId: randomUUID() } });
        if (r.count > 0) recordNotice(db, ctx.tenantId, ...itemPartNotices('attachments', [workItemId]));
        return r.count;
    }

    // ─── A comment's files, sent before the comment is ───────────────

    /**
     * The caller's own finished files waiting for a comment on this item, of
     * the ids named, locked in id order. A held one counts: the comment shows it
     * held. One that does not qualify is absent, and the caller refuses the
     * comment.
     */
    static async lockCommentDrafts(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId' | 'userId'>, workItemId: string, ids: readonly string[]) {
        const locked = await db.$queryRaw<Array<{ id: string }>>`
            SELECT "id" FROM "pm"."FileUpload"
             WHERE "tenantId" = ${ctx.tenantId} AND "id" = ANY(${[...ids]}::text[])
               AND "parent" = 'COMMENT' AND "commentId" IS NULL AND "workItemId" = ${workItemId}
               AND "uploadedByUserId" = ${ctx.userId}
               AND "completedAt" IS NOT NULL AND "storedFileId" IS NOT NULL
             ORDER BY "id"
             FOR UPDATE`;
        if (locked.length === 0) return [];
        return db.fileUpload.findMany({
            where: { tenantId: ctx.tenantId, id: { in: locked.map((r) => r.id) } },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take: locked.length,
            select: { id: true, storedFile: { select: storedFileSelect } },
        });
    }

    /** Name the comment on the files it takes. */
    static async bindCommentDrafts(db: PrismaTx, ctx: Ctx, ids: readonly string[], commentId: string): Promise<void> {
        await db.fileUpload.updateMany({ where: { tenantId: ctx.tenantId, id: { in: [...ids] }, commentId: null }, data: { commentId } });
    }

    /** The items a file is on, and for a comment not sent yet the item it was sent for (who hears of a held file). */
    static async itemOfFile(db: PrismaTx, ctx: Ctx, storedFileId: string): Promise<string | null> {
        const attached = await db.attachment.findFirst({ where: { tenantId: ctx.tenantId, storedFileId, deletedAt: null }, orderBy: { id: 'asc' }, select: { workItemId: true } });
        if (attached) return attached.workItemId;
        return (await db.fileUpload.findFirst({ where: { tenantId: ctx.tenantId, storedFileId }, orderBy: { id: 'asc' }, select: { workItemId: true } }))?.workItemId ?? null;
    }

    /** The stripped copies of a clean image, named once (`pm-file-thumbnail`); the items that show it hear. */
    static async setDerived(db: PrismaTx, ctx: Ctx, id: string, data: { thumbnailKey: string; previewKey: string; imageWidth: number; imageHeight: number }): Promise<number> {
        const r = await db.storedFile.updateMany({ where: { id, tenantId: ctx.tenantId, check: 'CLEAN', thumbnailKey: null }, data });
        if (r.count > 0) recordNotice(db, ctx.tenantId, ...rowNotices(ITEMS_OF_FILES, [id]));
        return r.count;
    }

    static async attachmentsOfFile(db: PrismaTx, ctx: Ctx, storedFileId: string): Promise<Array<{ id: string; parent: AttachmentParent; workItemId: string; deletedAt: Date | null }>> {
        return db.attachment.findMany({ where: { tenantId: ctx.tenantId, storedFileId }, select: { id: true, parent: true, workItemId: true, deletedAt: true }, orderBy: { id: 'asc' }, take: FILE_SWEEP_PAGE });
    }

    /** Hard-delete every attachment of these files (a refused type, lost bytes, a held file past its days); their items hear of it. */
    static async deleteAttachmentsOfFiles(db: PrismaTx, ctx: Ctx, storedFileIds: readonly string[]): Promise<number> {
        if (storedFileIds.length === 0) return 0;
        const rows = await db.$queryRaw<Array<{ workItemId: string }>>`
            DELETE FROM "pm"."Attachment" WHERE "tenantId" = ${ctx.tenantId} AND "storedFileId" = ANY(${[...storedFileIds]}::text[])
            RETURNING "workItemId"`;
        recordNotice(db, ctx.tenantId, ...itemPartNotices('attachments', [...new Set(rows.map((r) => r.workItemId))]));
        return rows.length;
    }

    /** Delete the named files no attachment names (the trigger queues their objects); each deleted file's bytes and check, for the counter. */
    static async deleteUnattachedFiles(db: PrismaTx, ctx: Ctx, ids: readonly string[]): Promise<Array<{ byteCount: bigint; check: FileCheck }>> {
        if (ids.length === 0) return [];
        return db.$queryRaw<Array<{ byteCount: bigint; check: FileCheck }>>`
            DELETE FROM "pm"."StoredFile" s
             WHERE s."tenantId" = ${ctx.tenantId} AND s."id" = ANY(${[...ids]}::text[])
               AND NOT EXISTS (SELECT 1 FROM "pm"."Attachment" a WHERE a."tenantId" = s."tenantId" AND a."storedFileId" = s."id")
            RETURNING s."byteCount", s."check"::text AS "check"`;
    }

    /**
     * Is what the upload names still there? The check runs for nobody, so
     * visibility is not asked: the upload's start asked it.
     */
    static async parentIsLive(db: PrismaTx, ctx: Ctx, upload: FileParent): Promise<boolean> {
        const item = await db.workItem.findFirst({ where: { id: upload.workItemId, tenantId: ctx.tenantId, deletedAt: null }, select: { id: true } });
        if (!item || upload.commentId === null) return item !== null;
        const comment = await db.pmComment.findFirst({ where: { id: upload.commentId, workItemId: upload.workItemId, tenantId: ctx.tenantId, deletedAt: null }, select: { id: true } });
        return comment !== null;
    }

    // ─── The sweep ───────────────────────────────────────────────────

    /**
     * The checks to queue again: uploads finished before `unclaimedBefore`
     * that no check claimed, and PENDING files whose next attempt (or a lapsed
     * lease) is due.
     */
    static async checksDue(db: PrismaTx, ctx: Ctx, now: Date, unclaimedBefore: Date): Promise<string[]> {
        const rows = await db.$queryRaw<Array<{ uploadId: string }>>`
            (SELECT u."id" AS "uploadId"
               FROM "pm"."FileUpload" u
              WHERE u."tenantId" = ${ctx.tenantId} AND u."expiresAt" > ${now} AND u."storedFileId" IS NULL
                AND u."failure" IS NULL AND u."completedAt" < ${unclaimedBefore}
              ORDER BY u."expiresAt"
              LIMIT ${FILE_SWEEP_PAGE})
            UNION
            (SELECT u."id" AS "uploadId"
               FROM "pm"."StoredFile" s
               JOIN LATERAL (SELECT x."id" FROM "pm"."FileUpload" x WHERE x."tenantId" = s."tenantId" AND x."storedFileId" = s."id" ORDER BY x."id" LIMIT 1) u ON true
              WHERE s."tenantId" = ${ctx.tenantId} AND s."check" = 'PENDING' AND s."nextCheckAt" <= ${now}
              ORDER BY s."nextCheckAt"
              LIMIT ${FILE_SWEEP_PAGE})`;
        return rows.map((r) => r.uploadId);
    }

    /**
     * One page of uploads past their 24 hours that nothing will finish: not
     * finished, finished for a comment never sent, let go as lost, or refused
     * (its reservation is back already; the row holds a name). Locked in id
     * order. A finished, bound upload is the check's.
     */
    static async lockExpiredUploads(db: PrismaTx, ctx: Ctx, now: Date): Promise<ExpiredUploadRow[]> {
        return db.$queryRaw<ExpiredUploadRow[]>`
            SELECT "id", "storedFileId", "byteCount", "failure"::text AS "failure" FROM "pm"."FileUpload"
             WHERE "tenantId" = ${ctx.tenantId} AND "expiresAt" <= ${now}
               AND ("completedAt" IS NULL OR "storedFileId" IS NULL OR ("parent" = 'COMMENT' AND "commentId" IS NULL))
             ORDER BY "id"
             LIMIT ${FILE_SWEEP_PAGE}
             FOR UPDATE`;
    }

    static async removalPage(db: PrismaTx, tenantId: string): Promise<RemovalRow[]> {
        return db.storedFileRemoval.findMany({ where: { tenantId }, select: { id: true, storageKey: true, provider: true }, orderBy: { id: 'asc' }, take: FILE_REMOVAL_PAGE });
    }

    /** Every upload of a workspace being purged, whose staged bytes go before its rows do. */
    static async uploadIdsOfWorkspace(db: PrismaTx, tenantId: string): Promise<string[]> {
        // guardrail-allow: unbounded — an upload lives a day and a member starts at most 60 an hour.
        return (await db.fileUpload.findMany({ where: { tenantId }, select: { id: true } })).map((r) => r.id);
    }

    static async deleteRemovals(db: PrismaTx, tenantId: string, ids: readonly bigint[]): Promise<number> {
        const r = await db.storedFileRemoval.deleteMany({ where: { tenantId, id: { in: [...ids] } } });
        return r.count;
    }

    // ─── The nightly purge ───────────────────────────────────────────

    /** Held files nobody allowed, checked before `before`, that something still shows. */
    static async heldFilesBefore(db: PrismaTx, ctx: Ctx, before: Date): Promise<string[]> {
        const rows = await db.storedFile.findMany({
            where: { tenantId: ctx.tenantId, check: { in: ['QUARANTINED', 'UNCHECKED'] }, allowedAt: null, checkedAt: { lt: before }, attachments: { some: {} } },
            select: { id: true },
            orderBy: { id: 'asc' },
            take: FILE_SWEEP_PAGE,
        });
        return rows.map((r) => r.id);
    }

    /** One page of attachments removed before `before`, deleted for good. */
    static async purgeRemovedAttachments(db: PrismaTx, ctx: Ctx, before: Date): Promise<number> {
        const locked = await db.$queryRaw<Array<{ id: string }>>`
            SELECT "id" FROM "pm"."Attachment"
             WHERE "tenantId" = ${ctx.tenantId} AND "deletedAt" < ${before}
             ORDER BY "id"
             LIMIT ${FILE_SWEEP_PAGE}
             FOR UPDATE`;
        if (locked.length === 0) return 0;
        const r = await db.attachment.deleteMany({ where: { tenantId: ctx.tenantId, id: { in: locked.map((x) => x.id) } } });
        return r.count;
    }

    /**
     * One page of stored files no attachment names, locked in id order, taken
     * after `lockUsage` as a check's promotion does. The page is found on the
     * indexes alone (an anti join of the workspace's file ids against the ids
     * its attachments name), then only its rows are read and locked
     * (Islestone's owner decision 550). A comment's file whose comment is not
     * sent yet names its file before any attachment does: its upload's expiry
     * removes it, never the purge.
     */
    static async lockUnattachedFiles(db: PrismaTx, ctx: Ctx): Promise<string[]> {
        const rows = await db.$queryRaw<Array<{ id: string }>>`
            SELECT s."id" FROM "pm"."StoredFile" s
             WHERE s."tenantId" = ${ctx.tenantId}
               AND s."id" = ANY (ARRAY(
                   SELECT f."id" FROM "pm"."StoredFile" f
                    WHERE f."tenantId" = ${ctx.tenantId}
                      AND NOT EXISTS (SELECT 1 FROM "pm"."Attachment" a WHERE a."tenantId" = f."tenantId" AND a."storedFileId" = f."id")
                      AND NOT EXISTS (SELECT 1 FROM "pm"."FileUpload" u
                                       WHERE u."tenantId" = f."tenantId" AND u."storedFileId" = f."id"
                                         AND u."parent" = 'COMMENT' AND u."commentId" IS NULL)
                    ORDER BY f."id"
                    LIMIT ${FILE_SWEEP_PAGE}))
             ORDER BY s."id"
             FOR UPDATE`;
        return rows.map((r) => r.id);
    }
}
