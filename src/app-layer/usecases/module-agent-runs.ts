/**
 * The one way a module starts an agent's run and stops it (Islestone module
 * 6.3c; U25). See `src/lib/modules/agent-run-types.ts`.
 *
 * The request's row (`ModuleAgentRun`) is written first and is given its run in
 * the transaction that creates the run (`withRunRow` of `startWorkflowRun`). So
 * a request has one run or none: two calls with one id race for that write and
 * the loser's run is never created, a request closed in the meantime starts
 * nothing, and there is no run that nothing names.
 *
 * The run works under the authority the person `asUserId` holds NOW, bound to
 * the agent, on the profile key of the DELEGATION trigger. Who may ask for it,
 * and who may stop it, is the module's own rule: by the time it calls here it
 * has decided. How the run ended is handed back by the job
 * `module-agent-run-results` (`./module-agent-run-results.ts`, apart because it
 * imports the modules' handlers, which import this).
 */
import { Prisma } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { PROFILE_DELEGATION_INPUT_KEY, profileRunKey } from '@/lib/agentic/agent-profile';
import { readBreakerLatch } from '@/lib/agentic/circuit-breaker-store';
import { stoppedAtGuard } from '@/lib/agentic/drivers/run-settlement';
import { RESIDENCY_SELECT, residencyTermsFrom } from '@/lib/agentic/flue/model-selection';
import { resolveKillState } from '@/lib/agentic/kill-switch';
import { moduleAiStanding } from '@/lib/agentic/module-ai-use';
import { assertSettableRunBudget, assertWithinGroupBudget, groupMonthlyUse } from '@/lib/agentic/run-budgets-policy';
import { AppError, badRequest } from '@/lib/errors/types';
import {
    MODULE_RUN_TEXT_MAX,
    type ModuleRunGroup,
    type ModuleRunRefusal,
    type ModuleRunRequest,
    type ModuleRunStanding,
    type ModuleRunStart,
    type ModuleRunState,
    type ModuleRunUse,
} from '@/lib/modules/agent-run-types';
import { logger } from '@/lib/observability/logger';

import { resolveMemberContext } from '../context-system';

/** How long a request may wait for its run before it is handed back as one that never started. */
export const MODULE_RUN_START_GRACE_MS = 10 * 60_000;

/**
 * The engine's refusals, by the `reason` each error carries, in a module's
 * words. One that is not here is OTHER, and the log names it.
 */
const REFUSAL_OF_REASON: Readonly<Record<string, ModuleRunRefusal>> = {
    AGENT_RUN_CAP_REACHED: 'BUSY',
    MONTHLY_TOKEN_BUDGET_HELD: 'BUSY',
    MONTHLY_TOKEN_BUDGET_EXCEEDED: 'BUDGET',
    AGENT_MONTHLY_TOKEN_BUDGET_EXCEEDED: 'AGENT_BUDGET',
    GROUP_MONTHLY_TOKEN_BUDGET_EXCEEDED: 'GROUP_BUDGET',
    AI_GUARD_BLOCKED: 'TEXT_REFUSED',
    AI_GUARD_REVIEW_REQUIRED: 'TEXT_REFUSED',
    PROFILES_DISABLED: 'NOT_RUNNABLE',
    AGENT_NOT_VOUCHED: 'NOT_RUNNABLE',
    SKILL_NOT_MOUNTABLE: 'NOT_RUNNABLE',
    SKILL_PAUSED: 'NOT_RUNNABLE',
    IDENTITY_DISABLED: 'NOT_RUNNABLE',
    IDENTITY_DELETED: 'NOT_RUNNABLE',
    IDENTITY_UNREADABLE: 'NOT_RUNNABLE',
    CONNECTION_UNAVAILABLE: 'NOT_RUNNABLE',
};

function refusalOf(err: AppError): { refusal: ModuleRunRefusal; code: string } {
    const reason = (err.details as { reason?: unknown } | undefined)?.reason;
    const code = typeof reason === 'string' && /^[A-Z][A-Z0-9_]{1,80}$/.test(reason) ? reason : err.code;
    // Every refusal of the profile itself (its trigger, its version, its engine).
    const refusal = REFUSAL_OF_REASON[code] ?? (code.startsWith('PROFILE_') ? 'NOT_RUNNABLE' : 'OTHER');
    return { refusal, code };
}

/** The request was answered by another call while this one was starting its run. Rolls that run back; never leaves this file. */
class RequestNoLongerOpen extends Error {}

type RequestRow = { module: string; subjectId: string; agentId: string; asUserId: string; runId: string | null; runEndedAt: Date | null };

function readRequest(ctx: RequestContext, id: string): Promise<RequestRow | null> {
    return runInTenantContext(ctx, (db) =>
        db.moduleAgentRun.findFirst({
            where: { id, tenantId: ctx.tenantId },
            select: { module: true, subjectId: true, agentId: true, asUserId: true, runId: true, runEndedAt: true },
        }),
    );
}

/**
 * Does the workspace keep its AI inside the deployment? Both engines that run a
 * profile send what they read to Anthropic, and refuse such a workspace in their
 * own first step (`tool-runner/client.ts`, `managed-agents/driver.ts`): by then
 * there is a run, and all a person hears is that it failed. Asked here, no run
 * is made and the record says why. An engine that serves such a workspace AND
 * runs profiles would have to be asked instead (`runsProfiles`).
 */
async function keepsItsAiInside(ctx: RequestContext): Promise<boolean> {
    const settings = await runInTenantContext(ctx, (db) =>
        db.tenantSecuritySettings.findUnique({ where: { tenantId: ctx.tenantId }, select: RESIDENCY_SELECT }),
    );
    return residencyTermsFrom(settings).residency === 'LOCAL_ONLY';
}

/** The agent's profile key for a delegation, when the agent may run at all now; `null` when it may not. */
async function delegationKeyOf(ctx: RequestContext, agentId: string): Promise<string | null> {
    const { tenantId } = ctx;
    const found = await runInTenantContext(ctx, async (db) => {
        const agent = await db.registeredAgent.findFirst({ where: { id: agentId, tenantId, deletedAt: null }, select: { status: true } });
        if (agent?.status !== 'ACTIVE') return null;
        const profile = await db.agentProfile.findFirst({ where: { tenantId, agentId }, select: { id: true, currentApprovedVersion: true } });
        if (!profile || profile.currentApprovedVersion === null) return null;
        const version = await db.agentProfileVersion.findFirst({
            where: { tenantId, profileId: profile.id, version: profile.currentApprovedVersion },
            select: { allowedTriggers: true },
        });
        if (!version?.allowedTriggers.includes('DELEGATION')) return null;
        return profileRunKey(profile.id, profile.currentApprovedVersion, { delegation: true });
    });
    if (found === null) return null;
    if (await resolveKillState(tenantId, agentId)) return null;
    if ((await readBreakerLatch(tenantId, agentId))?.state === 'OPEN') return null;
    return found;
}

/** Start the run a module asked for, or say why not. Outside any transaction; the same `id` twice is one run. */
export async function startModuleAgentRun(ctx: RequestContext, request: ModuleRunRequest): Promise<ModuleRunStart> {
    const { id, module, subjectId, agentId, asUserId, text, group } = request;
    const { tenantId } = ctx;
    if (text.trim() === '' || text.length > MODULE_RUN_TEXT_MAX) {
        throw badRequest(`module_agent_run_text: a run is started with 1 to ${MODULE_RUN_TEXT_MAX} characters.`);
    }
    const refuse = (refusal: ModuleRunRefusal, code: string): ModuleRunStart => {
        logger.info('module agent run refused', { component: 'module-agent-runs', tenantId, module, requestId: id, agentId, refusal, code });
        if (refusal === 'OTHER') logger.warn('module agent run refused for a reason no module knows', { component: 'module-agent-runs', requestId: id, code });
        return code === 'AGENT_RUN_CAP_REACHED' ? { started: false, refusal, noPlace: true } : { started: false, refusal };
    };

    /** What an earlier or a concurrent call with this id came to; `null` when it is still open. */
    const answered = (row: RequestRow | null): ModuleRunStart | null => {
        if (row === null) return null;
        if (row.module !== module || row.subjectId !== subjectId || row.agentId !== agentId || row.asUserId !== asUserId) {
            throw badRequest('module_agent_run_id: this id was already used for another request.');
        }
        if (row.runId !== null) return { started: true, runId: row.runId };
        return row.runEndedAt === null ? null : refuse('OTHER', 'CLOSED_WITHOUT_A_RUN');
    };
    const earlier = answered(await readRequest(ctx, id));
    if (earlier) return earlier;
    /** Refused, and the record free for another request; unless a concurrent call had its run by then. */
    const release = async (refusal: ModuleRunRefusal, code: string): Promise<ModuleRunStart> => {
        const gone = await runInTenantContext(ctx, (db) =>
            db.moduleAgentRun.deleteMany({ where: { id, tenantId, runId: null, runEndedAt: null } }),
        );
        const other = gone.count > 0 ? null : answered(await readRequest(ctx, id));
        return other ?? refuse(refusal, code);
    };

    // The person as they are now. Write authority is the engine's own rule for
    // starting a run, asked here so that it reads as theirs and not as OTHER.
    const member = await resolveMemberContext({ tenantId, userId: asUserId, job: 'module-agent-run', discriminator: id });
    if (!member) return release('NOT_ALLOWED', 'NOT_AN_ACTIVE_MEMBER');
    if (!member.permissions.canWrite) return release('NOT_ALLOWED', 'NO_WRITE_AUTHORITY');
    if (!member.heldModules?.includes(module)) return release('NOT_ALLOWED', 'MODULE_NOT_HELD');

    if (await keepsItsAiInside(ctx)) return release('NOT_RUNNABLE', 'WORKSPACE_KEEPS_ITS_AI_INSIDE');
    const key = await delegationKeyOf(ctx, agentId);
    if (key === null) return release('NOT_RUNNABLE', 'AGENT_OR_VERSION_NOT_RUNNABLE');
    // After what would refuse it next month too. A run at work is never asked: only a start is (8.1c).
    if ((await moduleAiStanding(tenantId, module))?.standing === 'USED_UP') return release('MODULE_ALLOWANCE', 'MODULE_AI_USED_UP');

    const now = new Date();
    const written = await runInTenantContext(ctx, (db) =>
        db.moduleAgentRun.createMany({
            data: [{ id, tenantId, module, subjectId, agentId, asUserId, createdAt: now, nextAttemptAt: new Date(now.getTime() + MODULE_RUN_START_GRACE_MS) }],
            // The id, and one open request per record: both are the database's to say.
            skipDuplicates: true,
        }),
    );
    if (written.count === 0) {
        const row = await readRequest(ctx, id);
        if (row === null) return refuse('BUSY', 'SUBJECT_HAS_AN_OPEN_RUN');
        const other = answered(row);
        if (other) return other;
        // Open and without a run: another call is starting it now, or one died
        // before it could. Either way this one may try; one of them gets it.
    }

    // Dynamic: the engine reaches the modules' tools, which reach this file.
    const { startWorkflowRun } = await import('./workflow-runs');
    try {
        const { runId } = await startWorkflowRun({ ...member, agentId }, key, { [PROFILE_DELEGATION_INPUT_KEY]: text }, {
            profileTrigger: 'DELEGATION',
            withRunRow: async (db, created, startedAt) => {
                const named = await db.moduleAgentRun.updateMany({
                    where: { id, tenantId, runId: null, runEndedAt: null },
                    data: { runId: created, nextAttemptAt: null, groupId: group?.id ?? null },
                });
                if (named.count === 0) throw new RequestNoLongerOpen();
                // After it, so the group's sum counts this run with the others.
                if (group) await assertWithinGroupBudget(db, ctx, { module, groupId: group.id }, group.monthlyTokenBudget, startedAt);
            },
        });
        return { started: true, runId };
    } catch (err) {
        if (err instanceof RequestNoLongerOpen) {
            return answered(await readRequest(ctx, id)) ?? refuse('OTHER', 'REQUEST_WITHDRAWN');
        }
        // Not a refusal: the engine broke. The row stays, so the module may ask
        // again with the same id, and is told FAILED if nobody does.
        if (!(err instanceof AppError)) throw err;
        const { refusal, code } = refusalOf(err);
        return release(refusal, code);
    }
}

/** Stop these requests' runs where they still work, in the name of whoever asks. A run that ended is left as it is. */
export async function stopModuleAgentRuns(ctx: RequestContext, ids: readonly string[]): Promise<void> {
    const wanted = [...new Set(ids)];
    if (wanted.length === 0) return;
    const { tenantId } = ctx;
    const now = new Date();
    const live = await runInTenantContext(ctx, async (db) => {
        // Never started: closed, so a call still starting it creates no run. The
        // module withdrew it, so there is no result to hand it either.
        await db.moduleAgentRun.updateMany({
            where: { tenantId, id: { in: wanted }, runId: null, runEndedAt: null },
            data: { runEndedAt: now, nextAttemptAt: null, closedAt: now, closedAs: 'STOPPED' },
        });
        // After it: a request given its run just now was passed over above and is found here.
        return db.moduleAgentRun.findMany({
            where: { tenantId, id: { in: wanted }, runId: { not: null }, runEndedAt: null },
            select: { id: true, runId: true },
            take: wanted.length,
        });
    });
    if (live.length === 0) return;

    const { stopRunForModule } = await import('./workflow-runs');
    const failures: unknown[] = [];
    for (const { id, runId } of live) {
        try {
            await stopRunForModule(ctx, runId!);
        } catch (err) {
            // It settled first: that is what was asked for. Anything else is told
            // once every other run has had its stop.
            if ((await readRequest(ctx, id))?.runEndedAt == null) failures.push(err);
        }
    }
    if (failures.length > 0) throw failures[0];
}

const STATE_OF_RUN: Readonly<Record<string, ModuleRunState>> = {
    RUNNING: 'WORKING',
    AWAITING_APPROVAL: 'WAITING_FOR_APPROVAL',
    PAUSED: 'PAUSED',
};

/**
 * AWAITING_APPROVAL says two things: a step waits for a person's yes, or the content
 * guard stopped the run. A run that went on after such a stop keeps its message, so a
 * deferral that waits now is asked first.
 */
function stateOf({ status, errorMessage, deferrals }: { status: string; errorMessage: string | null; deferrals: readonly unknown[] }): ModuleRunState {
    if (status === 'AWAITING_APPROVAL' && deferrals.length === 0 && stoppedAtGuard(errorMessage)) return 'HELD_BY_GUARD';
    return STATE_OF_RUN[status] ?? 'ENDED';
}

/**
 * Where these requests' runs stand, by the request's id. One never started is
 * absent: refused, or closed before it had a run. `untold` says that a run is over
 * and its result is still to be brought, `heldAt` when the guard stopped one. In the
 * caller's transaction.
 */
export async function readModuleAgentRuns(db: PrismaTx, ctx: RequestContext, ids: readonly string[]): Promise<Map<string, ModuleRunStanding>> {
    const wanted = [...new Set(ids)];
    if (wanted.length === 0) return new Map();
    const rows = await db.moduleAgentRun.findMany({
        where: { tenantId: ctx.tenantId, id: { in: wanted }, OR: [{ runId: { not: null } }, { runEndedAt: null }] },
        select: {
            id: true, runId: true, closedAt: true,
            run: { select: { status: true, errorMessage: true, updatedAt: true, deferrals: { where: { status: 'WAITING' }, select: { id: true }, take: 1 } } },
        },
        take: wanted.length,
    });
    return new Map(
        rows.map((r) => {
            const state = r.run === null ? 'STARTING' : stateOf(r.run);
            return [r.id, {
                runId: r.runId, state,
                ...(state === 'ENDED' && r.closedAt === null ? { untold: true as const } : {}),
                ...(state === 'HELD_BY_GUARD' && r.run ? { heldAt: r.run.updatedAt } : {}),
            }];
        }),
    );
}

/** Refuse a budget the engine could not hold a group's runs to (400), before the module stores it. */
export function assertSettableModuleGroupBudget(monthlyTokenBudget: ModuleRunGroup['monthlyTokenBudget']): void {
    assertSettableRunBudget(monthlyTokenBudget);
}

/** What the runs a module started for one of its groups come to this month (UTC). In the caller's transaction. */
export function readModuleGroupRunUse(db: PrismaTx, ctx: RequestContext, module: ModuleRunRequest['module'], groupId: string, now: Date = new Date()): Promise<ModuleRunUse> {
    return groupMonthlyUse(db, ctx.tenantId, { module, groupId }, now);
}

/**
 * The tokens the runs about these records have used, by the record's id; one
 * without a run is absent. Requests are deleted by age
 * (`MODULE_AGENT_RUN_RETENTION_DAYS`), so a record's older runs count no more:
 * the module asks only about records younger than that. In the caller's
 * transaction.
 */
export async function readModuleSubjectRunTokens(
    db: PrismaTx,
    ctx: RequestContext,
    module: ModuleRunRequest['module'],
    subjectIds: readonly string[],
): Promise<Map<string, number>> {
    const wanted = [...new Set(subjectIds)];
    if (wanted.length === 0) return new Map();
    const rows = await db.$queryRaw<{ subjectId: string; tokens: number }[]>(Prisma.sql`
        SELECT m."subjectId", SUM(r."costTokens")::float8 AS "tokens"
          FROM "ModuleAgentRun" m
          JOIN "WorkflowRun" r ON r."id" = m."runId" AND r."tenantId" = m."tenantId"
         WHERE m."tenantId" = ${ctx.tenantId} AND m."module" = ${module}::"GrantedModule" AND m."subjectId" IN (${Prisma.join(wanted)})
         GROUP BY m."subjectId"`);
    return new Map(rows.map((r) => [r.subjectId, r.tokens]));
}
