/**
 * What the PM cycle pages read on the server (Islestone module A6c;
 * Islestone's `cycle-pages.server.ts`, same licensor): the request context
 * (`getTenantCtx`: membership, the workspace MFA gate and the module gate the
 * API asks), the cycles or one cycle, the view configuration the shared list
 * renders with, and the writes the pages offer (`cycleAffordances`, the
 * predicates the usecases assert). A viewer without `pm_cycles.view`, or a
 * cycle they cannot see, is a 404.
 */
import { getTenantCtx } from '@/app-layer/context';
import { mayViewAnalytics } from '@/app-layer/policies/pm/analytics';
import { cycleAffordances } from '@/app-layer/policies/pm/cycle';
import { savedViewAffordances } from '@/app-layer/policies/pm/saved-view';
import { getCycle, listCycles } from '@/app-layer/usecases/pm/cycle';
import { holdsPmKey } from '@/app-layer/usecases/pm/policy';
import { getPmWorkItemViewConfig, workItemAffordances } from '@/app-layer/usecases/pm/work-item-views';
import type { CycleAffordances, CycleData, SavedViewAffordances, WorkItemAffordances, WorkItemViewConfig } from '@/lib/pm/work-items/types';

import { orNotFound } from './work-item-pages.server';

export async function cyclesPageContext(tenantSlug: string): Promise<{ teams: WorkItemViewConfig['teams']; cycles: CycleData[]; affordances: CycleAffordances }> {
    return orNotFound(async () => {
        const ctx = await getTenantCtx({ tenantSlug });
        // The cycles first: a reader without `pm_cycles.view` is refused (audited) before anything else is read.
        const cycles = await listCycles(ctx);
        const config = await getPmWorkItemViewConfig(ctx);
        return { teams: config.teams, cycles, affordances: cycleAffordances(ctx) };
    });
}

export async function cyclePageContext(
    tenantSlug: string,
    cycleId: string,
): Promise<{
    cycle: CycleData;
    teamName: string;
    config: WorkItemViewConfig;
    workItemAffordances: WorkItemAffordances;
    affordances: CycleAffordances;
    savedViews: SavedViewAffordances | null;
    /** Whether the page shows its forecast (A23c; `mayViewAnalytics`). */
    forecast: boolean;
}> {
    return orNotFound(async () => {
        const ctx = await getTenantCtx({ tenantSlug });
        const { team, ...cycle } = await getCycle(ctx, cycleId);
        const config = await getPmWorkItemViewConfig(ctx);
        return {
            cycle,
            teamName: team.name,
            config,
            workItemAffordances: workItemAffordances(ctx),
            affordances: cycleAffordances(ctx),
            savedViews: holdsPmKey(ctx, 'pm_views', 'view') ? savedViewAffordances(ctx) : null,
            forecast: mayViewAnalytics(ctx),
        };
    });
}
