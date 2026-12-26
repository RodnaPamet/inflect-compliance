/**
 * How long a workspace had the PM module before its first work item (Islestone
 * module 8.2): one count in the deployment's own metrics, in one of four ranges of
 * time and with no word of which workspace, person or item it was
 * (`docs/observability/06-business-kpis.md`).
 *
 * It is asked of the first item of each project, after the item is committed, so
 * nothing here can undo or slow a create that matters: whether any other project
 * ever numbered an item, and since when the module is held. The sample project's
 * items are examples, so they neither count nor stand in the way.
 */
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { recordPmFirstItem, type PmFirstItemWay } from '@/lib/observability/business-metrics';
import { runInPmReadContext } from '@/lib/pm/db-context';
import { deferAfterCommit } from '@/lib/pm/live/collector';
import { readModuleHeldSince } from '@/lib/server/module-grants.server';

/** The transaction in `db` made the first item of `projectId`, which is not the sample. */
export function noteFirstItemOf(db: PrismaTx, ctx: RequestContext, projectId: string, way: PmFirstItemWay): void {
    const at = Date.now();
    deferAfterCommit(db, ctx.tenantId, async () => {
        if (await runInPmReadContext(ctx, (read) => ProjectRepository.hasNumberedItems(read, ctx, projectId))) return;
        const since = await readModuleHeldSince(ctx.tenantId, 'PM');
        if (since) recordPmFirstItem({ timeToFirstItemMs: Math.max(0, at - since.getTime()), way });
    });
}
