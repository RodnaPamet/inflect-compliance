/**
 * Asking for a completed checklist record's filed PDF (Islestone module A32f;
 * Islestone's `jobs/checklist-records.ts` and `checklist-record-send.ts`, sub-phase
 * 4.5c, same licensor; its owner decision 474). No PDF library here: a completion
 * and a file's check ask for the PDF through this, and only the
 * `pm-checklist-record-pdf` job draws it (`./checklist-record-pdf-file.ts`).
 *
 * Asked for after a completion, once more when the first PDF's malware check
 * could not finish, and by the quarter hour's file sweep for whatever was lost.
 */
import { ChecklistRecordRepository } from '@/app-layer/repositories/pm/ChecklistRecordRepository';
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
export async function queueRecordPdf(tenantId: string, recordId: string, rerender = false): Promise<void> {
    if (!recordPdfsAreFiled()) return;
    try {
        const { enqueue } = await import('@/app-layer/jobs/queue');
        await enqueue('pm-checklist-record-pdf', { tenantId, recordId, ...(rerender ? { rerender: true } : {}) });
    } catch (err) {
        logger.warn("a checklist record's PDF could not be queued; the sweep will queue it", { component: 'pm-checklists', recordId, err: err instanceof Error ? err : new Error(String(err)) });
    }
}

/** The sweep's part: one workspace's completed records without a PDF, and the PDFs to draw once more. */
export async function queueDueRecordPdfs(ctx: RequestContext, now: Date): Promise<number> {
    if (!recordPdfsAreFiled()) return 0;
    const due = await runInPmReadContext(ctx, (db) => ChecklistRecordRepository.pdfsDue(db, ctx, new Date(now.getTime() - PDF_UNFILED_AFTER_MS), new Date(now.getTime() - PDF_WINDOW_MS)));
    // guardrail-allow: n+1 — one enqueue a due record, at most the sweep's two pages.
    for (const { recordId, rerender } of due) await queueRecordPdf(ctx.tenantId, recordId, rerender);
    return due.length;
}
