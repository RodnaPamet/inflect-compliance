/**
 * WHAT A MODULE'S AI CAME TO, month by month (Islestone module 8.1c; owner
 * decision 853 (c)): one count, from rows that are there for reasons of their own.
 *
 * Two things a module does ask a model, and each already leaves its tokens:
 *
 *   - RUNS, an agent's run that the module started (`startModuleAgentRun`): the
 *     run's `costTokens`, found through `ModuleAgentRun`, which names the module and
 *     the group it was started for. A run counts wholly in the UTC month it STARTED
 *     in, as in every other budget (`run-budgets.ts`).
 *   - ANSWERS, a question put through the one door (`usecases/module-answers.ts`): one
 *     row of the decision log for each call that was made, whatever came of it, named
 *     `module-answer:<module>-<question>`.
 *
 * NOTHING IS WRITTEN FOR THIS, so there is no second meter that could disagree with
 * the budgets, and it is numbers alone: no text, no person, no record.
 *
 * WHAT IS NOT IN IT, because nothing says it was the module's: the assistant's turns
 * (they are the workspace's, under the assistant's own daily number, and no row says
 * which module one read), and a run somebody started on the agents' own pages or on a
 * schedule, whatever tools it was given. The workspace's agent budget counts those runs.
 * The module's search by meaning asks a model of this deployment's own, for nothing.
 *
 * HOW FAR BACK: a closed `ModuleAgentRun` goes after ninety days, and the run it named
 * stays without its module. So a month is told only while no row of it can have gone
 * (`countedMonths`): always this one and the one before it, mostly one more. Half a
 * month shown as a whole one would be a wrong number, and nobody could tell.
 */
import { Prisma, type GrantedModule } from '@prisma/client';

import type { PrismaTx } from '@/lib/db/rls-middleware';
import { endSharedRead } from '@/lib/db/shared-read';
import { aiStandingOf, isAiMeasured, monthlyAiAllowance, type AiStanding } from '@/lib/billing/module-ai-allowance';
import { getBillingMode } from '@/lib/billing/billing-mode';
import { MODULE_AGENT_RUN_RETENTION_DAYS } from '@/lib/modules/agent-run-types';
import prisma from '@/lib/prisma';
import { readModuleSeatTerms } from '@/lib/server/module-grants.server';

import { monthStartUtc } from './monthly-budget';
import { REQUEST_BEFORE_RUN_MS, utc } from './run-budgets-policy';

export type ModuleAiKind = 'RUNS' | 'ANSWERS';

export interface ModuleAiUseRow {
    /** The UTC month, `YYYY-MM`. */
    readonly month: string;
    readonly kind: ModuleAiKind;
    /** What the module started the run for (its project); null for one it named none for, and for every answer. */
    readonly groupId: string | null;
    readonly count: number;
    readonly tokens: number;
}

/** The start of the month `n` months before the one that holds `now`. */
const monthsBefore = (now: Date, n: number): Date => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - n, 1));

/** The months that can be told whole, this one first, each by its start. */
export function countedMonths(now: Date): readonly Date[] {
    const kept = now.getTime() - MODULE_AGENT_RUN_RETENTION_DAYS * 86_400_000;
    const months = [monthStartUtc(now)];
    for (let n = 1; monthsBefore(now, n).getTime() >= kept; n++) months.push(monthsBefore(now, n));
    return months;
}

/** The start of the next month, when a used-up amount is whole again. */
export const nextMonth = (now: Date): Date => monthsBefore(now, -1);

/** Whose use: one workspace's, or that of every workspace of an organization. */
export type AiUseOf = { readonly tenantId: string } | { readonly organizationId: string };

/** From `since`, the start of a month, by month, kind and group. */
export async function moduleAiUse(db: PrismaTx | typeof prisma, whose: AiUseOf, module: GrantedModule, since: Date): Promise<ModuleAiUseRow[]> {
    const tenants = 'tenantId' in whose
        ? Prisma.sql`(${whose.tenantId})`
        // One deleted this month is in it too: what it used was used, and deleting it gives nothing back.
        : Prisma.sql`(SELECT t."id" FROM "Tenant" t WHERE t."organizationId" = ${whose.organizationId})`;
    return db.$queryRaw<ModuleAiUseRow[]>(Prisma.sql`
        SELECT to_char(r."startedAt", 'YYYY-MM') AS "month", 'RUNS' AS "kind", m."groupId",
               COUNT(*)::int AS "count", SUM(r."costTokens")::float8 AS "tokens"
          FROM "ModuleAgentRun" m
          JOIN "WorkflowRun" r ON r."id" = m."runId" AND r."tenantId" = m."tenantId"
         WHERE m."tenantId" IN ${tenants} AND m."module" = ${module}::"GrantedModule"
           AND m."createdAt" >= ${utc(new Date(since.getTime() - REQUEST_BEFORE_RUN_MS))}
           AND r."startedAt" >= ${utc(since)}
         GROUP BY 1, m."groupId"
        UNION ALL
        SELECT to_char(l."createdAt", 'YYYY-MM'), 'ANSWERS', NULL,
               COUNT(*)::int, SUM(COALESCE(l."tokensIn", 0) + COALESCE(l."tokensOut", 0))::float8
          FROM "AiDecisionLog" l
         WHERE l."tenantId" IN ${tenants} AND l."createdAt" >= ${utc(since)}
           AND starts_with(l."feature", ${`module-answer:${module.toLowerCase()}-`})
         GROUP BY 1`);
}

/** How this month stands against what the organization's seats include. */
export interface ModuleAiStanding {
    readonly used: number;
    readonly allowance: number;
    readonly standing: AiStanding;
    /** When a used-up amount is whole again. */
    readonly renewsAt: Date;
}

/**
 * This month against the amount, or `null` where there is no limit: today that is
 * everybody, and it is answered without a query (`isAiMeasured`).
 *
 * The seats are the organization's, so the amount is too, and what its other
 * workspaces used counts against it: as one number, which names none of them. Read
 * outside any lock on purpose. Two starts at the same moment may both pass at the
 * edge, and a month may end a little above its amount by the runs at work then;
 * neither is worth making every start of an organization wait for the others.
 */
export async function moduleAiStanding(tenantId: string, module: GrantedModule, now: Date = new Date()): Promise<ModuleAiStanding | null> {
    const mode = getBillingMode();
    if (!isAiMeasured(module, mode)) return null;
    // A screen asks this after a read of its own, in a request that carries several.
    await endSharedRead();
    const { organizationId } = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { organizationId: true } });
    if (organizationId === null) return null;
    const allowance = monthlyAiAllowance(module, (await readModuleSeatTerms(organizationId, module)).seats, mode);
    if (allowance === null) return null;
    const used = (await moduleAiUse(prisma, { organizationId }, module, monthStartUtc(now))).reduce((sum, row) => sum + row.tokens, 0);
    return { used, allowance, standing: aiStandingOf(used, allowance), renewsAt: nextMonth(now) };
}
