/**
 * The agentic control tests' verdict arms that need no database: policy-card
 * conformance (scan cap, head lost to a full page, unscored tier, a tool the
 * build no longer offers), manifest pins past the cap, review quality below
 * the reportable sample, every kill-switch drill basis, the plan-config parser,
 * the evidence renderer and the runner handler's decline path.
 */
jest.mock('@/app-layer/usecases/agent-review-quality', () => ({
    DEFAULT_WINDOW_DAYS: 30,
    loadReviewObservations: (...args: unknown[]) => mockLoadReviewObservations(...args),
}));
jest.mock('@/lib/agentic/automation-bias', () => ({
    ...jest.requireActual('@/lib/agentic/automation-bias'),
    computeReviewQuality: (...args: unknown[]) => mockComputeReviewQuality(...args),
}));
jest.mock('@/app-layer/services/audit-procedures', () => ({
    auditProcedureHandler: (...args: unknown[]) => mockAuditProcedureHandler(...args),
}));

jest.mock('@/lib/server/module-grants.server', () => ({
    ...jest.requireActual('@/lib/server/module-grants.server'),
    readHeldModulesById: (...args: unknown[]) => mockReadHeldModules(...args),
}));

const mockReadHeldModules = jest.fn();
const mockLoadReviewObservations = jest.fn();
const mockComputeReviewQuality = jest.fn();
const mockAuditProcedureHandler = jest.fn();

import {
    agenticControlTestHandler,
    checkA2aIntegrity,
    checkKillSwitchDrill,
    checkPolicyCardConformance,
    checkReviewQuality,
    checkToolManifestIntegrity,
    parseAgenticCheckConfig,
    renderAgenticCheckEvidence,
    runAgenticCheck,
    _resetLiveManifestCache,
    type AgenticCheckOutcome,
} from '@/app-layer/services/agent-control-tests';
import { MIN_REPORTABLE_SAMPLE } from '@/lib/agentic/automation-bias';
import type { AutomationHandlerInput } from '@/app-layer/jobs/control-test-runner';
import type { PrismaTx } from '@/lib/db-context';

const NOW = new Date('2026-12-01T12:00:00Z');
const HOUR = 3_600_000;

function asDb(db: Record<string, unknown>): PrismaTx {
    return db as unknown as PrismaTx;
}

beforeEach(() => {
    mockReadHeldModules.mockReset();
    mockLoadReviewObservations.mockReset();
    mockComputeReviewQuality.mockReset();
    mockAuditProcedureHandler.mockReset();
    _resetLiveManifestCache();
});

describe('checkPolicyCardConformance', () => {
    it('reports truncation when more agents exist than the scan cap', async () => {
        const agents = Array.from({ length: 501 }, (_, i) => ({
            id: `a${String(i).padStart(4, '0')}`,
            riskTier: 'LOW',
            dataAccessScope: 'READ_TENANT_DATA',
        }));
        const findCards = jest.fn().mockResolvedValue([]);
        const out = await checkPolicyCardConformance(
            asDb({
                registeredAgent: { findMany: jest.fn().mockResolvedValue(agents) },
                agentPolicyCard: { findMany: findCards },
            }),
            't1',
        );
        expect(findCards.mock.calls[0][0].where.agentId.in).toHaveLength(500);
        expect(out).toMatchObject({
            verdict: 'INCONCLUSIVE',
            basis: 'NO_POLICY_CARDS',
            truncated: true,
            facts: ['agents=500', 'cards=0'],
        });
    });

    it('reads a head missing from a full version page as truncation, not a breach', async () => {
        const db = asDb({
            registeredAgent: {
                findMany: jest.fn().mockResolvedValue([
                    { id: 'a1', riskTier: 'LOW', dataAccessScope: 'READ_TENANT_DATA' },
                ]),
            },
            agentPolicyCard: {
                findMany: jest.fn().mockResolvedValue([{ id: 'c1', agentId: 'a1', currentVersion: 3 }]),
            },
            agentPolicyCardVersion: {
                // The page is full (one row for one pair) but holds another version.
                findMany: jest.fn().mockResolvedValue([
                    { cardId: 'c1', version: 2, permittedTools: [], maxDataScope: 'NONE', maxAutonomyLevel: 0 },
                ]),
            },
        });
        const out = await checkPolicyCardConformance(db, 't1');
        expect(out.verdict).toBe('PASS');
        expect(out.breaches).toBe(0);
        expect(out.truncated).toBe(true);
        expect(out.facts).toContain('headsLostToCap=1');
        expect(out.facts).toContain('agent=a1 code=HEAD_PAGE_TRUNCATED version=3');
    });

    it('skips a card whose agent is not in the scanned set', async () => {
        const db = asDb({
            registeredAgent: {
                findMany: jest.fn().mockResolvedValue([
                    { id: 'a1', riskTier: 'LOW', dataAccessScope: 'READ_TENANT_DATA' },
                ]),
            },
            agentPolicyCard: {
                findMany: jest.fn().mockResolvedValue([{ id: 'c9', agentId: 'ghost', currentVersion: 1 }]),
            },
            agentPolicyCardVersion: {
                findMany: jest.fn().mockResolvedValue([
                    { cardId: 'c9', version: 1, permittedTools: [], maxDataScope: 'NONE', maxAutonomyLevel: 0 },
                ]),
            },
        });
        const out = await checkPolicyCardConformance(db, 't1');
        expect(out).toMatchObject({ verdict: 'PASS', population: 1, breaches: 0 });
    });

    it('names an unscored tier and a tool the build does not offer', async () => {
        const db = asDb({
            registeredAgent: {
                findMany: jest.fn().mockResolvedValue([
                    { id: 'a1', riskTier: null, dataAccessScope: 'READ_TENANT_DATA' },
                ]),
            },
            agentPolicyCard: {
                findMany: jest.fn().mockResolvedValue([{ id: 'c1', agentId: 'a1', currentVersion: 1 }]),
            },
            agentPolicyCardVersion: {
                findMany: jest.fn().mockResolvedValue([
                    {
                        cardId: 'c1',
                        version: 1,
                        permittedTools: ['no_such_tool_anywhere'],
                        maxDataScope: 'NONE',
                        maxAutonomyLevel: 0,
                    },
                ]),
            },
        });
        const out = await checkPolicyCardConformance(db, 't1');
        expect(out.verdict).toBe('FAIL');
        expect(out.basis).toBe('CARD_OUTSIDE_DECLARATION');
        expect(out.facts).toContain(
            'agent=a1 version=1 code=AUTONOMY_ABOVE_TIER card=0 tierCap=-1 tier=UNSCORED',
        );
        expect(out.facts).toContain(
            'agent=a1 version=1 code=TOOL_UNEXERCISABLE tool=no_such_tool_anywhere reason=NOT_IN_CATALOGUE ' +
                'requires=a tool this build offers permits=the live catalogue',
        );
    });

    it('bounds the fact list and says how many more there were', async () => {
        const tools = Array.from({ length: 45 }, (_, i) => `gone_tool_${i}`);
        const db = asDb({
            registeredAgent: {
                findMany: jest.fn().mockResolvedValue([
                    { id: 'a1', riskTier: 'LOW', dataAccessScope: 'READ_TENANT_DATA' },
                ]),
            },
            agentPolicyCard: {
                findMany: jest.fn().mockResolvedValue([{ id: 'c1', agentId: 'a1', currentVersion: 1 }]),
            },
            agentPolicyCardVersion: {
                findMany: jest.fn().mockResolvedValue([
                    { cardId: 'c1', version: 1, permittedTools: tools, maxDataScope: 'NONE', maxAutonomyLevel: 0 },
                ]),
            },
        });
        const out = await checkPolicyCardConformance(db, 't1');
        // 4 head lines + 45 tool lines = 49, cut to 40 plus a tail.
        expect(out.facts).toHaveLength(41);
        expect(out.facts.slice(0, 4)).toEqual(['agents=1', 'cards=1', 'uncarded=0', 'headsLostToCap=0']);
        expect(out.facts[40]).toBe('… and 9 more');
    });
});

describe('checkToolManifestIntegrity', () => {
    it('examines only the first 500 pins and marks the run truncated', async () => {
        const pins = Array.from({ length: 501 }, (_, i) => ({
            toolName: `retired_tool_${String(i).padStart(4, '0')}`,
            descriptionHash: 'd',
            annotationsHash: 'a',
            schemaHash: 's',
            manifestHash: 'm',
            revision: 1,
            approvedByUserId: null,
            approvalSource: 'FIRST_USE',
        }));
        const out = await checkToolManifestIntegrity(
            asDb({ mcpToolManifestPin: { findMany: jest.fn().mockResolvedValue(pins) } }),
            't1',
        );
        expect(out.population).toBe(500);
        expect(out.truncated).toBe(true);
        expect(out.verdict).toBe('PASS');
        expect(out.facts).toContain('orphanPins=500');
    });

    describe("a module's tool whose definition changed (#6808)", () => {
        const pin = { toolName: 'pm_get_work_item', descriptionHash: 'd', annotationsHash: null, schemaHash: 's', manifestHash: 'm', revision: 3, approvedByUserId: null, approvalSource: 'BASELINE' };
        const check = () => checkToolManifestIntegrity(asDb({ mcpToolManifestPin: { findMany: jest.fn().mockResolvedValue([pin]) } }), 't1');

        it('is a breach where the workspace holds the module', async () => {
            mockReadHeldModules.mockResolvedValue(['PM']);
            const out = await check();
            expect(mockReadHeldModules).toHaveBeenCalledWith('t1');
            expect(out).toMatchObject({ verdict: 'FAIL', basis: 'PINNED_DEFINITION_CHANGED', breaches: 1 });
            expect(out.facts.join(' ')).toContain('tool=pm_get_work_item code=DEFINITION_CHANGED revision=3');
        });

        it('is a fact and no breach where it does not: nobody can call the tool or approve it there', async () => {
            mockReadHeldModules.mockResolvedValue(['CRM']);
            const out = await check();
            expect(out).toMatchObject({ verdict: 'PASS', breaches: 0 });
            expect(out.facts).toEqual(expect.arrayContaining(['orphanPins=1', 'tool=pm_get_work_item code=PIN_FOR_MODULE_NOT_HELD revision=3']));
        });

        it('asks what a workspace holds only when a module tool is pinned', async () => {
            await checkToolManifestIntegrity(asDb({ mcpToolManifestPin: { findMany: jest.fn().mockResolvedValue([{ ...pin, toolName: 'retired_tool' }]) } }), 't1');
            expect(mockReadHeldModules).not.toHaveBeenCalled();
        });
    });
});

describe('checkReviewQuality', () => {
    function report(decided: number, signals: unknown[] = []) {
        return { decided, approved: decided, rejected: 0, reviewers: [], agents: [], signals, unobservable: [] };
    }

    it('is INCONCLUSIVE and not vacuous below the reportable sample', async () => {
        mockLoadReviewObservations.mockResolvedValue({ observations: [], truncated: false });
        mockComputeReviewQuality.mockReturnValue(report(1));
        const out = await checkReviewQuality(asDb({}), 't1', NOW, 14);
        expect(out).toMatchObject({
            verdict: 'INCONCLUSIVE',
            basis: 'BELOW_REPORTABLE_SAMPLE',
            vacuous: false,
            population: 1,
        });
        expect(out.facts[0]).toBe('windowDays=14');
    });

    it('names an unattributed subject in a signal line', async () => {
        mockLoadReviewObservations.mockResolvedValue({ observations: [], truncated: true });
        mockComputeReviewQuality.mockReturnValue(
            report(MIN_REPORTABLE_SAMPLE, [
                { code: 'FAST_APPROVAL', scope: 'AGENT', subjectId: null, observed: 3, threshold: 5, sampleSize: 9 },
            ]),
        );
        const out = await checkReviewQuality(asDb({}), 't1', NOW);
        expect(out.verdict).toBe('FAIL');
        expect(out.truncated).toBe(true);
        expect(out.facts).toContain(
            'code=FAST_APPROVAL scope=AGENT subject=unattributed observed=3 threshold=5 sample=9',
        );
    });
});

describe('checkKillSwitchDrill', () => {
    function drillDb(latest: Record<string, unknown> | null, oldest: { createdAt: Date } | null = null) {
        return asDb({
            registeredAgent: {
                count: jest.fn().mockResolvedValue(2),
                findFirst: jest.fn().mockResolvedValue(oldest),
            },
            agentKillSwitchDrill: { findFirst: jest.fn().mockResolvedValue(latest) },
        });
    }
    const drill = (over: Record<string, unknown>) => ({
        id: 'drill-1',
        outcome: 'PASSED',
        startedAt: new Date(NOW.getTime() - 2 * HOUR),
        scopesHonoured: [],
        scopesFailed: [],
        toolCallsAfterKill: 0,
        boundaryRefusalReason: null,
        findingId: null,
        ...over,
    });

    it('awaits the first drill when the oldest agent is younger than the window', async () => {
        const out = await checkKillSwitchDrill(
            drillDb(null, { createdAt: new Date(NOW.getTime() - 5 * HOUR) }),
            't1',
            NOW,
        );
        expect(out).toMatchObject({ verdict: 'INCONCLUSIVE', basis: 'AWAITING_FIRST_DRILL', breaches: 0 });
        expect(out.facts).toContain('oldestAgentAgeHours=5');
    });

    it('treats an unreadable oldest agent as age zero, still awaiting', async () => {
        const out = await checkKillSwitchDrill(drillDb(null, null), 't1', NOW);
        expect(out.basis).toBe('AWAITING_FIRST_DRILL');
        expect(out.facts).toContain('oldestAgentAgeHours=0');
    });

    it('FAILS when no drill exists past the window', async () => {
        const out = await checkKillSwitchDrill(
            drillDb(null, { createdAt: new Date(NOW.getTime() - 100 * HOUR) }),
            't1',
            NOW,
        );
        expect(out).toMatchObject({ verdict: 'FAIL', basis: 'NO_DRILL_ON_RECORD', breaches: 1 });
    });

    it('records the drill finding id and the scopes of a failed drill', async () => {
        const out = await checkKillSwitchDrill(
            drillDb(
                drill({
                    outcome: 'FAILED',
                    findingId: 'f-7',
                    scopesHonoured: ['AGENT'],
                    scopesFailed: ['TENANT', 'PLATFORM'],
                    boundaryRefusalReason: 'KILLED',
                }),
            ),
            't1',
            NOW,
        );
        expect(out).toMatchObject({ verdict: 'FAIL', basis: 'LAST_DRILL_FAILED' });
        expect(out.facts).toEqual(
            expect.arrayContaining([
                'drillFindingId=f-7',
                'scopesHonoured=AGENT',
                'scopesFailed=TENANT|PLATFORM',
                'boundaryRefusalReason=KILLED',
            ]),
        );
    });

    it('is INCONCLUSIVE for an errored drill and for an outcome it does not know', async () => {
        const errored = await checkKillSwitchDrill(drillDb(drill({ outcome: 'ERROR' })), 't1', NOW);
        expect(errored).toMatchObject({ verdict: 'INCONCLUSIVE', basis: 'LAST_DRILL_ERRORED' });
        const unknown = await checkKillSwitchDrill(drillDb(drill({ outcome: 'SKIPPED' })), 't1', NOW);
        expect(unknown).toMatchObject({ verdict: 'INCONCLUSIVE', basis: 'UNRECOGNISED_DRILL_OUTCOME' });
    });

    it('FAILS a passed drill older than the plan allows, and PASSES a fresh one', async () => {
        const stale = await checkKillSwitchDrill(drillDb(drill({})), 't1', NOW, 1);
        expect(stale).toMatchObject({ verdict: 'FAIL', basis: 'LAST_DRILL_STALE', breaches: 1 });
        const fresh = await checkKillSwitchDrill(drillDb(drill({})), 't1', NOW);
        expect(fresh).toMatchObject({ verdict: 'PASS', basis: 'LAST_DRILL_PASSED' });
        expect(fresh.facts).toContain('drillFindingId=none');
    });
});

describe('checkA2aIntegrity edges', () => {
    const peerRow = (id: string) => ({
        id,
        cardUrl: `https://partner.example/${id}`,
        createdAt: new Date(NOW.getTime() - 2 * HOUR),
        pinnedCardHash: null,
        pinnedTextHash: null,
        pinnedEndpointHash: null,
        pinnedOtherHash: null,
        pinRevision: 0,
    });

    it('cuts the peer scan at its cap and notes a missing signing key', async () => {
        const peers = Array.from({ length: 101 }, (_, i) => peerRow(`p${String(i).padStart(3, '0')}`));
        const out = await checkA2aIntegrity(
            asDb({
                peerAgent: { findMany: jest.fn().mockResolvedValue(peers) },
                peerAgentMessage: { findMany: jest.fn().mockResolvedValue([]) },
                tenantA2aSigningKey: {
                    findMany: jest.fn().mockResolvedValue([]),
                    findFirst: jest.fn().mockResolvedValue(null),
                },
            }),
            't1',
            NOW,
            { readCard: jest.fn() },
        );
        expect(out.truncated).toBe(true);
        expect(out.population).toBe(100);
        expect(out.facts).toContain('awaitingPin=100');
        expect(out.facts).toContain('signingKey=none');
        expect(out.verdict).toBe('PASS');
    });

    it('samples at most 200 receipts and calls one whose key is not held unverifiable', async () => {
        const messages = Array.from({ length: 201 }, (_, i) => ({
            id: `m${i}`,
            peerId: 'gone',
            direction: 'INBOUND',
            receiptJson: '{}',
            signature: 'x',
            signerKeyFingerprint: 'fp',
            signerPublicKeyMlDsa: null,
            body: '{}',
        }));
        const out = await checkA2aIntegrity(
            asDb({
                peerAgent: { findMany: jest.fn().mockResolvedValue([]) },
                peerAgentMessage: { findMany: jest.fn().mockResolvedValue(messages) },
                tenantA2aSigningKey: {
                    findMany: jest.fn().mockResolvedValue([]),
                    findFirst: jest.fn().mockResolvedValue(null),
                },
            }),
            't1',
            NOW,
            { readCard: jest.fn() },
        );
        expect(out.truncated).toBe(true);
        expect(out.population).toBe(200);
        expect(out).toMatchObject({ verdict: 'INCONCLUSIVE', basis: 'A2A_STATE_UNVERIFIABLE' });
        expect(out.facts).toContain('receiptsSampled=200');
    });
});

describe('parseAgenticCheckConfig', () => {
    it('declines anything that is not a plain object naming a known check', () => {
        expect(parseAgenticCheckConfig(null)).toBeNull();
        expect(parseAgenticCheckConfig([])).toBeNull();
        expect(parseAgenticCheckConfig('AGENTIC_REVIEW_QUALITY')).toBeNull();
        expect(parseAgenticCheckConfig({ check: 7 })).toBeNull();
        expect(parseAgenticCheckConfig({ check: 'SOMEBODY_ELSES_CHECK' })).toBeNull();
    });

    it('keeps an in-range window and maximum age', () => {
        expect(
            parseAgenticCheckConfig({ check: 'AGENTIC_REVIEW_QUALITY', windowDays: 30, maxAgeHours: 72 }),
        ).toEqual({
            check: 'AGENTIC_REVIEW_QUALITY',
            windowDays: 30,
            maxAgeHours: 72,
            signingKeyMaxAgeDays: undefined,
        });
    });

    it.each([
        ['a string', '30', '72'],
        ['a fraction', 1.5, 2.5],
        ['zero', 0, 0],
        ['too large', 366, 24 * 90 + 1],
    ])('drops a window and age that are %s', (_label, windowDays, maxAgeHours) => {
        const parsed = parseAgenticCheckConfig({ check: 'AGENTIC_KILL_SWITCH_DRILL', windowDays, maxAgeHours });
        expect(parsed).toEqual({
            check: 'AGENTIC_KILL_SWITCH_DRILL',
            windowDays: undefined,
            maxAgeHours: undefined,
            signingKeyMaxAgeDays: undefined,
        });
    });
});

describe('runAgenticCheck dispatch', () => {
    it('routes the drill check with the plan\'s maximum age', async () => {
        const out = await runAgenticCheck(
            asDb({ registeredAgent: { count: jest.fn().mockResolvedValue(0) } }),
            't1',
            { check: 'AGENTIC_KILL_SWITCH_DRILL', maxAgeHours: 12 },
            NOW,
        );
        expect(out).toMatchObject({ checkId: 'AGENTIC_KILL_SWITCH_DRILL', basis: 'NO_AGENTS_REGISTERED' });
    });
});

describe('renderAgenticCheckEvidence', () => {
    it('says yes for a vacuous, truncated outcome', () => {
        const outcome: AgenticCheckOutcome = {
            checkId: 'AGENTIC_TOOL_MANIFEST_INTEGRITY',
            verdict: 'INCONCLUSIVE',
            basis: 'NO_TOOL_PINS',
            vacuous: true,
            population: 0,
            breaches: 0,
            truncated: true,
            facts: ['pins=0'],
        };
        const text = renderAgenticCheckEvidence(outcome, NOW).split('\n');
        expect(text).toContain('Vacuous: yes');
        expect(text).toContain('Truncated: yes');
        expect(text).toContain(`Scheduled for: ${NOW.toISOString()}`);
        expect(text[text.length - 1]).toBe('pins=0');
    });
});

describe('agenticControlTestHandler', () => {
    const input = (automationConfig: unknown) =>
        ({
            db: asDb({ registeredAgent: { count: jest.fn().mockResolvedValue(0) } }),
            tenantId: 't1',
            automationConfig,
            scheduledFor: NOW,
        }) as unknown as AutomationHandlerInput;

    it('hands a config that names no check of ours to the audit procedures', async () => {
        mockAuditProcedureHandler.mockResolvedValue(null);
        const result = await agenticControlTestHandler(input({ procedure: 'X' }));
        expect(result).toBeNull();
        expect(mockAuditProcedureHandler).toHaveBeenCalledTimes(1);
    });

    it('notes a vacuous run and raises no finding summary', async () => {
        const result = await agenticControlTestHandler(input({ check: 'AGENTIC_KILL_SWITCH_DRILL' }));
        expect(mockAuditProcedureHandler).not.toHaveBeenCalled();
        expect(result?.result).toBe('INCONCLUSIVE');
        expect(result?.notes).toBe(
            'AGENTIC_KILL_SWITCH_DRILL: INCONCLUSIVE (NO_AGENTS_REGISTERED). ' +
                'Examined 0, breaches 0, nothing to examine in this tenant.',
        );
        expect(result?.findingSummary).toBeUndefined();
    });
});
