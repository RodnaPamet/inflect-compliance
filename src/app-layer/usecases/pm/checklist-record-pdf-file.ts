/**
 * The filed PDF of a completed checklist record (Islestone module A32f;
 * Islestone's `usecases/checklist-record-pdf.ts`, sub-phase 4.5c, same licensor; its
 * owner decision 474, ADRs 0017 and 0018), run by the `pm-checklist-record-pdf` job
 * as the workspace's system user. No person's key is asked: the job's dispatcher
 * runs it only in a workspace that holds the module, as the file check's.
 *
 *
 *   1. the completed record is read whole, with its evidence, in one read
 *      transaction, and worded in the workspace's language;
 *   2. the pictures it draws are read and re-encoded outside any transaction: an
 *      available image's stripped copy, never the original, at most
 *      `PDF_IMAGES_MAX` of them in the order they are drawn;
 *   3. `renderChecklistRecordPdf` draws it, as it draws the one a person downloads;
 *   4. in one transaction, under the workspace's counter and the record's row: an
 *      upload reserved past the workspace's limits and counted, the staged bytes
 *      moved under its id, its pending file, the attachment of the record and one
 *      `CHECKLIST_RECORD_PDF_FILED` entry. The file check then takes it like any
 *      upload: nothing here calls it clean.
 *
 * **Once a record.** A record with a live PDF is left alone, decided under its
 * lock, so two runs file one. A PDF whose check could not finish and that nobody
 * allowed is drawn once more (`rerender`), the first removed in the same
 * transaction.
 *
 * The PDF is the workspace's record, not one reader's: it names every work item the
 * record names, to whoever reads the record.
 */
import { randomUUID } from 'node:crypto';
import { mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { appLink } from '@/app-layer/notifications/app-link';
import { resolveTenantSlugForLinks } from '@/app-layer/notifications/tenant-link';
import { logEvent } from '@/app-layer/events/audit';
import { ChecklistRecordRepository } from '@/app-layer/repositories/pm/ChecklistRecordRepository';
import { FileRepository, onChecklistRecord, RECORD_PDFS_MAX } from '@/app-layer/repositories/pm/FileRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { internal } from '@/lib/errors/types';
import { workspaceTranslator } from '@/lib/i18n/workspace-text';
import { logger } from '@/lib/observability/logger';
import { workspaceReportWording } from '@/lib/pdf/wording';
import { PDF_IMAGES_MAX, renderChecklistRecordPdf, RECORD_PDF_NAMESPACE, type PdfImage } from '@/lib/pm/checklists/record-pdf';
import type { ChecklistRecordData } from '@/lib/pm/checklists/record-types';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { fileCeilings, stagedUploadPath, uploadStagingRoot } from '@/lib/pm/files/config';
import { assertPmFileKey } from '@/lib/pm/files/keys';
import { reserveGenerated } from '@/lib/pm/files/limits';
import { configuredFileStore, providerOf } from '@/lib/pm/files/storage';

import { readChecklistRecordInTx } from './checklist-record';
import { evidenceByResult, pdfEvidenceOf, type EvidenceFileRow } from './checklist-record-pdf';
import { cleanFileName, makeFileInTx, UPLOAD_LIFETIME_MS } from './file-upload';
import { MAX_INPUT_PIXELS } from './file-thumbnail';

/** A drawn picture's longest edge, in pixels, once re-encoded. */
export const PDF_IMAGE_EDGE_PX = 1200;
/** A stripped copy larger than this is named, not drawn. */
const COPY_READ_MAX_BYTES = 40 * 1024 * 1024;

export type RecordPdfOutcome =
    | { outcome: 'FILED'; uploadId: string; attachmentId: string; bytes: number }
    /** A record that is gone or not completed, one that has its PDF, and a PDF not due to be drawn again. */
    | { outcome: 'NOT_FOUND' | 'NOT_COMPLETED' | 'FILED_ALREADY' | 'NOT_DUE' | 'NO_STORAGE' };

type Pdfs = Awaited<ReturnType<typeof FileRepository.listRecordPdfs>>;

/** Whether this run draws: the first PDF, or the second of one whose check could not finish and that nobody allowed. */
function dueOf(pdfs: Pdfs, rerender: boolean): 'DUE' | 'FILED_ALREADY' | 'NOT_DUE' {
    const live = pdfs.filter((p) => p.deletedAt === null);
    if (!rerender) return live.length === 0 && pdfs.length < RECORD_PDFS_MAX ? 'DUE' : 'FILED_ALREADY';
    const file = live[0]?.storedFile;
    return pdfs.length < RECORD_PDFS_MAX && file?.check === 'UNCHECKED' && file.allowedAt === null ? 'DUE' : 'NOT_DUE';
}

/** The pictures the PDF draws, in the order it draws them: `draw` within the bound, `omitted` past it. */
export function picturesOf(record: Pick<ChecklistRecordData, 'sections' | 'removed'>, evidence: ReadonlyMap<string, readonly EvidenceFileRow[]>): { draw: EvidenceFileRow[]; omitted: Set<string> } {
    const results = [...record.sections.flatMap((s) => s.checks.flatMap((c) => c.result?.id ?? [])), ...record.removed.map((r) => r.id)];
    const pictures = results.flatMap((id) => evidence.get(id) ?? []).filter((f) => f.check === 'CLEAN' && f.previewKey !== null);
    return { draw: pictures.slice(0, PDF_IMAGES_MAX), omitted: new Set(pictures.slice(PDF_IMAGES_MAX).map((f) => f.id)) };
}

/** One stripped copy's bytes, or null past the bound. */
async function readCopy(tenantId: string, file: EvidenceFileRow, key: string): Promise<Buffer | null> {
    assertPmFileKey(key, tenantId);
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of providerOf(file.provider).readStream(key)) {
        const part = Buffer.from(chunk as Uint8Array);
        total += part.length;
        if (total > COPY_READ_MAX_BYTES) return null;
        chunks.push(part);
    }
    return Buffer.concat(chunks);
}

/** Each picture as JPEG on white; one that cannot be read is named and not drawn. */
async function encodePictures(ctx: RequestContext, recordId: string, files: readonly EvidenceFileRow[]): Promise<Map<string, PdfImage>> {
    const out = new Map<string, PdfImage>();
    if (files.length === 0) return out;
    // Loaded here, so only the worker that runs this job holds the library.
    const { default: sharp } = await import('sharp');
    for (const file of files) {
        try {
            // guardrail-allow: n+1 — one stored object a drawn picture, at most PDF_IMAGES_MAX.
            const bytes = file.previewKey === null ? null : await readCopy(ctx.tenantId, file, file.previewKey);
            if (!bytes) continue;
            const { data, info } = await sharp(bytes, { limitInputPixels: MAX_INPUT_PIXELS, animated: false, failOn: 'error' })
                .resize({ width: PDF_IMAGE_EDGE_PX, height: PDF_IMAGE_EDGE_PX, fit: 'inside', withoutEnlargement: true })
                .flatten({ background: '#ffffff' })
                .jpeg({ quality: 72 })
                .toBuffer({ resolveWithObject: true });
            out.set(file.id, { data, width: info.width, height: info.height });
        } catch (err) {
            logger.info("a picture was not drawn in a checklist record's PDF", { component: 'pm-checklists', recordId, storedFileId: file.id, error: err instanceof Error ? err.name : 'unknown' });
        }
    }
    return out;
}

/** What the drawing needs, or why nothing is drawn. */
async function readForPdf(db: PrismaTx, ctx: RequestContext, recordId: string, rerender: boolean) {
    const header = await ChecklistRecordRepository.header(db, ctx, { kind: 'ALL' }, recordId);
    if (!header) return 'NOT_FOUND' as const;
    if (header.status !== 'COMPLETED') return 'NOT_COMPLETED' as const;
    const due = dueOf(await FileRepository.listRecordPdfs(db, ctx, recordId), rerender);
    if (due !== 'DUE') return due;
    const wording = await workspaceReportWording(db, ctx.tenantId);
    return {
        record: await readChecklistRecordInTx(db, ctx, recordId),
        evidence: await evidenceByResult(db, ctx, recordId),
        wording,
        workspaceName: await ChecklistRecordRepository.workspaceNameOf(db, ctx),
        slug: await resolveTenantSlugForLinks(db, ctx),
    };
}

async function removeQuietly(file: string): Promise<void> {
    await unlink(file).catch((err: NodeJS.ErrnoException) => {
        if (err.code !== 'ENOENT') logger.warn("a checklist record's staged PDF was not deleted", { component: 'pm-checklists', code: err.code });
    });
}

/** Draw and file one record's PDF. The caller queues the file check of a `FILED` outcome's upload. */
export async function fileChecklistRecordPdf(ctx: RequestContext, recordId: string, { rerender = false, now = () => new Date() }: { rerender?: boolean; now?: () => Date } = {}): Promise<RecordPdfOutcome> {
    const store = configuredFileStore();
    if (!store) return { outcome: 'NO_STORAGE' };
    const read = await runInPmReadContext(ctx, (db) => readForPdf(db, ctx, recordId, rerender));
    if (typeof read === 'string') return { outcome: read };

    const { record, wording } = read;
    const words = await workspaceTranslator(wording.locale, RECORD_PDF_NAMESPACE);
    const { draw, omitted } = picturesOf(record, read.evidence);
    const body = await renderChecklistRecordPdf({
        record,
        workspaceName: read.workspaceName,
        link: appLink(`/t/${read.slug ?? ''}/pm/checklists/records/${encodeURIComponent(record.id)}`),
        generatedAt: now(),
        wording,
        words,
        evidence: pdfEvidenceOf(read.evidence, omitted),
        images: await encodePictures(ctx, recordId, draw),
    });

    await mkdir(uploadStagingRoot(), { recursive: true, mode: 0o700 });
    const temporary = path.join(uploadStagingRoot(), `pdf-${randomUUID()}`);
    // Where the bytes went inside the transaction, so one that fails leaves none.
    let staged = null as string | null;
    try {
        await writeFile(temporary, body, { mode: 0o600 });
        const filed = await runInPmContext(ctx, async (db): Promise<RecordPdfOutcome> => {
            const usage = await FileRepository.lockUsage(db, ctx);
            if (!(await ChecklistRecordRepository.lock(db, ctx, recordId))) return { outcome: 'NOT_FOUND' };
            const pdfs = await FileRepository.listRecordPdfs(db, ctx, recordId);
            const due = dueOf(pdfs, rerender);
            if (due !== 'DUE') return { outcome: due };
            const at = now();
            const replaced = pdfs.find((p) => p.deletedAt === null)?.id ?? null;
            if (replaced) await FileRepository.softDeleteAttachments(db, ctx, onChecklistRecord(recordId), { id: replaced }, at);
            const reserved = reserveGenerated(usage, fileCeilings(), BigInt(body.length));
            // The ceiling is the most the malware check takes: a longer PDF could never be found clean.
            if (!reserved.ok) throw internal("A checklist record's PDF is larger than this deployment's file ceiling");
            await FileRepository.setUsage(db, ctx, reserved.usage);
            const upload = await FileRepository.createUpload(db, ctx, {
                parent: 'CHECKLIST_RECORD',
                placement: 'GENERATED',
                ...onChecklistRecord(recordId),
                commentId: null,
                uploadedByUserId: ctx.userId,
                fileName: cleanFileName(words('fileName', { checklist: record.checklistName, name: record.name ?? (record.completedAt ?? '').slice(0, 10) })),
                byteCount: BigInt(body.length),
                expiresAt: new Date(at.getTime() + UPLOAD_LIFETIME_MS),
                completedAt: at,
            });
            staged = stagedUploadPath(upload.id);
            await rename(temporary, staged);
            const made = await makeFileInTx(db, ctx, upload, store, at);
            if (!made?.attachmentId) throw internal("A checklist record's PDF was not attached");
            await logEvent(db, ctx, {
                action: 'CHECKLIST_RECORD_PDF_FILED',
                entityType: 'ChecklistRecord',
                entityId: recordId,
                details: "A checklist record's PDF was filed",
                detailsJson: { category: 'entity_lifecycle', entityName: 'Attachment', operation: 'created' },
                metadata: { attachmentId: made.attachmentId, storedFileId: made.file.id, byteCount: body.length, images: draw.length, contentHash: record.contentHash, replacedAttachmentId: replaced },
            });
            return { outcome: 'FILED', uploadId: upload.id, attachmentId: made.attachmentId, bytes: body.length };
        });
        if (filed.outcome !== 'FILED') await removeQuietly(temporary);
        logger.info('checklist record PDF', { component: 'pm-checklists', recordId, outcome: filed.outcome, rerender });
        return filed;
    } catch (err) {
        await removeQuietly(temporary);
        if (staged) await removeQuietly(staged);
        throw err;
    }
}
