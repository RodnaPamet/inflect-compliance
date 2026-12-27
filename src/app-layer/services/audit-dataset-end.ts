/**
 * WHAT IS SAID WHEN AN IMPORT HAS ENDED (Infleqt Audit 6c): a bell to the person
 * who started it, who has long left its page, and a count for whoever runs the
 * product. Neither names the client, the file or a value in it.
 */
import type { PrismaTx } from '@/lib/db-context';
import { splitPlace } from '@/lib/audit-datasets/refusals';
import { stockNotificationText, stockNotificationTitle } from '@/lib/notifications/stock-notifications';
import { logger } from '@/lib/observability/logger';
import { recordDatasetImport, recordDatasetWorkFailed } from '@/lib/observability/integration-metrics';
import { CONFINED_ROLES } from '@/lib/roles';
import { resolveTenantSlugForLinks, tenantPageLink } from '../notifications/tenant-link';
import type { ImportedDataset } from '../repositories/AuditDatasetRepository';
import type { RequestContext } from '../types';

const SENTENCE = { COMPLETE: 'CLIENT_DATA_IMPORTED', REFUSED: 'CLIENT_DATA_REFUSED', FAILED: 'CLIENT_DATA_NOT_FINISHED' } as const;
export type DatasetEnd = keyof typeof SENTENCE;

/** In the transaction that ends it, so there is one bell for one end. Nobody is told who has left or may no longer open it. */
export async function tellImporter(db: PrismaTx, ctx: RequestContext, dataset: Pick<ImportedDataset, 'id' | 'createdByUserId'>, end: DatasetEnd): Promise<void> {
    const member = await db.tenantMembership.findFirst({
        where: { tenantId: ctx.tenantId, userId: dataset.createdByUserId, status: 'ACTIVE', role: { notIn: [...CONFINED_ROLES] } },
        select: { id: true },
    });
    if (!member) return;
    const kind = SENTENCE[end];
    await db.notification.createMany({
        data: [
            {
                tenantId: ctx.tenantId,
                userId: dataset.createdByUserId,
                type: 'GENERAL',
                title: stockNotificationTitle(kind),
                message: stockNotificationText(kind),
                linkUrl: tenantPageLink(await resolveTenantSlugForLinks(db, ctx), `/audits/datasets/${dataset.id}`),
                dedupeKey: `CLIENT_DATA_ENDED:${dataset.id}`,
            },
        ],
        skipDuplicates: true,
    });
}

/** Once that transaction is committed. `code` may name a line or a number after a colon; the count does not. */
export function measureEnd({ id: datasetId, datasetKind: kind, startedAt }: Pick<ImportedDataset, 'id' | 'datasetKind' | 'startedAt'>, end: DatasetEnd | 'CANCELLED', rows: number, code?: string): void {
    recordDatasetImport({ outcome: end, kind, durationMs: startedAt ? Date.now() - startedAt.getTime() : 0, rows });
    if (code) measureFailure('import', datasetId, splitPlace(code).code);
}

export function measureFailure(work: 'import' | 'summary', datasetId: string, code: string): void {
    recordDatasetWorkFailed({ work, code });
    // Nobody at the firm can help it: for `docs/runbooks/client-data-imports.md`. `NO_DISK_ROOM` says itself how much was free.
    if (code === 'STOPPED_REPEATEDLY') logger.error('audit dataset: work on it was cut off too often and has ended', { component: 'audit-datasets', datasetId, work });
}
