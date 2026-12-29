/**
 * HAVING THE SUMMARIES OF IMPORTED CLIENT DATA MADE AGAIN (Infleqt Audit 6d),
 * by hand, once nothing tries by itself any more: three runs failed, or ten were
 * cut off. It is a page's own way out, so that nobody needs a hand in the
 * database once the cause is gone. Audit edition only (roadmap rule 3).
 */
import { runInTenantContext } from '@/lib/db-context';
import { NOT_IN_EDITION } from '@/lib/edition/edition';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import { ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { logEvent } from '../events/audit';
import { assertCanReadDatasets, assertCanSummariseAgain } from '../policies/audit-dataset.policies';
import { AuditDatasetRepository } from '../repositories/AuditDatasetRepository';
import { AuditDatasetSummaryRepository } from '../repositories/AuditDatasetSummaryRepository';
import { askToSummarise } from '../services/audit-dataset-summary';
import type { RequestContext } from '../types';

async function assertInEdition(ctx: RequestContext): Promise<void> {
    if ((await readTenantEdition({ tenantId: ctx.tenantId })) !== 'AUDIT') {
        throw forbidden(NOT_IN_EDITION, { reason: NOT_IN_EDITION });
    }
}

export async function summariseAuditDatasetAgain(ctx: RequestContext, datasetId: string): Promise<{ asked: true }> {
    assertCanReadDatasets(ctx);
    await assertInEdition(ctx);
    await runInTenantContext(ctx, async (db) => {
        const found = await AuditDatasetRepository.get(db, ctx, datasetId);
        if (!found) throw notFound('Client data not found');
        await assertCanSummariseAgain(ctx, found);
        if (!(await AuditDatasetSummaryRepository.startOver(db, ctx, datasetId))) {
            throw new ConflictError('This client data has just changed. Reload the page.', { reason: 'DATASET_CHANGED' });
        }
        await logEvent(db, ctx, {
            action: 'AUDIT_DATASET_SUMMARY_ASKED_AGAIN',
            entityType: 'AuditDataset',
            entityId: datasetId,
            detailsJson: { category: 'custom', event: 'dataset_summary_asked_again', auditId: found.auditId, datasetKind: found.datasetKind, failure: found.summaryFailure },
        });
    });
    // A queue that is away loses nothing: the sweep asks for it within minutes.
    await askToSummarise({ tenantId: ctx.tenantId, datasetId });
    return { asked: true };
}
