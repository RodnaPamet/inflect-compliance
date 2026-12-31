/**
 * A completed checklist record's email as it leaves (Islestone module A33e;
 * Islestone's `notifications/outbox-attachment.ts`, sub-phase 4.5c, same licensor;
 * its owner decision 475). Platform's outbox asks this, through the module's seam
 * (`src/lib/modules/email-templates.ts`), between claiming the email and sending it:
 *
 *   1. **who**: the person must read the record at that moment, an ACTIVE member
 *      whose role reads checklists and sees the project, at the address the email
 *      is for. Anybody else gets neither the PDF nor the link: nothing is sent;
 *   2. **the PDF** is attached only when its own malware check found it CLEAN (an
 *      owner's allowance of a held file never makes it attachable), files are open,
 *      its bytes are the ones that were checked, and there are at most
 *      `RECORD_PDF_EMAIL_MAX_BYTES` of them. Otherwise the email says that it is not
 *      there, and why;
 *   3. **never the compliance mailbox**: the workspace's copy of its email is not one
 *      of the record's people.
 *
 * The bytes and the file's name go to the mail server and are written nowhere: not
 * in the outbox's row, not in a log line. A store that does not answer throws, and
 * the outbox tries the email again, three times in all.
 */
import { createHash } from 'node:crypto';

import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { recordEmailOf } from '@/app-layer/notifications/pm/mail';
import { ChecklistRecordRepository } from '@/app-layer/repositories/pm/ChecklistRecordRepository';
import { FileRepository } from '@/app-layer/repositories/pm/FileRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import type { EmailAttachment } from '@/lib/mailer';
import type { ModuleEmailAtSend, OutgoingModuleEmail } from '@/lib/modules/email-templates';
import { withRecordPdfNote, type RecordPdfNote } from '@/lib/modules/pm/record-email';
import { logger } from '@/lib/observability/logger';
import { runInPmReadContext } from '@/lib/pm/db-context';
import { isPmFilesOpen } from '@/lib/pm/files/config';
import { assertPmFileKey, isHeldKey } from '@/lib/pm/files/keys';
import { providerOf } from '@/lib/pm/files/storage';

/** The largest PDF an email carries: many mail servers refuse a message over 25 MB, and an attachment grows by a third on its way. */
export const RECORD_PDF_EMAIL_MAX_BYTES = 10 * 1024 * 1024;

type RecordPdf = NonNullable<Awaited<ReturnType<typeof FileRepository.liveRecordPdf>>>;

/** The store says that it holds no such object, which no later attempt changes. */
function isGone(err: unknown): boolean {
    const { name, code } = err as { name?: string; code?: string };
    return name === 'NoSuchKey' || code === 'ENOENT';
}

/** One stored PDF's bytes; null when they are gone or are not the ones its check read. */
async function readPdf(tenantId: string, file: RecordPdf & { storageKey: string }): Promise<Buffer | null> {
    assertPmFileKey(file.storageKey, tenantId);
    const [chunks, hash] = [[] as Buffer[], createHash('sha256')];
    let total = 0;
    for await (const chunk of providerOf(file.provider).readStream(file.storageKey)) {
        const part = Buffer.from(chunk as Uint8Array);
        total += part.length;
        if (total > RECORD_PDF_EMAIL_MAX_BYTES) return null;
        hash.update(part);
        chunks.push(part);
    }
    return BigInt(total) === file.byteCount && hash.digest('hex') === file.sha256 ? Buffer.concat(chunks) : null;
}

/** What the email carries of the record's PDF now, and what it says of it. */
async function attachmentOf(tenantId: string, recordId: string, file: RecordPdf | null): Promise<{ note: RecordPdfNote; attachments: EmailAttachment[] }> {
    const none = (note: RecordPdfNote) => ({ note, attachments: [] });
    if (!file || !isPmFilesOpen() || file.check !== 'CLEAN' || file.storageKey === null || isHeldKey(file.storageKey)) return none('unavailable');
    if (file.byteCount > BigInt(RECORD_PDF_EMAIL_MAX_BYTES)) return none('tooLarge');
    const content = await readPdf(tenantId, { ...file, storageKey: file.storageKey }).catch((err: unknown) => {
        if (isGone(err)) return null;
        throw err;
    });
    if (content === null) {
        logger.error("a checklist record's stored PDF is gone or is not the one that was checked; its email leaves without it", { component: 'pm-checklists', recordId });
        return none('unavailable');
    }
    return { note: 'attached', attachments: [{ filename: file.fileName, content, contentType: 'application/pdf' }] };
}

/** Finish one completed record's email, or refuse it. */
export async function finishChecklistRecordEmail(row: OutgoingModuleEmail): Promise<ModuleEmailAtSend> {
    const about = recordEmailOf(row.dedupeKey);
    if (!about) return { refused: 'it names no checklist record' };
    const ctx = await buildTenantSystemJobContext({ tenantId: row.tenantId, job: 'pm-checklist-record-send', discriminator: about.recordId });
    const now = await runInPmReadContext(ctx, async (db) => {
        const record = await ChecklistRecordRepository.header(db, ctx, { kind: 'ALL' }, about.recordId);
        if (!record) return null;
        const readers = await PmMemberRepository.checklistReadersAmong(db, ctx, record.projectId, [about.userId], false);
        const address = (await PmMemberRepository.contactsOf(db, ctx, [about.userId])).get(about.userId)?.email;
        if (!readers.has(about.userId) || address?.toLowerCase() !== row.toEmail.toLowerCase()) return null;
        return { pdf: await FileRepository.liveRecordPdf(db, ctx, about.recordId) };
    });
    if (!now) return { refused: 'its reader may no longer read the checklist record' };
    const { note, attachments } = await attachmentOf(row.tenantId, about.recordId, now.pdf);
    logger.info("a completed checklist record's email leaves", { component: 'pm-checklists', recordId: about.recordId, pdf: note });
    return { refused: null, ...(await withRecordPdfNote(row, note)), attachments, complianceCopy: false };
}
