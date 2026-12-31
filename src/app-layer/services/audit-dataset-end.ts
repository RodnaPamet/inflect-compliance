/**
 * WHAT IS SAID WHEN AN IMPORT HAS ENDED (Infleqt Audit 6c): a bell to the person
 * who started it, who has long left its page, and a count for whoever runs the
 * product. Neither names the client, the file or a value in it.
 */
import type { PrismaTx } from '@/lib/db-context';
import { splitPlace } from '@/lib/audit-datasets/refusals';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import { stockNotificationText, stockNotificationTitle } from '@/lib/notifications/stock-notifications';
import { logger } from '@/lib/observability/logger';
import { recordDatasetImport, recordDatasetWorkFailed } from '@/lib/observability/integration-metrics';
import { prisma } from '@/lib/prisma';
import { resolveMemberContextWithReason } from '../context-system';
import { resolveTenantSlugForLinks, tenantPageLink } from '../notifications/tenant-link';
import type { ImportedDataset } from '../repositories/AuditDatasetRepository';
import type { RequestContext } from '../types';

const SENTENCE = { COMPLETE: 'CLIENT_DATA_IMPORTED', REFUSED: 'CLIENT_DATA_REFUSED', FAILED: 'CLIENT_DATA_NOT_FINISHED', CANCELLED: 'CLIENT_DATA_STOPPED' } as const;
export type DatasetEnd = keyof typeof SENTENCE;

type Started = Pick<ImportedDataset, 'id' | 'createdByUserId'>;

/** Who started it, as they stand now. Null once they left, or the workspace was deleted or is no audit firm's any more. */
export async function importerNow(tenantId: string, { id, createdByUserId }: Started): Promise<RequestContext | null> {
    if (!(await prisma.tenant.findFirst({ where: { id: tenantId, deletedAt: null }, select: { id: true } }))) return null;
    const person = await resolveMemberContextWithReason({ tenantId, userId: createdByUserId, job: 'audit-dataset-import', discriminator: id });
    return person.ok && (await readTenantEdition({ tenantId })) === 'AUDIT' ? person.ctx : null;
}

/** In the transaction that ends it, so there is one bell for one end. Nobody is told who may not open its page. */
export async function tellImporter(db: PrismaTx, ctx: RequestContext, dataset: Started, end: DatasetEnd): Promise<void> {
    const person = await importerNow(ctx.tenantId, dataset);
    if (person?.appPermissions.audits.view !== true) return;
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
export function measureEnd({ id: datasetId, datasetKind: kind, startedAt }: Pick<ImportedDataset, 'id' | 'datasetKind' | 'startedAt'>, end: DatasetEnd, rows: number, code?: string): void {
    recordDatasetImport({ outcome: end, kind, durationMs: startedAt ? Date.now() - startedAt.getTime() : 0, rows });
    if (code) measureFailure('import', datasetId, splitPlace(code).code);
}

export function measureFailure(work: 'import' | 'summary', datasetId: string, code: string): void {
    recordDatasetWorkFailed({ work, code });
    // Nobody at the firm can help it: for `docs/runbooks/client-data-imports.md`. `NO_DISK_ROOM` says itself how much was free.
    if (code === 'STOPPED_REPEATEDLY') logger.error('audit dataset: work on it was cut off too often and has ended', { component: 'audit-datasets.stopped', datasetId, work });
}
