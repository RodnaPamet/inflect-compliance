/**
 * The server half of the monthly token budget: read the ceiling, sum the
 * month's spend, and refuse a run at the door.
 *
 * Split from `monthly-budget.ts` so that module stays pure and free of server
 * imports — the same split `agent-driver.ts` / `agent-driver-policy.ts` carries,
 * and for the same reason: the decision is worth testing without a database.
 *
 * ## Why the run's bound is the ENGINE ceiling and not a card-narrowed one
 *
 * Checked rather than assumed. Since 2026-12-18 a card CAN narrow `TOKENS`
 * (`maxTokensPerRun`), but only downward: its top rung is the engine's own
 * cap, so `resolveRunCaps(card).TOKENS.limit <= ENGINE_RUN_CAPS.TOKENS` for
 * every card. Reserving the engine ceiling therefore never UNDERSTATES a run's
 * worst case. It can overstate it for a narrowed agent, which refuses a run a
 * little earlier than the budget strictly requires: the safe direction, and
 * not worth a card read before anything else is known. The exact check, later,
 * counts the run at its own cap.
 * `tests/unit/agent-monthly-budget.test.ts` asserts the inequality, so a card
 * that could ever RAISE the ceiling fails there rather than letting a run spend
 * past the budget this check reserved.
 */
import prisma from '@/lib/prisma';
import { logger } from '@/lib/observability/logger';
import { runInTenantContext } from '@/lib/db/rls-middleware';
import { badRequest, forbidden, type AppError } from '@/lib/errors/types';
import { assertAgentGovernanceAdmin } from '@/app-layer/policies/agent-governance.policies';
import { appendAuditEntry } from '@/lib/audit';
import type { RequestContext } from '@/app-layer/types';

import type { BudgetUse } from './run-budgets';
import { ENGINE_RUN_CAPS } from './run-caps';
import {
    evaluateMonthlyBudget,
    monthStartUtc,
    monthlyBudgetSettingRefusal,
    MONTHLY_BUDGET_SETTING_MESSAGE,
    type MonthlyBudgetVerdict,
} from './monthly-budget';

/**
 * Sum the tokens this tenant's runs have already charged this UTC month.
 *
 * EXPORTED for the governance pack, which reports spend-against-budget for a
 * tenant that has configured no budget at all. `evaluateMonthlyBudgetForRun`
 * short-circuits before this sum in that case — correctly, on the run-start hot
 * path — and returns `spentThisMonth: 0`, which is the right answer to "does
 * the budget refuse this run" and a FALSE ZERO as a reported figure.
 *
 * Reads through `runInTenantContext`, so the sum is RLS-scoped like every other
 * tenant read — a budget computed with the tenant filter applied only in the
 * WHERE clause would be one `app_user` misconfiguration away from summing the
 * whole table.
 *
 * `costTokens` is `@default(0)` and non-null, so a run that has charged nothing
 * contributes zero rather than dropping out of the sum.
 */
export async function spentThisMonth(ctx: RequestContext, now: Date): Promise<number> {
    const since = monthStartUtc(now);
    const agg = await runInTenantContext(ctx, (tx) =>
        tx.workflowRun.aggregate({
            _sum: { costTokens: true },
            where: { tenantId: ctx.tenantId, startedAt: { gte: since } },
        }),
    );
    return agg._sum.costTokens ?? 0;
}

/**
 * Evaluate the budget for one prospective run. Never throws — the enforcing
 * wrapper is `assertWithinMonthlyBudget`.
 *
 * The `evaluate` / `assert` split is the one `agent-registration-gate.ts` draws,
 * and it exists so an operator surface can REPORT a tenant's headroom without a
 * refusal as a side effect.
 *
 * A failed settings read resolves to NO BUDGET (allowed) and logs at WARN. That
 * is the same direction as the column's own NULL: this bounds something already
 * authorised, so an unreadable row must not become an outage. The log line is
 * what keeps that from being silent.
 */
export async function evaluateMonthlyBudgetForRun(
    ctx: RequestContext,
    now: Date = new Date(),
): Promise<MonthlyBudgetVerdict> {
    let budgetTokens: number | null = null;
    try {
        const row = await prisma.tenantSecuritySettings.findUnique({
            where: { tenantId: ctx.tenantId },
            select: { agentMonthlyTokenBudget: true },
        });
        budgetTokens = row?.agentMonthlyTokenBudget ?? null;
    } catch (err) {
        logger.warn('monthly-budget: settings read failed, treating as no budget', {
            tenantId: ctx.tenantId,
            requestId: ctx.requestId,
            error: err instanceof Error ? err.message : String(err),
        });
        return evaluateMonthlyBudget({
            budgetTokens: null,
            spentThisMonth: 0,
            runTokenCap: ENGINE_RUN_CAPS.TOKENS,
        });
    }

    // Short-circuit BEFORE the aggregate. With no budget configured the sum
    // cannot change the answer, so reading it would be an aggregate over every
    // run this tenant started this month, on the hot path of every run start,
    // for every tenant that has not opted in — which is all of them today.
    if (budgetTokens === null) {
        return evaluateMonthlyBudget({
            budgetTokens: null,
            spentThisMonth: 0,
            runTokenCap: ENGINE_RUN_CAPS.TOKENS,
        });
    }

    return evaluateMonthlyBudget({
        budgetTokens,
        spentThisMonth: await spentThisMonth(ctx, now),
        runTokenCap: ENGINE_RUN_CAPS.TOKENS,
    });
}

/**
 * The refusal, in words for whoever asked for the run: what is used up, when it
 * starts again or what to do. `held` is what the workspace's other live runs may
 * still use, 0 where nobody counted it. The code travels as the `reason`.
 *
 * TWO CODES, BECAUSE ONLY ONE OF THEM PASSES. Where the run would fit beside what is
 * used, only what the open runs hold is in its way, and they give back what they do not
 * use when they end: HELD, and whoever may wait does (a rule's run, a module's). EXCEEDED
 * stays so until the month ends or somebody raises the budget.
 */
export function overWorkspaceBudget(budgetTokens: number, { used, held }: BudgetUse, runTokenCap: number): AppError {
    const details = { reason: 'MONTHLY_TOKEN_BUDGET_EXCEEDED' };
    if (budgetTokens === 0) {
        return forbidden('No agent run can start in this workspace, because its monthly token budget is set to 0. An administrator can change it on the Agents page.', details);
    }
    const passes = used + runTokenCap <= budgetTokens;
    return forbidden(
        passes
            ? `The agents of this workspace have used ${used} of their ${budgetTokens} tokens for this month, and runs that are still open may use ${held} more, which leaves too little for another run. Try again when one has ended, or ask an administrator to raise the budget on the Agents page.`
            : `The agents of this workspace have used ${used} of their ${budgetTokens} tokens for this month, which leaves too little for another run. The budget starts again on the first day of next month (UTC), and an administrator can raise it on the Agents page.`,
        passes ? { reason: 'MONTHLY_TOKEN_BUDGET_HELD' } : details,
    );
}

/**
 * The EARLY check, at the door. Throws a typed `forbidden`.
 *
 * It is cheap and refuses most starts over a budget before any work is done, but
 * it is not exact: `spentThisMonth` is read outside any lock and knows only what
 * is RECORDED, and a run that works, or waits for a person for days, records
 * what it uses as it goes. Until launch gate H7 it was the only check, so every
 * start made while earlier runs were live read the same sum and passed, one at a
 * time as well as together.
 *
 * What holds the workspace to its number is `assertWithinWorkspaceBudget`
 * (`run-budgets-policy.ts`), in the transaction that creates the run and under
 * the workspace's start lock: what the month's runs used and what the live ones
 * may still use, this one with them. It is asked for the budget this answers.
 */
export async function assertWithinMonthlyBudget(
    ctx: RequestContext,
    now: Date = new Date(),
): Promise<MonthlyBudgetVerdict> {
    const verdict = await evaluateMonthlyBudgetForRun(ctx, now);
    if (!verdict.allowed) {
        logger.warn('monthly-budget: run refused at the door', {
            tenantId: ctx.tenantId,
            requestId: ctx.requestId,
            spentThisMonth: verdict.spentThisMonth,
            budgetTokens: verdict.budgetTokens,
            runTokenCap: verdict.runTokenCap,
        });
        throw overWorkspaceBudget(verdict.budgetTokens ?? 0, { used: verdict.spentThisMonth, held: 0 }, verdict.runTokenCap);
    }
    return verdict;
}

/** The tenant's stored budget, or null for "no budget configured". */
export async function readMonthlyTokenBudget(ctx: RequestContext): Promise<number | null> {
    const row = await prisma.tenantSecuritySettings.findUnique({
        where: { tenantId: ctx.tenantId },
        select: { agentMonthlyTokenBudget: true },
    });
    return row?.agentMonthlyTokenBudget ?? null;
}

/**
 * Set (or clear) the tenant's monthly token budget (#3777).
 *
 * The column had readers — this gate, the agentic reports, and inbound A2A,
 * which refuses `TENANT_CAPS_UNSET` until both caps are set (R13) — and no
 * writer. It is set beside the concurrency cap, under the same key, by the
 * owner's decision on #3777, and in the same shape as `setConcurrencyCap`:
 *
 *   • `null` CLEARS the budget, which is unlimited; `0` refuses every run. Two
 *     different instructions, kept apart.
 *   • A value the gate would read as "refuse every run" while it looks like a
 *     budget is refused here, with the reason (`monthlyBudgetSettingRefusal`).
 *   • Upserts, because `TenantSecuritySettings` is created lazily.
 *   • AUDITED with both values: lowering a budget can stop a tenant's agents
 *     and raising one admits more spend, and "from what" is the first question
 *     an incident review asks.
 */
export async function setMonthlyTokenBudget(
    ctx: RequestContext,
    budget: number | null,
): Promise<{ budget: number | null }> {
    assertAgentGovernanceAdmin(ctx, 'agent_registry');
    if (monthlyBudgetSettingRefusal(budget) !== null) throw badRequest(MONTHLY_BUDGET_SETTING_MESSAGE);
    const previous = await readMonthlyTokenBudget(ctx);

    await prisma.tenantSecuritySettings.upsert({
        where: { tenantId: ctx.tenantId },
        create: { tenantId: ctx.tenantId, agentMonthlyTokenBudget: budget },
        update: { agentMonthlyTokenBudget: budget },
    });

    await appendAuditEntry({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        action: 'AGENT_MONTHLY_TOKEN_BUDGET_SET',
        entity: 'TenantSecuritySettings',
        entityId: ctx.tenantId,
        requestId: ctx.requestId,
        detailsJson: { previousBudget: previous, budget },
    });
    return { budget };
}
