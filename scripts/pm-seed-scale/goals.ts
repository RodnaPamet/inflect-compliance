/**
 * The PM scale seed's goals and initiatives (Islestone module A41a), so the
 * roadmap, the goal filter and a goal's progress read a workspace that plans by
 * them: forty goals (eight at the top, the rest below an earlier one), twenty
 * initiatives serving them, each of the first projects in an initiative of its
 * own, and one item in twenty with a goal of its own (`goalOf`, written with
 * the items: a goal set afterwards would leave a dead row behind every one).
 */
import { runWithAuditContext } from '@/lib/audit-context';
import { prisma } from '@/lib/prisma';

import { isAbout } from './draws';
import { stream, type Rng } from './random';

const DAY = 86_400_000;
const GOALS = 40;
const TOP_GOALS = 8;
const INITIATIVES = 20;
/** The share of items with a goal of their own. */
export const WITH_GOAL = 0.05;
const STATUSES = [
    ['PLANNED', 0.2],
    ['STARTED', 0.6],
    ['COMPLETED', 0.15],
    ['CANCELLED', 0.05],
] as const;

/** The goals of a workspace, written once, when it holds none, before its items; returns their ids. */
export async function ensureGoals(tenantId: string, slug: string, writerIds: readonly string[], projectIds: readonly string[]): Promise<string[]> {
    const existing = await prisma.goal.findMany({ where: { tenantId }, orderBy: { id: 'asc' }, select: { id: true }, take: GOALS });
    if (existing.length > 0) return existing.map((g) => g.id);
    const rng = stream(slug, 'goals');
    const now = new Date();
    const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    const owner = writerIds[0]!;
    const common = () => ({
        tenantId,
        status: rng.weighted(STATUSES),
        dueDate: rng.chance(0.8) ? new Date(today + rng.int(-60, 300) * DAY) : null,
        leadUserId: rng.pick(writerIds),
        createdByUserId: owner,
        createdAt: new Date(today - rng.int(30, 360) * DAY),
    });
    const goals: Array<ReturnType<typeof common> & { id: string; parentId: string | null; title: string; description: string }> = [];
    for (let i = 0; i < GOALS; i++) {
        const parentId = i < TOP_GOALS ? null : goals[rng.int(Math.max(0, i - 20), i - 1)]!.id;
        goals.push({ id: rng.id(), parentId, title: `Seeded goal ${i + 1}`, description: `What goal ${i + 1} is for.`, ...common() });
    }
    const initiatives = Array.from({ length: INITIATIVES }, (_, i) => ({ id: rng.id(), goalId: rng.chance(0.9) ? rng.pick(goals).id : null, name: `Seeded initiative ${i + 1}`, ...common() }));
    // Through the client, which encrypts each description under the workspace's own key.
    await runWithAuditContext({ tenantId, source: 'pm-seed-scale' }, async () => {
        await prisma.goal.createMany({ data: goals });
        await prisma.initiative.createMany({ data: initiatives });
        for (const [p, projectId] of projectIds.slice(0, INITIATIVES - 2).entries()) {
            // guardrail-allow: n+1 — eighteen projects at most, once.
            await prisma.project.update({ where: { id: projectId }, data: { initiativeId: initiatives[p]!.id } });
        }
    });
    await prisma.$executeRawUnsafe('VACUUM (ANALYZE, PARALLEL 0) "pm"."Goal"');
    await prisma.$executeRawUnsafe('VACUUM (ANALYZE, PARALLEL 0) "pm"."Initiative"');
    return goals.map((g) => g.id);
}

/** An item's own goal, or none. */
export const goalOf = (rng: Rng, goalIds: readonly string[]): string | null => (goalIds.length > 0 && rng.chance(WITH_GOAL) ? rng.pick(goalIds) : null);

/** What the goals promise, as problems (none when they hold). */
export async function verifyGoals(tenantId: string, slug: string, items: number, projects: number): Promise<string[]> {
    const problems: string[] = [];
    const goals = await prisma.goal.count({ where: { tenantId } });
    const initiatives = await prisma.initiative.count({ where: { tenantId } });
    if (goals !== GOALS || initiatives !== INITIATIVES) problems.push(`${slug} has ${goals} goals and ${initiatives} initiatives, the seed ${GOALS} and ${INITIATIVES}`);
    const inInitiative = await prisma.project.count({ where: { tenantId, initiativeId: { not: null } } });
    if (inInitiative !== Math.min(projects, INITIATIVES - 2)) problems.push(`${slug} has ${inInitiative} projects in an initiative, the seed ${Math.min(projects, INITIATIVES - 2)}`);
    const own = await prisma.workItem.count({ where: { tenantId, goalId: { not: null } } });
    if (!isAbout(own, items * WITH_GOAL, 0.4)) problems.push(`${slug} has ${own} items with a goal of their own, about ${Math.round(items * WITH_GOAL)} expected`);
    return problems;
}
