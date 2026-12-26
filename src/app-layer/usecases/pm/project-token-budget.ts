/**
 * A project's monthly token budget for the agents that work on its items
 * (Islestone module 6.3f). Read and set by whoever may edit the project
 * (`pm_projects.edit`).
 *
 *   - **What it holds.** Each run an agent starts for an item of the project,
 *     charged to the project the item was in at that moment. The engine adds
 *     the runs up and refuses the one there is no room for
 *     (`src/lib/agentic/run-budgets.ts`); it knows the project's id and this
 *     number, handed over with each request (`delegate-runs.ts`), and not what
 *     they are.
 *   - **What it does not.** An agent that works elsewhere and reports back
 *     spends tokens nobody here sees; its policy card's action limits hold it.
 *   - `null` is no budget, 0 is no runs. The bounds are the engine's.
 *   - A new budget decides whether the next run starts; one at work goes on.
 *   - Audited `PROJECT_UPDATED` with both values. An archived project's is
 *     read-only, as its page says of the rest.
 */
import { logEvent } from '@/app-layer/events/audit';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { assertCanEditProject } from '@/app-layer/policies/pm/work-config';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import type { RequestContext } from '@/app-layer/types';
import { assertSettableModuleGroupBudget, readModuleGroupRunUse } from '@/app-layer/usecases/module-agent-runs';
import { ConflictError, notFound } from '@/lib/errors/types';
import type { ModuleRunUse } from '@/lib/modules/agent-run-types';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';

import { auditWords } from './audit-words';

/** The budget, and what the project's runs of this month (UTC) used and may still use. */
export async function getProjectTokenBudget(ctx: RequestContext, projectId: string): Promise<{ budget: number | null } & ModuleRunUse> {
    await assertCanEditProject(ctx, projectId);
    return runInPmReadContext(ctx, async (db) => {
        const project = await ProjectRepository.agentBudget(db, ctx, await visibleProjects(ctx, db), projectId);
        if (!project) throw notFound('Project not found');
        return { budget: project.agentMonthlyTokenBudget, ...(await readModuleGroupRunUse(db, ctx, 'PM', projectId)) };
    });
}

export async function setProjectTokenBudget(ctx: RequestContext, projectId: string, input: { budget: number | null }): Promise<{ budget: number | null }> {
    const { budget } = input;
    await assertCanEditProject(ctx, projectId);
    assertSettableModuleGroupBudget(budget);
    return runInPmContext(ctx, async (db) => {
        // Locked first, so the value the audit row calls the previous one is.
        await ProjectRepository.lock(db, ctx, projectId);
        const project = await ProjectRepository.agentBudget(db, ctx, await visibleProjects(ctx, db), projectId);
        if (!project) throw notFound('Project not found');
        if (project.archivedAt) throw new ConflictError('The project is archived.', { reason: 'PROJECT_ARCHIVED' });
        if (project.agentMonthlyTokenBudget === budget) return { budget };
        await ProjectRepository.setAgentBudget(db, ctx, projectId, budget);
        const say = await auditWords(db, ctx, projectId);
        await logEvent(db, ctx, {
            action: 'PROJECT_UPDATED',
            entityType: 'Project',
            entityId: projectId,
            details: `${budget === null ? 'Removed' : 'Set'} the monthly token budget of agents on project ${say(project.name)}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'Project', operation: 'updated', changedFields: ['agentMonthlyTokenBudget'] },
            metadata: { previousBudget: project.agentMonthlyTokenBudget, budget },
        });
        return { budget };
    });
}
