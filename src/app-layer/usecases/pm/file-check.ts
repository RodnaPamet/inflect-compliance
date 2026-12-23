/**
 * The file check (Islestone modules A31a and A31b; Islestone's
 * `file-check.ts` and `attachment-effects.ts`, sub-phases 4.4a and 4.4b, same
 * licensor; its ADR 0017 and owner decisions 450, 454, 458, 462 and 463), run by
 * the `pm-file-check` job as the workspace's system user.
 *
 * One run handles one upload, in this order; nothing that reads or writes
 * bytes runs inside a transaction:
 *
 *   1. **Claim**: a parent gone since the upload started ends it `PARENT_GONE`
 *      and returns its bytes; otherwise its `PENDING` file is taken through a
 *      lease (`nextCheckAt`), so two runs never check one file at once.
 *   2. **The bytes** are read once from the staging volume, into memory (a
 *      file is at most the deployment's ceiling), and every step below reads
 *      that one copy: what was scanned is what is stored.
 *   3. **Detection** from the first 4,100 bytes. A refused type, extension or
 *      script ends the upload `TYPE_REFUSED`: its attachment and file go and
 *      its reservation comes back. The browser's own type is never read.
 *   4. **The scan**, by Platform's ClamAV. FOUND is `QUARANTINED`; what the
 *      scanner says it cannot look inside is `UNCHECKED` at once; no answer is
 *      tried again after 1, 5 and 30 minutes, 2 and 6 hours, then `UNCHECKED`.
 *      A file is never called clean without a scan.
 *   5. **Store**, through Platform's provider: under `pm-files/` when CLEAN and
 *      `pm-held/` otherwise. A held key is never signed or streamed.
 *   6. **Promote** (the usage row locked first): the answer written once while
 *      the file is still PENDING, the reservation moved to the stored bytes,
 *      and the audit entry, of ids, byte counts and the check, never the name.
 *      The item's watchers hear of an available file and the uploader of a held
 *      one (`./bells.ts`), and an image's copies are queued (A31b).
 *   7. The staged bytes are deleted.
 *
 * A file deleted while it was checked (its item purged) is noticed at the
 * promotion: the object just written is deleted and nothing else changes.
 */
import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';

import type { FileCheck } from '@prisma/client';

import { logEvent } from '@/app-layer/events/audit';
import { FileRepository, type FileUploadRow, type StoredFileRow } from '@/app-layer/repositories/pm/FileRepository';
import { ImportedEntityRepository } from '@/app-layer/repositories/pm/ImportRepository';
import type { RequestContext } from '@/app-layer/types';
import { internal } from '@/lib/errors/types';
import { logger } from '@/lib/observability/logger';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { previewKindOf } from '@/lib/pm/files/attachments';
import { stagedUploadPath } from '@/lib/pm/files/config';
import { DETECTION_HEAD_BYTES, detectContentType, refusedFile } from '@/lib/pm/files/detect';
import { assertPmFileKey, storedFileKey } from '@/lib/pm/files/keys';
import { promote, release, remove, type FileUsage } from '@/lib/pm/files/limits';
import { resolveScanner, scanTimeoutMs, type FileScanner } from '@/lib/pm/files/scanner';
import { configuredFileStore, providerOf } from '@/lib/pm/files/storage';

import { ringAttached, ringFileHeld } from './bells';
import { ringSignOffsAfterEvidence } from './checklist-record';
import { queueRecordPdf } from './checklist-record-pdf-queue';
import { queueFileThumbnail } from './file-thumbnail';
import { auditAttached, makeFileInTx, removeStagedUpload } from './file-upload';

/** The waits before each retry of a check that gave no answer (minutes). */
export const CHECK_RETRY_MINUTES = [1, 5, 30, 120, 360] as const;
/** A lease on a check outlasts the scan's own timeout by this much. */
const LEASE_MARGIN_MS = 15 * 60 * 1000;

type Checked = Exclude<FileCheck, 'PENDING'>;
export type FileCheckOutcome = Checked | 'NO_STORAGE' | 'NOT_FOUND' | 'NOT_FINISHED' | 'DONE_ALREADY' | 'LEASED' | 'PARENT_GONE' | 'TYPE_REFUSED' | 'RETRY' | 'LOST' | 'GONE';

export interface FileCheckDeps {
    /** The scanner; the deployment's when absent (`null`: none). */
    scanner?: FileScanner | null;
    now?: () => Date;
    /** Ask for the next attempt in this long; the sweep is the backstop. */
    scheduleRetry?: (delayMs: number) => Promise<void>;
}

interface Claimed {
    upload: FileUploadRow;
    file: StoredFileRow;
}

const leaseUntil = (now: Date, byteCount: bigint) => new Date(now.getTime() + scanTimeoutMs(Number(byteCount)) + LEASE_MARGIN_MS);

async function claim(ctx: RequestContext, uploadId: string, now: Date): Promise<Claimed | FileCheckOutcome> {
    return runInPmContext(ctx, async (db) => {
        const usage = await FileRepository.lockUsage(db, ctx);
        const upload = await FileRepository.lockUpload(db, ctx, uploadId);
        if (!upload) return 'NOT_FOUND';
        if (upload.failure) return 'DONE_ALREADY';
        if (!upload.completedAt) return 'NOT_FINISHED';
        if (upload.storedFileId) {
            const file = await FileRepository.file(db, ctx, upload.storedFileId);
            if (!file || file.check !== 'PENDING') return 'DONE_ALREADY';
            return (await FileRepository.leaseCheck(db, ctx, file.id, now, leaseUntil(now, file.byteCount))) === 1 ? { upload, file } : 'LEASED';
        }
        // An upload its finish did not claim: its parent went, or the finish never ran.
        const store = configuredFileStore();
        if (!store) return 'NO_STORAGE';
        if (!(await FileRepository.parentIsLive(db, ctx, upload))) {
            await FileRepository.setUsage(db, ctx, release(usage, upload.byteCount));
            await FileRepository.failUpload(db, ctx, upload.id, 'PARENT_GONE');
            return 'PARENT_GONE';
        }
        const made = await makeFileInTx(db, ctx, upload, store, leaseUntil(now, upload.byteCount));
        return made ? { upload: { ...upload, storedFileId: made.file.id }, file: made.file } : 'LEASED';
    });
}

/** The staged bytes, or null when they are missing or not the size the row says. */
async function readStaged(uploadId: string, byteCount: bigint): Promise<Buffer | null> {
    const path = stagedUploadPath(uploadId);
    try {
        // The size and the bytes come through one handle, so they are the same file's;
        // the size first, so a file that is not the one reserved is never read into memory.
        const staged = await open(path, 'r');
        try {
            if (BigInt((await staged.stat()).size) !== byteCount) return null;
            const bytes = await staged.readFile();
            return BigInt(bytes.length) === byteCount ? bytes : null;
        } finally {
            await staged.close();
        }
    } catch {
        return null;
    }
}

/** A refused type: the attachment and the file go, the reservation comes back. */
async function refuse(ctx: RequestContext, { upload, file }: Claimed, reason: 'TYPE' | 'EXTENSION' | 'SCRIPT'): Promise<void> {
    await runInPmContext(ctx, async (db) => {
        const usage = await FileRepository.lockUsage(db, ctx);
        const attachments = await FileRepository.attachmentsOfFile(db, ctx, file.id);
        await FileRepository.failUpload(db, ctx, upload.id, 'TYPE_REFUSED');
        await FileRepository.deleteAttachmentsOfFiles(db, ctx, [file.id]);
        await FileRepository.setUsage(db, ctx, usageAfterRemoval(usage, await FileRepository.deleteUnattachedFiles(db, ctx, [file.id])));
        for (const attachment of attachments) {
            await logEvent(db, ctx, {
                action: 'ATTACHMENT_REMOVED',
                entityType: 'Attachment',
                entityId: attachment.id,
                details: 'An attachment was removed: its file type is refused',
                detailsJson: { category: 'entity_lifecycle', entityName: 'Attachment', operation: 'deleted', summary: 'type refused' },
                metadata: { parent: attachment.parent, storedFileId: file.id, uploadId: upload.id, reason: `TYPE_REFUSED:${reason}` },
            });
        }
    });
}

/**
 * The bytes are gone after the last attempt: the pending file and its
 * attachment go, and the upload is let go for the sweep to end, which returns
 * its reservation (so the counter is left alone here).
 */
async function lose(ctx: RequestContext, { upload, file }: Claimed, now: Date): Promise<void> {
    await runInPmContext(ctx, async (db) => {
        await FileRepository.lockUsage(db, ctx);
        await FileRepository.releaseLostUpload(db, ctx, upload.id, now);
        await FileRepository.deleteAttachmentsOfFiles(db, ctx, [file.id]);
        await FileRepository.deleteUnattachedFiles(db, ctx, [file.id]);
    });
}

interface Answer {
    check: Checked;
    engine: string;
    signature?: string;
}

/** Write the bytes under the key the answer gives them, then promote; GONE when the file was deleted meanwhile. */
async function storeAndPromote(ctx: RequestContext, { file }: Claimed, bytes: Buffer, contentType: string, answer: Answer, now: Date): Promise<Checked | 'GONE'> {
    const store = providerOf(file.provider);
    const key = storedFileKey({ tenantId: ctx.tenantId, storedFileId: file.id, createdAt: file.createdAt }, answer.check === 'CLEAN' ? 'pm-files' : 'pm-held');
    assertPmFileKey(key, ctx.tenantId);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    // An object is never served from its own type: the read routes name it.
    const written = await store.write(key, bytes, { mimeType: 'application/octet-stream', maxSizeBytes: bytes.length });
    if (written.sha256 !== sha256 || written.sizeBytes !== bytes.length) throw internal('The file store wrote other bytes than it was given');
    const engine = answer.engine.slice(0, 200);
    let heldPdfOf: string | null = null as string | null;
    let evidence = false as boolean;
    const promoted = await runInPmContext(ctx, async (db) => {
        const usage = await FileRepository.lockUsage(db, ctx);
        const count = await FileRepository.finishCheck(db, ctx, file.id, { check: answer.check, storageKey: key, sha256, contentType, checkEngine: engine, checkedAt: now });
        if (count !== 1) return false;
        await FileRepository.setUsage(db, ctx, promote(usage, file.byteCount));
        const attachments = await FileRepository.attachmentsOfFile(db, ctx, file.id);
        if (answer.check === 'CLEAN') {
            for (const attachment of attachments) await auditAttached(db, ctx, attachment, file);
            evidence = attachments.some((a) => a.checkResultId !== null);
            const own = attachments.find((a) => a.parent === 'WORK_ITEM' && a.deletedAt === null);
            if (own?.workItemId && !(await ImportedEntityRepository.isImported(db, ctx, 'ATTACHMENT', own.id))) ringAttached(db, ctx, own.workItemId, file.uploadedByUserId, now);
            return true;
        }
        await FileRepository.markUploadsHeld(db, ctx, file.id, answer.check);
        const quarantined = answer.check === 'QUARANTINED';
        await logEvent(db, ctx, {
            action: quarantined ? 'FILE_QUARANTINED' : 'FILE_UNCHECKED',
            entityType: 'StoredFile',
            entityId: file.id,
            details: quarantined ? 'A file was quarantined by the malware check' : 'A file could not be checked for malware and is held',
            detailsJson: { category: 'status_change', entityName: 'StoredFile', fromStatus: 'PENDING', toStatus: answer.check },
            metadata: {
                attachmentIds: attachments.map((a) => a.id),
                byteCount: Number(file.byteCount),
                uploadedByUserId: file.uploadedByUserId,
                engine,
                ...(answer.signature ? { signature: answer.signature.slice(0, 200) } : {}),
            },
        });
        // A checklist record's PDF rings nobody: nobody attached it, and its record's page says it is held.
        if (!attachments.some((a) => a.checklistRecordId !== null)) ringFileHeld(db, ctx, answer.check, file);
        heldPdfOf = attachments.find((a) => a.checklistRecordId !== null && a.deletedAt === null)?.checklistRecordId ?? null;
        return true;
    });
    if (promoted) {
        // Drawn once more when its check could not finish (A32f); the job decides whether it was already.
        if (answer.check === 'UNCHECKED' && heldPdfOf !== null) await queueRecordPdf(ctx.tenantId, heldPdfOf, true);
        if (evidence) await ringSignOffsAfterEvidence(ctx, file.id);
        if (answer.check === 'CLEAN' && previewKindOf(contentType) === 'image') await queueFileThumbnail(ctx.tenantId, file.id);
        return answer.check;
    }
    // Another run answered (the row stands, on this same key) or the file was deleted (its object must go too).
    if (!(await runInPmReadContext(ctx, (db) => FileRepository.file(db, ctx, file.id)))) await store.delete(key);
    return 'GONE';
}

/** An attempt that gave no answer: the next is scheduled, and after the last the file is held UNCHECKED, or lost with its bytes. */
async function noAnswer(ctx: RequestContext, claimed: Claimed, bytes: Buffer | null, contentType: string | null, why: string, deps: FileCheckDeps, now: Date): Promise<FileCheckOutcome> {
    const { file, upload } = claimed;
    const wait = CHECK_RETRY_MINUTES[file.checkAttempts];
    if (wait !== undefined) {
        const delay = wait * 60_000;
        await runInPmContext(ctx, (db) => FileRepository.recordCheckRetry(db, ctx, file.id, new Date(now.getTime() + delay)));
        logger.info('file check: no answer, another attempt is scheduled', { component: 'pm-files', storedFileId: file.id, attempt: file.checkAttempts + 1, why });
        await deps.scheduleRetry?.(delay);
        return 'RETRY';
    }
    if (!bytes || contentType === null) {
        await lose(ctx, claimed, now);
        logger.warn('file check: the staged bytes were lost', { component: 'pm-files', storedFileId: file.id });
        return 'LOST';
    }
    const outcome = await storeAndPromote(ctx, claimed, bytes, contentType, { check: 'UNCHECKED', engine: `no answer after ${file.checkAttempts + 1} attempts (${why})` }, now);
    await removeStagedUpload(upload.id);
    return outcome;
}

/** Check one upload (the `pm-file-check` job's body), as the workspace's system user. */
export async function checkUpload(ctx: RequestContext, uploadId: string, deps: FileCheckDeps = {}): Promise<{ outcome: FileCheckOutcome; storedFileId: string | null }> {
    const now = deps.now ?? (() => new Date());
    const claimed = await claim(ctx, uploadId, now());
    if (typeof claimed === 'string') {
        if (claimed === 'PARENT_GONE') await removeStagedUpload(uploadId);
        return { outcome: claimed, storedFileId: null };
    }
    const outcome = await checkClaimed(ctx, claimed, deps, now);
    logger.info('file check finished', { component: 'pm-files', storedFileId: claimed.file.id, outcome, byteCount: Number(claimed.file.byteCount) });
    return { outcome, storedFileId: claimed.file.id };
}

async function checkClaimed(ctx: RequestContext, claimed: Claimed, deps: FileCheckDeps, now: () => Date): Promise<FileCheckOutcome> {
    const { upload, file } = claimed;
    const bytes = await readStaged(upload.id, file.byteCount);
    if (!bytes) return noAnswer(ctx, claimed, null, null, 'staged bytes unavailable', deps, now());

    const head = bytes.subarray(0, DETECTION_HEAD_BYTES);
    const contentType = await detectContentType(head);
    // An image of a page's text or canvas (A32h) has a preview copy or is refused, as a refused type is.
    const notAnImage = upload.placement === 'EMBEDDED' && previewKindOf(contentType) !== 'image';
    const refused = refusedFile({ contentType, fileName: upload.fileName, head }) ?? (notAnImage ? 'TYPE' : null);
    if (refused) {
        await refuse(ctx, claimed, refused);
        await removeStagedUpload(upload.id);
        return 'TYPE_REFUSED';
    }

    const scanner = deps.scanner === undefined ? resolveScanner() : deps.scanner;
    const verdict = scanner ? await scanner.scan(bytes) : ({ kind: 'ERROR', detail: 'no scanner' } as const);
    if (verdict.kind === 'ERROR') return noAnswer(ctx, claimed, bytes, contentType, scanner ? 'scanner error' : 'no scanner', deps, now());

    const answer: Answer =
        verdict.kind === 'CLEAN'
            ? { check: 'CLEAN', engine: verdict.engine }
            : { check: verdict.kind === 'FOUND' ? 'QUARANTINED' : 'UNCHECKED', engine: verdict.engine, signature: verdict.signature };
    try {
        const outcome = await storeAndPromote(ctx, claimed, bytes, contentType, answer, now());
        await removeStagedUpload(upload.id);
        return outcome;
    } catch (err) {
        // The answer is not kept: the next attempt scans again before it stores.
        logger.warn('file check: the file was not stored', { component: 'pm-files', storedFileId: file.id, error: err instanceof Error ? err.name : 'unknown' });
        return noAnswer(ctx, claimed, bytes, contentType, 'store write failed', deps, now());
    }
}

/** Deleted files' bytes leave the counter they were counted on: a PENDING file's its reservation, any other the stored bytes. */
export function usageAfterRemoval(usage: FileUsage, deleted: ReadonlyArray<{ byteCount: bigint; check: FileCheck }>): FileUsage {
    return deleted.reduce((next, row) => (row.check === 'PENDING' ? release(next, row.byteCount) : remove(next, row.byteCount)), usage);
}
