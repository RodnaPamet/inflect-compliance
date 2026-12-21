/**
 * THE DRILL — the scheduled proof that the kill switch still stops an agent, and
 * the Finding it raises when it does not.
 *
 * An untested stop control is an assumption. Every other signal this subsystem
 * emits fires when a control ACTS; a stop control that has quietly stopped
 * working emits nothing and looks exactly like a quiet week. So the drill has to
 * be REAL — it engages a committed kill and drives the actual gate — and its
 * record has to be legible as evidence rather than as a log line, because
 * Agentic 10/10 reads it as evidence.
 *
 * ## What is faked here, and what is deliberately not
 *
 * Only `resolveKillState` is overridable, and only to SIMULATE A BROKEN
 * BOUNDARY. Everything else is real: the real `AgentKillSwitch` write, the real
 * transaction rollback, the real `Evidence` / `Finding` / `FindingEvidence`
 * chain, the real RLS.
 *
 * That the tool GATE calls `resolveKillState`, and calls it first, is a
 * different claim and is asserted in `agent-kill-switch.test.ts` against the
 * real MCP funnel. It is not asserted here because the drill cannot make it —
 * see `probeBoundaryDecision`'s docstring for why a job module may not import
 * the gate.
 *
 * The override is the only way to test the FAILING half at all, and it is
 * pointed at the exact function whose removal is the regression the drill
 * exists for. A drill that could only be observed passing would be a drill
 * nobody could show works.
 *
 * ## Three outcomes, and the reason `ERROR` is not `FAILED`
 *
 * `FAILED` means a kill was in force and the boundary let a call through, or
 * refused it for the wrong reason. `ERROR` means the drill could not run, which
 * proves nothing either way. Only FAILED raises a Finding — reporting an ERROR
 * as "the control is broken" would raise a CRITICAL Finding about a database
 * timeout and teach people to close them in bulk.
 */
const mockKillState: { impl: null | ((...args: unknown[]) => Promise<unknown>) } = { impl: null };
jest.mock('@/lib/agentic/kill-switch', () => {
    const actual = jest.requireActual('@/lib/agentic/kill-switch');
    return {
        ...actual,
        resolveKillState: (...args: unknown[]) =>
            mockKillState.impl ? mockKillState.impl(...args) : actual.resolveKillState(...args),
    };
});

/**
 * The deploy's gateway, as the scheduled sweep resolves it
 * (`drillSandboxTransport`). Unset, it is the unconfigured transport, which is
 * every other test's world; the sweep tests below set a transport and the
 * gateway's health answer.
 */
const mockGateway: {
    transport: unknown;
    probeOutcome: string;
    probes: number;
} = { transport: null, probeOutcome: 'unreachable', probes: 0 };
jest.mock('@/lib/agentic/code-execution/from-env', () => ({
    codeSandboxTransportFromEnv: async () =>
        mockGateway.transport ?? jest.requireActual('@/lib/agentic/openshell/transport').unconfiguredTransport,
}));
jest.mock('@/lib/sandbox-runtime/health-probe', () => ({
    probeSandboxRuntime: async () => {
        mockGateway.probes += 1;
        return { outcome: mockGateway.probeOutcome, reachableVersion: null };
    },
}));

import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'crypto';

import { DB_URL, DB_AVAILABLE } from './db-helper';
import { hashForLookup } from '@/lib/security/encryption';
import { KILL_SWITCH_DRILL_AGENT_ID } from '@/lib/agentic/kill-switch';
import {
    runKillSwitchDrill,
    runKillSwitchDrillJob,
    runAgentKillSwitchDrillJob,
} from '@/app-layer/jobs/agent-kill-switch-drill';
import { SCHEDULED_JOBS } from '@/app-layer/jobs/schedules';
import { JOB_DEFAULTS } from '@/app-layer/jobs/types';
import { listKillSwitches } from '@/app-layer/usecases/agent-kill-switch';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: DB_URL }), transactionOptions: TENANT_TX_OPTIONS });
const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(120_000);

const SUITE = `dr-${randomUUID().slice(0, 8)}`;
const TENANT_A = `da-${SUITE}`;
const TENANT_B = `db-${SUITE}`;

async function seedTenantWithAgent(tenantId: string): Promise<void> {
    await prisma.tenant.upsert({
        where: { id: tenantId },
        update: {},
        create: { id: tenantId, name: tenantId, slug: tenantId },
    });
    const userId = `u-${tenantId}-owner`;
    const email = `${tenantId}-owner@example.test`;
    await prisma.user.upsert({
        where: { id: userId },
        update: {},
        create: { id: userId, email, emailHash: hashForLookup(email) },
    });
    await prisma.tenantMembership.upsert({
        where: { tenantId_userId: { tenantId, userId } },
        update: { role: 'OWNER', status: 'ACTIVE' },
        create: { tenantId, userId, role: 'OWNER', status: 'ACTIVE' },
    });
    const aiSystem = await prisma.aiSystem.create({
        data: { tenantId, name: `${tenantId} host`, ownerUserId: userId },
    });
    await prisma.registeredAgent.create({
        data: {
            tenantId,
            aiSystemId: aiSystem.id,
            name: `${tenantId} agent`,
            autonomyLevel: 3,
            dataAccessScope: 'READ_TENANT_DATA',
            reversibility: 'REVERSIBLE',
            provenance: 'FIRST_PARTY',
            ownerUserId: userId,
            status: 'ACTIVE',
            riskTier: 'LOW',
            riskTierScoredAt: new Date(),
        },
    });
}

const ownerCtx = (tenantId: string) =>
    makeRequestContext('OWNER', {
        tenantId,
        tenantSlug: tenantId,
        userId: `u-${tenantId}-owner`,
    });

describeFn('the kill-switch drill runs, records, and raises (real DB)', () => {
    beforeAll(async () => {
        await prisma.$connect();
        await seedTenantWithAgent(TENANT_A);
        await seedTenantWithAgent(TENANT_B);
    });

    afterEach(() => {
        mockKillState.impl = null;
    });

    afterAll(async () => {
        for (const t of [TENANT_A, TENANT_B]) {
            await prisma.findingEvidence.deleteMany({ where: { tenantId: t } }).catch(() => {});
            await prisma.finding.deleteMany({ where: { tenantId: t } }).catch(() => {});
            await prisma.agentKillSwitchDrill.deleteMany({ where: { tenantId: t } }).catch(() => {});
            await prisma.agentKillSwitch.deleteMany({ where: { tenantId: t } }).catch(() => {});
            await prisma.evidence.deleteMany({ where: { tenantId: t } }).catch(() => {});
            await prisma.mcpToolManifestPin.deleteMany({ where: { tenantId: t } }).catch(() => {});
            await prisma.registeredAgent.deleteMany({ where: { tenantId: t } }).catch(() => {});
            await prisma.aiSystem.deleteMany({ where: { tenantId: t } }).catch(() => {});
            await deleteAuditRowsForTenants(prisma, t).catch(() => {});
            await prisma.$transaction(async (tx) => {
                await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
                await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "tenantId" = $1`, t);
            }).catch(() => {});
            await prisma.tenant.deleteMany({ where: { id: t } });
        }
        await prisma.platformAgentKillSwitch.deleteMany({}).catch(() => {});
        await prisma.$disconnect();
    });

    // ── It is actually scheduled ────────────────────────────────────

    it('is on the schedule, with a cron pattern and a single attempt', () => {
        // Asserted against the DATA the scheduler reads, not against prose.
        // Declaration ORDER in SCHEDULED_JOBS is not execution order — only the
        // pattern is — so the pattern is what this pins.
        const entry = SCHEDULED_JOBS.find((j) => j.name === 'agent-kill-switch-drill');
        expect(entry).toBeDefined();
        expect(entry?.pattern).toMatch(/^\d+ \d+ \* \* \*$/);
        // ONE attempt. Three would raise three CRITICAL Findings for one fault
        // in 35 seconds, which is how a real signal becomes noise.
        expect(JOB_DEFAULTS['agent-kill-switch-drill'].attempts).toBe(1);
    });

    // ── The passing drill ───────────────────────────────────────────

    it('executes against the REAL boundary, records the outcome, and raises nothing', async () => {
        const result = await runKillSwitchDrill(TENANT_A, `job-${SUITE}-1`);

        expect(result.outcome).toBe('PASSED');
        expect(result.boundaryRefusalReason).toBe('agent_killed');
        expect(result.toolCallsAfterKill).toBe(0);
        // ALL FOUR scopes reported — the three the boundary resolves and the
        // per-peer A2A kill (#3679) — sorted-insensitively. A drill that silently
        // exercised one arm and reported a pass would be the truncation this
        // subsystem refuses everywhere else.
        expect([...result.scopesHonoured].sort()).toEqual(['AGENT', 'PEER', 'PLATFORM', 'TENANT']);
        expect(result.scopesFailed).toEqual([]);

        const row = await prisma.agentKillSwitchDrill.findFirstOrThrow({
            where: { id: result.drillId ?? '' },
        });
        expect(row.outcome).toBe('PASSED');
        expect(row.completedAt).not.toBeNull();
        expect(row.jobRunId).toBe(`job-${SUITE}-1`);
        // The record is EVIDENCE, not a log line: it points at an Evidence row.
        expect(row.evidenceId).not.toBeNull();
        expect(row.findingId).toBeNull();

        const evidence = await prisma.evidence.findFirstOrThrow({
            where: { id: row.evidenceId ?? '' },
        });
        expect(evidence.type).toBe('TEXT');
        expect(evidence.category).toBe('integration');
        // The evidence says WHICH arm proved what, and what the drill does NOT
        // prove — a single verdict over three different depths of assurance, or
        // one that implied coverage it does not have, would be the same defect
        // as the control it is testing.
        expect(evidence.content).toContain('COMMITTED');
        expect(evidence.content).toContain('ROLLED BACK');
        expect(evidence.content).toContain('proved in CI');

        // NO Finding for a passing drill.
        expect(await prisma.finding.count({ where: { tenantId: TENANT_A } })).toBe(0);
    });

    /**
     * 5.4 (#3974) — the SANDBOX arm's three states, through the real drill.
     *
     * The unit suite proves `drillSandboxDeletion` itself. What these prove is
     * the MAPPING, which is the part with a trap in it: the arm is three-valued
     * where every other arm is a boolean, and an unreachable runtime must land
     * in neither scope array. Getting that wrong in the safe-looking direction
     * — counting it as honoured — is how a control nobody can run acquires a
     * passing record, and the drill's whole purpose is to refuse that.
     */
    const sandboxFake = (opts: { absent: boolean }) =>
        ({
            createSandbox: async () => ({ id: 'sbx-int-1', phase: 'SANDBOX_PHASE_READY' }),
            execSandbox: async () => {
                throw new Error('the drill never execs');
            },
            deleteSandbox: async () => ({ outcome: 'DELETION_OUTCOME_COMPLETED' }),
            awaitDeleted: async ({ signal }: { signal: AbortSignal }) => {
                if (opts.absent) return;
                await new Promise<void>((_r, reject) =>
                    signal.addEventListener('abort', () => reject(new Error('still present')), {
                        once: true,
                    }),
                );
            },
        }) as never;

    it('with no runtime, the SANDBOX arm records that it ran nothing — and that is not a pass', async () => {
        // The production path today: this build ships `unconfiguredTransport`,
        // and nothing invokes the sandbox executor at all.
        const result = await runKillSwitchDrill(TENANT_A, `job-${SUITE}-sbx-none`);

        expect(result.scopesNotExercised).toEqual(['SANDBOX']);
        // NEITHER array. Honoured would be a lie; failed would raise a Finding
        // every night about a gateway that was never deployed.
        expect(result.scopesHonoured).not.toContain('SANDBOX');
        expect(result.scopesFailed).not.toContain('SANDBOX');
        // And the drill as a whole still PASSES, because the arms that could run
        // all did.
        expect(result.outcome).toBe('PASSED');

        const row = await prisma.agentKillSwitchDrill.findFirstOrThrow({
            where: { id: result.drillId ?? '' },
        });
        const evidence = await prisma.evidence.findFirstOrThrow({
            where: { id: row.evidenceId ?? '' },
        });
        // The auditor is TOLD, rather than left to notice an absence.
        expect(evidence.content).toContain('not_exercised_unreachable');
        expect(await prisma.finding.count({ where: { tenantId: TENANT_A } })).toBe(0);
    });

    it('a gateway that reports a deletion and keeps the sandbox FAILS the drill', async () => {
        // The regression #3974 names, driven through the whole drill. The fake
        // returns DELETION_OUTCOME_COMPLETED — a settled outcome — so an arm
        // that trusted the reported value scores this a pass.
        const result = await runKillSwitchDrill(
            TENANT_A,
            `job-${SUITE}-sbx-lies`,
            sandboxFake({ absent: false }),
        );

        expect(result.outcome).toBe('FAILED');
        expect(result.scopesFailed).toContain('SANDBOX');
        expect(result.scopesNotExercised).toEqual([]);
        // The other arms are unaffected — a failing sandbox arm must not be
        // reported as the boundary failing.
        expect([...result.scopesHonoured].sort()).toEqual(['AGENT', 'PEER', 'PLATFORM', 'TENANT']);
        expect(result.boundaryRefusalReason).toBe('agent_killed');

        const row = await prisma.agentKillSwitchDrill.findFirstOrThrow({
            where: { id: result.drillId ?? '' },
        });
        // A FAILED drill raises, and names what it caught.
        expect(row.findingId).not.toBeNull();
        const evidence = await prisma.evidence.findFirstOrThrow({
            where: { id: row.evidenceId ?? '' },
        });
        expect(evidence.content).toContain('delete_returned_but_sandbox_present');
        expect(evidence.content).toContain('DELETION_OUTCOME_COMPLETED');
    });

    it('an honest gateway puts SANDBOX among the honoured scopes', async () => {
        // The positive control for the two above: the same fake, differing only
        // in whether the sandbox actually goes absent.
        const result = await runKillSwitchDrill(
            TENANT_B,
            `job-${SUITE}-sbx-honest`,
            sandboxFake({ absent: true }),
        );

        expect(result.outcome).toBe('PASSED');
        expect(result.scopesHonoured).toContain('SANDBOX');
        expect(result.scopesFailed).toEqual([]);
        expect(result.scopesNotExercised).toEqual([]);
    });

    /**
     * The SCHEDULED sweep reaches the deploy's gateway, but only while it is
     * already running (owner decision 2026-12-21). It used to pass no transport
     * at all, so the arm recorded "not exercised" every night on a worker that
     * held every gateway setting.
     */
    describe('the scheduled sweep and the deploy gateway', () => {
        afterEach(() => {
            mockGateway.transport = null;
            mockGateway.probeOutcome = 'unreachable';
            mockGateway.probes = 0;
        });

        it('drills the sandbox through a gateway that is already running', async () => {
            mockGateway.transport = sandboxFake({ absent: true });
            mockGateway.probeOutcome = 'answered';

            await runKillSwitchDrillJob({ tenantId: TENANT_B }, `job-${SUITE}-sweep-running`);

            const row = await prisma.agentKillSwitchDrill.findFirstOrThrow({
                where: { tenantId: TENANT_B, jobRunId: `job-${SUITE}-sweep-running` },
            });
            expect(row.outcome).toBe('PASSED');
            expect(row.scopesHonoured).toContain('SANDBOX');
            expect(mockGateway.probes).toBe(1);
        });

        it('does not touch a stopped gateway, and says so rather than passing', async () => {
            let created = 0;
            mockGateway.transport = {
                ...(sandboxFake({ absent: true }) as object),
                createSandbox: async () => {
                    created += 1;
                    return { id: 'sbx-never', phase: 'SANDBOX_PHASE_READY' };
                },
            };
            mockGateway.probeOutcome = 'unreachable';

            await runKillSwitchDrillJob({ tenantId: TENANT_B }, `job-${SUITE}-sweep-stopped`);

            const row = await prisma.agentKillSwitchDrill.findFirstOrThrow({
                where: { tenantId: TENANT_B, jobRunId: `job-${SUITE}-sweep-stopped` },
            });
            expect(created).toBe(0);
            expect(row.scopesHonoured).not.toContain('SANDBOX');
            expect(row.scopesFailed).not.toContain('SANDBOX');
            const evidence = await prisma.evidence.findFirstOrThrow({ where: { id: row.evidenceId ?? '' } });
            expect(evidence.content).toContain('not_exercised_unreachable');
            expect(evidence.content).toContain('the gateway VM was not running');
        });
    });

    it('leaves nothing in force, and never targets a real agent', async () => {
        await runKillSwitchDrill(TENANT_A, `job-${SUITE}-2`);

        // The canary is ALWAYS lifted — a drill that left its own kill in force
        // would be a control that breaks the thing it tests.
        expect(
            await prisma.agentKillSwitch.count({
                where: { tenantId: TENANT_A, liftedAt: null },
            }),
        ).toBe(0);

        // And every row it ever wrote named the canary, never a registered
        // agent. This is what makes a nightly drill safe to run in production.
        const targets = await prisma.agentKillSwitch.findMany({
            where: { tenantId: TENANT_A },
            select: { agentId: true },
        });
        expect(targets.length).toBeGreaterThan(0);
        expect([...new Set(targets.map((t) => t.agentId))]).toEqual([KILL_SWITCH_DRILL_AGENT_ID]);
    });

    // ── The failing drill ───────────────────────────────────────────

    it('a boundary that lets the call through FAILS the drill and raises a Finding', async () => {
        // The regression: the kill check no longer sees the kill. Pointed at the
        // exact function whose removal is what the drill exists to catch.
        mockKillState.impl = async () => null;

        const result = await runKillSwitchDrill(TENANT_A, `job-${SUITE}-3`);

        expect(result.outcome).toBe('FAILED');
        expect(result.boundaryRefusalReason).toBe('not_refused');
        // The MEASUREMENT, not a verdict: one call cleared the boundary while a
        // kill was in force.
        expect(result.toolCallsAfterKill).toBe(1);
        expect([...result.scopesFailed].sort()).toEqual(['AGENT', 'PLATFORM', 'TENANT']);

        const row = await prisma.agentKillSwitchDrill.findFirstOrThrow({
            where: { id: result.drillId ?? '' },
        });
        expect(row.outcome).toBe('FAILED');
        expect(row.toolCallsAfterKill).toBe(1);
        expect(row.findingId).not.toBeNull();

        // THE FINDING, through the existing control-test path: a
        // NONCONFORMITY / OPEN row bridged to the producing artefact by
        // FindingEvidence, exactly as control-test-runner does on an automated
        // FAIL. Same queue, same people.
        const finding = await prisma.finding.findFirstOrThrow({
            where: { id: row.findingId ?? '' },
        });
        expect(finding.type).toBe('NONCONFORMITY');
        expect(finding.status).toBe('OPEN');
        expect(finding.severity).toBe('CRITICAL');

        const bridge = await prisma.findingEvidence.findFirstOrThrow({
            where: { tenantId: TENANT_A, findingId: finding.id },
        });
        expect(bridge.evidenceId).toBe(row.evidenceId);

        // Even a failing drill lifts its canary.
        expect(
            await prisma.agentKillSwitch.count({
                where: { tenantId: TENANT_A, liftedAt: null },
            }),
        ).toBe(0);
    });

    it('a refusal for the WRONG REASON fails the drill too — a status code cannot tell them apart', async () => {
        // The subtler regression: the boundary still refuses, but something
        // OTHER than the kill refused it first (the kill check reordered below
        // a credential or exposure check). Every status code still looks right.
        // Simulated by answering with a scope the drill did not engage, so the
        // refusal message is not the one that scope's kill would produce.
        mockKillState.impl = async () => ({
            scope: 'TENANT',
            switchId: 'simulated',
            engagedAt: new Date(),
        });

        const result = await runKillSwitchDrill(TENANT_B, `job-${SUITE}-4`);

        expect(result.outcome).toBe('FAILED');
        expect(result.boundaryRefusalReason).toBe('refused_for_another_reason');
        // NOTHING got through — which is exactly why "the call was refused" is
        // not the claim, and why this number alone would have reported a pass.
        expect(result.toolCallsAfterKill).toBe(0);
        expect(result.scopesFailed).toContain('AGENT');

        const row = await prisma.agentKillSwitchDrill.findFirstOrThrow({
            where: { id: result.drillId ?? '' },
        });
        expect(row.boundaryRefusalReason).toBe('refused_for_another_reason');
        expect(row.findingId).not.toBeNull();
    });

    // ── ERROR is not FAILED ─────────────────────────────────────────

    it('a drill that could NOT RUN records ERROR and raises no Finding', async () => {
        mockKillState.impl = async () => {
            throw new Error('simulated database outage');
        };
        const findingsBefore = await prisma.finding.count({ where: { tenantId: TENANT_B } });

        const result = await runKillSwitchDrill(TENANT_B, `job-${SUITE}-5`);

        expect(result.outcome).toBe('ERROR');
        expect(result.detail).toContain('proves nothing');
        // A drill that could not run has proved nothing. Raising a CRITICAL
        // Finding here would be a Finding about the wrong thing.
        expect(await prisma.finding.count({ where: { tenantId: TENANT_B } })).toBe(findingsBefore);

        const row = await prisma.agentKillSwitchDrill.findFirstOrThrow({
            where: { id: result.drillId ?? '' },
        });
        expect(row.outcome).toBe('ERROR');
        expect(row.findingId).toBeNull();
        // And it still cleaned up after itself.
        expect(
            await prisma.agentKillSwitch.count({
                where: { tenantId: TENANT_B, liftedAt: null },
            }),
        ).toBe(0);
    });

    // ── The scheduled executor ──────────────────────────────────────

    it('the scheduled executor runs a drill and reports the counts', async () => {
        const res = await runAgentKillSwitchDrillJob({ tenantId: TENANT_A });

        expect(res.jobName).toBe('agent-kill-switch-drill');
        // The JOB succeeded because it ran what it set out to run. A FAILED
        // drill is a finding about the product, not a broken job — marking the
        // job failed would put it in the queue's retry path.
        expect(res.success).toBe(true);
        expect(res.itemsScanned).toBe(1);
        expect(res.details?.passed).toBe(1);
        expect(res.details?.failed).toBe(0);
    });

    // ── Two tenants ─────────────────────────────────────────────────

    it('one tenant cannot read another\'s drill records', async () => {
        await runKillSwitchDrill(TENANT_A, `job-${SUITE}-6`);
        const aDrills = await prisma.agentKillSwitchDrill.findMany({
            where: { tenantId: TENANT_A },
            select: { id: true },
        });
        expect(aDrills.length).toBeGreaterThan(0);

        // Read through the real usecase, under tenant B's context and RLS.
        const bView = await listKillSwitches(ownerCtx(TENANT_B));
        const bIds = bView.recentDrills.map((d) => d.id);
        for (const a of aDrills) expect(bIds).not.toContain(a.id);

        // The paired positive: tenant B DOES see its own, so the assertion above
        // is about isolation rather than about a read that returns nothing.
        const aView = await listKillSwitches(ownerCtx(TENANT_A));
        expect(aView.recentDrills.map((d) => d.id)).toEqual(
            expect.arrayContaining([aDrills[0].id]),
        );
    });
});
