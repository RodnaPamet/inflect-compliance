/**
 * The PM module's teams (Islestone module A2; Islestone's `team.ts`, same
 * licensor). Creating a team seeds its
 * workflow in the same transaction (Backlog; Todo, the default; In progress;
 * In review; Done; Cancelled), so a team always has one default state and at
 * least one DONE and one CANCELLED. Deleting a team is refused while it has
 * projects.
 */
import type { EstimateUnit, WorkflowStateCategory } from '@prisma/client';

import { logEvent } from '@/app-layer/events/audit';
import type { RequestContext } from '@/app-layer/types';
import { keysBetween } from '@/app-layer/domain/pm/fractional-index';
import { DEFAULT_TEAM_WORKFLOW } from '@/app-layer/domain/pm/workflow-state';
import { assertCanManageWorkConfig, assertCanReadWorkConfig } from '@/app-layer/policies/pm/work-config';
import { TeamRepository } from '@/app-layer/repositories/pm/TeamRepository';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError, badRequest, notFound } from '@/lib/errors/types';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { sanitizePlainText } from '@/lib/security/sanitize';

import { ensureDefaultWorkItemTypes } from './work-item-type';

const teamNameTaken = (name: string) =>
    new ConflictError(`A team named ${name} already exists. Give it another name.`, { reason: 'TEAM_NAME_TAKEN' });

export async function listTeams(ctx: RequestContext) {
    await assertCanReadWorkConfig(ctx);
    return runInPmReadContext(ctx, (db) => TeamRepository.list(db, ctx));
}

export async function getTeam(ctx: RequestContext, teamId: string) {
    await assertCanReadWorkConfig(ctx);
    return runInPmReadContext(ctx, async (db) => {
        const team = await TeamRepository.getById(db, ctx, teamId);
        if (!team) throw notFound('Team not found');
        const workflowStates = await TeamRepository.listStates(db, ctx, teamId, { includeArchived: true });
        return { ...team, workflowStates };
    });
}

export async function createTeam(ctx: RequestContext, input: { name: string }) {
    await assertCanManageWorkConfig(ctx);
    const name = sanitizePlainText(input.name).trim();
    if (!name) throw badRequest('A team needs a name.');
    return runInPmContext(ctx, async (db) => {
        if (await TeamRepository.nameTaken(db, ctx, name)) throw teamNameTaken(name);
        return createTeamInTx(db, ctx, name, DEFAULT_TEAM_WORKFLOW);
    });
}

/**
 * The team and its first workflow in a caller's transaction: a person's own team,
 * and the sample project's (8.2), whose states are named in its language. The
 * caller asserted `pm_admin.manage` and that nobody has the name.
 */
export async function createTeamInTx(db: PrismaTx, ctx: RequestContext, name: string, workflow: ReadonlyArray<{ name: string; category: WorkflowStateCategory; isDefault: boolean }>) {
    const team = await TeamRepository.create(db, ctx, name);
    const keys = keysBetween(null, null, workflow.length);
    await TeamRepository.createStates(
        db,
        ctx,
        workflow.map((s, i) => ({ teamId: team.id, name: s.name, category: s.category, isDefault: s.isDefault, sortKey: keys[i]! })),
    );
    await ensureDefaultWorkItemTypes(db, ctx);
    await logEvent(db, ctx, {
        action: 'TEAM_CREATED',
        entityType: 'Team',
        entityId: team.id,
        details: `Created team ${name}`,
        detailsJson: { category: 'entity_lifecycle', entityName: 'Team', operation: 'created' },
        metadata: { seededStates: workflow.length },
    });
    const workflowStates = await TeamRepository.listStates(db, ctx, team.id);
    return { ...team, workflowStates };
}

/**
 * Rename a team and/or set its estimate unit (A19a; Islestone's decision 257):
 * `POINTS`, `HOURS`, or `null` (the team stops estimating). Changing the unit
 * moves no value: its items keep both columns, and only the current unit's is
 * shown, written and counted. Audited `TEAM_UPDATED` naming the fields that
 * changed (the unit's old and new values, which are not text).
 */
export async function updateTeam(ctx: RequestContext, teamId: string, input: { name?: string; estimateUnit?: EstimateUnit | null }) {
    await assertCanManageWorkConfig(ctx);
    const name = input.name !== undefined ? sanitizePlainText(input.name).trim() : undefined;
    if (name === '') throw badRequest('A team needs a name.');
    return runInPmContext(ctx, async (db) => {
        const before = await TeamRepository.getById(db, ctx, teamId);
        if (!before) throw notFound('Team not found');
        const data: { name?: string; estimateUnit?: EstimateUnit | null } = {};
        if (name !== undefined && name !== before.name) data.name = name;
        if (input.estimateUnit !== undefined && input.estimateUnit !== before.estimateUnit) data.estimateUnit = input.estimateUnit;
        const changedFields = Object.keys(data);
        if (changedFields.length === 0) return before;
        if (data.name !== undefined && (await TeamRepository.nameTaken(db, ctx, data.name, teamId))) throw teamNameTaken(data.name);
        const result = await TeamRepository.update(db, ctx, teamId, data);
        if (result.count === 0) throw notFound('Team not found');
        await logEvent(db, ctx, {
            action: 'TEAM_UPDATED',
            entityType: 'Team',
            entityId: teamId,
            details: data.name !== undefined ? `Renamed team to ${data.name}` : `Changed how team ${before.name} estimates`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'Team', operation: 'updated', changedFields },
            ...(data.estimateUnit !== undefined ? { metadata: { fromEstimateUnit: before.estimateUnit, toEstimateUnit: data.estimateUnit } } : {}),
        });
        return TeamRepository.getById(db, ctx, teamId);
    });
}

export async function deleteTeam(ctx: RequestContext, teamId: string) {
    await assertCanManageWorkConfig(ctx);
    return runInPmContext(ctx, async (db) => {
        const team = await TeamRepository.getById(db, ctx, teamId);
        if (!team) throw notFound('Team not found');
        if (!(await deleteUnusedTeamInTx(db, ctx, team))) {
            throw new ConflictError('A team with projects cannot be deleted. Move or delete its projects first.', {
                reason: 'TEAM_HAS_PROJECTS',
            });
        }
        return { deleted: true };
    });
}

/** Delete a team no project names, deleted projects counted; false when one does. Also the purge's, for the sample project's team (8.2). */
export async function deleteUnusedTeamInTx(db: PrismaTx, ctx: RequestContext, team: { id: string; name: string }): Promise<boolean> {
    if ((await TeamRepository.countProjects(db, ctx, team.id)) > 0) return false;
    await TeamRepository.delete(db, ctx, team.id);
    await logEvent(db, ctx, {
        action: 'TEAM_DELETED',
        entityType: 'Team',
        entityId: team.id,
        details: `Deleted team ${team.name}`,
        detailsJson: { category: 'entity_lifecycle', entityName: 'Team', operation: 'deleted' },
    });
    return true;
}
