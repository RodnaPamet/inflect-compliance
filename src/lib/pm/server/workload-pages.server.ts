/**
 * What the Workload page reads on the server (Islestone module A21c;
 * Islestone's `workload-pages.server.ts`, sub-phase 3.5, same licensor): the
 * request context (`getTenantCtx`: membership, the workspace MFA gate and the
 * module gate the API asks), today in the workspace calendar's zone, what the
 * page offers (`workloadAffordances`, the predicates the usecases assert) and,
 * for a reader of work items, the view configuration (the item sheet a week's
 * rows open, and the project and team filters) and the workspace's recipient
 * lists (the list filter). The workload key is asked first, so a reader
 * without `pm_workload.view` gets a 404 (audited) before anything else is
 * read.
 */
import { getTenantCtx } from '@/app-layer/context';
import { mayReadWorkItems } from '@/app-layer/policies/pm/work-item';
import { workloadAffordances } from '@/app-layer/policies/pm/workload';
import { holdsPmKey } from '@/app-layer/usecases/pm/policy';
import { listRecipientLists } from '@/app-layer/usecases/pm/recipient-list';
import { getPmWorkItemViewConfig, workItemAffordances } from '@/app-layer/usecases/pm/work-item-views';
import { getWorkloadToday } from '@/app-layer/usecases/pm/workload';
import type { WorkItemAffordances, WorkItemViewConfig } from '@/lib/pm/work-items/types';
import type { WorkloadAffordances } from '@/lib/pm/workload/types';

import { orNotFound } from './work-item-pages.server';

export interface WorkloadPageContext {
    affordances: WorkloadAffordances;
    userId: string;
    /** Today in the workspace calendar's zone. */
    today: string;
    /** NULL for a caller who may not read work items: no item sheet, no project or team filter. */
    work: { config: WorkItemViewConfig; affordances: WorkItemAffordances } | null;
    /** The workspace's live recipient lists; empty for a caller who may not read them. */
    recipientLists: Array<{ id: string; name: string }>;
}

export async function workloadPageContext(tenantSlug: string): Promise<WorkloadPageContext> {
    return orNotFound(async () => {
        const ctx = await getTenantCtx({ tenantSlug });
        const today = await getWorkloadToday(ctx);
        const readsItems = mayReadWorkItems(ctx);
        const config = readsItems ? await getPmWorkItemViewConfig(ctx, {}) : null;
        const lists = readsItems && holdsPmKey(ctx, 'pm_projects', 'view') ? await listRecipientLists(ctx) : [];
        return {
            affordances: workloadAffordances(ctx),
            userId: ctx.userId,
            today,
            work: config && { config, affordances: workItemAffordances(ctx) },
            recipientLists: lists.map((l) => ({ id: l.id, name: l.name })),
        };
    });
}
