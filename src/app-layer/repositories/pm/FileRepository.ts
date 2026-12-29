/**
 * Files of the PM module (Islestone modules A31 and A32; Islestone's
 * `FileRepository.ts`, sub-phases 4.4a to 4.4c, same licensor; its ADR 0017):
 * stored files, attachments, uploads, the workspace's usage counter and file
 * settings, and the removal queue. Every query names the workspace on top of
 * row-level security.
 *
 * Locks, in order: the usage row (`lockUsage`), then upload or stored-file
 * rows, then (evidence, A32d) the checklist record's. Every path that moves
 * bytes between "reserved" and "stored", or out of the workspace, holds the
 * usage row first.
 */
import { randomUUID } from 'node:crypto';

import type { AttachmentParent, AttachmentPlacement, FileCheck, FileStore, FileUploadFailure, Prisma } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { ATTACHMENTS_PER_PARENT, COMMENT_UPLOADS_MAX, EMBEDDED_PER_PAGE, EVIDENCE_PER_CHECK_RESULT } from '@/lib/pm/files/attachments';
import type { FileUsage } from '@/lib/pm/files/limits';
import { recordNotice, rowNotices, type RowResolver } from '@/lib/pm/live/collector';
import type { ChangeNotice } from '@/lib/pm/live/notice-schema';

import { ChecklistRecordRepository } from './ChecklistRecordRepository';
import { pageNotice, pageNotices } from './page-notices';
import { itemPartNotices } from './work-item-notices';

type Ctx = Pick<RequestContext, 'tenantId'>;

/** The most rows one page of a sweep or the purge reads, and one page of the removal drain. */
export const FILE_SWEEP_PAGE = 500;
export const FILE_REMOVAL_PAGE = 200;
/** A checklist record's PDFs, the removed one included: the first, and the one drawn again when its check could not finish (A32f). */
export const RECORD_PDFS_MAX = 2;

/** The columns that say where a file is; the CHECKs hold that one of them is set. */
export interface PlaceColumns {
    workItemId: string | null;
    pageId: string | null;
    checkResultId: string | null;
    checklistRecordId: string | null;
}
/**
 * Where a file is: on a work item or on a page (A32a), their comments' files
 * included, on a check result as its evidence (A32d), or on a completed checklist
 * record as its PDF (A32f).
 */
export type FilePlace =
    | { workItemId: string; pageId: null; checkResultId: null; checklistRecordId: null }
    | { workItemId: null; pageId: string; checkResultId: null; checklistRecordId: null }
    | { workItemId: null; pageId: null; checkResultId: string; checklistRecordId: null }
    | { workItemId: null; pageId: null; checkResultId: null; checklistRecordId: string };
export const onItem = (workItemId: string): FilePlace => ({ workItemId, pageId: null, checkResultId: null, checklistRecordId: null });
export const onPage = (pageId: string): FilePlace => ({ workItemId: null, pageId, checkResultId: null, checklistRecordId: null });
export const onCheckResult = (checkResultId: string): FilePlace => ({ workItemId: null, pageId: null, checkResultId, checklistRecordId: null });
export const onChecklistRecord = (checklistRecordId: string): FilePlace => ({ workItemId: null, pageId: null, checkResultId: null, checklistRecordId });
/** The place a stored row names. */
export function placeOf(row: PlaceColumns): FilePlace {
    if (row.checklistRecordId !== null) return onChecklistRecord(row.checklistRecordId);
    if (row.checkResultId !== null) return onCheckResult(row.checkResultId);
    return row.pageId === null ? onItem(row.workItemId ?? '') : onPage(row.pageId);
}
/** What a place's own files are attached to, never a comment on it. */
function ownParent(place: FilePlace): AttachmentParent {
    if (place.checklistRecordId !== null) return 'CHECKLIST_RECORD';
    if (place.checkResultId !== null) return 'CHECK_RESULT';
    return place.pageId !== null ? 'PAGE' : 'WORK_ITEM';
}

/** What an upload or an attachment is attached to (the CHECKs hold the shape, one place among it). */
export interface FileParent extends PlaceColumns {
    parent: AttachmentParent;
    /** The comment it belongs to; null for the item's or the page's own, and for a comment's file until the comment is sent. */
    commentId: string | null;
    /** LISTED among its parent's files; EMBEDDED in its page's text or canvas (A32h); GENERATED for a PDF the module made: a checklist record's (A32f), or an electrical design's pack on its canvas (A34j). */
    placement: AttachmentPlacement;
}

/** The place's columns alone, whatever else the row carries. */
const at = (place: PlaceColumns): PlaceColumns => ({ workItemId: place.workItemId, pageId: place.pageId, checkResultId: place.checkResultId, checklistRecordId: place.checklistRecordId });

const settingsSelect = { maxFileBytes: true, maxWorkspaceBytes: true, attachmentsOn: true, version: true } satisfies Prisma.TenantFileSettingsSelect;
export type FileSettingsRow = Prisma.TenantFileSettingsGetPayload<{ select: typeof settingsSelect }>;

const uploadSelect = {
    id: true,
    uploadedByUserId: true,
    parent: true,
    placement: true,
    workItemId: true,
    pageId: true,
    checkResultId: true,
    checklistRecordId: true,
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
    // What its search vector is built from when it is attached (A32g).
    fileName: true,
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
    placement: true,
    workItemId: true,
    pageId: true,
    checkResultId: true,
    checklistRecordId: true,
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

/** A canvas's file as its documentation pack reads it (A34h): its name, size, hash and check, and where its preview copy is. */
const packFileSelect = {
    id: true,
    storedFile: { select: { id: true, fileName: true, byteCount: true, sha256: true, check: true, allowedAt: true, storageKey: true, previewKey: true, provider: true } },
} satisfies Prisma.AttachmentSelect;
export type PackFileRow = Prisma.AttachmentGetPayload<{ select: typeof packFileSelect }>;

/** The records whose results' evidence changed (A32d): their open pages read the record again. */
const RECORDS_OF_RESULTS: RowResolver = async (db, tenantId, checkResultIds) => {
    const rows = (await (db as unknown as PrismaTx).$queryRaw`
        SELECT DISTINCT w."id", w."projectId", w."version"
          FROM "pm"."CheckResult" r
          JOIN "pm"."ChecklistRecord" w ON w."id" = r."recordId" AND w."tenantId" = r."tenantId"
         WHERE r."tenantId" = ${tenantId} AND r."id" = ANY(${[...checkResultIds]}::text[])`) as Array<{ id: string; projectId: string; version: number }>;
    return rows.map((r): ChangeNotice => ({ kind: 'checklistRecord', op: 'upsert', id: r.id, projectId: r.projectId, version: Number(r.version) }));
};

/** The records whose filed PDF changed (A32f). */
const RECORDS: RowResolver = async (db, tenantId, recordIds) => {
    const rows = await (db as unknown as PrismaTx).checklistRecord.findMany({ where: { tenantId, id: { in: [...recordIds] } }, select: { id: true, projectId: true, version: true }, take: recordIds.length });
    return rows.map((r): ChangeNotice => ({ kind: 'checklistRecord', op: 'upsert', id: r.id, projectId: r.projectId, version: r.version }));
};

/** A file whose check ended (or whose thumbnail was made) changes the attachments of the items, pages and checklist records that show it. */
const PLACES_OF_FILES: RowResolver = async (db, tenantId, fileIds) => {
    const rows = (await (db as unknown as PrismaTx).$queryRaw`
        SELECT DISTINCT a."pageId", g."projectId" AS "pageProjectId", a."checkResultId", a."checklistRecordId", w."id", w."projectId"
          FROM "pm"."Attachment" a
          LEFT JOIN "pm"."WorkItem" w ON w."id" = a."workItemId" AND w."tenantId" = a."tenantId"
          LEFT JOIN "pm"."Page" g ON g."id" = a."pageId" AND g."tenantId" = a."tenantId"
         WHERE a."tenantId" = ${tenantId} AND a."storedFileId" = ANY(${[...fileIds]}::text[])`) as Array<{ pageId: string | null; pageProjectId: string | null; checkResultId: string | null; checklistRecordId: string | null; id: string | null; projectId: string | null }>;
    const results = rows.flatMap((r) => r.checkResultId ?? []);
    const records = rows.flatMap((r) => r.checklistRecordId ?? []);
    const notices = rows.flatMap((r): ChangeNotice[] => {
        if (r.pageId) return [pageNotice('attachments', r.pageId, r.pageProjectId)];
        return r.id && r.projectId ? [{ kind: 'workItemPart', id: r.id, projectId: r.projectId, part: 'attachments' }] : [];
    });
    if (results.length > 0) notices.push(...(await RECORDS_OF_RESULTS(db, tenantId, results)));
    if (records.length > 0) notices.push(...(await RECORDS(db, tenantId, records)));
    return notices;
};

/** The places' own readers hear that their files changed: an item's `attachments` part, a page's `attachments`, a result's checklist record, or the record itself. */
function recordPlaces(db: PrismaTx, ctx: Ctx, places: ReadonlyArray<PlaceColumns>): void {
    const items = [...new Set(places.flatMap((p) => p.workItemId ?? []))];
    const pages = [...new Set(places.flatMap((p) => p.pageId ?? []))];
    const results = [...new Set(places.flatMap((p) => p.checkResultId ?? []))];
    const records = [...new Set(places.flatMap((p) => p.checklistRecordId ?? []))];
    recordNotice(
        db,
        ctx.tenantId,
        ...itemPartNotices('attachments', items),
        ...pageNotices('attachments', pages),
        ...(results.length > 0 ? rowNotices(RECORDS_OF_RESULTS, results) : []),
        ...(records.length > 0 ? rowNotices(RECORDS, records) : []),
    );
}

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

    /** What one person's files take: the stored ones, removed ones until their purge among them, and the uploads that hold a reservation. Read under `lockUsage`. */
    static async bytesOf(db: PrismaTx, ctx: Ctx, userId: string): Promise<bigint> {
        const stored = await db.storedFile.aggregate({ where: { tenantId: ctx.tenantId, uploadedByUserId: userId }, _sum: { byteCount: true } });
        const coming = await db.fileUpload.aggregate({ where: { tenantId: ctx.tenantId, uploadedByUserId: userId, storedFileId: null, failure: null }, _sum: { byteCount: true } });
        return (stored._sum.byteCount ?? BigInt(0)) + (coming._sum.byteCount ?? BigInt(0));
    }

    // ─── Uploads ─────────────────────────────────────────────────────

    static async createUpload(db: PrismaTx, ctx: Ctx, data: FileParent & { uploadedByUserId: string; fileName: string; byteCount: bigint; expiresAt: Date; completedAt?: Date }): Promise<FileUploadRow> {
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

    /** A held file let out (allowed, or found clean by a re-check) clears its uploads' held mark (A32b). */
    static async clearUploadsHeld(db: PrismaTx, ctx: Ctx, storedFileId: string): Promise<void> {
        await db.fileUpload.updateMany({ where: { tenantId: ctx.tenantId, storedFileId, failure: { in: ['QUARANTINED', 'UNCHECKED'] } }, data: { failure: null } });
    }

    /** Mark the uploads of a held file, so the uploader can be told which. */
    static async markUploadsHeld(db: PrismaTx, ctx: Ctx, storedFileId: string, failure: 'QUARANTINED' | 'UNCHECKED'): Promise<void> {
        await db.fileUpload.updateMany({ where: { tenantId: ctx.tenantId, storedFileId }, data: { failure } });
    }

    static async deleteUploads(db: PrismaTx, ctx: Ctx, ids: readonly string[]): Promise<number> {
        const r = await db.fileUpload.deleteMany({ where: { tenantId: ctx.tenantId, id: { in: [...ids] } } });
        return r.count;
    }

    /** The place's own files, and the ones on their way to it (the cap of each). */
    static async countOwn(db: PrismaTx, ctx: Ctx, place: FilePlace, placement: AttachmentPlacement, now: Date): Promise<number> {
        const own = { tenantId: ctx.tenantId, ...at(place), parent: ownParent(place), placement };
        const attached = await db.attachment.count({ where: { ...own, deletedAt: null } });
        const inFlight = await db.fileUpload.count({ where: { ...own, storedFileId: null, failure: null, expiresAt: { gt: now } } });
        return attached + inFlight;
    }

    /** How many files of their own these items hold (an import's plan keeps each under the cap, A39d). */
    static async countOwnOfItems(db: PrismaTx, ctx: Ctx, workItemIds: readonly string[]): Promise<Map<string, number>> {
        if (workItemIds.length === 0) return new Map();
        const rows = await db.attachment.groupBy({
            by: ['workItemId'],
            where: { tenantId: ctx.tenantId, workItemId: { in: [...workItemIds] }, parent: 'WORK_ITEM', deletedAt: null },
            _count: { _all: true },
        });
        return new Map(rows.flatMap((r) => (r.workItemId ? [[r.workItemId, r._count._all] as const] : [])));
    }

    /** The caller's files waiting for a comment on this item or page (the per-comment cap). */
    static async countCommentDrafts(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId' | 'userId'>, place: FilePlace, now: Date): Promise<number> {
        return db.fileUpload.count({
            where: { tenantId: ctx.tenantId, ...at(place), parent: 'COMMENT', commentId: null, uploadedByUserId: ctx.userId, failure: null, expiresAt: { gt: now } },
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
        if (r.count > 0) recordNotice(db, ctx.tenantId, ...rowNotices(PLACES_OF_FILES, [id]));
        return r.count;
    }

    /** A held file with what an allowance and a re-check compare (A32b): the hash of the bytes that were checked, and the allowance. */
    static async heldFile(db: PrismaTx, ctx: Ctx, id: string): Promise<(StoredFileRow & { sha256: string | null; allowedAt: Date | null }) | null> {
        return db.storedFile.findFirst({ where: { id, tenantId: ctx.tenantId, check: { in: ['QUARANTINED', 'UNCHECKED'] } }, select: { ...storedFileSelect, sha256: true, allowedAt: true } });
    }

    /**
     * Write an owner's allowance once, while the file is still held and not
     * allowed; 0 otherwise (A32b). `provider` is the store the bytes were moved
     * in: a file pointed at another meanwhile (`scripts/files-to-bucket.ts`) has
     * nothing under the new key there.
     */
    static async allowFile(
        db: PrismaTx,
        ctx: Ctx,
        id: string,
        data: { allowedAt: Date; allowedByUserId: string; allowReason: string; provider: FileStore; fromKey: string; toKey: string },
    ): Promise<number> {
        const { provider, fromKey, toKey, ...allowance } = data;
        const r = await db.storedFile.updateMany({
            where: { id, tenantId: ctx.tenantId, check: { in: ['QUARANTINED', 'UNCHECKED'] }, allowedAt: null, provider, storageKey: fromKey },
            data: { ...allowance, storageKey: toKey },
        });
        if (r.count > 0) recordNotice(db, ctx.tenantId, ...rowNotices(PLACES_OF_FILES, [id]));
        return r.count;
    }

    /**
     * A re-check's answer, while the file is held as the run read it, in the
     * same store, and not allowed; 0 otherwise (A32b). Only CLEAN writes `checkedAt`, so a re-check
     * never postpones a held file's removal.
     */
    static async finishRecheck(
        db: PrismaTx,
        ctx: Ctx,
        id: string,
        from: { check: 'QUARANTINED' | 'UNCHECKED'; provider: FileStore; heldKey: string },
        to: { check: 'CLEAN'; storageKey: string; checkEngine: string; checkedAt: Date } | { check: 'QUARANTINED'; checkEngine: string },
    ): Promise<number> {
        const r = await db.storedFile.updateMany({ where: { id, tenantId: ctx.tenantId, check: from.check, allowedAt: null, provider: from.provider, storageKey: from.heldKey }, data: to });
        if (r.count > 0) recordNotice(db, ctx.tenantId, ...rowNotices(PLACES_OF_FILES, [id]));
        return r.count;
    }

    // ─── Attachments ─────────────────────────────────────────────────

    static async createAttachment(db: PrismaTx, ctx: Ctx, data: FileParent & { storedFileId: string; createdByUserId: string }): Promise<{ id: string }> {
        const row = await db.attachment.create({ data: { tenantId: ctx.tenantId, ...data }, select: { id: true } });
        recordPlaces(db, ctx, [data]);
        return row;
    }

    /** An item's own live files, oldest first. */
    static async listItemAttachments(db: PrismaTx, ctx: Ctx, workItemId: string): Promise<AttachmentReadRow[]> {
        return db.attachment.findMany({
            where: { tenantId: ctx.tenantId, workItemId, parent: 'WORK_ITEM', deletedAt: null },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take: ATTACHMENTS_PER_PARENT,
            select: attachmentReadSelect,
        });
    }

    /** A page's own live files, listed (A32a) and embedded (A32h), oldest first: at most the cap of each. Never the PDF the module made of it ({@link pagePdf}). */
    static async listPageAttachments(db: PrismaTx, ctx: Ctx, pageId: string): Promise<AttachmentReadRow[]> {
        return db.attachment.findMany({
            where: { tenantId: ctx.tenantId, pageId, parent: 'PAGE', placement: { in: ['LISTED', 'EMBEDDED'] }, deletedAt: null },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take: ATTACHMENTS_PER_PARENT + EMBEDDED_PER_PAGE,
            select: attachmentReadSelect,
        });
    }

    /** The files a page's images may name (A32h): its own live EMBEDDED ones, which the store path reads before it projects. */
    static async embeddedIdsOfPage(db: PrismaTx, ctx: Ctx, pageId: string): Promise<Set<string>> {
        const rows = await db.attachment.findMany({
            where: { tenantId: ctx.tenantId, pageId, parent: 'PAGE', placement: 'EMBEDDED', deletedAt: null },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take: EMBEDDED_PER_PAGE,
            select: { id: true },
        });
        return new Set(rows.map((r) => r.id));
    }

    /** A canvas's listed files, oldest first, as its documentation pack names them (A34h). */
    static async packFilesOfPage(db: PrismaTx, ctx: Ctx, pageId: string): Promise<PackFileRow[]> {
        return db.attachment.findMany({
            where: { tenantId: ctx.tenantId, pageId, parent: 'PAGE', placement: 'LISTED', deletedAt: null },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take: ATTACHMENTS_PER_PARENT,
            select: packFileSelect,
        });
    }

    /** The files an electrical design's underlays name, of the canvas's own images alone (A34h). */
    static async underlayFilesOfPage(db: PrismaTx, ctx: Ctx, pageId: string, ids: readonly string[]): Promise<PackFileRow[]> {
        if (ids.length === 0) return [];
        return db.attachment.findMany({
            where: { tenantId: ctx.tenantId, pageId, parent: 'PAGE', placement: 'EMBEDDED', deletedAt: null, id: { in: [...ids] } },
            orderBy: { id: 'asc' },
            take: EMBEDDED_PER_PAGE,
            select: packFileSelect,
        });
    }

    /** An electrical design's live documentation pack PDF, at most one a canvas, with what it was made from (A34j). */
    static async pagePdf(db: PrismaTx, ctx: Ctx, pageId: string): Promise<(AttachmentReadRow & { packSourceJson: Prisma.JsonValue }) | null> {
        return db.attachment.findFirst({
            where: { tenantId: ctx.tenantId, pageId, parent: 'PAGE', placement: 'GENERATED', deletedAt: null },
            select: { ...attachmentReadSelect, packSourceJson: true },
        });
    }

    /** What a pack PDF was made from, written beside it once, in the transaction that files it (A34j). */
    static async setPackSource(db: PrismaTx, ctx: Ctx, attachmentId: string, source: Prisma.InputJsonValue): Promise<void> {
        await db.attachment.updateMany({ where: { id: attachmentId, tenantId: ctx.tenantId, parent: 'PAGE', placement: 'GENERATED' }, data: { packSourceJson: source } });
    }

    /** A check result's live evidence, oldest first (A32d). */
    static async listCheckResultAttachments(db: PrismaTx, ctx: Ctx, checkResultId: string): Promise<AttachmentReadRow[]> {
        return db.attachment.findMany({
            where: { tenantId: ctx.tenantId, checkResultId, parent: 'CHECK_RESULT', deletedAt: null },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take: EVIDENCE_PER_CHECK_RESULT,
            select: attachmentReadSelect,
        });
    }

    /**
     * A checklist record's PDFs, the removed one included, oldest first (A32f):
     * at most two are ever filed.
     */
    static async listRecordPdfs(db: PrismaTx, ctx: Ctx, checklistRecordId: string): Promise<Array<AttachmentReadRow & { deletedAt: Date | null }>> {
        return db.attachment.findMany({
            where: { tenantId: ctx.tenantId, checklistRecordId, parent: 'CHECKLIST_RECORD', placement: 'GENERATED' },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take: RECORD_PDFS_MAX,
            select: { ...attachmentReadSelect, deletedAt: true },
        });
    }

    /** A checklist record's live PDF as its email carries it (A33e): its name, size, hash and check, and where it is; null for none. */
    static async liveRecordPdf(db: PrismaTx, ctx: Pick<Ctx, 'tenantId'>, checklistRecordId: string) {
        const row = await db.attachment.findFirst({
            where: { tenantId: ctx.tenantId, checklistRecordId, parent: 'CHECKLIST_RECORD', placement: 'GENERATED', deletedAt: null },
            select: { storedFile: { select: { fileName: true, byteCount: true, sha256: true, check: true, storageKey: true, provider: true } } },
        });
        return row?.storedFile ?? null;
    }

    /** The live files of one read of an item's or a page's comments, in one statement. */
    static async listCommentAttachments(db: PrismaTx, ctx: Ctx, place: FilePlace, commentIds: readonly string[]): Promise<AttachmentReadRow[]> {
        if (commentIds.length === 0) return [];
        return db.attachment.findMany({
            where: { tenantId: ctx.tenantId, ...at(place), commentId: { in: [...commentIds] }, deletedAt: null },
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
        return new Map(groups.flatMap((g) => (g.workItemId ? [[g.workItemId, g._count._all] as const] : [])));
    }

    /** One live attachment with its file; the caller asks what it is attached to. */
    static async attachment(db: PrismaTx, ctx: Ctx, id: string): Promise<AttachmentReadRow | null> {
        return db.attachment.findFirst({ where: { id, tenantId: ctx.tenantId, deletedAt: null }, select: attachmentReadSelect });
    }

    /** The stored file of the attachment `where` finds, for the workspace's owner to take away (8.1b); null when it finds none. */
    static async exportedFile(db: PrismaTx, ctx: Ctx, where: Prisma.AttachmentWhereInput): Promise<AttachmentReadRow['storedFile'] | null> {
        const row = await db.attachment.findFirst({ where: { AND: [{ tenantId: ctx.tenantId }, where] }, select: { storedFile: attachmentReadSelect.storedFile } });
        return row?.storedFile ?? null;
    }

    /** Lock one live attachment and read it; null when it is gone. */
    static async lockAttachment(db: PrismaTx, ctx: Ctx, id: string): Promise<AttachmentReadRow | null> {
        await db.$queryRaw`SELECT 1 FROM "pm"."Attachment" WHERE "tenantId" = ${ctx.tenantId} AND "id" = ${id} AND "deletedAt" IS NULL FOR UPDATE`;
        return FileRepository.attachment(db, ctx, id);
    }

    /** Remove one live attachment, or every one of the comments being deleted, as one deletion group; the nightly purge deletes them later. */
    static async softDeleteAttachments(db: PrismaTx, ctx: Ctx, place: FilePlace, which: { id: string } | { commentIds: readonly string[] }, now: Date): Promise<number> {
        const those = 'id' in which ? { id: which.id } : { commentId: { in: [...which.commentIds] } };
        const r = await db.attachment.updateMany({ where: { ...those, ...at(place), tenantId: ctx.tenantId, deletedAt: null }, data: { deletedAt: now, deletionId: randomUUID() } });
        if (r.count > 0) recordPlaces(db, ctx, [place]);
        return r.count;
    }

    // ─── A comment's files, sent before the comment is ───────────────

    /**
     * The caller's own finished files waiting for a comment on this item or
     * page, of the ids named, locked in id order. A held one counts: the comment shows it
     * held. One that does not qualify is absent, and the caller refuses the
     * comment.
     */
    static async lockCommentDrafts(db: PrismaTx, ctx: Pick<RequestContext, 'tenantId' | 'userId'>, place: FilePlace, ids: readonly string[]) {
        const locked = await db.$queryRaw<Array<{ id: string }>>`
            SELECT "id" FROM "pm"."FileUpload"
             WHERE "tenantId" = ${ctx.tenantId} AND "id" = ANY(${[...ids]}::text[])
               AND "parent" = 'COMMENT' AND "commentId" IS NULL
               AND "workItemId" IS NOT DISTINCT FROM ${place.workItemId} AND "pageId" IS NOT DISTINCT FROM ${place.pageId}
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

    /** The item, page or check result a file is on, and for a comment not sent yet the place it was sent for (what a held file's bell links to). */
    static async placeOfFile(db: PrismaTx, ctx: Ctx, storedFileId: string): Promise<PlaceColumns | null> {
        const select = { workItemId: true, pageId: true, checkResultId: true, checklistRecordId: true } as const;
        const attached = await db.attachment.findFirst({ where: { tenantId: ctx.tenantId, storedFileId, deletedAt: null }, orderBy: { id: 'asc' }, select });
        return attached ?? db.fileUpload.findFirst({ where: { tenantId: ctx.tenantId, storedFileId }, orderBy: { id: 'asc' }, select });
    }

    /** The stripped copies of a clean image, named once (`pm-file-thumbnail`) while its row names the store they were written to; the items and pages that show it hear. */
    static async setDerived(db: PrismaTx, ctx: Ctx, id: string, provider: FileStore, data: { thumbnailKey: string; previewKey: string; imageWidth: number; imageHeight: number }): Promise<number> {
        const r = await db.storedFile.updateMany({ where: { id, tenantId: ctx.tenantId, check: 'CLEAN', provider, thumbnailKey: null }, data });
        if (r.count > 0) recordNotice(db, ctx.tenantId, ...rowNotices(PLACES_OF_FILES, [id]));
        return r.count;
    }

    static async attachmentsOfFile(
        db: PrismaTx,
        ctx: Ctx,
        storedFileId: string,
    ): Promise<Array<{ id: string; parent: AttachmentParent; workItemId: string | null; checkResultId: string | null; checklistRecordId: string | null; deletedAt: Date | null }>> {
        return db.attachment.findMany({ where: { tenantId: ctx.tenantId, storedFileId }, select: { id: true, parent: true, workItemId: true, checkResultId: true, checklistRecordId: true, deletedAt: true }, orderBy: { id: 'asc' }, take: FILE_SWEEP_PAGE });
    }

    /** Hard-delete every attachment of these files (a refused type, lost bytes, a held file past its days); their places hear of it. */
    static async deleteAttachmentsOfFiles(db: PrismaTx, ctx: Ctx, storedFileIds: readonly string[]): Promise<number> {
        if (storedFileIds.length === 0) return 0;
        const rows = await db.$queryRaw<PlaceColumns[]>`
            DELETE FROM "pm"."Attachment" WHERE "tenantId" = ${ctx.tenantId} AND "storedFileId" = ANY(${[...storedFileIds]}::text[])
            RETURNING "workItemId", "pageId", "checkResultId", "checklistRecordId"`;
        recordPlaces(db, ctx, rows);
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
     * visibility is not asked: the upload's start asked it. A check result
     * whose record or section ended meanwhile takes no evidence any more; its
     * record's row is locked by the question, so the answer holds until the file
     * is attached (A32d). A record's PDF asks only that the record is there.
     */
    static async parentIsLive(db: PrismaTx, ctx: Ctx, upload: FileParent): Promise<boolean> {
        if (upload.checkResultId !== null) return (await ChecklistRecordRepository.lockEvidenceTarget(db, ctx, upload.checkResultId))?.writable === true;
        if (upload.checklistRecordId !== null) return (await db.checklistRecord.count({ where: { id: upload.checklistRecordId, tenantId: ctx.tenantId, status: 'COMPLETED' } })) === 1;
        const live = (id: string) => ({ where: { id, tenantId: ctx.tenantId, deletedAt: null }, select: { id: true } }) as const;
        const place = upload.workItemId ? await db.workItem.findFirst(live(upload.workItemId)) : upload.pageId ? await db.page.findFirst(live(upload.pageId)) : null;
        if (!place || upload.commentId === null) return place !== null;
        const comment = await db.pmComment.findFirst({ where: { id: upload.commentId, ...at(upload), tenantId: ctx.tenantId, deletedAt: null }, select: { id: true } });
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

    /** Held files nobody allowed, checked before `before`, that something still shows; locked, so a file being allowed meanwhile is not among them. */
    static async lockHeldFilesBefore(db: PrismaTx, ctx: Ctx, before: Date): Promise<string[]> {
        const rows = await db.$queryRaw<Array<{ id: string }>>`
            SELECT s."id" FROM "pm"."StoredFile" s
             WHERE s."tenantId" = ${ctx.tenantId}
               AND s."check" IN ('QUARANTINED', 'UNCHECKED') AND s."allowedAt" IS NULL AND s."checkedAt" < ${before}
               AND EXISTS (SELECT 1 FROM "pm"."Attachment" a WHERE a."tenantId" = s."tenantId" AND a."storedFileId" = s."id")
             ORDER BY s."id"
             LIMIT ${FILE_SWEEP_PAGE}
             FOR UPDATE OF s`;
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
