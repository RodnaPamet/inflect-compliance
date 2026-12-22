/**
 * The residue adjudication usecase, with the pass and its collaborators mocked:
 * what it does with an empty residue, unreadable stored candidates, a refused
 * build, a guard quarantine, verdict and non-verdict outcomes, a row that will
 * not write, and the revision it reports to the metrics.
 */
jest.mock('@/lib/db-context', () => ({
    runInTenantContext: jest.fn(
        (_ctx: unknown, fn: (db: unknown) => unknown) => fn(mockDb),
    ),
}));
jest.mock('@/app-layer/ai/identity-match/adjudication-pass', () => ({
    RUN_DEADLINE_MS: 1000,
    runAdjudicationPass: (...args: unknown[]) => mockRunPass(...args),
}));
jest.mock('@/app-layer/ai/identity-match/evaluation-record', () => ({
    findEvaluationRecord: (...args: unknown[]) => mockFindRecord(...args),
    thresholdsAreComplete: (...args: unknown[]) => mockThresholdsComplete(...args),
}));
jest.mock('@/app-layer/ai/identity-match', () => ({
    getDecisionProvider: () => mockProvider.current,
}));
jest.mock('@/app-layer/ai/identity-match/match-state-builder', () => ({
    budgetForModel: () => 4000,
    buildMatchState: (...args: unknown[]) => mockBuild(...args),
    guardQuarantines: (...args: unknown[]) => mockGuardQuarantines(...args),
    guardSubject: () => 'subject-text',
}));
jest.mock('@/app-layer/ai/decision-log', () => ({
    logAiDecision: (...args: unknown[]) => mockLogDecision(...args),
}));
jest.mock('@/app-layer/ai/guard', () => ({
    guardUntrustedInput: () => Promise.resolve({ verdict: 'clean' }),
}));
jest.mock('@/lib/legacy-access/adjudication-mode', () => ({
    effectiveLegacyMatchAiMode: (...args: unknown[]) => mockMode(...args),
}));
jest.mock('@/lib/agentic/kill-switch', () => ({
    resolveKillState: () => Promise.resolve(mockKill.current),
}));
jest.mock('@/lib/observability/logger', () => ({
    logger: { warn: (...args: unknown[]) => mockWarn(...args), info: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('@/lib/observability/integration-metrics', () => ({
    recordLegacyAdjudicationLatency: (...args: unknown[]) => mockLatency(...args),
    recordLegacyAdjudicationVerdicts: (...args: unknown[]) => mockVerdicts(...args),
    recordLegacyAdjudicationNonVerdicts: (...args: unknown[]) => mockNonVerdicts(...args),
}));

import { adjudicateResidue } from '@/app-layer/usecases/legacy-adjudication';

const mockDb = {
    tenantSecuritySettings: { findUnique: jest.fn() },
    legacyAccountResolution: { findMany: jest.fn() },
    employee: { findMany: jest.fn() },
    legacyAccount: { findMany: jest.fn() },
    legacyMatchVerdict: { create: jest.fn() },
};
const mockRunPass = jest.fn();
const mockFindRecord = jest.fn();
const mockThresholdsComplete = jest.fn();
const mockProvider: { current: { providerName: string; modelName: string } } = {
    current: { providerName: 'jev', modelName: 'model-a' },
};
const mockBuild = jest.fn();
const mockGuardQuarantines = jest.fn();
const mockLogDecision = jest.fn();
const mockMode = jest.fn();
const mockKill: { current: unknown } = { current: null };
const mockWarn = jest.fn();
const mockLatency = jest.fn();
const mockVerdicts = jest.fn();
const mockNonVerdicts = jest.fn();

const TENANT = 'tenant-1';

function residueRow(id: string, accountKey: string, candidatesJson: unknown) {
    return { id, snapshotId: 'snap-1', accountKey, employeeId: null, candidatesJson };
}

beforeEach(() => {
    jest.clearAllMocks();
    mockProvider.current = { providerName: 'jev', modelName: 'model-a' };
    mockKill.current = null;
    mockMode.mockReturnValue('EXTERNAL');
    mockDb.tenantSecuritySettings.findUnique.mockResolvedValue({
        legacyMatchAiMode: 'EXTERNAL',
        aiResidency: null,
    });
    mockDb.employee.findMany.mockResolvedValue([]);
    mockDb.legacyAccount.findMany.mockResolvedValue([]);
    mockDb.legacyMatchVerdict.create.mockResolvedValue({ id: 'verdict-1' });
    mockFindRecord.mockReturnValue(null);
    mockThresholdsComplete.mockReturnValue(false);
    mockBuild.mockReturnValue({ ok: true, state: { s: 1 }, labelling: [] });
    mockGuardQuarantines.mockReturnValue(false);
    mockLogDecision.mockResolvedValue(undefined);
    mockRunPass.mockResolvedValue({
        outcomes: [],
        canary: { ran: false, passed: false, checked: 0, failedCaseIds: [], reason: 'NOT_REACHED' },
        calls: 0,
    });
});

describe('adjudicateResidue — before any account is read', () => {
    it('writes nothing and reads no residue while the mode is OFF', async () => {
        mockMode.mockReturnValue('OFF');
        mockDb.tenantSecuritySettings.findUnique.mockResolvedValue(null);

        const result = await adjudicateResidue({ tenantId: TENANT, executionId: 'ex-1' });

        expect(result).toEqual({
            ran: false, considered: 0, written: 0, byClass: {}, byReason: {}, canaryPassed: false,
        });
        expect(mockMode).toHaveBeenCalledWith(null, null);
        expect(mockDb.legacyAccountResolution.findMany).not.toHaveBeenCalled();
    });

    it('reports a run over an empty residue as ran, with nothing considered', async () => {
        mockDb.legacyAccountResolution.findMany.mockResolvedValue([]);

        const result = await adjudicateResidue({ tenantId: TENANT, executionId: 'ex-1' });

        expect(result).toEqual({
            ran: true, considered: 0, written: 0, byClass: {}, byReason: {}, canaryPassed: false,
        });
        expect(mockRunPass).not.toHaveBeenCalled();
    });
});

describe('adjudicateResidue — building the subjects', () => {
    it('drops stored candidates it cannot key, and reads no employee when none is keyable', async () => {
        mockDb.legacyAccountResolution.findMany.mockResolvedValue([
            residueRow('r-1', 'jsmith', { not: 'an array' }),
            residueRow('r-2', 'mdoe', ['loose', null, [1], { employeeId: 7, score: 0.4 }]),
        ]);

        await adjudicateResidue({ tenantId: TENANT, executionId: 'ex-1', nowMs: () => 5000 });

        expect(mockDb.employee.findMany).not.toHaveBeenCalled();
        const builds = mockBuild.mock.calls.map((c) => (c[0] as { candidates: unknown[] }).candidates);
        expect(builds).toEqual([[], []]);
        const passInput = mockRunPass.mock.calls[0][0] as { deadlineAt: number; provider: unknown };
        expect(passInput.deadlineAt).toBe(6000);
        expect(passInput.provider).toBe(mockProvider.current);
    });

    it('offers only candidates whose employee exists, defaulting a non-numeric score to 0', async () => {
        mockDb.legacyAccountResolution.findMany.mockResolvedValue([
            residueRow('r-1', 'jsmith', [
                { employeeId: 'emp-petar', score: 'high' },
                { employeeId: 'emp-gone', score: 0.9 },
            ]),
        ]);
        mockDb.employee.findMany.mockResolvedValue([
            {
                id: 'emp-petar', fullName: 'Petar Petrov', givenName: 'Petar', middleName: null,
                familyName: 'Petrov', preferredName: null, department: 'Ops', jobTitle: 'Clerk',
            },
        ]);

        await adjudicateResidue({ tenantId: TENANT, executionId: 'ex-1' });

        const built = mockBuild.mock.calls[0][0] as {
            account: Record<string, unknown>;
            candidates: Array<{ employeeId: string; score: number }>;
        };
        expect(built.candidates).toEqual([
            expect.objectContaining({ employeeId: 'emp-petar', score: 0, fullName: 'Petar Petrov' }),
        ]);
        // No snapshot row: the account is built with no identifying text.
        expect(built.account).toEqual(
            expect.objectContaining({
                accountKey: 'jsmith', username: null, status: 'UNKNOWN', accountType: 'UNKNOWN',
                isPrivileged: null, lastLoginAt: null,
            }),
        );
    });

    it('builds the account from its own snapshot row, carrying every stored field', async () => {
        const lastLogin = new Date('2026-01-02T00:00:00Z');
        const created = new Date('2025-01-02T00:00:00Z');
        const expires = new Date('2027-01-02T00:00:00Z');
        mockDb.legacyAccountResolution.findMany.mockResolvedValue([residueRow('r-1', 'mivanova', [])]);
        mockDb.legacyAccount.findMany.mockResolvedValue([
            {
                snapshotId: 'snap-1', accountKey: 'mivanova', username: 'mivanova',
                displayName: 'Maria Ivanova', givenName: 'Maria', familyName: 'Ivanova',
                email: 'maria@example.com', employeeNumber: '1001', department: 'Finance',
                title: 'Analyst', managerRef: 'mgr-1', status: 'ACTIVE', lastLoginAt: lastLogin,
                sourceCreatedAt: created, expiresAt: expires, isPrivileged: true, accountType: 'HUMAN',
            },
        ]);

        await adjudicateResidue({ tenantId: TENANT, executionId: 'ex-1' });

        const built = mockBuild.mock.calls[0][0] as { account: Record<string, unknown> };
        expect(built.account).toEqual(
            expect.objectContaining({
                givenName: 'Maria', familyName: 'Ivanova', managerRef: 'mgr-1',
                lastLoginAt: lastLogin, createdAt: created, expiresAt: expires,
                isPrivileged: true, status: 'ACTIVE', accountType: 'HUMAN',
            }),
        );
    });

    it('refuses a subject whose state will not build, and one the guard quarantines', async () => {
        mockDb.legacyAccountResolution.findMany.mockResolvedValue([
            residueRow('r-big', 'big', []),
            residueRow('r-bad', 'bad', []),
            residueRow('r-ok', 'ok', []),
        ]);
        mockBuild
            .mockReturnValueOnce({ ok: false, reason: 'OVER_BUDGET', stateChars: 9999 })
            .mockReturnValue({ ok: true, state: { s: 1 }, labelling: [] });
        mockGuardQuarantines.mockReturnValueOnce(true).mockReturnValue(false);

        const result = await adjudicateResidue({ tenantId: TENANT, executionId: 'ex-1' });

        const subjects = (mockRunPass.mock.calls[0][0] as { subjects: unknown[] }).subjects;
        expect(subjects).toEqual([
            { kind: 'refused', resolutionId: 'r-big', reason: 'OVER_BUDGET' },
            { kind: 'refused', resolutionId: 'r-bad', reason: 'QUARANTINED' },
            expect.objectContaining({ kind: 'ready', resolutionId: 'r-ok', suggestedEmployeeId: null }),
        ]);
        expect(result.considered).toBe(3);
    });

    it('passes a KILL_SWITCH gate refusal and no provider for a stub', async () => {
        mockProvider.current = { providerName: 'stub', modelName: 'stub-model' };
        mockKill.current = { scope: 'TENANT' };
        mockDb.legacyAccountResolution.findMany.mockResolvedValue([residueRow('r-1', 'k', [])]);

        await adjudicateResidue({ tenantId: TENANT, executionId: 'ex-1' });

        const input = mockRunPass.mock.calls[0][0] as { provider: unknown; gateRefusal: unknown; record: unknown };
        expect(input.provider).toBeNull();
        expect(input.gateRefusal).toBe('KILL_SWITCH');
        expect(input.record).toBeNull();
        expect(mockFindRecord).not.toHaveBeenCalled();
    });
});

describe('adjudicateResidue — the evaluation record', () => {
    beforeEach(() => {
        mockDb.legacyAccountResolution.findMany.mockResolvedValue([residueRow('r-1', 'k', [])]);
    });

    it('treats a record missing a threshold as no record, and reports the model as the revision', async () => {
        mockFindRecord.mockReturnValue({ revision: 'rev-7' });
        mockThresholdsComplete.mockReturnValue(false);

        await adjudicateResidue({ tenantId: TENANT, executionId: 'ex-1' });

        expect((mockRunPass.mock.calls[0][0] as { record: unknown }).record).toBeNull();
        expect(mockVerdicts).toHaveBeenCalledWith({ model: 'model-a', revision: 'model-a', byClass: {} });
    });

    it('passes a complete record and reports its revision', async () => {
        const record = { revision: 'rev-7' };
        mockFindRecord.mockReturnValue(record);
        mockThresholdsComplete.mockReturnValue(true);

        await adjudicateResidue({ tenantId: TENANT, executionId: 'ex-1' });

        expect((mockRunPass.mock.calls[0][0] as { record: unknown }).record).toBe(record);
        expect(mockNonVerdicts).toHaveBeenCalledWith({ model: 'model-a', revision: 'rev-7', byReason: {} });
    });
});

describe('adjudicateResidue — writing the outcomes', () => {
    beforeEach(() => {
        mockDb.legacyAccountResolution.findMany.mockResolvedValue([residueRow('r-1', 'k', [])]);
    });

    it('writes a verdict row and a decision-log row for each outcome, tallying both kinds', async () => {
        mockRunPass.mockResolvedValue({
            outcomes: [
                {
                    resolutionId: 'r-1',
                    verdict: { verdict: 'AGREES', topOption: 'A', topProbability: 0.91234, margin: 0.5 },
                    reason: null,
                    reportedModel: 'model-a-2026',
                    latencyMs: 120,
                    inputTokens: 300,
                    labelling: [{ label: 'A', employeeId: 'emp-maria' }],
                },
                {
                    resolutionId: 'r-2',
                    verdict: { verdict: 'AGREES', topOption: 'A', topProbability: 1, margin: Infinity },
                    reason: null,
                    reportedModel: null,
                    latencyMs: 80,
                    inputTokens: 200,
                    labelling: [],
                },
                {
                    resolutionId: 'r-3',
                    verdict: null,
                    reason: 'QUARANTINED',
                    reportedModel: null,
                    latencyMs: null,
                    inputTokens: null,
                    labelling: [],
                },
            ],
            canary: { ran: true, passed: true, checked: 2, failedCaseIds: [], reason: 'OK' },
            calls: 2,
        });

        const result = await adjudicateResidue({ tenantId: TENANT, executionId: 'ex-1' });

        expect(result).toEqual({
            ran: true,
            considered: 1,
            written: 3,
            byClass: { AGREES: 2 },
            byReason: { QUARANTINED: 1 },
            canaryPassed: true,
        });
        expect(mockLatency.mock.calls.map((c) => c[0])).toEqual([
            { model: 'model-a-2026', latencyMs: 120 },
            { model: 'model-a', latencyMs: 80 },
        ]);

        const rows = mockDb.legacyMatchVerdict.create.mock.calls.map(
            (c) => (c[0] as { data: Record<string, unknown> }).data,
        );
        expect(rows[0]).toEqual(
            expect.objectContaining({
                modelId: 'jev',
                modelRevision: 'model-a-2026',
                verdict: 'AGREES',
                nonVerdictReason: null,
                probabilitiesJson: { top: 'A' },
                labellingJson: { A: 'emp-maria' },
                topProbability: 0.91234,
                topMargin: 0.5,
            }),
        );
        expect(rows[1]).toEqual(
            expect.objectContaining({ modelRevision: 'model-a', topMargin: null, labellingJson: undefined }),
        );
        expect(rows[2]).toEqual(
            expect.objectContaining({
                verdict: null,
                nonVerdictReason: 'QUARANTINED',
                probabilitiesJson: undefined,
                topProbability: null,
                topMargin: null,
            }),
        );

        const logs = mockLogDecision.mock.calls.map((c) => c[2] as Record<string, unknown>);
        expect(logs[0]).toEqual(
            expect.objectContaining({
                model: 'model-a-2026',
                outputSummary: 'AGREES p=0.912',
                guardVerdict: null,
                guardBlocked: false,
                sessionRef: 'verdict-1',
            }),
        );
        expect(logs[1]).toEqual(expect.objectContaining({ model: 'model-a' }));
        expect(logs[2]).toEqual(
            expect.objectContaining({
                outputSummary: 'no verdict: QUARANTINED',
                guardVerdict: 'malicious',
                guardBlocked: true,
            }),
        );
        expect(mockVerdicts).toHaveBeenCalledWith({
            model: 'model-a', revision: 'model-a', byClass: { AGREES: 2 },
        });
    });

    it('logs and keeps going when one row will not write, whatever was thrown', async () => {
        const outcome = (id: string) => ({
            resolutionId: id,
            verdict: null,
            reason: 'NO_EVALUATION',
            reportedModel: null,
            latencyMs: null,
            inputTokens: null,
            labelling: [],
        });
        mockRunPass.mockResolvedValue({
            outcomes: [outcome('r-1'), outcome('r-2'), outcome('r-3')],
            canary: { ran: false, passed: false, checked: 0, failedCaseIds: [], reason: 'NOT_REACHED' },
            calls: 0,
        });
        mockDb.legacyMatchVerdict.create
            .mockRejectedValueOnce(new Error('unique violation'))
            .mockRejectedValueOnce('plain refusal')
            .mockResolvedValue({ id: 'verdict-3' });

        const result = await adjudicateResidue({ tenantId: TENANT, executionId: 'ex-1' });

        expect(result.written).toBe(1);
        expect(result.byReason).toEqual({ NO_EVALUATION: 3 });
        expect(mockWarn.mock.calls.map((c) => (c[1] as { error: string; resolutionId: string }))).toEqual([
            expect.objectContaining({ resolutionId: 'r-1', error: 'unique violation' }),
            expect.objectContaining({ resolutionId: 'r-2', error: 'plain refusal' }),
        ]);
        expect(mockLatency).not.toHaveBeenCalled();
    });
});
