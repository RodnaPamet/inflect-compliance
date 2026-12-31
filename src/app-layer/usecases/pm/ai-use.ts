/**
 * How much AI the module used here, for its Owners and Admins, and the news that a
 * month's amount is nearly used up (Islestone module 8.1c). The count and the limit are
 * the Platform's (`usecases/module-ai-use.ts`); this says who reads them, names the
 * projects the reader sees, and knows whom to tell.
 *
 *   - **The page** is read under `pm_admin.view`. An Admin does not see every private
 *     project, so what agents used on the items of one they do not see is in the line of
 *     the other projects: a number, with no name and no word of how many they are.
 *   - **The news** goes to those who may change the module's settings, once a month, when
 *     a run ended or a question was answered. There is no amount for anybody today, so
 *     nobody is told anything, and asking costs no query.
 */
import { notifyModuleAiNearLimit } from '@/app-layer/notifications/module-ai-use';
import { resolveTenantSlugForLinks, tenantPageLink } from '@/app-layer/notifications/tenant-link';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import type { RequestContext } from '@/app-layer/types';
import { readModuleAiStanding, readModuleAiUse, type ModuleAiUseRow } from '@/app-layer/usecases/module-ai-use';
import { failureCode } from '@/lib/errors/failure-code';
import { MODULE_NAMES } from '@/lib/modules/gate';
import { logger } from '@/lib/observability/logger';
import { AI_USE_PROJECTS, type AiUseData, type AiUseMonth, type AiUsePart, type AiUseProject } from '@/lib/pm/ai-use/types';
import { runInPmReadContext } from '@/lib/pm/db-context';

import { assertPm } from './policy';

const sum = (rows: readonly AiUsePart[]): AiUsePart => rows.reduce((a, b) => ({ count: a.count + b.count, tokens: a.tokens + b.tokens }), { count: 0, tokens: 0 });

function monthOf(month: string, rows: readonly ModuleAiUseRow[], named: ReadonlyMap<string, Pick<AiUseProject, 'name' | 'keyPrefix' | 'isPrivate'>>): AiUseMonth {
    const mine = rows.filter((r) => r.month === month);
    const runs = mine.filter((r) => r.kind === 'RUNS').sort((a, b) => b.tokens - a.tokens);
    const projects: AiUseProject[] = [];
    const others: AiUsePart[] = [];
    for (const { groupId, count, tokens } of runs) {
        const project = groupId === null ? undefined : named.get(groupId);
        if (project && projects.length < AI_USE_PROJECTS) projects.push({ id: groupId!, ...project, count, tokens });
        else others.push({ count, tokens });
    }
    const answers = sum(mine.filter((r) => r.kind === 'ANSWERS'));
    return { month, tokens: sum(mine).tokens, runs: sum(runs), answers, projects, otherProjects: others.length > 0 ? sum(others) : null };
}

/** This month and those before it, by kind and by project, and the month against its limit where there is one. */
export async function getAiUse(ctx: RequestContext, now: Date = new Date()): Promise<AiUseData> {
    await assertPm(ctx, ['pm_admin', 'view'], 'ModuleAiUse', ctx.tenantId);
    const months = await runInPmReadContext(ctx, async (db) => {
        const { months: told, rows } = await readModuleAiUse(db, ctx, 'PM', now);
        const ids = [...new Set(rows.flatMap((r) => r.groupId ?? []))];
        const seen = await ProjectRepository.visibleByIds(db, ctx, await visibleProjects(ctx, db), ids);
        const named = new Map(seen.map((p) => [p.id, { name: p.name, keyPrefix: p.keyPrefix, isPrivate: p.isPrivate }]));
        return told.map((start) => monthOf(start.toISOString().slice(0, 7), rows, named));
    });
    const limit = await readModuleAiStanding(ctx, 'PM', now);
    return { months, limit: limit && { ...limit, renewsAt: limit.renewsAt.toISOString() } };
}

/** How many of those who look after the module's settings hear of a month that is nearly used up. */
const LOOKING_AFTER_TOLD = 50;

/**
 * Tell those who look after the module that most of the month's amount is used, once a
 * month each. After what used it, and never in its way: a failure here is a line in the
 * log. A workspace is told when it uses the module's AI itself; one that does not has
 * nothing to change.
 */
export async function tellOfAiUse(ctx: RequestContext, now: Date = new Date()): Promise<void> {
    try {
        const month = await readModuleAiStanding(ctx, 'PM', now);
        if (month === null || month.standing === 'FREE') return;
        const { userIds, linkUrl } = await runInPmReadContext(ctx, async (db) => ({
            userIds: await PmMemberRepository.holdersOf(db, ctx, null, (p) => p.pm_admin.manage, LOOKING_AFTER_TOLD),
            linkUrl: tenantPageLink(await resolveTenantSlugForLinks(db, ctx), '/admin/pm/ai-use'),
        }));
        await notifyModuleAiNearLimit({ tenantId: ctx.tenantId, userIds, module: 'PM', moduleName: MODULE_NAMES.PM, renewsAt: month.renewsAt, linkUrl });
    } catch (err) {
        logger.warn('nobody could be told of a month of AI that is nearly used up', { component: 'pm-ai-use', tenantId: ctx.tenantId, error: failureCode(err) });
    }
}
