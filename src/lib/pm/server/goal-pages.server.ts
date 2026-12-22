/**
 * What the Roadmap entry's pages read on the server (Islestone module A16d;
 * Islestone's `goal-pages.server.ts`, sub-phase 3.2b, same licensor; its owner
 * decisions 221 and 222): the request context (`getTenantCtx`: membership, the
 * workspace MFA gate and the module gate the API asks), the goals or
 * initiatives, or one of them, and the writes each page offers
 * (`goalAffordances`, the predicates the usecases assert; whether a project may
 * be linked or created). A reader without `pm_goals.view`, or a goal or
 * initiative that is missing or deleted, is a 404.
 */
import { getTenantCtx } from '@/app-layer/context';
import { goalAffordances } from '@/app-layer/policies/pm/goal';
import { mayCreateProject, mayReadWorkConfig } from '@/app-layer/policies/pm/work-config';
import type { RequestContext } from '@/app-layer/types';
import { getGoal, listGoals, listViewGoals } from '@/app-layer/usecases/pm/goal';
import { getInitiative, listInitiatives } from '@/app-layer/usecases/pm/initiative';
import { holdsPmKey } from '@/app-layer/usecases/pm/policy';
import { listProjects } from '@/app-layer/usecases/pm/project';
import { listTeams } from '@/app-layer/usecases/pm/team';
import type { GoalDetail, GoalSummary, InitiativeDetail, InitiativeSummary, LinkableProject, RoadmapAffordances, ViewGoal } from '@/lib/pm/goals/types';

import { orNotFound } from './work-item-pages.server';

function affordancesOf(ctx: RequestContext): RoadmapAffordances {
    const goals = goalAffordances(ctx);
    return { ...goals, createProject: mayCreateProject(ctx) && goals.view };
}

export async function goalsPageContext(tenantSlug: string): Promise<{ goals: GoalSummary[]; goalOptions: ViewGoal[]; affordances: RoadmapAffordances }> {
    return orNotFound(async () => {
        const ctx = await getTenantCtx({ tenantSlug });
        // The goals first: a reader without `pm_goals.view` is refused (audited) before anything else is read.
        const { goals } = await listGoals(ctx);
        return { goals, goalOptions: (await listViewGoals(ctx)).goals, affordances: affordancesOf(ctx) };
    });
}

export async function initiativesPageContext(
    tenantSlug: string,
): Promise<{ initiatives: InitiativeSummary[]; goalOptions: ViewGoal[]; affordances: RoadmapAffordances }> {
    return orNotFound(async () => {
        const ctx = await getTenantCtx({ tenantSlug });
        const { initiatives } = await listInitiatives(ctx);
        return { initiatives, goalOptions: (await listViewGoals(ctx)).goals, affordances: affordancesOf(ctx) };
    });
}

export async function goalPageContext(tenantSlug: string, goalId: string): Promise<{ detail: GoalDetail; goalOptions: ViewGoal[]; affordances: RoadmapAffordances }> {
    return orNotFound(async () => {
        const ctx = await getTenantCtx({ tenantSlug });
        const detail = await getGoal(ctx, goalId);
        return { detail, goalOptions: (await listViewGoals(ctx)).goals, affordances: affordancesOf(ctx) };
    });
}

export async function initiativePageContext(
    tenantSlug: string,
    initiativeId: string,
): Promise<{
    detail: InitiativeDetail;
    goalOptions: ViewGoal[];
    projects: LinkableProject[];
    teams: Array<{ id: string; name: string }>;
    affordances: RoadmapAffordances;
    /** Whether the module's settings may be offered (`pm_admin.view`). */
    settings: boolean;
}> {
    return orNotFound(async () => {
        const ctx = await getTenantCtx({ tenantSlug });
        const detail = await getInitiative(ctx, initiativeId);
        const { goals } = await listViewGoals(ctx);
        // Empty for a reader of goals alone, who is offered no project either.
        const readsProjects = mayReadWorkConfig(ctx);
        return {
            detail,
            goalOptions: goals,
            projects: readsProjects ? (await listProjects(ctx, { includeArchived: true })).map((p) => ({ id: p.id, name: p.name, keyPrefix: p.keyPrefix, archived: p.archivedAt !== null })) : [],
            teams: readsProjects ? (await listTeams(ctx)).map((t) => ({ id: t.id, name: t.name })) : [],
            affordances: affordancesOf(ctx),
            settings: holdsPmKey(ctx, 'pm_admin', 'view'),
        };
    });
}
