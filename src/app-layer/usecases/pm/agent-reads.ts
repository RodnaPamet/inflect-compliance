/**
 * The reads the PM module's agent tools make that no one screen makes
 * (`src/lib/modules/pm/agent-tools.ts`): what the module's ids mean, and one
 * work item with its text, sub-items and relations.
 *
 * Each asks what the person's own read asks and sees what they see: the module
 * gate, the module key and `visibleProjects`, so an agent's key limited to a
 * project reads that project alone.
 *
 * Shapes are the public API's (`src/lib/pm/api/v1/serialize.ts`), with one
 * difference: text is given as plain text and never as its document as well,
 * which says the same twice and costs a model its context.
 */
import { assertCanReadWorkConfig } from '@/app-layer/policies/pm/work-config';
import { LabelRepository } from '@/app-layer/repositories/pm/LabelRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { TeamRepository } from '@/app-layer/repositories/pm/TeamRepository';
import { WorkItemTypeRepository } from '@/app-layer/repositories/pm/WorkItemTypeRepository';
import type { RequestContext } from '@/app-layer/types';
import { serializeComment, serializeRelations, serializeWorkItem, serializeWorkItemSummary } from '@/lib/pm/api/v1/serialize';
import { toolPageInfo } from '@/lib/pm/tool-cursor';
import { runInPmReadContext } from '@/lib/pm/db-context';
import { agentMentionToken } from '@/lib/pm/mention-token';

import { resolveApiWorkItemId } from './api-v1';
import { cycleTimeZone, cycleToday } from './cycle';
import { getWorkItem, listSubItems } from './work-item';
import { listComments } from './work-item-collab';
import { listWorkItemRelations } from './work-item-relations';
import { dateOnly } from './work-item-shared';

/** The sub-items one read of an item carries; the rest are a list by `parentId`. */
export const AGENT_SUB_ITEMS = 50;

/**
 * The names behind the ids a work item carries: each team's live statuses in
 * their order and its estimate unit, the types, the labels and the members (no addresses), with
 * today's date in the calendar that due dates and cycles are read in.
 */
export async function getAgentWorkSetup(ctx: RequestContext) {
    await assertCanReadWorkConfig(ctx);
    return runInPmReadContext(ctx, async (db) => {
        const [teams, types, labels, members] = await Promise.all([
            TeamRepository.list(db, ctx),
            WorkItemTypeRepository.list(db, ctx),
            LabelRepository.list(db, ctx),
            PmMemberRepository.roster(db, ctx, null),
        ]);
        const states = await TeamRepository.liveStatesOfTeams(db, ctx, teams.map((t) => t.id));
        return {
            today: dateOnly(cycleToday()),
            timeZone: cycleTimeZone(),
            teams: teams.map((team) => ({
                id: team.id,
                name: team.name,
                // What an estimate in a proposed plan is counted in (7.1b): POINTS, HOURS, or null for a team that does not estimate.
                estimateUnit: team.estimateUnit,
                statuses: states
                    .filter((s) => s.teamId === team.id)
                    .map((s) => ({ id: s.id, name: s.name, category: s.category, isDefault: s.isDefault })),
            })),
            types: types.map((t) => ({ id: t.id, name: t.name })),
            labels: labels.map((l) => ({ id: l.id, teamId: l.teamId, name: l.name })),
            members: members.map(({ user, role }) => ({ id: user.id, name: user.name, role })),
        };
    });
}

/** One work item by id or key (`ENG-12`): its fields, its description as text, its sub-items and its relations. */
export async function getAgentWorkItem(ctx: RequestContext, idOrKey: string) {
    const id = await resolveApiWorkItemId(ctx, idOrKey);
    const { description: _document, ...item } = serializeWorkItem(await getWorkItem(ctx, id));
    const [subItems, relations] = await Promise.all([
        listSubItems(ctx, id, { limit: AGENT_SUB_ITEMS }),
        listWorkItemRelations(ctx, id),
    ]);
    return {
        ...item,
        subItems: { items: subItems.items.map(serializeWorkItemSummary), pageInfo: toolPageInfo(subItems.pageInfo) },
        relations: serializeRelations(relations),
    };
}

/** A page of a work item's comments, as text. The agent a comment asked (6.3d) is its name there: its id is nothing an agent can look up. */
export async function listAgentWorkItemComments(ctx: RequestContext, idOrKey: string, page: { limit?: number; cursor?: string }) {
    const id = await resolveApiWorkItemId(ctx, idOrKey);
    const comments = await listComments(ctx, id, page);
    return {
        items: comments.items.map((c) => {
            const { body: _document, bodyText, ...comment } = serializeComment(c, id);
            const { id: agentId, name } = c.askedAgent ?? {};
            return { ...comment, bodyText: agentId && name ? bodyText.replaceAll(agentMentionToken(agentId), () => `@${name}`) : bodyText };
        }),
        pageInfo: toolPageInfo(comments.pageInfo),
    };
}
