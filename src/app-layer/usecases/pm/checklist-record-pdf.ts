/**
 * A completed checklist record read out as a PDF (Islestone module A33d;
 * Islestone's `usecases/checklist-record-pdf.ts`, sub-phase 4.5c, same licensor; its
 * owner decision 474).
 *
 * Drawn when a person asks for it, from the frozen record as that reader may see it
 * (a work item they may not see is not named), in their language. A record that is
 * not completed has none: what it says may still change. Recorded as
 * `CHECKLIST_RECORD_PDF_EXPORTED` in the transaction that read the record, naming the
 * content hash and never a title or a remark: a read that cannot be recorded answers
 * nothing.
 *
 * The PDF names each result's evidence and draws no picture: the one the module
 * files once, as an attachment of the record, draws them (A32f,
 * `./checklist-record-pdf-file.ts`).
 */
import { appLink } from '@/app-layer/notifications/app-link';
import { logEvent } from '@/app-layer/events/audit';
import { assertCanReadChecklists } from '@/app-layer/policies/pm/checklist';
import { ChecklistRecordRepository } from '@/app-layer/repositories/pm/ChecklistRecordRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError } from '@/lib/errors/types';
import { workspaceTranslator } from '@/lib/i18n/workspace-text';
import type { Locale } from '@/lib/locale-constants';
import { reportWording } from '@/lib/pdf/wording';
import { renderChecklistRecordPdf, RECORD_PDF_NAMESPACE, type PdfEvidenceFile } from '@/lib/pm/checklists/record-pdf';
import { runInPmContext } from '@/lib/pm/db-context';
import { isPmFilesOpen } from '@/lib/pm/files/config';
import { servableRefusal } from '@/lib/pm/files/servable';

import { readChecklistRecordInTx } from './checklist-record';

export type EvidenceFileRow = Awaited<ReturnType<typeof ChecklistRecordRepository.evidenceFilesOf>>[number]['storedFile'];

function stateOf(file: EvidenceFileRow): PdfEvidenceFile['state'] {
    const refusal = servableRefusal(file);
    if (refusal === null) return file.check === 'CLEAN' ? 'available' : 'allowed';
    if (refusal === 'FILE_CHECKING') return 'checking';
    return file.check === 'QUARANTINED' ? 'quarantined' : 'unchecked';
}

/** Each result's evidence as the PDF names it; `omitted` are the pictures it has no room for. */
export function pdfEvidenceOf(evidence: ReadonlyMap<string, readonly EvidenceFileRow[]>, omitted: ReadonlySet<string> = new Set()): Map<string, PdfEvidenceFile[]> {
    return new Map(
        [...evidence].map(([resultId, files]) => [
            resultId,
            files.map((f) => ({ id: f.id, name: f.fileName, bytes: Number(f.byteCount), sha256: f.sha256, state: stateOf(f), ...(omitted.has(f.id) ? { imageOmitted: true } : {}) })),
        ]),
    );
}

/** A record's evidence rows by the result they are of. */
export async function evidenceByResult(db: PrismaTx, ctx: RequestContext, recordId: string): Promise<Map<string, EvidenceFileRow[]>> {
    const out = new Map<string, EvidenceFileRow[]>();
    for (const { checkResultId, storedFile } of await ChecklistRecordRepository.evidenceFilesOf(db, ctx, recordId)) {
        if (checkResultId !== null) out.set(checkResultId, [...(out.get(checkResultId) ?? []), storedFile]);
    }
    return out;
}

export async function exportChecklistRecordPdf(ctx: RequestContext, recordId: string, locale: Locale): Promise<{ filename: string; body: Buffer }> {
    await assertCanReadChecklists(ctx);
    const { record, workspaceName, evidence } = await runInPmContext(ctx, async (db) => {
        const found = await readChecklistRecordInTx(db, ctx, recordId);
        if (found.status !== 'COMPLETED') throw new ConflictError('Only a completed checklist record has a PDF.', { reason: 'RECORD_NOT_COMPLETED' });
        await logEvent(db, ctx, {
            action: 'CHECKLIST_RECORD_PDF_EXPORTED',
            entityType: 'ChecklistRecord',
            entityId: found.id,
            details: 'Exported the checklist record as a PDF',
            detailsJson: { category: 'data_lifecycle', operation: 'exported', recordCount: 1, model: 'ChecklistRecord', reason: 'pdf' },
            metadata: { contentHash: found.contentHash, versionNumber: found.versionNumber },
        });
        return {
            record: found,
            workspaceName: await ChecklistRecordRepository.workspaceNameOf(db, ctx),
            evidence: isPmFilesOpen() ? pdfEvidenceOf(await evidenceByResult(db, ctx, found.id)) : undefined,
        };
    });
    const [wording, words] = await Promise.all([reportWording(locale), workspaceTranslator(locale, RECORD_PDF_NAMESPACE)]);
    const body = await renderChecklistRecordPdf({ record, workspaceName, link: appLink(`/t/${ctx.tenantSlug ?? ''}/pm/checklists/records/${encodeURIComponent(record.id)}`), generatedAt: new Date(), wording, words, ...(evidence ? { evidence } : {}) });
    return { filename: `checklist-record-${(record.completedAt ?? '').slice(0, 10)}.pdf`, body };
}
