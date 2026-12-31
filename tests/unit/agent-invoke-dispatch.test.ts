/* eslint-disable @typescript-eslint/no-explicit-any -- standard test-mock pattern. */

/**
 * #3471 — an automation rule may invoke a registered agent, and EVERY refusal
 * names its own cause.
 *
 * The plan asks that only an ACTIVE, scored, un-killed, un-latched agent be
 * invocable, "refused server-side, not only hidden in the picker". The audit
 * (finding F7) found the unscored case surfacing elsewhere as an autonomy
 * ceiling of −1 rather than as a named denial — so an operator reading it saw a
 * mis-set ceiling rather than an agent nobody had risk-assessed.
 *
 * These tests exist because collapsing the branches is the tempting
 * simplification: one "agent unavailable" would pass a test that only checked
 * the run did not start, while handing an operator a message that does not say
 * whether to re-activate, risk-assess, or lift a kill switch. So each case
 * asserts the NAMED refusal, not merely the absence of a run.
 */
jest.mock('@/lib/prisma', () => ({
    prisma: { registeredAgent: { findFirst: jest.fn() } },
}));
jest.mock('@/lib/observability/job-runner', () => ({
    runJob: jest.fn(async (_n: string, fn: () => any) => fn()),
}));
// The REAL `TenantContext` shape: the slug lives on `tenant`, not at the top
// level. A flatter double passed for a while against code that read
// `tenant.tenantSlug` — a field no context has — so the mock was asserting the
// bug rather than the contract.
jest.mock('@/lib/tenant-context', () => ({
    resolveTenantContext: jest.fn(async () => ({
        tenant: { id: 't1', slug: 'tenant-one' },
        role: 'ADMIN',
        permissions: { canRead: true, canWrite: true, canAdmin: true, canAudit: true, canExport: true },
        appPermissions: {},
    })),
}));
const startWorkflowRun = jest.fn(
    async (_ctx: unknown, _workflowKey: string, _input: unknown) => ({
        runId: 'run-1',
        status: 'COMPLETED',
        stepFailures: 0,
    }),
);
const resolveKillState = jest.fn(async () => null as unknown);
const readBreakerLatch = jest.fn(async () => null as unknown);
jest.mock('@/lib/agentic/kill-switch', () => ({ resolveKillState }));
jest.mock('@/lib/agentic/circuit-breaker-store', () => ({ readBreakerLatch }));
jest.mock('@/app-layer/usecases/workflow-runs', () => ({ startWorkflowRun }));
// #5716. The depth counter is the only thing that can tell us whether 5 is the
// right ceiling, and it is recorded BEFORE the cap check so a refusal is still
// a sample. Mocked here to observe that ordering.
const recordAgentInvokeDepth = jest.fn();
jest.mock('@/lib/observability/metrics', () => ({ recordAgentInvokeDepth: (...a: unknown[]) => recordAgentInvokeDepth(...a) }));

import { runAgentInvokeDispatch, MAX_AGENT_INVOKE_DEPTH } from '@/app-layer/jobs/agent-invoke-dispatch';
import { prisma } from '@/lib/prisma';
import { resolveTenantContext } from '@/lib/tenant-context';
import { forbidden, ForbiddenError } from '@/lib/errors/types';

const mockPrisma = prisma as any;

/**
 * The operator-facing summary off the job's own result row.
 *
 * `JobRunResult` has no `summary` field — the text lives in `details`, which is
 * what the job log keeps. Reading it through one helper means a shape change
 * breaks here once rather than in every case below.
 */
const summaryOf = (result: unknown) =>
    (result as { details?: { summary?: string } }).details?.summary;

const payload = (over: Record<string, unknown> = {}) => ({
    tenantId: 't1',
    agentId: 'agent-1',
    workflowKey: 'wf-1',
    inputMapping: {},
    ownerUserId: 'owner-1',
    parentExecutionId: 'exec-parent',
    triggerEvent: 'RISK_CREATED',
    data: {},
    ...over,
});

beforeEach(() => {
    jest.clearAllMocks();
    mockPrisma.registeredAgent.findFirst.mockResolvedValue({ id: 'agent-1', status: 'ACTIVE', riskTier: 'LOW' });
    resolveKillState.mockResolvedValue(null as never);
    readBreakerLatch.mockResolvedValue(null as never);
});

describe('an automation rule invoking an agent', () => {
    it('starts the run under the RULE OWNER, stamped as a JOB', async () => {
        const { refusal } = await runAgentInvokeDispatch(payload() as never);
        expect(refusal).toBeNull();
        expect(startWorkflowRun).toHaveBeenCalledTimes(1);

        // The authority is the owner's, resolved NOW rather than snapshotted —
        // a rule outliving its author's role narrows with it.
        expect(resolveTenantContext).toHaveBeenCalledWith({ tenantId: 't1' }, 'owner-1');
        const ctx = startWorkflowRun.mock.calls[0][0] as any;
        expect(ctx.userId).toBe('owner-1');
        // …and the attribution is the job's. Both facts, kept apart.
        expect(ctx.actorType).toBe('JOB');
        expect(ctx.agentId).toBe('agent-1');
        // Read off the resolved context, not the payload: a run whose ctx
        // carries no slug fails later and elsewhere.
        expect(ctx.tenantSlug).toBe('tenant-one');
    });

    it('returns the run id, so the rule execution can link to the run', async () => {
        // The dispatcher used to return only a result and a refusal, and the
        // started run was unreachable from the rule that caused it.
        const { runId, result } = await runAgentInvokeDispatch(payload() as never);
        expect(runId).toBe('run-1');
        expect(summaryOf(result)).toContain('wf-1');
    });

    it('counts a refusal as a SKIPPED item, not a failed job', async () => {
        // A misconfigured rule is not an infrastructure fault. If a refusal were
        // `success: false` the job would read as broken in every dashboard that
        // counts job failures, and a retry would re-refuse three times.
        mockPrisma.registeredAgent.findFirst.mockResolvedValue(null);
        const { result } = await runAgentInvokeDispatch(payload() as never);
        const r = result as unknown as {
            success: boolean; itemsActioned: number; itemsSkipped: number;
        };
        expect(r.success).toBe(true);
        expect(r.itemsActioned).toBe(0);
        expect(r.itemsSkipped).toBe(1);
    });

    it('projects ONLY the mapped trigger fields into the run input', async () => {
        await runAgentInvokeDispatch(payload({
            inputMapping: { subject: 'riskTitle' },
            data: { riskTitle: 'Unpatched host', secretField: 'do not forward' },
        }) as never);
        const input = startWorkflowRun.mock.calls[0][2] as any;
        expect(input).toEqual({ subject: 'Unpatched host' });
        // An unmapped event field is not carried. The mapping is the bound on
        // what reaches prompt assembly, which is why it is typed fields and
        // never free text.
        expect(JSON.stringify(input)).not.toContain('do not forward');
    });

    it.each([
        ['agent_not_found', null],
        ['agent_not_active', { id: 'agent-1', status: 'SUSPENDED', riskTier: 'LOW' }],
        ['agent_unscored', { id: 'agent-1', status: 'ACTIVE', riskTier: null }],
    ])('refuses with the named cause %s, and starts nothing', async (expected, agentRow) => {
        mockPrisma.registeredAgent.findFirst.mockResolvedValue(agentRow);
        const { refusal, result } = await runAgentInvokeDispatch(payload() as never);
        expect(refusal).toBe(expected);
        expect(startWorkflowRun).not.toHaveBeenCalled();
        // Refused, not THROWN: a misconfigured rule must not put the job into
        // retry and turn one bad rule into sustained queue pressure. The job
        // returns a summary naming the refusal, so an operator reading the
        // execution row learns which term failed.
        expect(summaryOf(result)).toContain(expected);
    });

    it('refuses a rule with no owner rather than reaching for a default', async () => {
        const { refusal } = await runAgentInvokeDispatch(payload({ ownerUserId: null }) as never);
        expect(refusal).toBe('rule_has_no_owner');
        expect(startWorkflowRun).not.toHaveBeenCalled();
        // Never resolve a context for a principal nobody named: that would be
        // an automation running with permissions nobody granted it.
        expect(resolveTenantContext).not.toHaveBeenCalled();
    });

    it('refuses — does not throw — when the rule owner is no longer an active member (#5307)', async () => {
        // A deactivated or removed author is a rule that outlived its owner: a
        // misconfiguration, which must not put the job into retry.
        (resolveTenantContext as jest.Mock).mockRejectedValueOnce(
            new ForbiddenError('Your account has been deactivated by a tenant administrator.'),
        );
        const { refusal, result } = await runAgentInvokeDispatch(payload() as never);
        expect(refusal).toBe('rule_owner_not_member');
        expect(startWorkflowRun).not.toHaveBeenCalled();
        expect((result as unknown as { success: boolean }).success).toBe(true);
        expect(summaryOf(result)).toContain('rule_owner_not_member');
    });

    it('still THROWS for a fault that is not a membership refusal', async () => {
        // The retry exists for infrastructure faults; only the named
        // misconfiguration is converted into a refusal.
        (resolveTenantContext as jest.Mock).mockRejectedValueOnce(new Error('connection reset'));
        await expect(runAgentInvokeDispatch(payload() as never)).rejects.toThrow('connection reset');
        expect(startWorkflowRun).not.toHaveBeenCalled();
    });

    it('caps recursion — an agent run that re-fires its own rule cannot loop', async () => {
        const { refusal } = await runAgentInvokeDispatch(
            payload({ depth: MAX_AGENT_INVOKE_DEPTH + 1 }) as never,
        );
        expect(refusal).toBe('depth_exceeded');
        expect(startWorkflowRun).not.toHaveBeenCalled();
    });

    // #5716. The counter is recorded at ARRIVAL, which is what makes the
    // distribution usable. Counting after the refusal would censor it at the
    // cap: the data could then only ever say nothing exceeded the ceiling,
    // never that the ceiling is too low.
    it('counts a REFUSED depth too, so the distribution is not censored at the cap', async () => {
        const { refusal } = await runAgentInvokeDispatch(
            payload({ depth: MAX_AGENT_INVOKE_DEPTH + 1 }) as never,
        );
        expect(refusal).toBe('depth_exceeded');
        expect(recordAgentInvokeDepth).toHaveBeenCalledWith({ depth: MAX_AGENT_INVOKE_DEPTH + 1 });
    });

    it('counts an allowed depth at the value it arrived with', async () => {
        mockPrisma.registeredAgent.findFirst.mockResolvedValue({
            id: 'ag-1', status: 'ACTIVE', riskTier: 'LOW',
        });
        await runAgentInvokeDispatch(payload({ depth: 3 }) as never);
        expect(recordAgentInvokeDepth).toHaveBeenCalledWith({ depth: 3 });
    });

    // #5716. THE HALF THAT WAS MISSING. The cases above drive the comparison
    // with a hand-written `depth`, which proves the arithmetic and says nothing
    // about whether the number is ever anything but 1 — a dead gate's shape.
    // The depth now reaches the RUN, so the events the run's effects emit carry
    // it and the next lap arrives one deeper.
    it('puts the depth on the run context, so the events the run causes carry it', async () => {
        mockPrisma.registeredAgent.findFirst.mockResolvedValue({
            id: 'ag-1', status: 'ACTIVE', riskTier: 'LOW',
        });
        await runAgentInvokeDispatch(payload({ depth: 2 }) as never);
        expect(startWorkflowRun).toHaveBeenCalled();
        expect((startWorkflowRun.mock.calls[0][0] as { agentInvokeDepth?: number }).agentInvokeDepth).toBe(2);
    });

    it('allows the last permitted depth — the cap is off-by-one safe', async () => {
        // Without this, a cap written `>=` would pass every test above while
        // refusing one lap earlier than it says it does.
        const { refusal } = await runAgentInvokeDispatch(
            payload({ depth: MAX_AGENT_INVOKE_DEPTH }) as never,
        );
        expect(refusal).toBeNull();
        expect(startWorkflowRun).toHaveBeenCalledTimes(1);
    });
    it('refuses a KILLED agent at dispatch, not one run later', async () => {
        // `flue/execute.ts` asks the same question when a turn is taken, so a
        // killed agent cannot act either way. Asking here is what stops an
        // hourly rule from minting an hourly run that can only ever refuse —
        // and it is the only place the SCOPE reaches the rule's own log line.
        resolveKillState.mockResolvedValue({
            scope: 'TENANT', switchId: 'ks-1', engagedAt: new Date(),
        } as never);
        const { refusal, result } = await runAgentInvokeDispatch(payload() as never);
        expect(refusal).toBe('agent_kill_switched');
        expect(startWorkflowRun).not.toHaveBeenCalled();
        // The scope, because lifting a TENANT switch and lifting a PLATFORM one
        // are two different conversations with two different people.
        expect(summaryOf(result)).toContain('TENANT');
    });

    it('refuses a LATCHED breaker — the stop nothing else on this path makes', async () => {
        // `readBreakerLatch` had no caller outside its own store before this.
        readBreakerLatch.mockResolvedValue({ state: 'OPEN', anomalousStreak: 3 } as never);
        const { refusal } = await runAgentInvokeDispatch(payload() as never);
        expect(refusal).toBe('agent_breaker_latched');
        expect(startWorkflowRun).not.toHaveBeenCalled();
    });

    it('an agent the breaker has never observed still runs — null is not a refusal', async () => {
        // Deny-by-default lives in the tool grants, which are already
        // deny-by-default; the breaker is a control that LEARNS, and a
        // never-seen agent must be able to act. Without this, a `latch === null`
        // read written as a refusal would pass every test above.
        readBreakerLatch.mockResolvedValue(null as never);
        const { refusal } = await runAgentInvokeDispatch(payload() as never);
        expect(refusal).toBeNull();
        expect(readBreakerLatch).toHaveBeenCalledWith('t1', 'agent-1');
    });

    it('a CLOSED breaker is not a latch either', async () => {
        readBreakerLatch.mockResolvedValue({ state: 'CLOSED', anomalousStreak: 0 } as never);
        const { refusal } = await runAgentInvokeDispatch(payload() as never);
        expect(refusal).toBeNull();
    });

    it('asks neither stop for an agent already refused on its own record', async () => {
        // Order matters for cost, not only for the message: a suspended agent
        // must not cost two more queries per fire.
        mockPrisma.registeredAgent.findFirst.mockResolvedValue({
            id: 'agent-1', status: 'SUSPENDED', riskTier: 'LOW',
        });
        const { refusal } = await runAgentInvokeDispatch(payload() as never);
        expect(refusal).toBe('agent_not_active');
        expect(resolveKillState).not.toHaveBeenCalled();
        expect(readBreakerLatch).not.toHaveBeenCalled();
    });

    // Launch gate H7. A workspace has two runs at once where nobody set a number, so a
    // rule that several events set off at once asks for more than there are places. Each
    // refusal used to spend one of the job's three tries, all within fifteen seconds.
    describe('in a workspace that has as many runs as it may', () => {
        const full = () => forbidden('This workspace already has as many agent runs at work as it may have at once (2).', { reason: 'AGENT_RUN_CAP_REACHED' });
        const at = new Date('2026-12-31T09:00:00Z').getTime();
        const HOUR = 3_600_000;
        beforeEach(() => jest.spyOn(Date, 'now').mockReturnValue(at));
        afterEach(() => jest.spyOn(Date, 'now').mockRestore());

        it.each([
            ['when it first asks', undefined, 60_000, at],
            ['a minute later', at - 60_000, 60_000, at - 60_000],
            ['less and less often', at - 5 * 60_000, 5 * 60_000, at - 5 * 60_000],
            ['but every quarter of an hour at least', at - 5 * HOUR, 15 * 60_000, at - 5 * HOUR],
        ])('waits for its turn, %s', async (_when, waitingSince, waitMs, since) => {
            startWorkflowRun.mockRejectedValueOnce(full());
            const { result, refusal, runId } = await runAgentInvokeDispatch(payload({ waitingSince }) as never);
            expect({ refusal, runId, putBackMs: result.putBackMs, putBackWith: result.putBackWith }).toEqual({ refusal: null, runId: null, putBackMs: waitMs, putBackWith: { waitingSince: since } });
            expect(result.itemsActioned).toBe(0);
        });

        it('waits as well while the runs still open may use what is left of the month’s budget', async () => {
            startWorkflowRun.mockRejectedValueOnce(forbidden('The agents of this workspace have used …', { reason: 'MONTHLY_TOKEN_BUDGET_HELD' }));
            expect((await runAgentInvokeDispatch(payload({ tenantId: 't-held' }) as never)).result.putBackMs).toBe(60_000);
        });

        describe('beside others of its workspace', () => {
            const MINUTE = 60_000;
            let nth = 0;
            /** Asks for the first time, or again, and is told how long to wait; `null` is a start. */
            const ask = async (over: Record<string, unknown>, now: number, there = true) => {
                jest.spyOn(Date, 'now').mockReturnValue(now);
                if (there) startWorkflowRun.mockRejectedValueOnce(full());
                return (await runAgentInvokeDispatch(payload(over) as never)).result.putBackMs ?? null;
            };
            /** `n` runs that a rule set off a second apart, each of which found the workspace full. */
            const line = async (tenantId: string, n: number) => {
                const told: Array<number | null> = [];
                for (let i = 0; i < n; i++) told.push(await ask({ tenantId, parentExecutionId: `${tenantId}-${i}` }, at + i * 1000));
                return told;
            };
            const house = () => `t-line-${(nth += 1)}`;

            it('asks the less often the more of them wait in front of it', async () => {
                expect(await line(house(), 4)).toEqual([MINUTE, 2 * MINUTE, 3 * MINUTE, 4 * MINUTE]);
                // One of another workspace stands behind none of them.
                expect(await line(house(), 1)).toEqual([MINUTE]);
            });

            it('five hundred ask seldom enough to leave the queue to everybody else', async () => {
                const tenantId = house();
                const n = 500;
                const first = await line(tenantId, n);
                const due = first.map((ms, i) => ({ since: at + i * 1000, id: `${tenantId}-${i}`, asksAt: at + i * 1000 + ms! }));
                // From then on, for two hours in which no place comes free: how many jobs of these the queue takes in any one minute.
                const from = at + n * 1000;
                const perMinute = new Map<number, number>();
                let longest = Math.max(...first.map((ms) => ms!));
                for (;;) {
                    due.sort((a, b) => a.asksAt - b.asksAt);
                    const next = due[0]!;
                    if (next.asksAt > from + 120 * MINUTE) break;
                    const minute = Math.floor((next.asksAt - from) / MINUTE);
                    if (minute >= 0) perMinute.set(minute, (perMinute.get(minute) ?? 0) + 1);
                    const waits = (await ask({ tenantId, parentExecutionId: next.id, waitingSince: next.since }, next.asksAt))!;
                    longest = Math.max(longest, waits);
                    next.asksAt += waits;
                }
                // Those before one may be gone within the hour: nobody sleeps longer beside free places.
                expect(longest).toBe(HOUR);
                const all = [...perMinute.values()];
                // The queue takes fifty jobs a minute, of every kind and workspace.
                expect(Math.max(...all)).toBeLessThanOrEqual(25);
                expect(all.reduce((a, b) => a + b, 0) / 120).toBeLessThan(16);
            });

            it('moves up as those before it start, and the last ask is at the end of its six hours', async () => {
                const tenantId = house();
                await line(tenantId, 3);
                const third = { tenantId, parentExecutionId: `${tenantId}-2`, waitingSince: at + 2000 };
                expect(await ask({ tenantId, parentExecutionId: `${tenantId}-0`, waitingSince: at }, at + MINUTE, false)).toBeNull();
                expect(await ask(third, at + 2000 + 90_000)).toBe(2 * MINUTE);
                // One that never came back is not waited for.
                expect(await ask(third, at + 2000 + 20 * MINUTE)).toBe(15 * MINUTE);
                expect(await ask(third, at + 2000 + 6 * HOUR - 5 * MINUTE)).toBe(5 * MINUTE);
                expect(await ask(third, at + 2000 + 6 * HOUR)).toBeNull();
            });
        });

        it('is refused by name after six hours, and asks no more', async () => {
            startWorkflowRun.mockRejectedValueOnce(full());
            const { result, refusal } = await runAgentInvokeDispatch(payload({ waitingSince: at - 6 * HOUR }) as never);
            expect(refusal).toBe('agent_runs_full');
            expect(result.putBackMs).toBeUndefined();
        });

        it('asks every question again when its turn comes, and is counted once', async () => {
            await runAgentInvokeDispatch(payload({ waitingSince: at - HOUR }) as never);
            expect(startWorkflowRun).toHaveBeenCalledTimes(1);
            expect(readBreakerLatch).toHaveBeenCalledTimes(1);
            expect(recordAgentInvokeDepth).not.toHaveBeenCalled();
        });

        it('waits for nothing else: another refusal is thrown as before', async () => {
            startWorkflowRun.mockRejectedValueOnce(forbidden('No agent run can start in this workspace.', { reason: 'AGENT_RUNS_CAPPED_AT_ZERO' }));
            await expect(runAgentInvokeDispatch(payload() as never)).rejects.toThrow('No agent run can start');
        });
    });
});
