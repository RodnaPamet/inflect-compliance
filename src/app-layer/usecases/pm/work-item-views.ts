/**
 * What the PM module's work-item pages render with (Islestone module A3;
 * Islestone's `work-item-views.ts`, same licensor, cut to A1's model): the
 * projects the reader sees, the teams, their live states, the types and the
 * labels, read once on the server so filter options and lanes never depend on
 * which rows a cursor page loaded; and the members a picker offers. A
 * project's page (A5c) adds that project's live custom fields and its
 * custom-field rules; every type's built-in rules are always there (A10b).
 */
import type { RequestContext } from '@/app-layer/types';
import { seesTheWorkspacesOwn, visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { mayTrackTime, mayViewTime } from '@/app-layer/policies/pm/time';
import { assertCanReadWorkItems, mayAssignWorkItems, mayCommentOnWorkItems, mayCreateWorkItem, mayDeleteWorkItems, mayEditWorkItems } from '@/app-layer/policies/pm/work-item';
import { mayReadGoals } from '@/app-layer/policies/pm/goal';
import { mayManageCustomFields } from '@/app-layer/policies/pm/work-config';
import { CustomFieldRepository } from '@/app-layer/repositories/pm/CustomFieldRepository';
import { LabelRepository } from '@/app-layer/repositories/pm/LabelRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { TeamRepository } from '@/app-layer/repositories/pm/TeamRepository';
import { WorkItemTypeRepository } from '@/app-layer/repositories/pm/WorkItemTypeRepository';
import { notFound } from '@/lib/errors/types';
import { runInPmReadContext } from '@/lib/pm/db-context';
import { isPmFilesOpen } from '@/lib/pm/files/config';
import { isPmKnowledgeOpen } from '@/lib/pm/search/knowledge-config';
import { viewCyclesInTx } from './cycle';
import { fieldSetEntriesForViewsInTx } from './field-set';
import { viewGoalsInTx } from './goal';
import { viewMilestonesInTx } from './milestone';
import { dateOnly } from './work-item-shared';
import type { Member, WorkItemAffordances, WorkItemViewConfig } from '@/lib/pm/work-items/types';

/**
 * `projectKeyPrefix` (a project's page, A5c) adds that project's live custom
 * fields; a project the caller cannot see adds none (the page answers 404). A guest's
 * page (8.4f) names the teams of their projects and the labels in use there, not the
 * workspace's.
 */
export async function getPmWorkItemViewConfig(ctx: RequestContext, opts: { projectKeyPrefix?: string } = {}): Promise<WorkItemViewConfig> {
    await assertCanReadWorkItems(ctx);
    return runInPmReadContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const [projects, everyTeam, types, everyLabel] = await Promise.all([
            ProjectRepository.list(db, ctx, v, { includeArchived: true }),
            TeamRepository.list(db, ctx),
            WorkItemTypeRepository.list(db, ctx),
            LabelRepository.list(db, ctx),
        ]);
        const forGuest = !seesTheWorkspacesOwn(v);
        const teams = forGuest ? everyTeam.filter((t) => projects.some((p) => p.teamId === t.id)) : everyTeam;
        const inUse = forGuest ? await LabelRepository.idsInUse(db, ctx, projects.map((p) => p.id)) : null;
        const labels = inUse ? everyLabel.filter((l) => inUse.has(l.id)) : everyLabel;
        const prefix = opts.projectKeyPrefix?.toUpperCase();
        const fieldsOf = prefix ? projects.find((p) => p.keyPrefix === prefix) : undefined;
        const fields = fieldsOf ? await CustomFieldRepository.listFields(db, ctx, fieldsOf.id) : [];
        const fieldSetEntries = await fieldSetEntriesForViewsInTx(db, ctx, fieldsOf?.id);
        const states = await TeamRepository.liveStatesOfTeams(db, ctx, teams.map((t) => t.id));
        // A6c: every team's cycles, for the pickers, the filter and the lanes ([] without `pm_cycles.view`).
        const cycles = await viewCyclesInTx(db, ctx);
        // A7b: the visible projects' milestones, in each project's order ([] without `pm_projects.view`).
        const milestones = await viewMilestonesInTx(db, ctx, projects.map((p) => p.id));
        // A16c: the goals and initiatives a picker and the filters name ([] without `pm_goals.view`).
        const { goals, initiatives } = await viewGoalsInTx(db, ctx);
        return {
            projects: projects.map((p) => ({ id: p.id, teamId: p.teamId, name: p.name, keyPrefix: p.keyPrefix, archived: p.archivedAt !== null, dueDate: dateOnly(p.dueDate), ...(p.isSample ? { sample: true as const } : {}), ...(p.isPrivate ? { isPrivate: true as const } : {}) })),
            teams: teams.map((t) => ({ id: t.id, name: t.name, estimateUnit: t.estimateUnit })),
            states: states.map((s) => ({ id: s.id, teamId: s.teamId, name: s.name, category: s.category, isDefault: s.isDefault })),
            types: types.map((t) => ({ id: t.id, name: t.name, icon: t.icon, color: t.color })),
            labels: labels.map((l) => ({ id: l.id, teamId: l.teamId, name: l.name, color: l.color })),
            cycles,
            milestones,
            goals,
            initiatives,
            customFields: fields.map((f) => ({
                id: f.id,
                projectId: f.projectId,
                name: f.name,
                type: f.type,
                archived: f.archivedAt !== null,
                options: f.options.map((o) => ({ id: o.id, name: o.name, color: o.color, archived: o.archivedAt !== null })),
            })),
            fieldSetEntries,
        };
    });
}

/**
 * The members a picker offers: the ACTIVE members who see the project the picker is
 * in, or every one of several (8.4a; a 404 when the reader does not), or with none named, those holding a role
 * in the module that sees its projects. A guest is told the people of the projects
 * asked about, or of all of theirs, by name alone (8.4f).
 */
export async function listPmMembers(ctx: RequestContext, { projectId: of }: { projectId?: readonly string[] } = {}): Promise<Member[]> {
    await assertCanReadWorkItems(ctx);
    return runInPmReadContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        for (const id of of ?? []) {
            // guardrail-allow: n+1 — the few private projects of one choice (`PEOPLE_OF_MANY_MAX`).
            if (!(await ProjectRepository.getVisible(db, ctx, v, id))) throw notFound('Project not found');
        }
        if (v.kind === 'GRANTED' && v.projectsOnly) return (await PmMemberRepository.namedIn(db, ctx, of ?? v.projectIds)).map((m) => ({ ...m, email: '', image: null }));
        return PmMemberRepository.listNameable(db, ctx, of ?? null);
    });
}

/** What the work-item pages offer the reader, from the keys the usecases assert. */
export function workItemAffordances(ctx: Pick<RequestContext, 'appPermissions'>): WorkItemAffordances {
    return {
        create: mayCreateWorkItem(ctx),
        edit: mayEditWorkItems(ctx),
        assign: mayAssignWorkItems(ctx),
        comment: mayCommentOnWorkItems(ctx),
        delete: mayDeleteWorkItems(ctx),
        manageCustomFields: mayManageCustomFields(ctx),
        nameGoals: mayEditWorkItems(ctx) && mayReadGoals(ctx),
        time: { view: mayViewTime(ctx), track: mayTrackTime(ctx) },
        ...(isPmFilesOpen() ? { files: true } : {}),
        ...(isPmKnowledgeOpen() ? { related: true } : {}),
    };
}
