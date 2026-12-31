/**
 * The server half of the concurrent-run cap: read the ceiling, count what is
 * in flight, and refuse a run at the door (#3484).
 *
 * ## TWO CHECKS, ONE RULE — and why that is not duplication
 *
 * `assertWithinConcurrencyCap` is called at the top of `startWorkflowRun`,
 * beside the monthly budget: it is cheap, it refuses the overwhelming majority
 * of over-cap starts, and it does so before any work is done. But it CANNOT be
 * exact on its own. Two requests that both read "2 in flight, cap 3" both
 * proceed and the tenant ends at 4. Simultaneous starts are precisely the thing
 * being bounded, so a cap that admits 8 runs whenever 8 arrive together has not
 * capped anything.
 *
 * So the exact gate is `assertConcurrencyUnderLock`, called INSIDE the
 * transaction that inserts the run row, after a per-tenant
 * `pg_advisory_xact_lock`. Concurrent starts for the SAME tenant serialise
 * there, each one sees the committed count, and the loser's transaction rolls
 * back — so no `WorkflowRun` row exists for a refused start. That matters for
 * the reason `createSealedRun`'s own comment gives: a refusal after the row
 * exists leaves a RUNNING run nothing will ever advance, which the settlement
 * sweep later reaps as a crashed executor.
 *
 * The lock releases at commit or rollback because it is an `xact` lock — no
 * release path to get wrong. The workspace's monthly budget is asked under the
 * same lock (`assertWithinWorkspaceBudget`, `run-budgets-policy.ts`).
 *
 * ## What the lock costs
 *
 * It serialises CONCURRENT STARTS for one tenant, for the duration of one
 * count plus one insert inside a transaction that was already open. Different
 * tenants take different lock keys and do not contend. A tenant that starts
 * runs one at a time never waits.
 */
import { env } from '@/env';
import prisma from '@/lib/prisma';
import { logger } from '@/lib/observability/logger';
import { runInTenantContext, type PrismaTx } from '@/lib/db/rls-middleware';
import { badRequest, forbidden } from '@/lib/errors/types';
import { assertAgentGovernanceAdmin } from '@/app-layer/policies/agent-governance.policies';
import { appendAuditEntry } from '@/lib/audit';
import type { RequestContext } from '@/app-layer/types';

import {
    concurrencyRefusalReason,
    CONCURRENCY_CAP_SETTING_MESSAGE,
    countedStatuses,
    DEFAULT_CONCURRENT_RUNS,
    evaluateConcurrency,
    isSettableConcurrencyCap,
    limitHolds,
    limitInForce,
    normaliseCap,
    type ConcurrencyLimit,
    type ConcurrencyStanding,
    type ConcurrencyVerdict,
} from './run-concurrency';

/** What holds a workspace that set no number: this deployment's own, or the product's. */
export function deploymentConcurrentRuns(): number {
    // `||`: with validation skipped an empty line is '', and 0 is no default (`src/env.ts`).
    return normaliseCap(Number(env.AGENT_DEFAULT_CONCURRENT_RUNS || DEFAULT_CONCURRENT_RUNS)) ?? DEFAULT_CONCURRENT_RUNS;
}

/**
 * How many of this tenant's runs count against `limit`.
 *
 * The STATUS SET lives in `run-concurrency.ts` and is shared with the replay
 * tail, which decides whether to keep a stream open on exactly the same
 * question: can this run still produce steps? Two lists would drift, and the
 * drift would be invisible — a cap counting a status the tail considered
 * finished would refuse a tenant for a run nobody was watching progress.
 *
 * In a transaction of the tenant's own (`runInTenantContext`, or the one that
 * writes the run), so the count is RLS-scoped like every other tenant read
 * rather than relying on the WHERE clause alone.
 */
function countedRuns(tx: PrismaTx, ctx: RequestContext, limit: ConcurrencyLimit): Promise<number> {
    return tx.workflowRun.count({
        where: {
            tenantId: ctx.tenantId,
            status: { in: [...countedStatuses(limit)] },
            // Of those that ask no model, only an administrator's number counts any (`limitHolds`).
            ...(limitHolds(limit, false) ? {} : { driver: { not: 'STATIC' } }),
        },
    });
}

/** The number the workspace set, or null. A failed read resolves to null: see below. */
async function readCap(ctx: RequestContext): Promise<number | null> {
    try {
        const row = await prisma.tenantSecuritySettings.findUnique({
            where: { tenantId: ctx.tenantId },
            select: { agentMaxConcurrentRuns: true },
        });
        return row?.agentMaxConcurrentRuns ?? null;
    } catch (err) {
        // The same direction the column's own NULL takes, and the same
        // argument `evaluateMonthlyBudgetForRun` makes: this bounds something
        // already authorised, so an unreadable settings row must not become an
        // outage. The deployment's number holds meanwhile, and the log line is
        // what keeps that from being silent.
        logger.warn('run-concurrency: settings read failed, the deployment default holds', {
            component: 'agentic',
            tenantId: ctx.tenantId,
            requestId: ctx.requestId,
            error: err instanceof Error ? err.message : String(err),
        });
        return null;
    }
}

/** Evaluate what holds this workspace now, for one prospective run. */
async function evaluateConcurrencyForRun(ctx: RequestContext): Promise<ConcurrencyVerdict> {
    const limit = limitInForce(await readCap(ctx), deploymentConcurrentRuns());
    return evaluateConcurrency(limit, await runInTenantContext(ctx, (tx) => countedRuns(tx, ctx, limit)));
}

/** The same for the page that shows it, which refuses nobody. */
export async function readConcurrencyStanding(ctx: RequestContext): Promise<ConcurrencyStanding> {
    const { cap, setBy, inFlight } = await evaluateConcurrencyForRun(ctx);
    return { cap: setBy === 'WORKSPACE' ? cap : null, defaultCap: deploymentConcurrentRuns(), inFlight };
}

/**
 * Refuse a start, in words for whoever asked for it: what is full, and the two
 * things that end it (wait, or have the number raised). It says nothing about
 * the other runs: which they are and who started them is the workspace's own.
 */
function refuseStart(ctx: RequestContext, verdict: ConcurrencyVerdict, underLock: boolean): never {
    logger.warn(underLock ? 'run-concurrency: refused under the start lock' : 'run-concurrency: run refused at the door', {
        component: 'agentic',
        tenantId: ctx.tenantId,
        requestId: ctx.requestId,
        cap: verdict.cap,
        setBy: verdict.setBy,
        inFlight: verdict.inFlight,
    });
    const details = { reason: concurrencyRefusalReason(verdict) };
    if (verdict.cap === 0) {
        throw forbidden(
            'No agent run can start in this workspace, because the number of runs at once is set to 0. An administrator can change it on the Agents page.',
            details,
        );
    }
    throw forbidden(
        verdict.setBy === 'WORKSPACE'
            ? `This workspace already has as many open agent runs as it may have at once (${verdict.cap}), those that wait for a person included. Try again when one has ended, or ask an administrator to raise the number on the Agents page.`
            : `This workspace already has as many agent runs at work as it may have at once (${verdict.cap}). Try again when one has ended, or ask an administrator to set a higher number on the Agents page.`,
        details,
    );
}

/**
 * The EARLY check: refuse before any work is done. Not exact — see the header.
 * `asksAModel` is what the definition asks for; the exact check knows which
 * engine it gets.
 */
export async function assertWithinConcurrencyCap(
    ctx: RequestContext,
    asksAModel: boolean,
): Promise<ConcurrencyVerdict> {
    const verdict = await evaluateConcurrencyForRun(ctx);
    if (!verdict.allowed && limitHolds(verdict, asksAModel)) refuseStart(ctx, verdict, false);
    return verdict;
}

/**
 * The EXACT check, inside the transaction that will insert the run row.
 *
 * Takes a per-tenant advisory lock FIRST, so two concurrent starts for one
 * tenant serialise here and the second sees the first's committed row. The
 * lock is transaction-scoped: it releases at commit or rollback with no
 * release path to get wrong.
 *
 * `$executeRawUnsafe` with a bound parameter, which is the idiom
 * `audit-writer.ts` already uses for its per-tenant chain lock — `Unsafe`
 * names the API, not the call: the tenant id is a parameter, never
 * interpolated. `$queryRaw` cannot be used here at all, measured:
 * `pg_advisory_xact_lock` returns `void` and Prisma fails to deserialize a
 * void column.
 *
 * THE KEY IS NAMESPACED, and that is load-bearing rather than tidy.
 * `appendAuditEntry` locks on `hashtext(tenantId)` for the same tenant inside
 * its own transaction; sharing that key would couple every run start to every
 * audit append for that tenant, turning two independent serialisations into
 * one queue and inviting a lock-ordering deadlock the day a run start writes
 * an audit row inside its own transaction. The prefix keeps them disjoint.
 *
 * `hashtext` (32-bit) rather than `hashtextextended`, matching the existing
 * call sites. A hash collision would mean two unrelated tenants serialising
 * against each other — a latency cost, not a correctness one.
 */
export async function assertConcurrencyUnderLock(
    tx: PrismaTx,
    ctx: RequestContext,
    limit: ConcurrencyLimit,
    asksAModel: boolean,
): Promise<void> {
    // Also for a run the limit is not about: the workspace's budget is summed under it.
    await tx.$executeRawUnsafe(
        `SELECT pg_advisory_xact_lock(hashtext($1))`,
        `agent-run-start:${ctx.tenantId}`,
    );
    if (!limitHolds(limit, asksAModel)) return;
    const verdict = evaluateConcurrency(limit, await countedRuns(tx, ctx, limit));
    if (!verdict.allowed) refuseStart(ctx, verdict, true);
}

/**
 * Set (or clear) the tenant's concurrent-run cap.
 *
 * `null` CLEARS it, and the deployment's number holds again; `0` sets "no
 * agentic run may start". The two are
 * different instructions and the API keeps them apart — see `normaliseCap`.
 *
 * Upserts, because `TenantSecuritySettings` is created lazily: a tenant that
 * has never changed a security setting has no row, and a bare `update` would
 * refuse the first cap anybody sets.
 *
 * AUDITED. This is an authority change — raising the cap admits more
 * concurrent agentic work, and dropping it to 0 stops a tenant's agents — so
 * it belongs in the hash-chained trail beside the kill switch rather than only
 * in a column. The row records BOTH values, because "who lowered it and from
 * what" is the question an incident review asks.
 */
export async function setConcurrencyCap(
    ctx: RequestContext,
    cap: number | null,
): Promise<{ cap: number | null }> {
    assertAgentGovernanceAdmin(ctx, 'agent_registry');
    // Refused with the rule and its limit as the MESSAGE, as the budget's
    // setter does, so whoever sent it reads the reason rather than a generic
    // validation failure (#4471). Before `normaliseCap`, which would floor a
    // fractional cap silently.
    if (!isSettableConcurrencyCap(cap)) throw badRequest(CONCURRENCY_CAP_SETTING_MESSAGE);
    const next = normaliseCap(cap);
    // NOT `readCap`. That read resolves a failure to "no cap" so an outage
    // never stops a run, and here it would put `previousCap: null` — "there
    // was no cap" — into a hash-chained row when the truth is "unreadable"
    // (#5376 follow-up). A setter that cannot read the old value fails, and
    // writes neither the cap nor a row that misstates it.
    const previousRow = await prisma.tenantSecuritySettings.findUnique({
        where: { tenantId: ctx.tenantId },
        select: { agentMaxConcurrentRuns: true },
    });
    const previous = previousRow?.agentMaxConcurrentRuns ?? null;

    await prisma.tenantSecuritySettings.upsert({
        where: { tenantId: ctx.tenantId },
        create: { tenantId: ctx.tenantId, agentMaxConcurrentRuns: next },
        update: { agentMaxConcurrentRuns: next },
    });

    await appendAuditEntry({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        action: 'AGENT_CONCURRENCY_CAP_SET',
        entity: 'TenantSecuritySettings',
        entityId: ctx.tenantId,
        requestId: ctx.requestId,
        detailsJson: {
            // Both numbers. A row saying only the new value cannot answer "was
            // this a tightening or a widening", which is the first thing an
            // incident review asks.
            previousCap: previous,
            cap: next,
        },
    });
    return { cap: next };
}
