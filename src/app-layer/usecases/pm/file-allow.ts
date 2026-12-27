/**
 * "Allow this file" and the re-check of a held file (Islestone module A32b;
 * Islestone's `file-allow.ts`, sub-phase 4.4c, same licensor; its ADR 0017
 * section 12 and owner decisions 462, 463 and 520), for a file on an item, a
 * page or a comment on either: it is reached through one of its attachments,
 * under that place's own read rule.
 *
 * **Allow** ({@link allowHeldFile}): a module Owner's act
 * (`pm_admin.allow_files`), a person's, with a reason. In this order:
 *
 *   1. the `FILE_ALLOWED` audit entry, in a transaction of its own, BEFORE
 *      anything changes: a write that then fails leaves the entry, and no
 *      allowance is ever missing from the trail. It says how long the reason
 *      is, never what it says;
 *   2. the bytes copied from `pm-held/` to `pm-files/`, outside any transaction;
 *   3. the allowance written once (who, when, the encrypted reason, the key's
 *      one move), only while the file is still held and not allowed;
 *   4. the held object deleted.
 *
 * An allowed file is downloaded only: nothing makes a preview of a file that
 * was not found clean. It is never held again, and the allowance is never taken
 * back (the trigger `pm.stored_file_write_once`).
 *
 * **Re-check** ({@link requestFileRecheck}, {@link recheckHeldFile}): whoever
 * sees a held file may ask; the `pm-file-recheck` job scans the held bytes
 * again as that person, re-resolved when it runs. CLEAN makes the file
 * available, and the item's watchers, or the signer of a section it is evidence in (A33d), hear of it; one that could not be checked
 * and now holds malware becomes QUARANTINED; any other answer changes nothing. A re-check never restarts the
 * days after which a held file is removed.
 *
 * The held bytes this file reads go to the scanner and to nobody else
 * (`tests/guards/pm-file-servable-seam.test.ts`).
 */
import { createHash } from 'node:crypto';

import type { FileStore } from '@prisma/client';

import { logEvent } from '@/app-layer/events/audit';
import { assertActingAsPerson } from '@/app-layer/policies/person-only.policies';
import { assertCanAllowFiles } from '@/app-layer/policies/pm/file';
import { ChecklistRecordRepository } from '@/app-layer/repositories/pm/ChecklistRecordRepository';
import { FileRepository } from '@/app-layer/repositories/pm/FileRepository';
import { ImportedEntityRepository } from '@/app-layer/repositories/pm/ImportRepository';
import type { RequestContext } from '@/app-layer/types';
import { AppError, badRequest, ConflictError } from '@/lib/errors/types';
import { logger } from '@/lib/observability/logger';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { ALLOW_REASON_MAX, ALLOW_REASON_MIN, previewKindOf } from '@/lib/pm/files/attachments';
import { assertPmFileKey, isHeldKey, storedFileKey } from '@/lib/pm/files/keys';
import { resolveScanner, scannerAnswers, type FileScanner } from '@/lib/pm/files/scanner';
import { deleteFileObject, providerOf } from '@/lib/pm/files/storage';
import { sanitizePlainText } from '@/lib/security/sanitize';

import { ITEM_FILES, readableAttachment, type FileReadScope } from './attachment';
import { ringAttached } from './bells';
import { filesOfChecklistRecord } from './checklist-evidence';
import { ringSignOffsAfterEvidence } from './checklist-record';
import { queueFileThumbnail } from './file-thumbnail';
import { checksUnavailable, placeIds } from './file-upload';
import { filesOfPage } from './page-attachment';

type HeldCheck = 'QUARANTINED' | 'UNCHECKED';

interface HeldFile {
    attachmentId: string;
    /** What the audit entries name beside the file. */
    at: Record<string, string | null>;
    id: string;
    check: HeldCheck;
    provider: FileStore;
    byteCount: bigint;
    sha256: string | null;
    contentType: string | null;
    uploadedByUserId: string;
    /** Where its bytes are, and where they go once it is allowed or found clean. */
    heldKey: string;
    openKey: string;
}

const notHeld = () => new ConflictError('This file is not held.', { reason: 'FILE_NOT_HELD' });

/** The held, not allowed file behind an attachment the caller may see; a 404 or a 409 otherwise. */
async function loadHeld(ctx: RequestContext, attachmentId: string, scope: FileReadScope): Promise<HeldFile> {
    const row = await readableAttachment(ctx, attachmentId, scope);
    const file = await runInPmReadContext(ctx, (db) => FileRepository.heldFile(db, ctx, row.storedFile.id));
    if (!file || (file.check !== 'QUARANTINED' && file.check !== 'UNCHECKED') || file.allowedAt !== null || file.storageKey === null || !isHeldKey(file.storageKey)) throw notHeld();
    assertPmFileKey(file.storageKey, ctx.tenantId);
    return {
        attachmentId: row.id,
        at: { ...placeIds(row), commentId: row.commentId },
        id: file.id,
        check: file.check,
        provider: file.provider,
        byteCount: file.byteCount,
        sha256: file.sha256,
        contentType: file.contentType,
        uploadedByUserId: file.uploadedByUserId,
        heldKey: file.storageKey,
        openKey: storedFileKey({ tenantId: ctx.tenantId, storedFileId: file.id, createdAt: file.createdAt }, 'pm-files'),
    };
}

/** The held object goes once the file is out; a failure leaves an object nothing reads or serves. */
async function dropHeldObject(held: HeldFile): Promise<void> {
    await deleteFileObject(held.provider, held.heldKey)
        .catch((err: unknown) => {
            logger.error('a held object was not deleted after its file was released', { component: 'pm-files', storedFileId: held.id, error: err instanceof Error ? err.name : 'unknown' });
        });
}

/** The copy is nobody's when the file did not move to it: another run may have moved it there, a removal has not. */
async function dropUnusedCopy(ctx: RequestContext, held: HeldFile): Promise<void> {
    const still = await runInPmReadContext(ctx, (db) => FileRepository.file(db, ctx, held.id));
    if (still?.storageKey !== held.openKey) await providerOf(held.provider).delete(held.openKey).catch(() => undefined);
}

/** "Allow this file". See the module's order. */
export async function allowHeldFile(ctx: RequestContext, attachmentId: string, input: { reason: string }, scope: FileReadScope = ITEM_FILES, now: Date = new Date()): Promise<{ allowed: true }> {
    await scope.assertRead(ctx);
    assertActingAsPerson(ctx, 'Allowing a file');
    await assertCanAllowFiles(ctx, attachmentId);
    const reason = sanitizePlainText(input.reason).trim();
    if (reason.length < ALLOW_REASON_MIN || reason.length > ALLOW_REASON_MAX) {
        throw badRequest(`Say why this file is safe, in ${ALLOW_REASON_MIN} to ${ALLOW_REASON_MAX} characters.`, { reason: 'ALLOW_REASON' });
    }
    const held = await loadHeld(ctx, attachmentId, scope);
    await runInPmContext(ctx, (db) =>
        logEvent(db, ctx, {
            action: 'FILE_ALLOWED',
            entityType: 'StoredFile',
            entityId: held.id,
            details: 'An owner allowed a held file',
            detailsJson: { category: 'status_change', entityName: 'StoredFile', fromStatus: held.check, toStatus: 'ALLOWED' },
            metadata: { attachmentId: held.attachmentId, ...held.at, check: held.check, byteCount: Number(held.byteCount), reasonLength: reason.length },
        }),
    );
    await providerOf(held.provider).copy(held.heldKey, held.openKey);
    const allowed = await runInPmContext(ctx, async (db) => {
        const count = await FileRepository.allowFile(db, ctx, held.id, { allowedAt: now, allowedByUserId: ctx.userId, allowReason: reason, provider: held.provider, fromKey: held.heldKey, toKey: held.openKey });
        if (count === 1) await FileRepository.clearUploadsHeld(db, ctx, held.id);
        return count === 1;
    });
    if (!allowed) {
        // Lost to a re-check, a removal, another allowance or the move to the bucket.
        await dropUnusedCopy(ctx, held);
        throw notHeld();
    }
    await dropHeldObject(held);
    logger.info('a held file was allowed', { component: 'pm-files', storedFileId: held.id, check: held.check });
    return { allowed: true };
}

/** One re-check per file and hour: the queue holds a job by its id. */
function recheckJobId(storedFileId: string, now: Date): string {
    return `pm-file-recheck_${storedFileId}_${Math.floor(now.getTime() / 3_600_000)}`;
}

/** Ask for a held file to be scanned again: whoever sees it, a person. */
export async function requestFileRecheck(ctx: RequestContext, attachmentId: string, scope: FileReadScope = ITEM_FILES, now: Date = new Date()): Promise<{ queued: true }> {
    await scope.assertRead(ctx);
    assertActingAsPerson(ctx, 'Asking for a re-check');
    const held = await loadHeld(ctx, attachmentId, scope);
    if (!(await scannerAnswers())) throw checksUnavailable();
    await runInPmContext(ctx, (db) =>
        logEvent(db, ctx, {
            action: 'FILE_RECHECK_REQUESTED',
            entityType: 'StoredFile',
            entityId: held.id,
            details: 'A re-check of a held file was asked for',
            detailsJson: { category: 'custom', event: 'file_recheck_requested' },
            metadata: { attachmentId: held.attachmentId, ...held.at, check: held.check },
        }),
    );
    const { enqueue } = await import('@/app-layer/jobs/queue');
    await enqueue('pm-file-recheck', { tenantId: ctx.tenantId, storedFileId: held.id, attachmentId: held.attachmentId, requestedByUserId: ctx.userId }, { jobId: recheckJobId(held.id, now) });
    return { queued: true };
}

export type FileRecheckOutcome = 'NOT_HELD' | 'NO_SCANNER' | 'NO_ANSWER' | 'MISMATCH' | 'UNCHANGED' | 'CLEAN' | 'QUARANTINED' | 'LOST';

/** A held object's bytes, for the scanner alone; null when they are not the bytes that were checked. */
async function heldBytesToScan(held: HeldFile): Promise<Buffer | null> {
    const chunks: Buffer[] = [];
    let total = BigInt(0);
    for await (const chunk of providerOf(held.provider).readStream(held.heldKey)) {
        const part = Buffer.from(chunk as Uint8Array);
        total += BigInt(part.length);
        if (total > held.byteCount) return null;
        chunks.push(part);
    }
    const bytes = Buffer.concat(chunks);
    if (total !== held.byteCount) return null;
    return held.sha256 !== null && createHash('sha256').update(bytes).digest('hex') !== held.sha256 ? null : bytes;
}

/**
 * The `pm-file-recheck` job's body, as the person who asked: the file is
 * reached again under its place's read rule, so someone who no longer sees it
 * changes nothing. No byte is read or written inside a transaction.
 */
export async function recheckHeldFile(ctx: RequestContext, attachmentId: string, deps: { scanner?: FileScanner | null; now?: () => Date } = {}): Promise<FileRecheckOutcome> {
    let held: HeldFile;
    try {
        const scope = await runInPmReadContext(ctx, async (db) => {
            const row = await FileRepository.attachment(db, ctx, attachmentId);
            if (!row) return null;
            if (row.pageId !== null) return filesOfPage(row.pageId);
            if (row.checklistRecordId !== null) return filesOfChecklistRecord(row.checklistRecordId);
            return row.checkResultId === null ? ITEM_FILES : filesOfChecklistRecord((await ChecklistRecordRepository.recordOfResult(db, ctx, row.checkResultId)) ?? '');
        });
        if (!scope) return 'NOT_HELD';
        held = await loadHeld(ctx, attachmentId, scope);
    } catch (err) {
        if (err instanceof AppError) return 'NOT_HELD';
        throw err;
    }
    const scanner = deps.scanner === undefined ? resolveScanner() : deps.scanner;
    if (!scanner) return 'NO_SCANNER';
    const bytes = await heldBytesToScan(held);
    if (!bytes) {
        logger.error('file re-check: the held bytes are not the bytes that were checked', { component: 'pm-files', storedFileId: held.id });
        return 'MISMATCH';
    }
    const verdict = await scanner.scan(bytes);
    if (verdict.kind === 'ERROR') return 'NO_ANSWER';
    const engine = verdict.engine.slice(0, 200);
    if (verdict.kind === 'CLEAN') return releaseClean(ctx, held, engine, (deps.now ?? (() => new Date()))());
    const worse = verdict.kind === 'FOUND' && held.check === 'UNCHECKED';
    const written = await runInPmContext(ctx, async (db) => {
        if (worse && (await FileRepository.finishRecheck(db, ctx, held.id, held, { check: 'QUARANTINED', checkEngine: engine })) !== 1) return false;
        if (worse) await FileRepository.markUploadsHeld(db, ctx, held.id, 'QUARANTINED');
        await auditRecheck(db, ctx, held, worse ? 'QUARANTINED' : held.check, engine);
        return true;
    });
    if (!written) return 'LOST';
    return worse ? 'QUARANTINED' : 'UNCHANGED';
}

/** Found clean: the bytes and the key move, and an image's copies are queued. */
async function releaseClean(ctx: RequestContext, held: HeldFile, engine: string, now: Date): Promise<'CLEAN' | 'LOST'> {
    await providerOf(held.provider).copy(held.heldKey, held.openKey);
    const released = await runInPmContext(ctx, async (db) => {
        if ((await FileRepository.finishRecheck(db, ctx, held.id, held, { check: 'CLEAN', storageKey: held.openKey, checkEngine: engine, checkedAt: now })) !== 1) return false;
        await FileRepository.clearUploadsHeld(db, ctx, held.id);
        await auditRecheck(db, ctx, held, 'CLEAN', engine);
        // The item's watchers hear of the file now, as they do when a check finds one clean.
        const own = (await FileRepository.attachmentsOfFile(db, ctx, held.id)).find((a) => a.parent === 'WORK_ITEM' && a.deletedAt === null);
        if (own?.workItemId && !(await ImportedEntityRepository.isImported(db, ctx, 'ATTACHMENT', own.id))) ringAttached(db, ctx, own.workItemId, held.uploadedByUserId, now);
        return true;
    });
    if (!released) {
        await dropUnusedCopy(ctx, held);
        return 'LOST';
    }
    await dropHeldObject(held);
    if (held.at.checkResultId) await ringSignOffsAfterEvidence(ctx, held.id);
    if (previewKindOf(held.contentType) === 'image') await queueFileThumbnail(ctx.tenantId, held.id);
    return 'CLEAN';
}

const auditRecheck = (db: Parameters<typeof logEvent>[0], ctx: RequestContext, held: HeldFile, to: string, engine: string) =>
    logEvent(db, ctx, {
        action: 'FILE_RECHECKED',
        entityType: 'StoredFile',
        entityId: held.id,
        details: to === held.check ? 'A re-check left a held file as it was' : `A re-check changed a held file to ${to}`,
        detailsJson: { category: 'status_change', entityName: 'StoredFile', fromStatus: held.check, toStatus: to },
        metadata: { attachmentId: held.attachmentId, ...held.at, engine },
    });
