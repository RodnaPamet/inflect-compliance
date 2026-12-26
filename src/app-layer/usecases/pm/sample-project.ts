/**
 * The sample project (Islestone module 8.2): a small project that shows how work
 * is kept here (a cycle, a dependency, a checklist, a page), made when somebody
 * asks for it on My Work and never by itself, in the language they read the
 * product in, and deleted as any project is.
 *
 * - **One at a time.** While a sample project lives, asking for another is a 409
 *   (`SAMPLE_PROJECT_EXISTS`); the workspace's graph lock settles two at once.
 * - **All of it or none.** One transaction makes everything, through the same
 *   functions a person's own acts go through, so every rule and every audit entry
 *   of theirs holds here.
 * - **A team of its own.** A cycle belongs to a team and overlaps none of the
 *   team's others, so the sample's could not stand beside a real team's. The team
 *   goes when the project is purged (`work-item-purge.ts`).
 * - **It tells nobody.** No rule acts on it, no webhook carries it, and no bell
 *   rings: whoever asked is named on one item, which has no date, and nobody on
 *   any other.
 * - Its items are not the workspace's first work: `Project.isSample` keeps them
 *   out of the first steps and out of the first-item metric.
 */
import type { RequestContext } from '@/app-layer/types';
import { assertCanMakeSampleProject } from '@/app-layer/policies/pm/first-steps';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { TeamRepository } from '@/app-layer/repositories/pm/TeamRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import { WorkItemTypeRepository } from '@/app-layer/repositories/pm/WorkItemTypeRepository';
import { dayKey, fromDayKey } from '@/app-layer/domain/pm/cycle';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError } from '@/lib/errors/types';
import { runInPmContext } from '@/lib/pm/db-context';
import { samplePageBody } from '@/lib/pm/sample/page-body';
import { SAMPLE_ITEMS, SAMPLE_MILESTONE_IN, SAMPLE_STATES, sampleCycleSpan, sampleDay, type SampleItemKey, type SampleItemPlan, type SampleLanguage, type SampleTexts } from '@/lib/pm/sample/plan';
import { sampleTexts } from '@/lib/pm/sample/texts';
import { requiresNoField } from '@/lib/pm/work-items/field-sets';

import { sayNothing } from './automation-events';
import { applyTemplateChecklistsInTx } from './checklist';
import { createCycleInTx, cycleToday } from './cycle';
import { ESTIMATE_UNIT_IF_RULED, loadFieldSets } from './field-set';
import { createMilestoneInTx } from './milestone';
import { createSamplePageInTx } from './page';
import { inPageTreeQueue, lockPageTree } from './page-tree-lock';
import { createSampleProjectRowInTx } from './project';
import { createTeamInTx } from './team';
import { createWorkItemInTx } from './work-item';
import { lockWorkItemGraph } from './work-item-graph-lock';
import { inWorkItemGraphQueue } from './work-item-graph-queue';
import { relateWorkItemsInTx } from './work-item-relations';

/** It makes some fifty rows in one transaction; the default five seconds are for single writes. */
const SAMPLE_TX = { timeout: 60_000 };

export interface SampleProjectMade {
    id: string;
    keyPrefix: string;
    name: string;
}

export async function createSampleProject(ctx: RequestContext, language: SampleLanguage): Promise<SampleProjectMade> {
    await assertCanMakeSampleProject(ctx);
    const texts = sampleTexts(language);
    const today = dayKey(cycleToday());
    return inWorkItemGraphQueue(ctx.tenantId, () =>
        inPageTreeQueue(ctx.tenantId, () =>
            runInPmContext(
                ctx,
                async (db) => {
                    // The locks first, before any row is read: the graph's (parents and blockers), then the pages'.
                    await lockWorkItemGraph(db, ctx.tenantId);
                    await lockPageTree(db, ctx.tenantId);
                    if (await ProjectRepository.hasSample(db, ctx)) {
                        throw new ConflictError('This workspace already has a sample project. Delete it before you add another.', { reason: 'SAMPLE_PROJECT_EXISTS' });
                    }
                    sayNothing(db);
                    return makeSample(db, ctx, texts, today);
                },
                SAMPLE_TX,
            ),
        ),
    );
}

async function makeSample(db: PrismaTx, ctx: RequestContext, texts: SampleTexts, today: string): Promise<SampleProjectMade> {
    const teamName = firstFree(texts.teamName, await TeamRepository.namesFrom(db, ctx, texts.teamName), ' ');
    const team = await createTeamInTx(db, ctx, teamName, SAMPLE_STATES.map((s) => ({ name: texts.states[s.key], category: s.category, isDefault: s.isDefault })));
    const stateId = new Map(team.workflowStates.map((s, at) => [SAMPLE_STATES[at]!.key, s.id]));

    const keyPrefix = firstFree(texts.keyPrefix, await ProjectRepository.prefixesFrom(db, ctx, texts.keyPrefix), '');
    const project = await createSampleProjectRowInTx(db, ctx, { teamId: team.id, name: texts.projectName, keyPrefix });
    const typeOf = await usableTypes(db, ctx, project.id);

    const span = sampleCycleSpan(today);
    const cycle = await createCycleInTx(db, ctx, { teamId: team.id, name: texts.cycleName, startsOn: fromDayKey(span.startsOn), endsOn: fromDayKey(span.endsOn) });
    const milestone = await createMilestoneInTx(db, ctx, project, { name: texts.milestoneName, dueDate: sampleDay(today, SAMPLE_MILESTONE_IN) });
    const skipped: string[] = [];
    await applyTemplateChecklistsInTx(db, ctx, project.id, null, [checklistOf(texts)], [], skipped);

    const ids = {} as Record<SampleItemKey, string>;
    for (const item of SAMPLE_ITEMS) {
        // guardrail-allow: n+1 — the nine items of a fixed plan, each claiming its number in order.
        ids[item.key] = await makeItem(db, ctx, {
            projectId: project.id,
            typeId: typeOf(item.type),
            title: texts.items[item.key].title,
            description: texts.items[item.key].description.join('\n\n'),
            stateId: stateId.get(item.state)!,
            priority: item.priority,
            assigneeId: item.assignToMaker ? ctx.userId : null,
            startDate: item.startsIn === undefined ? null : sampleDay(today, item.startsIn),
            dueDate: item.dueIn === undefined ? null : sampleDay(today, item.dueIn),
            cycleId: item.inCycle ? cycle.id : null,
            milestoneId: item.inMilestone ? milestone.id : null,
        });
        if (item.key !== 'form') continue;
        for (const title of texts.formSubItems) {
            // guardrail-allow: n+1 — three sub-items, as above.
            await makeItem(db, ctx, { projectId: project.id, typeId: typeOf(item.type), title, stateId: stateId.get('todo')!, parentId: ids.form });
        }
    }

    const rows = new Map((await WorkItemRepository.findVisibleByIds(db, ctx, await visibleProjects(ctx, db), Object.values(ids))).map((row) => [row.id, row]));
    for (const item of SAMPLE_ITEMS) {
        for (const blocker of item.blockedBy ?? []) {
            // guardrail-allow: n+1 — the plan's four dependencies, each checked against the ones before it.
            await relateWorkItemsInTx(db, ctx, 'BLOCKS', rows.get(ids[blocker])!, rows.get(ids[item.key])!);
        }
    }

    await createSamplePageInTx(db, ctx, project.id, texts.page.title, samplePageBody(texts.page.blocks, ids));
    return { id: project.id, keyPrefix, name: project.name };
}

/** The values are the plan's, not a person's: one a type hides is left out, as a template's is. */
async function makeItem(db: PrismaTx, ctx: RequestContext, input: Parameters<typeof createWorkItemInTx>[2]): Promise<string> {
    return (await createWorkItemInTx(db, ctx, input, { projected: 'all', metadata: { sample: true } })).id;
}

/**
 * Which type each item takes: the default one of its name, or else the first the
 * workspace has. One that requires a field is passed over, because the plan does
 * not fill every field; where all of them do, the sample is refused and says why.
 */
async function usableTypes(db: PrismaTx, ctx: RequestContext, projectId: string): Promise<(name: SampleItemPlan['type']) => string> {
    const types = await WorkItemTypeRepository.list(db, ctx);
    const sets = await loadFieldSets(db, ctx, types.map((t) => t.id), projectId, ESTIMATE_UNIT_IF_RULED);
    const usable = types.filter((t) => requiresNoField(sets.get(t.id)!.set));
    if (usable.length === 0) {
        throw new ConflictError('Every work item type here requires a field, and a sample project does not fill them. Add a type that requires none.', { reason: 'SAMPLE_NEEDS_PLAIN_TYPE' });
    }
    return (name) => (usable.find((t) => t.name === name) ?? usable[0]!).id;
}

function checklistOf(texts: SampleTexts): Parameters<typeof applyTemplateChecklistsInTx>[4][number] {
    const { name, description, sections } = texts.checklist;
    return {
        name,
        description,
        recipientListName: null,
        sections: sections.map((s) => ({
            ...s,
            checks: s.checks.map((c) => ({ ...c, evidenceRequired: false, notApplicableAllowed: true, workItemTypeName: null })),
        })),
    };
}

/** `base`, or with the first number from 2 that makes it new. */
function firstFree(base: string, taken: readonly string[], gap: '' | ' '): string {
    const used = new Set(taken);
    if (!used.has(base)) return base;
    let n = 2;
    while (used.has(`${base}${gap}${n}`)) n += 1;
    return `${base}${gap}${n}`;
}
