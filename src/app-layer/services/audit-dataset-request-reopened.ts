/**
 * Which client data comes from a request that was reopened after the import, asked once for
 * a whole page (F3 order 1). The rule is `lib/audit-datasets/request-reopened.ts`'s. Reads
 * only; who may see the data is asked by the callers, and it tells them no more of the
 * request than its page does.
 */
import type { PrismaTx } from '@/lib/db-context';
import { decidedSince, requestReopened, type ReopenedUnder, type RequestReopened } from '@/lib/audit-datasets/request-reopened';
import { AuditDatasetRepository } from '../repositories/AuditDatasetRepository';
import type { RequestContext } from '../types';
import { CLIENT_ITEM_CAP } from './client-request-files';

/** By dataset; one with nothing to say is not in it. */
export async function readRequestsReopened(db: PrismaTx, ctx: RequestContext, datasetIds: readonly string[]): Promise<Map<string, ReopenedUnder>> {
    const ids = [...new Set(datasetIds)];
    if (ids.length === 0) return new Map();
    const decided = (await AuditDatasetRepository.decidedSinceImport(db, ctx, ids)).filter(decidedSince);
    // Most requests are never reopened, and of those only an accepted one needs to be looked into.
    const again = decided.filter(({ request }) => request.status === 'ACCEPTED');
    const requestIds = [...new Set(again.map(({ request }) => request.id))];
    const earliest = new Date(Math.min(...again.map(({ createdAt }) => createdAt.getTime())));
    const sent = again.length === 0 ? [] : await AuditDatasetRepository.itemsSentSince(db, ctx, requestIds, earliest, requestIds.length * CLIENT_ITEM_CAP);
    const sentOn = Map.groupBy(sent, ({ requestId }) => requestId);
    return new Map(
        decided.flatMap((dataset) => {
            const said = requestReopened(dataset, sentOn.get(dataset.request.id) ?? []);
            return said ? [[dataset.id, { ...said, dataset: { id: dataset.id, label: dataset.label } }] as const] : [];
        }),
    );
}

export const withoutDataset = (said: ReopenedUnder | undefined): RequestReopened | null => {
    if (!said) return null;
    const { dataset: _dataset, ...rest } = said;
    return rest;
};

/** For one piece of work, in the order it names its data. Work that was set aside stands on nothing. */
export async function requestsReopenedUnder(db: PrismaTx, ctx: RequestContext, { setAsideAt }: { setAsideAt: Date | null }, datasetIds: readonly (string | null)[]): Promise<ReopenedUnder[]> {
    if (setAsideAt !== null) return [];
    const ids = [...new Set(datasetIds.filter((id) => id !== null))];
    const said = await readRequestsReopened(db, ctx, ids);
    return ids.flatMap((id) => said.get(id) ?? []);
}
