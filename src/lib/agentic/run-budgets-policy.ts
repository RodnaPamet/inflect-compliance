/**
 * The server half of the monthly token budgets a start is held to: the
 * workspace's, its agent's and its group's. The sums, the locks and the
 * refusals. The rules, and what each kind of run counts for, are in
 * `./run-budgets.ts`; the workspace's early check, its setting and its
 * refusal's words in `./monthly-budget-policy.ts`.
 *
 * The checks run INSIDE the transaction that creates the run, after its row
 * exists: the sum then counts the run being started like any other live one, at
 * its `tokenCap`, and a refusal rolls the row back, so a refused start leaves
 * nothing. The lock comes first and is held to the end of that transaction, so
 * of two starts for one agent (or one group) the second sums over the first's
 * committed row (READ COMMITTED: each statement sees what was committed before
 * it began).
 *
 * LOCK ORDER on the start path: the workspace's start lock
 * (`assertConcurrencyUnderLock`), the agent's, the group's. Every start takes
 * them in that order and nothing else takes them, so they cannot wait in a ring.
 *
 * COST. Without a budget nothing here runs: no lock and no sum. With one, the
 * sum reads one agent's or one group's runs of one month by an index
 * (`WorkflowRun(tenantId, agentId, startedAt)`,
 * `ModuleAgentRun(tenantId, groupId, createdAt)`), never the
 * workspace's history. The workspace's own reads its month's runs, as the check
 * at the door does.
 */
import { Prisma, type GrantedModule } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db/rls-middleware';
import { badRequest, forbidden } from '@/lib/errors/types';
import { logger } from '@/lib/observability/logger';
import prisma from '@/lib/prisma';

import { BUDGET_RUN_TOKEN_CEILING, MAX_MONTHLY_TOKEN_BUDGET, monthlyBudgetSettingRefusal, monthStartUtc } from './monthly-budget';
import { overWorkspaceBudget } from './monthly-budget-policy';
import { fitsMonthlyBudget, UNRECORDED_RUN_TOKEN_CAP, type BudgetUse } from './run-budgets';
import { LIVE_RUN_STATUSES } from './run-concurrency';

/** A group of one module's records, as the module names it. */
export interface RunGroup {
    module: GrantedModule;
    groupId: string;
}

/**
 * How long before its run a request may have been written, for the index of the
 * group's sum: `MODULE_RUN_START_GRACE_MS` is ten minutes, so a day is ample.
 * Which month a run counts in is its own `startedAt` alone.
 */
export const REQUEST_BEFORE_RUN_MS = 86_400_000;

/** A `timestamp` column holds UTC without saying so; a bound Date would be read in the session's zone. */
export const utc = (at: Date) => Prisma.sql`(${at.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;

const SUMS = Prisma.sql`
    COALESCE(SUM(r."costTokens"), 0)::float8 AS "used",
    COALESCE(SUM(GREATEST(COALESCE(r."tokenCap", ${UNRECORDED_RUN_TOKEN_CAP}::int) - r."costTokens", 0))
        FILTER (WHERE r."status"::text IN (${Prisma.join([...LIVE_RUN_STATUSES])})), 0)::float8 AS "held"`;

/**
 * Refuse a budget that cannot be stored, for the agent's and the group's
 * setters: the workspace's own bounds (`monthlyBudgetSettingRefusal`), so one
 * above 0 and below the ceiling of a run is refused here and not at every start.
 */
export function assertSettableRunBudget(budgetTokens: number | null): void {
    if (monthlyBudgetSettingRefusal(budgetTokens) === null) return;
    throw badRequest(
        `A monthly token budget is 0, for no runs, or a whole number from ${BUDGET_RUN_TOKEN_CEILING} to ${MAX_MONTHLY_TOKEN_BUDGET}. One below what a single run may use would refuse every run.`,
        { reason: 'MONTHLY_TOKEN_BUDGET_NOT_SETTABLE' },
    );
}

/** The agent's own monthly budget, `null` for none: one read by the primary key. */
export async function readAgentMonthlyBudget(tenantId: string, agentId: string): Promise<number | null> {
    const row = await prisma.registeredAgent.findFirst({ where: { id: agentId, tenantId }, select: { monthlyTokenBudget: true } });
    return row?.monthlyTokenBudget ?? null;
}

/** The workspace's runs that started this UTC month, by any agent or none. */
async function workspaceMonthlyUse(db: PrismaTx, tenantId: string, now: Date): Promise<BudgetUse> {
    const [use] = await db.$queryRaw<BudgetUse[]>(Prisma.sql`
        SELECT ${SUMS}
          FROM "WorkflowRun" r
         WHERE r."tenantId" = ${tenantId} AND r."startedAt" >= ${utc(monthStartUtc(now))}`);
    return use!;
}

/**
 * Hold the run just created to its workspace's budget; `null` is no budget. The
 * run is in the sum, at its `tokenCap`. It takes no lock: the caller holds the
 * workspace's start lock (`assertConcurrencyUnderLock`) from before the row was
 * written, so of two starts the second sums over the first's.
 */
export async function assertWithinWorkspaceBudget(
    db: PrismaTx,
    ctx: RequestContext,
    budgetTokens: number | null,
    run: { tokenCap: number; startedAt: Date },
): Promise<void> {
    if (budgetTokens === null) return;
    const use = await workspaceMonthlyUse(db, ctx.tenantId, run.startedAt);
    if (fitsMonthlyBudget(budgetTokens, use)) return;
    logger.warn('run-budgets: run refused under the start lock', { component: 'agentic', tenantId: ctx.tenantId, requestId: ctx.requestId, budget: 'WORKSPACE', used: use.used, held: use.held });
    throw overWorkspaceBudget(budgetTokens, { used: use.used, held: use.held - run.tokenCap }, run.tokenCap);
}

/** The agent's runs that started this UTC month, whoever or whatever started them. */
export async function agentMonthlyUse(db: PrismaTx, tenantId: string, agentId: string, now: Date): Promise<BudgetUse> {
    const [use] = await db.$queryRaw<BudgetUse[]>(Prisma.sql`
        SELECT ${SUMS}
          FROM "WorkflowRun" r
         WHERE r."tenantId" = ${tenantId} AND r."agentId" = ${agentId} AND r."startedAt" >= ${utc(monthStartUtc(now))}`);
    return use!;
}

/** The runs a module started for this group this UTC month, by whatever agent. */
export async function groupMonthlyUse(db: PrismaTx, tenantId: string, group: RunGroup, now: Date): Promise<BudgetUse> {
    const since = monthStartUtc(now);
    const [use] = await db.$queryRaw<BudgetUse[]>(Prisma.sql`
        SELECT ${SUMS}
          FROM "ModuleAgentRun" m
          JOIN "WorkflowRun" r ON r."id" = m."runId" AND r."tenantId" = m."tenantId"
         WHERE m."tenantId" = ${tenantId} AND m."module" = ${group.module}::"GrantedModule" AND m."groupId" = ${group.groupId}
           AND m."createdAt" >= ${utc(new Date(since.getTime() - REQUEST_BEFORE_RUN_MS))}
           AND r."startedAt" >= ${utc(since)}`);
    return use!;
}

/** Namespaced, for the reason `assertConcurrencyUnderLock` gives: the audit trail locks on the bare tenant id. */
async function lockBudget(db: PrismaTx, key: string): Promise<void> {
    await db.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(hashtext($1))`, `agent-run-budget:${key}`);
}

/**
 * Hold the run just created to its agent's budget; `null` is no budget. The
 * run is in the sum. Throws, and with it the run goes. `startedAt` is the run's
 * own, so at the month's edge it is held to the month it counts in.
 */
export async function assertWithinAgentBudget(
    db: PrismaTx,
    ctx: RequestContext,
    agentId: string,
    budgetTokens: number | null,
    startedAt: Date,
): Promise<void> {
    if (budgetTokens === null) return;
    await lockBudget(db, `agent:${ctx.tenantId}:${agentId}`);
    const use = await agentMonthlyUse(db, ctx.tenantId, agentId, startedAt);
    if (fitsMonthlyBudget(budgetTokens, use)) return;
    logger.warn('run-budgets: run refused under the budget lock', { component: 'agentic', tenantId: ctx.tenantId, requestId: ctx.requestId, budget: 'AGENT', used: use.used, held: use.held });
    throw forbidden(
        `This agent's budget for the month is ${budgetTokens} tokens. Its runs have used ${use.used}, and those still open, with this one, may use ${use.held} more.`,
        { reason: 'AGENT_MONTHLY_TOKEN_BUDGET_EXCEEDED' },
    );
}

/** The same for the group a module's run was asked for; its request must name the run by now. */
export async function assertWithinGroupBudget(
    db: PrismaTx,
    ctx: RequestContext,
    group: RunGroup,
    budgetTokens: number | null,
    startedAt: Date,
): Promise<void> {
    if (budgetTokens === null) return;
    await lockBudget(db, `group:${ctx.tenantId}:${group.module}:${group.groupId}`);
    const use = await groupMonthlyUse(db, ctx.tenantId, group, startedAt);
    if (fitsMonthlyBudget(budgetTokens, use)) return;
    logger.warn('run-budgets: run refused under the budget lock', { component: 'agentic', tenantId: ctx.tenantId, requestId: ctx.requestId, budget: 'GROUP', used: use.used, held: use.held });
    throw forbidden(
        `The monthly token budget of what this run was started for is ${budgetTokens} tokens. Its runs have used ${use.used}, and those still open, with this one, may use ${use.held} more.`,
        { reason: 'GROUP_MONTHLY_TOKEN_BUDGET_EXCEEDED' },
    );
}
