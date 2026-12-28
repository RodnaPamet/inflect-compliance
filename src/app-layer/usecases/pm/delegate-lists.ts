/**
 * The agents a list can be filtered by (Islestone module 6.3b, lists): those
 * that items the reader sees are handed to. `listDelegateOptions` answers who
 * can take work now, and only to whoever may hand it over; a filter asks which
 * agents hold work, and every reader of the lists asks it.
 */
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { assertCanReadWorkItems } from '@/app-layer/policies/pm/work-item';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import { MODULE_AGENTS_MAX, readModuleAgentNames } from '@/app-layer/usecases/module-agents';
import { runInPmReadContext } from '@/lib/pm/db-context';
import type { DelegateInUse } from '@/lib/pm/delegate/types';

/** By name; an agent that left the register has none and comes last. */
export async function listDelegatesInUse(ctx: RequestContext): Promise<DelegateInUse[]> {
    await assertCanReadWorkItems(ctx);
    return runInPmReadContext(ctx, async (db) => {
        const ids = await WorkItemRepository.delegateIdsInUse(db, ctx, await visibleProjects(ctx, db), MODULE_AGENTS_MAX);
        const names = await readModuleAgentNames(db, ctx, ids);
        return ids
            .map((id) => ({ id, name: names.get(id) ?? null }))
            .sort((a, b) => Number(a.name === null) - Number(b.name === null) || (a.name ?? '').localeCompare(b.name ?? '') || a.id.localeCompare(b.id));
    });
}
