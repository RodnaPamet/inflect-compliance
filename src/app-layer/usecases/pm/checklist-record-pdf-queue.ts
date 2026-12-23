/**
 * Asking for a completed checklist record's filed PDF (Islestone module A32f;
 * Islestone's `jobs/checklist-records.ts` and `checklist-record-send.ts`, sub-phase
 * 4.5c, same licensor; its owner decision 474), and for its people to be told
 * (A33e; 475 and 554). No PDF library here: a completion
 * and a file's check ask for the PDF through this, and only the
 * `pm-checklist-record-pdf` job draws it (`./checklist-record-pdf-file.ts`).
 *
 * Asked for after a completion, once more when the first PDF's malware check
 * could not finish, and by the quarter hour's file sweep for whatever was lost.
 * The record's people are told (`./checklist-record-send.ts`) once that check has
 * ended for good, or at once where the deployment files no PDF; the send job's own
 * quarter-hour run finds whatever was lost.
 */
import type { FileCheck } from '@prisma/client';

import { ChecklistRecordRepository } from '@/app-layer/repositories/pm/ChecklistRecordRepository';
import { FileRepository, RECORD_PDFS_MAX } from '@/app-layer/repositories/pm/FileRepository';
import type { RequestContext } from '@/app-layer/types';
import { logger } from '@/lib/observability/logger';
import { runInPmReadContext } from '@/lib/pm/db-context';
import { isPmFilesOpen } from '@/lib/pm/files/config';
import { configuredFileStore } from '@/lib/pm/files/storage';

/** A record completed this long ago without a PDF is asked for again. */
export const PDF_UNFILED_AFTER_MS = 10 * 60 * 1000;
/** How long after its completion a record's PDF is still made: a day and an hour. */
export const PDF_WINDOW_MS = 25 * 60 * 60 * 1000;

/** Whether this deployment files PDFs at all: attachments are open, with somewhere to keep them. */
export const recordPdfsAreFiled = (): boolean => isPmFilesOpen() && configuredFileStore() !== null;

/** Queue one record's PDF. Never throws: the sweep asks again within a quarter of an hour. */
async function queueRecordPdf(tenantId: string, recordId: string, rerender = false): Promise<void> {
    if (!recordPdfsAreFiled()) return;
    try {
        const { enqueue } = await import('@/app-layer/jobs/queue');
        await enqueue('pm-checklist-record-pdf', { tenantId, recordId, ...(rerender ? { rerender: true } : {}) });
    } catch (err) {
        logger.warn("a checklist record's PDF could not be queued; the sweep will queue it", { component: 'pm-checklists', recordId, err: err instanceof Error ? err : new Error(String(err)) });
    }
}

/** Queue one record's telling. Never throws: the job's own quarter-hour run asks again. */
async function queueRecordSend(tenantId: string, recordId: string): Promise<void> {
    try {
        const { enqueue } = await import('@/app-layer/jobs/queue');
        await enqueue('pm-checklist-record-send', { tenantId, recordId });
    } catch (err) {
        logger.warn('telling of a completed checklist record could not be queued; the quarter hour will', { component: 'pm-checklists', recordId, err: err instanceof Error ? err : new Error(String(err)) });
    }
}

/** A record was completed: its PDF is asked for, whose check then has its people told; where none is filed they are told now. */
export const afterRecordCompleted = (tenantId: string, recordId: string): Promise<void> => (recordPdfsAreFiled() ? queueRecordPdf(tenantId, recordId) : queueRecordSend(tenantId, recordId));

/** The check of a record's PDF has ended: a first one that could not be checked is drawn once more, anything else has the record's people told. Never throws. */
export async function afterRecordPdfCheck(ctx: RequestContext, recordId: string, check: Exclude<FileCheck, 'PENDING'>): Promise<void> {
    if (check === 'UNCHECKED') {
        try {
            const pdfs = await runInPmReadContext(ctx, (db) => FileRepository.listRecordPdfs(db, ctx, recordId));
            if (pdfs.length < RECORD_PDFS_MAX) return await queueRecordPdf(ctx.tenantId, recordId, true);
        } catch (err) {
            logger.warn("a checklist record's PDFs could not be counted; the sweep asks again", { component: 'pm-checklists', recordId, err: err instanceof Error ? err : new Error(String(err)) });
            return;
        }
    }
    await queueRecordSend(ctx.tenantId, recordId);
}

/** The sweep's part: one workspace's completed records without a PDF, and the PDFs to draw once more. */
export async function queueDueRecordPdfs(ctx: RequestContext, now: Date): Promise<number> {
    if (!recordPdfsAreFiled()) return 0;
    const due = await runInPmReadContext(ctx, (db) => ChecklistRecordRepository.pdfsDue(db, ctx, new Date(now.getTime() - PDF_UNFILED_AFTER_MS), new Date(now.getTime() - PDF_WINDOW_MS)));
    // guardrail-allow: n+1 — one enqueue a due record, at most the sweep's two pages.
    for (const { recordId, rerender } of due) await queueRecordPdf(ctx.tenantId, recordId, rerender);
    return due.length;
}
