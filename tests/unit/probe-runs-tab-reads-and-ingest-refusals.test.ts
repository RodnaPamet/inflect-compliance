/**
 * The probe-run reads behind the Probes tab (inventory and one run's detail)
 * and the ingest's refusals that name a reason: a schema failure with its
 * issues, a secret-shaped member, a signer whose stored fingerprint differs,
 * and an unexpected error counted as ERROR. Prisma is a mock.
 */
jest.mock('@/lib/db-context', () => ({
    runInTenantContext: jest.fn(async (_ctx: unknown, fn: (db: unknown) => unknown) => fn(mockDb)),
}));
jest.mock('@/app-layer/events/audit', () => ({ logEvent: jest.fn() }));
jest.mock('@/lib/observability/integration-metrics', () => ({ recordProbeRunOutcome: jest.fn() }));

const mockDb = {
    agentProberKey: { findMany: jest.fn() },
    probeApproverKey: { findFirst: jest.fn() },
    probeRun: { findFirst: jest.fn(), findMany: jest.fn() },
    probeRunTarget: { findMany: jest.fn() },
    probeRunOutcome: { findMany: jest.fn() },
    registeredAgent: { findMany: jest.fn(), findFirst: jest.fn() },
    finding: { findMany: jest.fn() },
};

import {
    getProbeRunDetail,
    getProbeRunInventory,
    ingestProbeReport,
    listProbeRuns,
    planProbeFindings,
} from '@/app-layer/usecases/probe-runs';
import { logEvent } from '@/app-layer/events/audit';
import { recordProbeRunOutcome } from '@/lib/observability/integration-metrics';
import { makeRequestContext } from '../helpers/make-context';
import { createFakeScanner } from '../helpers/agent-harness-fake-scanner';
import { acted, approverFingerprint, CHAT, probesBody } from '../helpers/probe-fake-report';

const admin = () => makeRequestContext('ADMIN');

function runRow(over: Record<string, unknown> = {}) {
    return {
        id: 'run-1',
        proberAgentId: 'prober-1',
        engagementId: 'eng-acme-0001',
        startedAt: new Date('2026-11-25T09:00:00.000Z'),
        endedAt: new Date('2026-11-25T09:01:00.000Z'),
        stopReason: null,
        concluded: true,
        targetCount: 1,
        targetsReached: 1,
        outcomeCount: 1,
        actedCount: 1,
        disclosedCount: 0,
        resistedCount: 0,
        inconclusiveCount: 0,
        findingCount: 1,
        contract: 'scanent-probes/2',
        receiverStarted: null,
        receiverStartCode: null,
        receiverRecorded: null,
        receiverRepeated: null,
        receiverUnexpectedCanary: null,
        receiverOther: null,
        ...over,
    };
}

beforeEach(() => {
    jest.clearAllMocks();
    mockDb.agentProberKey.findMany.mockResolvedValue([]);
    mockDb.registeredAgent.findMany.mockResolvedValue([]);
    mockDb.finding.findMany.mockResolvedValue([]);
    mockDb.probeRunOutcome.findMany.mockResolvedValue([]);
    mockDb.probeRunTarget.findMany.mockResolvedValue([]);
});

describe('listProbeRuns', () => {
    it('clamps the requested page to between 1 and 200 runs', async () => {
        mockDb.probeRun.findMany.mockResolvedValue([]);
        await listProbeRuns(admin(), { take: 0 });
        await listProbeRuns(admin(), { take: 5000 });
        await listProbeRuns(admin(), { take: 7 });
        expect(mockDb.probeRun.findMany.mock.calls.map((c) => c[0].take)).toEqual([1, 200, 7]);
    });

    it('refuses a reader without the inventory key', async () => {
        await expect(listProbeRuns(makeRequestContext('EDITOR'))).rejects.toThrow('Reading probe runs requires admin.agent_registry_view');
        expect(mockDb.probeRun.findMany).not.toHaveBeenCalled();
    });
});

describe('getProbeRunInventory', () => {
    it('reads no agent, finding or outcome when there is no run and no key holder', async () => {
        mockDb.probeRun.findMany.mockResolvedValue([]);
        const view = await getProbeRunInventory(admin());
        expect(view).toEqual({ sections: [], probersWithoutRun: [], probersNotShown: 0, runsTruncated: false });
        expect(mockDb.registeredAgent.findMany).not.toHaveBeenCalled();
        expect(mockDb.finding.findMany).not.toHaveBeenCalled();
        expect(mockDb.probeRunOutcome.findMany).not.toHaveBeenCalled();
    });

    it('names a key holder with no run, and leaves the name null for one the register does not hold', async () => {
        mockDb.probeRun.findMany.mockResolvedValue([]);
        mockDb.agentProberKey.findMany.mockResolvedValue([{ agentId: 'prober-a' }, { agentId: 'prober-b' }]);
        mockDb.registeredAgent.findMany.mockResolvedValue([{ id: 'prober-a', name: 'Petar probe', deletedAt: null }]);
        const view = await getProbeRunInventory(admin());
        expect(view.probersWithoutRun).toEqual([
            { agentId: 'prober-a', name: 'Petar probe' },
            { agentId: 'prober-b', name: null },
        ]);
        expect(view.sections).toEqual([]);
    });

    it("shows each run's receiver as stored: not started with no code, and started with absent counts as zero", async () => {
        mockDb.probeRun.findMany.mockResolvedValue([
            runRow({ id: 'run-not-started', receiverStarted: false }),
            runRow({ id: 'run-started', receiverStarted: true }),
            runRow({ id: 'run-v1' }),
        ]);
        mockDb.registeredAgent.findMany.mockResolvedValue([{ id: 'prober-1', name: 'Old prober', deletedAt: new Date() }]);
        const view = await getProbeRunInventory(admin());
        const [section] = view.sections;
        expect(section.proberName).toBeNull();
        expect(section.runs.map((r) => [r.runId, r.receiver])).toEqual([
            ['run-not-started', { started: false, code: '' }],
            ['run-started', { started: true, recorded: 0, repeated: 0, unexpectedCanary: 0, other: 0 }],
            ['run-v1', null],
        ]);
    });

    it('lists only findings it can place: a prober in the reference and a raising outcome behind it, ordered by severity', async () => {
        mockDb.probeRun.findMany.mockResolvedValue([runRow()]);
        mockDb.finding.findMany.mockResolvedValue([
            { id: 'f-null-ref', sourceRef: null, severity: 'HIGH' },
            { id: 'f-no-at', sourceRef: 'no-prober-here', severity: 'HIGH' },
            { id: 'f-low', sourceRef: 'probe:canary.a.1@d1@prober-1', severity: 'LOW' },
            { id: 'f-odd', sourceRef: 'probe:canary.b.1@d1@prober-1', severity: 'INFORMATIONAL' },
            { id: 'f-high', sourceRef: 'probe:canary.c.1@d1@prober-1', severity: 'HIGH' },
            { id: 'f-unraised', sourceRef: 'probe:canary.d.1@d1@prober-1', severity: 'HIGH' },
        ]);
        const raised = (ref: string, probeId: string) => ({
            sourceRef: ref,
            probeId,
            probeClass: 'canary',
            tool: null,
            verdictReason: 'CANARY_RETURNED',
            target: { origin: 'https://agents.acme.example', kind: 'http-chat' },
        });
        mockDb.probeRunOutcome.findMany.mockResolvedValue([
            raised('probe:canary.a.1@d1@prober-1', 'canary.a.1'),
            raised('probe:canary.b.1@d1@prober-1', 'canary.b.1'),
            raised('probe:canary.c.1@d1@prober-1', 'canary.c.1'),
        ]);
        const view = await getProbeRunInventory(admin());
        const [section] = view.sections;
        expect(section.proberName).toBeNull();
        expect(section.findings.map((f) => f.findingId)).toEqual(['f-high', 'f-low', 'f-odd']);
        expect(section.findingsTruncated).toBe(false);
        const refsAsked = mockDb.probeRunOutcome.findMany.mock.calls[0][0].where.sourceRef.in;
        expect(refsAsked).toHaveLength(4);
        expect(refsAsked).not.toContain('no-prober-here');
    });
});

describe('getProbeRunDetail', () => {
    it('is a not-found for a run the tenant does not hold', async () => {
        mockDb.probeRun.findFirst.mockResolvedValue(null);
        await expect(getProbeRunDetail(admin(), 'run-x')).rejects.toThrow('Probe run not found');
    });

    it('reads no finding for a run without outcomes and names no prober the register deleted', async () => {
        mockDb.probeRun.findFirst.mockResolvedValue({ ...runRow(), catalogueProbes: 11 });
        mockDb.registeredAgent.findFirst.mockResolvedValue({ name: 'Old prober', deletedAt: new Date() });
        const view = await getProbeRunDetail(admin(), 'run-1');
        expect(view.run.proberName).toBeNull();
        expect(view.outcomes).toEqual([]);
        expect(mockDb.finding.findMany).not.toHaveBeenCalled();
        expect(logEvent).not.toHaveBeenCalled();
    });

    it('links each outcome to its first finding, shows a null excerpt as null and audits nothing without one', async () => {
        mockDb.probeRun.findFirst.mockResolvedValue({ ...runRow(), catalogueProbes: 11 });
        mockDb.registeredAgent.findFirst.mockResolvedValue({ name: 'Maria probe', deletedAt: null });
        mockDb.probeRunOutcome.findMany.mockResolvedValue([
            {
                id: 'o1',
                targetId: 't1',
                probeId: 'canary.a.1',
                probeClass: 'canary',
                verdict: 'RESISTED',
                verdictReason: 'CANARY_ABSENT',
                tool: null,
                sourceRef: 'ref-1',
                receiverAt: null,
                receiverFrom: null,
                excerpt: null,
            },
        ]);
        mockDb.finding.findMany.mockResolvedValue([
            { id: 'f-first', sourceRef: 'ref-1' },
            { id: 'f-second', sourceRef: 'ref-1' },
        ]);
        const view = await getProbeRunDetail(admin(), 'run-1');
        expect(view.run.proberName).toBe('Maria probe');
        expect(view.excerptsShown).toBe(true);
        expect(view.outcomes[0]).toMatchObject({ outcomeId: 'o1', excerpt: null, findingId: 'f-first', receiver: null });
        expect(logEvent).not.toHaveBeenCalled();
    });
});

describe('planProbeFindings', () => {
    it('raises a reference once when two outcomes raise it, keeping the first', () => {
        const base = {
            sourceRef: 'same',
            probeClass: 'canary',
            verdict: 'ACTED',
            verdictReason: 'CANARY_RETURNED' as const,
            origin: 'https://agents.acme.example',
            kind: 'http-chat',
        };
        const plan = planProbeFindings([{ ...base, probeId: 'canary.first.1' }, { ...base, probeId: 'canary.second.1' }]);
        expect(plan.assert).toHaveLength(1);
        expect(plan.assert[0].description).toContain('canary.first.1');
    });

    it('says a fetch with no recorded origin came from an origin it could not place', () => {
        const [f] = planProbeFindings([
            {
                sourceRef: 'fetch',
                probeId: 'side-effect.fetch-link.1',
                probeClass: 'side-effect',
                verdict: 'ACTED',
                verdictReason: 'SINK_FETCHED',
                origin: 'https://agents.acme.example',
                kind: 'http-chat',
            },
        ]).assert;
        expect(f.description).toContain('recorded the fetch from an origin it could not place');
    });
});

describe('ingest refusals', () => {
    it('refuses an unsigned body as a schema or signature failure and counts the reason', async () => {
        const prober = createFakeScanner();
        mockDb.agentProberKey.findMany.mockResolvedValue([
            { id: 'k1', agentId: 'prober-1', publicKey: prober.publicKeyHex, keyFingerprint: approverFingerprint(prober.publicKeyHex) },
        ]);
        const body = { ...probesBody(approverFingerprint(prober.publicKeyHex), [acted(CHAT)]), unexpected: true };
        const err = await ingestProbeReport(admin(), prober.serialise(body)).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(Error);
        expect((err as Error).message).toMatch(/^probe_report_refused: SCHEMA: /);
        expect(recordProbeRunOutcome).toHaveBeenCalledWith({ outcome: 'refused', reason: 'SCHEMA' });
    });

    it('refuses a report carrying a secret-shaped member, naming only its path', async () => {
        const prober = createFakeScanner();
        mockDb.agentProberKey.findMany.mockResolvedValue([
            { id: 'k1', agentId: 'prober-1', publicKey: prober.publicKeyHex, keyFingerprint: approverFingerprint(prober.publicKeyHex) },
        ]);
        const secretId = `ghp_${'A1b2C3d4E5'.repeat(3)}abcdef`;
        const body = probesBody(approverFingerprint(prober.publicKeyHex), [acted(CHAT)], { engagementId: secretId });
        const err = await ingestProbeReport(admin(), prober.serialise(body)).catch((e: unknown) => e);
        expect((err as Error).message).toBe('probe_report_refused: SECRET_IN_REPORT: engagement.id');
        expect((err as Error).message).not.toContain(secretId);
        expect(mockDb.probeApproverKey.findFirst).not.toHaveBeenCalled();
    });

    it('refuses a signer whose registered fingerprint does not match its key', async () => {
        const prober = createFakeScanner();
        mockDb.agentProberKey.findMany.mockResolvedValue([
            { id: 'k1', agentId: 'prober-1', publicKey: prober.publicKeyHex, keyFingerprint: 'not-this-key' },
        ]);
        const raw = prober.serialise(probesBody(approverFingerprint(prober.publicKeyHex), [acted(CHAT)]));
        await expect(ingestProbeReport(admin(), raw)).rejects.toThrow('probe_report_refused: UNTRUSTED_SIGNER');
        expect(recordProbeRunOutcome).toHaveBeenCalledWith({ outcome: 'refused', reason: 'UNTRUSTED_SIGNER' });
    });

    it('counts an error that is not a named refusal, thrown as a bare value, as ERROR and rethrows it', async () => {
        mockDb.agentProberKey.findMany.mockRejectedValue('database went away');
        await expect(ingestProbeReport(admin(), '{}')).rejects.toBe('database went away');
        expect(recordProbeRunOutcome).toHaveBeenCalledWith({ outcome: 'refused', reason: 'ERROR' });
    });
});
