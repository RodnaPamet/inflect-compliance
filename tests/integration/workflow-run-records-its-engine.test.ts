/**
 * WHICH ENGINE WALKED THIS RUN — recorded, and recorded truthfully.
 *
 * ── WHAT WAS WRONG ──────────────────────────────────────────────────────────
 *
 * `startWorkflowRun` resolved the driver, wrote it into the hash-chained trail
 * under a key documented as "Which engine walked this run", and then called
 * `executeFrom` WITHOUT it — so the executor took its parameter default and
 * `selectRunDriver` was handed `static` no matter what the tenant was
 * configured for. `resumeWorkflowRun` resolved nothing at all.
 *
 * Today every answer is `static`, so the entry is true by coincidence. The
 * coincidence ends the moment `DRIVER_IMPLEMENTED.flue` flips: the trail would
 * say `flue` for a run the static engine walked, in an append-only row, about
 * precisely the question an incident review opens it to ask.
 *
 * ── WHY THE THREE KEYS, AND WHY THIS TEST CAN SEE THE DIFFERENCE ────────────
 *
 * A single value cannot explain an engine choice, because three separate
 * parties have a say:
 *
 *   driverRequested — what the DEFINITION asked for
 *   driverAllowed   — what the DEPLOYMENT permits (env ∧ tenant ∧ implemented)
 *   driver          — what actually WALKED it, the intersection
 *
 * `driverAllowed` cannot be anything but `static` until a second driver is
 * implemented, so a test that only watched that key would be pinning a
 * constant. `driverRequested` is settable TODAY — a definition may ask for
 * `flue` — which is what makes the divergence below observable rather than
 * hypothetical: one workflow asks for an engine it cannot have, and the run
 * records the request, the refusal and the engine that really ran.
 */
/**
 * ── THE FLUE CASES, AND WHAT THEY MOCK ──────────────────────────────────────
 *
 * The opening entry's role models (D-L3-1) are resolved only when the CHOSEN
 * engine is Flue, and that branch is wiring a pure-function test cannot see: a
 * start path that wrote null, or swapped the two roles, would leave every
 * resolver test green. So two cases below start a real Flue run on the real
 * start path and read the hash-chained row back.
 *
 * Three module boundaries are switched for those cases only — the deployment
 * permitting Flue, the register vouching for the caller, the worker hand-off —
 * exactly as `workflow-run-skill-pin.test.ts` does. Each mock passes through
 * to the real module by default, so every static case above is unchanged.
 *
 * The deployment's model variables are overridden through `envOverrides`, and
 * the worker is given a model DIFFERENT from the supervisor's: with the
 * fallback (worker = supervisor), a start path that swapped the two keys would
 * record the same row and pass.
 */
const envOverrides: Record<string, string | undefined> = {};
jest.mock('@/env', () => {
    const actual = jest.requireActual('@/env');
    return {
        ...actual,
        env: new Proxy(actual.env, {
            get: (target, key) => (typeof key === 'string' && key in envOverrides ? envOverrides[key] : Reflect.get(target, key)),
        }),
    };
});
jest.mock('@/lib/agentic/agent-driver-policy', () => {
    const actual = jest.requireActual('@/lib/agentic/agent-driver-policy');
    return { ...actual, resolveDriverForRun: jest.fn(actual.resolveDriverForRun) };
});
jest.mock('@/lib/agentic/agent-registration-gate', () => {
    const actual = jest.requireActual('@/lib/agentic/agent-registration-gate');
    return { ...actual, evaluateAgentRegistration: jest.fn(actual.evaluateAgentRegistration) };
});
jest.mock('@/app-layer/jobs/queue', () => ({
    ...jest.requireActual('@/app-layer/jobs/queue'),
    enqueue: jest.fn(async () => undefined),
}));

import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'crypto';

import { DB_URL, DB_AVAILABLE } from './db-helper';
import { hashForLookup } from '@/lib/security/encryption';
import { registerWorkflow } from '@/lib/agentic/workflow-registry';
import { startWorkflowRun, resumeWorkflowRun } from '@/app-layer/usecases/workflow-runs';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';
import { resolveDriverForRun } from '@/lib/agentic/agent-driver-policy';
import { evaluateAgentRegistration } from '@/lib/agentic/agent-registration-gate';
import { enqueue } from '@/app-layer/jobs/queue';
import { FLUE_PROVIDER_IDS } from '@/lib/agentic/flue/model-selection';

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: DB_URL }), transactionOptions: TENANT_TX_OPTIONS });
const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(60_000);

const SUITE = `eng-${randomUUID().slice(0, 8)}`;
const TENANT = `t-${SUITE}`;
const USER = `u-${SUITE}`;
/** Asks for nothing, so it takes the default. */
const WF_DEFAULT = `eng-default-${SUITE}`;
/** Asks for an engine this build does not have. */
const WF_ASKS_FLUE = `eng-flue-${SUITE}`;

const ctx = () =>
    makeRequestContext('ADMIN', { tenantId: TENANT, tenantSlug: TENANT, userId: USER });

type AuditDetails = {
    driver?: unknown;
    driverAllowed?: unknown;
    driverRequested?: unknown;
    driverReason?: unknown;
    modelSupervisor?: unknown;
    modelWorker?: unknown;
    modelWorkerBasis?: unknown;
    modelRefusal?: unknown;
};

/** The newest audit row for one action on one run, parsed. */
async function auditDetails(runId: string, action: string): Promise<AuditDetails> {
    const row = await prisma.auditLog.findFirst({
        where: { tenantId: TENANT, entityId: runId, action },
        orderBy: { createdAt: 'desc' },
        select: { detailsJson: true },
    });
    expect(row).not.toBeNull();
    return (row?.detailsJson ?? {}) as AuditDetails;
}

describeFn('a run records which engine walked it (real DB, real engine)', () => {
    beforeAll(async () => {
        await prisma.$connect();
        await prisma.tenant.create({ data: { id: TENANT, name: TENANT, slug: TENANT } });
        // Its runs stay at work, beside each other.
        await prisma.tenantSecuritySettings.create({ data: { tenantId: TENANT, agentMaxConcurrentRuns: 50 } });
        const email = `${TENANT}@example.test`;
        await prisma.user.create({
            data: { id: USER, email, emailHash: hashForLookup(email) },
        });
        await prisma.tenantMembership.create({
            data: { tenantId: TENANT, userId: USER, role: 'OWNER', status: 'ACTIVE' },
        });

        // A checkpoint in both, so `resumeWorkflowRun` has something to resume.
        const steps = [
            { kind: 'HUMAN_CHECKPOINT' as const, label: 'review', approvalWindow: '24h' as const },
            {
                kind: 'SYNTHESIS' as const,
                label: 'summary',
                synthesize: () => ({ text: 'done' }),
            },
        ];
        registerWorkflow({
            key: WF_DEFAULT,
            name: 'Default engine',
            description: 'asks for no driver',
            steps,
        });
        registerWorkflow({
            key: WF_ASKS_FLUE,
            name: 'Asks for flue',
            description: 'asks for a driver this build does not implement',
            driver: 'flue',
            steps,
        });
    });

    afterAll(async () => {
        if (TENANT) {
            await prisma.workflowStep.deleteMany({ where: { tenantId: TENANT } }).catch(() => {});
            await prisma.workflowRun.deleteMany({ where: { tenantId: TENANT } }).catch(() => {});
            await deleteAuditRowsForTenants(prisma, TENANT).catch(() => {});
            await prisma.$transaction(async (tx) => {
                await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
                await tx.$executeRawUnsafe(
                    `DELETE FROM "TenantMembership" WHERE "tenantId" = $1`,
                    TENANT,
                );
            }).catch(() => {});
            await prisma.tenantSecuritySettings.deleteMany({ where: { tenantId: TENANT } });
            await prisma.tenant.deleteMany({ where: { id: TENANT } });
            await prisma.user.deleteMany({ where: { id: USER } });
        }
        await prisma.$disconnect();
    });

    it('stamps the engine on the run row, by the real start path', async () => {
        const { runId } = await startWorkflowRun(ctx(), WF_DEFAULT, {});

        const row = await prisma.workflowRun.findUniqueOrThrow({
            where: { id: runId },
            select: { driver: true },
        });
        expect(row.driver).toBe('STATIC');
    });

    it('the row and the audit entry name the SAME engine', async () => {
        // Two independent write sites, one fact. Stamping the chosen driver on
        // the row and the permitted one in the trail would pass every other
        // assertion in this file and still leave the two disagreeing.
        const { runId } = await startWorkflowRun(ctx(), WF_DEFAULT, {});

        const row = await prisma.workflowRun.findUniqueOrThrow({
            where: { id: runId },
            select: { driver: true },
        });
        const details = await auditDetails(runId, 'WORKFLOW_RUN_STARTED');

        expect(String(details.driver).toUpperCase()).toBe(row.driver);
    });

    it('a definition asking for an engine it cannot have gets static, and the trail says all three', async () => {
        // THE DIVERGENCE. `driverRequested` is `flue` and `driver` is `static`,
        // so an assertion on either one alone would be satisfied by a column
        // hard-wired to the other.
        const { runId } = await startWorkflowRun(ctx(), WF_ASKS_FLUE, {});

        const details = await auditDetails(runId, 'WORKFLOW_RUN_STARTED');
        expect({
            requested: details.driverRequested,
            allowed: details.driverAllowed,
            ran: details.driver,
        }).toEqual({ requested: 'flue', allowed: 'static', ran: 'static' });

        const row = await prisma.workflowRun.findUniqueOrThrow({
            where: { id: runId },
            select: { driver: true },
        });
        expect(row.driver).toBe('STATIC');
    });

    it('a definition that asks for nothing records a request of static, not null', async () => {
        // `requestedDriver` defaults rather than reporting absence, so the
        // three keys are always comparable with each other.
        const { runId } = await startWorkflowRun(ctx(), WF_DEFAULT, {});

        const details = await auditDetails(runId, 'WORKFLOW_RUN_STARTED');
        expect(details.driverRequested).toBe('static');
    });

    it('a run no Flue model reasons for records both role models as null, not absent (D-L3-1)', async () => {
        // The supervisor and worker specifiers are written beside `driver` in
        // the opening entry. A static run resolves neither, and says so with a
        // value — an absent key and a null hash differently in the chain.
        const { runId } = await startWorkflowRun(ctx(), WF_DEFAULT, {});

        const details = await auditDetails(runId, 'WORKFLOW_RUN_STARTED');
        expect({
            modelSupervisor: details.modelSupervisor,
            modelWorker: details.modelWorker,
            modelWorkerBasis: details.modelWorkerBasis,
            modelRefusal: details.modelRefusal,
        }).toEqual({ modelSupervisor: null, modelWorker: null, modelWorkerBasis: null, modelRefusal: null });
        expect(Object.keys(details)).toEqual(expect.arrayContaining(['modelSupervisor', 'modelWorker']));
    });

    // ── A FLUE RUN'S OPENING ENTRY CARRIES BOTH SPECIFIERS (D-L3-1) ─────────
    //
    // The roadmap's test (nemotron-reasoning.md 1.2 / 1.5): the supervisor's
    // and the worker's model, each under its own key, in the row written
    // before the walk.
    describe("a run's opening entry carries both specifiers", () => {
        const SUPERVISOR = 'claude-supervisor-test';
        const WORKER = 'claude-worker-test';

        /** Start one run the real start path routes to Flue, and hand it to no worker. */
        async function startFlueRun(): Promise<string> {
            jest.mocked(resolveDriverForRun).mockResolvedValueOnce({ driver: 'flue', reason: null });
            jest.mocked(evaluateAgentRegistration).mockResolvedValueOnce(
                { standing: 'vouched' } as Awaited<ReturnType<typeof evaluateAgentRegistration>>,
            );
            const { runId, status } = await startWorkflowRun(ctx(), WF_ASKS_FLUE, {});
            // It went to the worker queue, so it really was walked as Flue.
            expect(status).toBe('RUNNING');
            expect(jest.mocked(enqueue)).toHaveBeenCalledWith('agent-run-execute', { tenantId: TENANT, runId, segment: expect.any(Number) }, { jobId: expect.stringMatching(/^agent-run-/) });
            return runId;
        }

        beforeEach(() => {
            for (const k of Object.keys(envOverrides)) delete envOverrides[k];
            Object.assign(envOverrides, {
                ANTHROPIC_API_KEY: 'sk-test', // only its presence is read; nothing is sent
                AGENT_FLUE_MODEL: SUPERVISOR,
                AGENT_FLUE_WORKER_MODEL: WORKER,
                AI_LOCAL_BASE_URL: undefined,
            });
        });

        afterAll(() => {
            for (const k of Object.keys(envOverrides)) delete envOverrides[k];
        });

        it('records the supervisor and the worker, each under its own key, for an EXTERNAL tenant', async () => {
            const runId = await startFlueRun();

            const details = await auditDetails(runId, 'WORKFLOW_RUN_STARTED');
            expect(details.driver).toBe('flue');
            expect({
                modelSupervisor: details.modelSupervisor,
                modelWorker: details.modelWorker,
                modelWorkerBasis: details.modelWorkerBasis,
                modelRefusal: details.modelRefusal,
            }).toEqual({
                modelSupervisor: `${FLUE_PROVIDER_IDS.external}/${SUPERVISOR}`,
                modelWorker: `${FLUE_PROVIDER_IDS.external}/${WORKER}`,
                modelWorkerBasis: 'CONFIGURED',
                modelRefusal: null,
            });
        });

        it("reads the TENANT's residency: a LOCAL_ONLY tenant with no gateway records the refusal, not the external models", async () => {
            // The same deployment variables as the case above. Only the
            // tenant's posture differs, so a start path that resolved without
            // reading the tenant row would record the external specifiers here.
            await prisma.tenantSecuritySettings.update({ where: { tenantId: TENANT }, data: { aiResidency: 'LOCAL_ONLY' } });
            try {
                const runId = await startFlueRun();

                const details = await auditDetails(runId, 'WORKFLOW_RUN_STARTED');
                expect({
                    modelSupervisor: details.modelSupervisor,
                    modelWorker: details.modelWorker,
                    modelWorkerBasis: details.modelWorkerBasis,
                    modelRefusal: details.modelRefusal,
                }).toEqual({
                    modelSupervisor: null,
                    modelWorker: null,
                    modelWorkerBasis: null,
                    modelRefusal: 'LOCAL_GATEWAY_NOT_CONFIGURED',
                });
            } finally {
                await prisma.tenantSecuritySettings.update({ where: { tenantId: TENANT }, data: { aiResidency: 'EXTERNAL' } });
            }
        });
    });

    it('a RESUME names its own engine — it used to name none at all', async () => {
        // A resume is a fresh authorization moment: it re-resolves the
        // invocation and the policy card, and it now re-resolves the driver
        // too. Before this the entry carried `{ category: 'access' }` and
        // nothing else, so a mid-run driver change was invisible on every
        // surface.
        const { runId, status } = await startWorkflowRun(ctx(), WF_ASKS_FLUE, {});
        expect(status).toBe('AWAITING_APPROVAL');

        await resumeWorkflowRun(ctx(), runId);

        const details = await auditDetails(runId, 'WORKFLOW_RUN_RESUMED');
        expect({
            requested: details.driverRequested,
            allowed: details.driverAllowed,
            ran: details.driver,
        }).toEqual({ requested: 'flue', allowed: 'static', ran: 'static' });
    });

    it('the run row does NOT move when the run resumes', async () => {
        // The column records what the run OPENED under — the same deliberate
        // narrowing `policyCardVersion` carries. The trail is where a
        // per-segment change becomes visible, and the two answer different
        // questions on purpose.
        const { runId } = await startWorkflowRun(ctx(), WF_DEFAULT, {});
        const before = await prisma.workflowRun.findUniqueOrThrow({
            where: { id: runId },
            select: { driver: true },
        });

        await resumeWorkflowRun(ctx(), runId);

        const after = await prisma.workflowRun.findUniqueOrThrow({
            where: { id: runId },
            select: { driver: true },
        });
        expect(after.driver).toBe(before.driver);
    });
});
