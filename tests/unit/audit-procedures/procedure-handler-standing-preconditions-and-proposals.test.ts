/**
 * The audit procedure handler over a fake transaction with each procedure's
 * population reader stubbed: every auditor-standing refusal, the period and
 * population preconditions, a binding sample reused or redrawn per
 * sub-population, and exceptions raised, reused or left unproposed.
 */
jest.mock('@/lib/agentic/kill-switch', () => ({
    resolveKillState: (...args: unknown[]) => mockResolveKillState(...args),
}));
jest.mock('@/app-layer/context-system', () => ({
    resolveMemberContext: (...args: unknown[]) => mockResolveMemberContext(...args),
}));
jest.mock('@/app-layer/usecases/auditor-independence', () => ({
    evaluateOwnerIndependenceInTx: (...args: unknown[]) => mockEvaluateIndependence(...args),
}));
jest.mock('@/app-layer/usecases/audit-workpaper', () => ({
    recordAuditWorkpaperInTx: (...args: unknown[]) => mockRecordWorkpaper(...args),
}));
jest.mock('@/app-layer/repositories/AuditWorkpaperRepository', () => ({
    AuditWorkpaperRepository: { findBindingSample: (...args: unknown[]) => mockFindBindingSample(...args) },
}));
jest.mock('@/lib/mcp/auth', () => ({
    resolveMcpInvocation: (...args: unknown[]) => mockResolveMcpInvocation(...args),
}));
jest.mock('@/lib/mcp/tools/propose-tools', () => ({
    runProposeTool: (...args: unknown[]) => mockRunProposeTool(...args),
}));
jest.mock('@/app-layer/services/audit-procedures/leaver-timeliness', () => ({
    leaverTimeliness: { read: (...args: unknown[]) => mockRead(...args) },
}));
jest.mock('@/app-layer/services/audit-procedures/recertification-completeness', () => ({
    recertificationCompleteness: { read: (...args: unknown[]) => mockRead(...args) },
}));
jest.mock('@/app-layer/services/audit-procedures/time-bounded-access-expiry', () => ({
    timeBoundedAccessExpiry: { read: (...args: unknown[]) => mockRead(...args) },
}));
jest.mock('@/app-layer/services/audit-procedures/privileged-access', () => ({
    privilegedAccess: { read: (...args: unknown[]) => mockRead(...args) },
}));
jest.mock('@/app-layer/services/audit-procedures/agent-authority-conformance', () => ({
    agentAuthorityConformance: { read: (...args: unknown[]) => mockRead(...args) },
}));

const mockResolveKillState = jest.fn();
const mockResolveMemberContext = jest.fn();
const mockEvaluateIndependence = jest.fn();
const mockRecordWorkpaper = jest.fn();
const mockFindBindingSample = jest.fn();
const mockResolveMcpInvocation = jest.fn();
const mockRunProposeTool = jest.fn();
const mockRead = jest.fn();

import { auditProcedureHandler } from '@/app-layer/services/audit-procedures';
import type { PopulationReading } from '@/app-layer/services/audit-procedures/shared';
import type { AutomationHandlerInput, AutomationHandlerResult } from '@/app-layer/jobs/control-test-runner';
import type { UnitJudgement } from '@/lib/agentic/audit-procedure-library';
import type { PrismaTx } from '@/lib/db-context';
import { makeRequestContext } from '../../helpers/make-context';

const T = 'tenant-proc';
const NOW = new Date('2026-12-21T12:00:00Z');
const SCHEDULED = new Date('2026-12-21T06:00:00Z');

interface Agent {
    id: string;
    isAuditor: boolean;
    status: string;
    ownerUserId: string;
}

interface DbState {
    agent: Agent | null;
    tools: string[];
    priorWorkpapers: { exceptionsJson: unknown }[];
    priorProposals: { id: string; status: string; createdEntityId: string | null }[];
    findings: { id: string }[];
}

function state(over: Partial<DbState> = {}): DbState {
    return {
        agent: { id: 'auditor-1', isAuditor: true, status: 'ACTIVE', ownerUserId: 'owner-maria' },
        tools: ['propose_finding'],
        priorWorkpapers: [],
        priorProposals: [],
        findings: [],
        ...over,
    };
}

interface FakeDb {
    db: PrismaTx;
    agentProposalFindMany: jest.Mock;
    findingFindMany: jest.Mock;
    executeRaw: jest.Mock;
}

function fakeDb(s: DbState): FakeDb {
    const agentProposalFindMany = jest.fn(async () => s.priorProposals);
    const findingFindMany = jest.fn(async () => s.findings);
    const executeRaw = jest.fn(async () => 1);
    const db = {
        registeredAgent: { findFirst: jest.fn(async () => s.agent) },
        registeredAgentTool: { findMany: jest.fn(async () => s.tools.map((toolName) => ({ toolName }))) },
        auditWorkpaper: { findMany: jest.fn(async () => s.priorWorkpapers) },
        agentProposal: { findMany: agentProposalFindMany },
        finding: { findMany: findingFindMany },
        $executeRawUnsafe: executeRaw,
    };
    return { db: db as unknown as PrismaTx, agentProposalFindMany, findingFindMany, executeRaw };
}

function input(db: PrismaTx, automationConfig: unknown): AutomationHandlerInput {
    return {
        tenantId: T,
        planId: 'plan-1',
        controlId: 'control-1',
        automationType: 'INTEGRATION',
        automationConfig,
        scheduledFor: SCHEDULED,
        runId: 'run-1',
        db,
    };
}

const AGENT_CONFIG = { procedure: 'agent.authority_conformance', auditorAgentId: 'auditor-1', periodLabel: '2026-11' };

function pass(unitId: string): UnitJudgement {
    return { unitId, outcome: 'PASS', code: null, exceptionCodes: [] };
}
function exception(unitId: string, ...codes: string[]): UnitJudgement {
    return { unitId, outcome: 'EXCEPTION', code: codes[0], exceptionCodes: codes };
}

function reading(over: Partial<PopulationReading> & { units?: UnitJudgement[]; precondition?: string | null } = {}): PopulationReading {
    const { units, precondition, ...rest } = over;
    return {
        unitIds: ['u1', 'u2'],
        truncated: false,
        populationExceptions: [],
        facts: ['read=2'],
        preconditions: async () => precondition ?? null,
        evaluate: async (ids: readonly string[]) => ({
            units: units ?? ids.map(pass),
            facts: [`evaluated=${ids.length}`],
        }),
        ...rest,
    };
}

function textResult(payload: unknown) {
    return { content: [{ type: 'text', text: JSON.stringify(payload) }] };
}

async function run(s: DbState, config: unknown): Promise<{ result: AutomationHandlerResult; fake: FakeDb }> {
    const fake = fakeDb(s);
    const result = await auditProcedureHandler(input(fake.db, config));
    if (!result) throw new Error('handler declined');
    return { result, fake };
}

beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
    mockResolveKillState.mockReset().mockResolvedValue(null);
    mockResolveMemberContext.mockReset().mockResolvedValue(makeRequestContext('ADMIN', { tenantId: T, userId: 'owner-maria' }));
    mockEvaluateIndependence.mockReset().mockResolvedValue({ independent: true, reasons: [] });
    mockRecordWorkpaper.mockReset().mockResolvedValue(undefined);
    mockFindBindingSample.mockReset().mockResolvedValue(null);
    mockResolveMcpInvocation.mockReset().mockResolvedValue({ invocation: 'auditor' });
    mockRunProposeTool.mockReset();
    mockRead.mockReset();
});

afterEach(() => {
    jest.useRealTimers();
});

describe('the plan config and the auditor standing', () => {
    it('declines a config that names no procedure', async () => {
        const fake = fakeDb(state());
        await expect(auditProcedureHandler(input(fake.db, { check: 'kill_switch_drill' }))).resolves.toBeNull();
    });

    it('refuses an invalid config before reading anything, naming no procedure', async () => {
        const { result } = await run(state(), { procedure: 'iam.no_such_procedure', auditorAgentId: 'a' });
        expect(result.result).toBe('INCONCLUSIVE');
        expect(result.evidenceTitle).toBe('Audit procedure — unconfigured (INCONCLUSIVE, CONFIG_INVALID)');
        expect(result.evidenceContent).toContain('Audit procedure: unconfigured');
        expect(result.evidenceContent).toContain('configRefusal=PROCEDURE_NOT_IN_LIBRARY_V1');
        expect(result.notes).toBe('Audit procedure not run: CONFIG_INVALID. No workpaper was written.');
        expect(mockRead).not.toHaveBeenCalled();
    });

    it.each([
        ['AUDITOR_NOT_FOUND', state({ agent: null }), [] as string[]],
        [
            'NOT_AN_AUDITOR',
            state({ agent: { id: 'auditor-1', isAuditor: false, status: 'ACTIVE', ownerUserId: 'owner-maria' } }),
            [] as string[],
        ],
        [
            'AUDITOR_NOT_ACTIVE',
            state({ agent: { id: 'auditor-1', isAuditor: true, status: 'SUSPENDED', ownerUserId: 'owner-maria' } }),
            ['status=SUSPENDED'],
        ],
    ])('refuses %s from the register row', async (refusal, s, detail) => {
        const { result } = await run(s, AGENT_CONFIG);
        expect(result.result).toBe('INCONCLUSIVE');
        expect(result.evidenceTitle).toBe(`Audit procedure — agent.authority_conformance (INCONCLUSIVE, ${refusal})`);
        for (const d of detail) expect(result.evidenceContent).toContain(d);
        expect(mockResolveKillState).not.toHaveBeenCalled();
    });

    it('refuses an auditor stopped by a kill switch, naming the scope', async () => {
        mockResolveKillState.mockResolvedValue({ scope: 'TENANT' });
        const { result } = await run(state(), AGENT_CONFIG);
        expect(result.evidenceTitle).toContain('AUDITOR_KILLED');
        expect(result.evidenceContent).toContain('killScope=TENANT');
    });

    it('refuses an auditor holding a tool outside its remit, naming each tool', async () => {
        const { result } = await run(state({ tools: ['propose_finding', 'propose_risk'] }), AGENT_CONFIG);
        expect(result.evidenceTitle).toContain('AUDITOR_REMIT_EXCEEDED');
        expect(result.evidenceContent).toContain('toolOutsideRemit=propose_risk');
        expect(mockResolveMemberContext).not.toHaveBeenCalled();
    });

    it('refuses when the auditor owner has no active membership', async () => {
        mockResolveMemberContext.mockResolvedValue(null);
        const { result } = await run(state(), AGENT_CONFIG);
        expect(result.evidenceTitle).toContain('AUDITOR_OWNER_NOT_ACTIVE');
        expect(mockEvaluateIndependence).not.toHaveBeenCalled();
    });

    it('refuses an auditor that is not independent, naming each reason', async () => {
        mockEvaluateIndependence.mockResolvedValue({ independent: false, reasons: ['OWNER_FIRST_LINE', 'OWNS_AUDITEE'] });
        const { result } = await run(state(), AGENT_CONFIG);
        expect(result.evidenceTitle).toContain('AUDITOR_NOT_INDEPENDENT');
        expect(result.evidenceContent).toContain('reason=OWNER_FIRST_LINE');
        expect(result.evidenceContent).toContain('reason=OWNS_AUDITEE');
        expect(mockRead).not.toHaveBeenCalled();
    });

    it('acts as a job of the auditor, attributed to its owner', async () => {
        mockRead.mockResolvedValue(reading());
        await run(state(), AGENT_CONFIG);
        const ctx = mockEvaluateIndependence.mock.calls[0][1];
        expect(ctx.actorType).toBe('JOB');
        expect(ctx.agentId).toBe('auditor-1');
        expect(ctx.requestId).toBe('audit-procedure-run-1');
    });
});

describe('preconditions that need no population', () => {
    it('is PERIOD_OPEN for the period now is in, and reads nothing', async () => {
        const { result } = await run(state(), { ...AGENT_CONFIG, periodLabel: '2026-12' });
        expect(result.result).toBe('INCONCLUSIVE');
        expect(result.notes).toContain('INCONCLUSIVE (PERIOD_OPEN)');
        expect(mockRead).not.toHaveBeenCalled();
    });

    it('is PARAMETER_UNSET when the procedure needs a parameter the plan omits', async () => {
        const { result } = await run(state(), {
            procedure: 'iam.leaver_timeliness',
            auditorAgentId: 'auditor-1',
            periodLabel: '2026-11',
        });
        expect(result.notes).toContain('INCONCLUSIVE (PARAMETER_UNSET)');
        expect(result.evidenceContent).toContain('Parameters: none');
        expect(mockRead).not.toHaveBeenCalled();
    });

    it('is PERIOD_NOT_SETTLED inside the settle margin, and records the margin as a parameter', async () => {
        jest.setSystemTime(new Date('2026-12-01T10:00:00Z'));
        const { result } = await run(state(), {
            procedure: 'iam.time_bounded_access_expiry',
            auditorAgentId: 'auditor-1',
            periodLabel: '2026-11',
        });
        expect(result.notes).toContain('INCONCLUSIVE (PERIOD_NOT_SETTLED)');
        expect(mockRead).not.toHaveBeenCalled();
        await result.afterEvidence?.('ev-1');
        expect(mockRecordWorkpaper.mock.calls[0][2].parameters).toEqual({ settleMarginHours: 24 });
    });

    it('defaults the period to the latest ended one of the procedure kind', async () => {
        mockRead.mockResolvedValue(reading());
        const { result } = await run(state(), { procedure: 'agent.authority_conformance', auditorAgentId: 'auditor-1' });
        expect(result.evidenceTitle).toBe('Audit procedure — Agent authority conformance 2026-11 (PASS)');
        expect(mockRead.mock.calls[0][0].periodLabel).toBe('2026-11');
    });
});

describe('preconditions on the population read', () => {
    it('never samples a truncated population, and drops its population exceptions', async () => {
        mockRead.mockResolvedValue(reading({ truncated: true, populationExceptions: [{ unitId: null, code: 'AGENT_NOT_ACTIVE' }] }));
        const { result, fake } = await run(state(), AGENT_CONFIG);
        expect(result.result).toBe('INCONCLUSIVE');
        expect(result.notes).toContain('(POPULATION_TRUNCATED)');
        expect(result.findingSummary).toBeUndefined();
        expect(fake.executeRaw).not.toHaveBeenCalled();
        expect(result.evidenceContent).toContain('Sample: none drawn');
    });

    it('is EMPTY_POPULATION with no units and no population exceptions', async () => {
        mockRead.mockResolvedValue(reading({ unitIds: [] }));
        const { result } = await run(state(), AGENT_CONFIG);
        expect(result.result).toBe('INCONCLUSIVE');
        expect(result.notes).toContain('(EMPTY_POPULATION). Population 0, sample 0, exceptions 0.');
    });

    it('records the procedure precondition that failed', async () => {
        mockRead.mockResolvedValue(reading({ precondition: 'SYNC_NOT_FRESH' }));
        const { result } = await run(state(), AGENT_CONFIG);
        expect(result.notes).toContain('(SYNC_NOT_FRESH)');
    });

    it('fails on population exceptions alone, proposing each as a population-level finding', async () => {
        mockRead.mockResolvedValue(
            reading({ unitIds: [], populationExceptions: [{ unitId: 'emp-petar', code: 'LEAVER_ACCOUNT_ACTIVE_UNDATED' }] }),
        );
        mockRunProposeTool.mockResolvedValue(textResult({ proposalIds: ['prop-1'] }));
        const { result } = await run(state(), AGENT_CONFIG);
        expect(result.result).toBe('FAIL');
        expect(result.notes).toContain('FAIL (EXCEPTIONS_FOUND)');
        expect(result.notes).toContain('raised as finding proposals by the auditor agent.');
        const item = mockRunProposeTool.mock.calls[0][2].items[0];
        expect(item.description).toContain('from a population-level check');
        expect(result.findingSummary).toBe(
            '1 exception(s) in agent.authority_conformance for 2026-11: 1 proposed, 0 already proposed, 0 not proposed.',
        );
    });
});

describe('the sample', () => {
    it('reuses the binding sample and notes a changed population and a different seed', async () => {
        mockRead.mockResolvedValue(reading({ unitIds: ['u1', 'u2', 'u3'] }));
        mockFindBindingSample.mockResolvedValue({
            id: 'wp-binding',
            sampleEpoch: 'agent.authority_conformance@2026-11',
            seedFingerprint: 'not-this-seed',
            populationCount: 2,
            populationDigest: 'digest-of-two',
            sampledUnitIds: ['u1'],
        });
        const { result, fake } = await run(state(), AGENT_CONFIG);
        expect(fake.executeRaw).toHaveBeenCalledWith(
            'SELECT pg_advisory_xact_lock(hashtext($1))',
            `audit-workpaper-sample:${T}:agent.authority_conformance:2026-11`,
        );
        expect(result.result).toBe('PASS');
        expect(result.evidenceContent).toContain('populationChangedSinceBinding=yes bindingCount=2 readCount=3');
        expect(result.evidenceContent).toContain('seedFingerprintDiffersFromBinding=yes');
        expect(result.evidenceContent).toContain('Population: 2 (digest digest-of-two)');
        expect(result.evidenceContent).toContain('; the binding sample of workpaper wp-binding, reused');
        expect(result.evidenceContent).toContain(
            "Population read by this run (3); the frozen list is the binding workpaper's evidence:",
        );
    });

    it('redraws when the earlier workpaper has no sampling epoch', async () => {
        mockRead.mockResolvedValue(reading());
        mockFindBindingSample.mockResolvedValue({
            id: 'wp-old',
            sampleEpoch: null,
            seedFingerprint: null,
            populationCount: 2,
            populationDigest: 'x',
            sampledUnitIds: [],
        });
        const { result } = await run(state(), AGENT_CONFIG);
        expect(result.evidenceContent).toContain('; drawn by this run');
        expect(result.evidenceContent).toContain('Frozen population (2):');
    });

    it('draws per sub-population, treating a missing sub-population as empty', async () => {
        mockRead.mockResolvedValue(
            reading({
                unitIds: ['directory:d1', 'directory:d2'],
                subPopulations: { directory: ['directory:d1', 'directory:d2'] },
            }),
        );
        const { result } = await run(state(), {
            procedure: 'iam.privileged_access',
            auditorAgentId: 'auditor-1',
            periodLabel: '2026-Q3',
        });
        expect(result.result).toBe('PASS');
        expect(result.notes).toContain('Population 2, sample 1');
    });

    it('draws nothing when every sub-population is empty, and does not pass', async () => {
        mockRead.mockResolvedValue(reading({ unitIds: ['directory:d1'], subPopulations: {} }));
        const { result } = await run(state(), {
            procedure: 'iam.privileged_access',
            auditorAgentId: 'auditor-1',
            periodLabel: '2026-Q3',
        });
        expect(result.result).toBe('INCONCLUSIVE');
        expect(result.notes).toContain('(ITEM_UNTESTABLE). Population 1, sample 0');
        expect(result.evidenceContent).toContain('Sample: none drawn');
    });

    it('tests every unit of a whole-population procedure, with the sample size recorded', async () => {
        mockRead.mockResolvedValue(reading({ unitIds: ['m1', 'm2', 'm3'] }));
        const { result } = await run(state(), {
            procedure: 'iam.recertification_completeness',
            auditorAgentId: 'auditor-1',
            periodLabel: '2026-Q3',
            parameters: { remediationWindowDays: 30 },
            sampleSize: 2,
        });
        expect(result.notes).toContain('Population 3, sample 3');
        expect(result.evidenceContent).toContain('Parameters: remediationWindowDays=30');
        await result.afterEvidence?.('ev-9');
        expect(mockRecordWorkpaper.mock.calls[0][2].parameters).toEqual({ remediationWindowDays: 30, sampleSize: 2 });
        expect(mockRecordWorkpaper.mock.calls[0][2].evidenceRefs).toEqual(['ev-9']);
    });

    it('bounds the facts on the evidence and says how many more there were', async () => {
        const facts = Array.from({ length: 70 }, (_, i) => `fact-${i}`);
        mockRead.mockResolvedValue(reading({ facts }));
        const { result } = await run(state(), AGENT_CONFIG);
        expect(result.evidenceContent).toContain('  fact-59');
        expect(result.evidenceContent).not.toContain('  fact-60');
        // 70 read facts + one evaluated fact = 71, of which 60 are shown.
        expect(result.evidenceContent).toContain('… and 11 more');
    });
});

describe('exceptions raised as finding proposals', () => {
    it('reuses a live earlier proposal, raises again an expired one, and links a finding a person made', async () => {
        mockRead.mockResolvedValue(
            reading({ unitIds: ['u1', 'u2'], units: [exception('u1', 'TOOL_NOT_GRANTED'), exception('u2', 'TOOL_NOT_ON_CARD')] }),
        );
        mockFindBindingSample.mockResolvedValue({
            id: 'wp-binding',
            sampleEpoch: 'agent.authority_conformance@2026-11',
            seedFingerprint: 'fp',
            populationCount: 2,
            populationDigest: 'd',
            sampledUnitIds: ['u1', 'u2'],
        });
        mockRunProposeTool.mockResolvedValue(textResult({ quarantinedProposalIds: ['prop-q'] }));
        const s = state({
            priorWorkpapers: [
                { exceptionsJson: null },
                {
                    exceptionsJson: [
                        { unitId: 'u1', code: 'TOOL_NOT_GRANTED', proposalId: 'prop-live' },
                        { unitId: 'u2', code: 'TOOL_NOT_ON_CARD', proposalId: 'prop-expired' },
                        { code: 'NO_CARD_IN_FORCE', proposalId: 'prop-population' },
                        { unitId: 'u9', code: 'TOOL_NOT_GRANTED' },
                    ],
                },
                { exceptionsJson: [{ unitId: 'u1', code: 'TOOL_NOT_GRANTED', proposalId: 'prop-older' }] },
            ],
            priorProposals: [
                { id: 'prop-live', status: 'ACCEPTED', createdEntityId: 'finding-1' },
                { id: 'prop-expired', status: 'EXPIRED', createdEntityId: null },
                { id: 'prop-population', status: 'EDITED', createdEntityId: 'finding-unrelated' },
            ],
            findings: [{ id: 'finding-1' }],
        });
        const { result, fake } = await run(s, AGENT_CONFIG);

        expect(fake.agentProposalFindMany.mock.calls[0][0].where.id.in.sort()).toEqual([
            'prop-expired',
            'prop-live',
            'prop-population',
        ]);
        expect(fake.findingFindMany.mock.calls[0][0].where.id.in).toEqual(['finding-1']);
        expect(mockRunProposeTool).toHaveBeenCalledTimes(1);
        expect(mockRunProposeTool.mock.calls[0][2].items[0].sourceRef).toBe(
            'agent.authority_conformance@2026-11:u2:TOOL_NOT_ON_CARD',
        );
        expect(result.findingSummary).toBe(
            '2 exception(s) in agent.authority_conformance for 2026-11: 1 proposed, 1 already proposed, 0 not proposed.',
        );
        expect(result.evidenceContent).toContain('Exceptions: 2 (proposed 1, already proposed 1, not proposed 0)');

        await result.afterEvidence?.('ev-2');
        const wp = mockRecordWorkpaper.mock.calls[0][2];
        expect(wp.exceptions).toEqual([
            { unitId: 'u1', code: 'TOOL_NOT_GRANTED', proposalId: 'prop-live' },
            { unitId: 'u2', code: 'TOOL_NOT_ON_CARD', proposalId: 'prop-q' },
        ]);
        expect(wp.proposalIds).toEqual(['prop-live', 'prop-q']);
        expect(wp.findingIds).toEqual(['finding-1']);
        expect(wp.conclusionBasis).toBe('EXCEPTIONS_FOUND');
    });

    it('stops at an answer naming no proposal, and says not every exception was proposed', async () => {
        mockRead.mockResolvedValue(
            reading({ units: [exception('u1', 'TOOL_NOT_GRANTED', 'TOOL_NOT_ON_CARD'), pass('u2')] }),
        );
        mockFindBindingSample.mockResolvedValue({
            id: 'wp-b',
            sampleEpoch: 'e',
            seedFingerprint: 'fp',
            populationCount: 2,
            populationDigest: 'd',
            sampledUnitIds: ['u1', 'u2'],
        });
        mockRunProposeTool
            .mockResolvedValueOnce(textResult({ proposalIds: ['prop-a'] }))
            .mockResolvedValueOnce({ content: [{ type: 'image', data: 'x' }] });
        const { result, fake } = await run(state(), AGENT_CONFIG);
        expect(fake.agentProposalFindMany).not.toHaveBeenCalled();
        expect(fake.findingFindMany).not.toHaveBeenCalled();
        expect(result.notes).toContain('FAIL (EXCEPTIONS_NOT_ALL_PROPOSED)');
        expect(result.evidenceContent).toContain(
            'Exceptions: 2 (proposed 1, already proposed 0, not proposed 1, PROPOSAL_NOT_RETURNED)',
        );
        await result.afterEvidence?.('ev-3');
        expect(mockRecordWorkpaper.mock.calls[0][2].exceptions).toEqual([
            { unitId: 'u1', code: 'TOOL_NOT_GRANTED', proposalId: 'prop-a' },
            { unitId: 'u1', code: 'TOOL_NOT_ON_CARD' },
        ]);
    });

    it.each([
        ['an Error', new Error('denied by card')],
        ['a thrown value that is not an Error', 'denied'],
    ])('stops at a refused proposal (%s) and records the refusal', async (_label, thrown) => {
        mockRead.mockResolvedValue(reading({ units: [exception('u1', 'AGENT_NOT_ACTIVE'), exception('u2', 'AGENT_NOT_ACTIVE')] }));
        mockFindBindingSample.mockResolvedValue({
            id: 'wp-b',
            sampleEpoch: 'e',
            seedFingerprint: 'fp',
            populationCount: 2,
            populationDigest: 'd',
            sampledUnitIds: ['u1', 'u2'],
        });
        mockRunProposeTool.mockRejectedValue(thrown);
        const { result } = await run(state(), AGENT_CONFIG);
        expect(mockRunProposeTool).toHaveBeenCalledTimes(1);
        expect(result.evidenceContent).toContain('not proposed 2, PROPOSE_FINDING_REFUSED)');
        expect(result.findingSummary).toBe(
            '2 exception(s) in agent.authority_conformance for 2026-11: 0 proposed, 0 already proposed, 2 not proposed.',
        );
    });
});
