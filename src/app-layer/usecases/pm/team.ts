/**
 * The PM module's teams (Islestone module A2; Islestone's `team.ts`, same
 * licensor; the estimate unit arrives with A17). Creating a team seeds its
 * workflow in the same transaction (Backlog; Todo, the default; In progress;
 * In review; Done; Cancelled), so a team always has one default state and at
 * least one DONE and one CANCELLED. Deleting a team is refused while it has
 * projects.
 */
import { logEvent } from '@/app-layer/events/audit';
import type { RequestContext } from '@/app-layer/types';
import { keysBetween } from '@/app-layer/domain/pm/fractional-index';
import { DEFAULT_TEAM_WORKFLOW } from '@/app-layer/domain/pm/workflow-state';
import { assertCanManageWorkConfig, assertCanReadWorkConfig } from '@/app-layer/policies/pm/work-config';
import { TeamRepository } from '@/app-layer/repositories/pm/TeamRepository';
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
        const team = await TeamRepository.create(db, ctx, name);
        const keys = keysBetween(null, null, DEFAULT_TEAM_WORKFLOW.length);
        await TeamRepository.createStates(
            db,
            ctx,
            DEFAULT_TEAM_WORKFLOW.map((s, i) => ({ teamId: team.id, name: s.name, category: s.category, isDefault: s.isDefault, sortKey: keys[i]! })),
        );
        await ensureDefaultWorkItemTypes(db, ctx);
        await logEvent(db, ctx, {
            action: 'TEAM_CREATED',
            entityType: 'Team',
            entityId: team.id,
            details: `Created team ${name}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'Team', operation: 'created' },
            metadata: { seededStates: DEFAULT_TEAM_WORKFLOW.length },
        });
        const workflowStates = await TeamRepository.listStates(db, ctx, team.id);
        return { ...team, workflowStates };
    });
}

/** Rename a team. Audited `TEAM_UPDATED` naming the field. */
export async function updateTeam(ctx: RequestContext, teamId: string, input: { name?: string }) {
    await assertCanManageWorkConfig(ctx);
    const name = input.name !== undefined ? sanitizePlainText(input.name).trim() : undefined;
    if (name === '') throw badRequest('A team needs a name.');
    return runInPmContext(ctx, async (db) => {
        const before = await TeamRepository.getById(db, ctx, teamId);
        if (!before) throw notFound('Team not found');
        if (name === undefined || name === before.name) return before;
        if (await TeamRepository.nameTaken(db, ctx, name, teamId)) throw teamNameTaken(name);
        const result = await TeamRepository.update(db, ctx, teamId, { name });
        if (result.count === 0) throw notFound('Team not found');
        await logEvent(db, ctx, {
            action: 'TEAM_UPDATED',
            entityType: 'Team',
            entityId: teamId,
            details: `Renamed team to ${name}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'Team', operation: 'updated', changedFields: ['name'] },
        });
        return TeamRepository.getById(db, ctx, teamId);
    });
}

export async function deleteTeam(ctx: RequestContext, teamId: string) {
    await assertCanManageWorkConfig(ctx);
    return runInPmContext(ctx, async (db) => {
        const team = await TeamRepository.getById(db, ctx, teamId);
        if (!team) throw notFound('Team not found');
        if ((await TeamRepository.countProjects(db, ctx, teamId)) > 0) {
            throw new ConflictError('A team with projects cannot be deleted. Move or delete its projects first.', {
                reason: 'TEAM_HAS_PROJECTS',
            });
        }
        await TeamRepository.delete(db, ctx, teamId);
        await logEvent(db, ctx, {
            action: 'TEAM_DELETED',
            entityType: 'Team',
            entityId: teamId,
            details: `Deleted team ${team.name}`,
            detailsJson: { category: 'entity_lifecycle', entityName: 'Team', operation: 'deleted' },
        });
        return { deleted: true };
    });
}
