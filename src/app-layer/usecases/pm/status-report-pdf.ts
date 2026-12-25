/**
 * A filed status report read out as a PDF (Islestone module 7.4b), as a completed
 * checklist record is (`./checklist-record-pdf.ts`).
 *
 * Drawn when a person asks for it, from the frozen report alone, in their language:
 * nothing of the project is read again. A draft has none, since what it says may
 * still change. A replaced report's PDF says that it was replaced. Recorded as
 * `STATUS_REPORT_PDF_EXPORTED` in the transaction that read the report, naming its
 * hash and nothing it says: a read that cannot be recorded answers nothing.
 */
import { appLink } from '@/app-layer/notifications/app-link';
import { logEvent } from '@/app-layer/events/audit';
import { assertCanReadStatusReports } from '@/app-layer/policies/pm/status-report';
import { ChecklistRecordRepository } from '@/app-layer/repositories/pm/ChecklistRecordRepository';
import type { RequestContext } from '@/app-layer/types';
import { ConflictError } from '@/lib/errors/types';
import { workspaceTranslator } from '@/lib/i18n/workspace-text';
import type { Locale } from '@/lib/locale-constants';
import { reportWording } from '@/lib/pdf/wording';
import { runInPmContext } from '@/lib/pm/db-context';
import { STATUS_REPORT_PDF_NAMESPACE, renderStatusReportPdf } from '@/lib/pm/status/report-pdf';

import { readStatusReportInTx } from './status-report';

export async function exportStatusReportPdf(ctx: RequestContext, id: string, locale: Locale, now: Date = new Date()): Promise<{ filename: string; body: Buffer }> {
    await assertCanReadStatusReports(ctx, id);
    const { report, workspaceName } = await runInPmContext(ctx, async (db) => {
        const found = await readStatusReportInTx(db, ctx, id, now);
        if (found.state === 'DRAFT') throw new ConflictError('Only a filed status report has a PDF.', { reason: 'REPORT_NOT_FILED' });
        await logEvent(db, ctx, {
            action: 'STATUS_REPORT_PDF_EXPORTED',
            entityType: 'StatusReport',
            entityId: found.id,
            details: 'Exported the status report as a PDF',
            detailsJson: { category: 'data_lifecycle', operation: 'exported', recordCount: 1, model: 'StatusReport', reason: 'pdf' },
            metadata: { contentHash: found.contentHash, revision: found.revision },
        });
        return { report: found, workspaceName: await ChecklistRecordRepository.workspaceNameOf(db, ctx) };
    });
    const [wording, words] = await Promise.all([reportWording(locale), workspaceTranslator(locale, STATUS_REPORT_PDF_NAMESPACE)]);
    const link = appLink(`/t/${ctx.tenantSlug ?? ''}/pm/projects/${report.projectKey}/status/reports/${report.id}`);
    const body = await renderStatusReportPdf({ report, workspaceName, link, generatedAt: now, wording, words });
    return { filename: `status-report-${report.projectKey.toLowerCase()}-${report.period.to}.pdf`, body };
}
