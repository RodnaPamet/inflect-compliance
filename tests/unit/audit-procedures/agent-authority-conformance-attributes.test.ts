/**
 * Procedure 5 (`agent.authority_conformance`) judged arm by arm over a fake
 * transaction: the grant and status history replayed at each call, the card
 * version each call names, the window's read count, and every UNTESTABLE
 * reason a truncated or unrecorded trail yields instead of a PASS.
 */
jest.mock('@/lib/audit/verify', () => ({ verifyTenantChain: jest.fn() }));

import { verifyTenantChain } from '@/lib/audit/verify';
import type { PrismaTx } from '@/lib/db-context';
import {
    agentAuthorityConformance,
    grantHeldAt,
    statusAt,
} from '@/app-layer/services/audit-procedures/agent-authority-conformance';
import type { ProcedureReadContext } from '@/app-layer/services/audit-procedures/shared';

const mockVerify = verifyTenantChain as jest.MockedFunction<typeof verifyTenantChain>;

const T = 'tenant-auth';
const PERIOD_START = new Date('2026-08-01T00:00:00Z');
const PERIOD_END = new Date('2026-09-01T00:00:00Z');
const HOUR = new Date('2026-08-10T10:00:00Z');
const at = (min: number) => new Date(HOUR.getTime() + min * 60_000);

interface Row {
    entityId: string;
    action: string;
    createdAt: Date;
    detailsJson: unknown;
}
interface WindowRow {
    id: string;
    agentId: string;
    windowStart: Date;
    readCalls: number;
    toolNames: string[];
}
interface Fixture {
    agents: { id: string; isAuditor: boolean }[];
    windows: WindowRow[];
    counts: { refused: number; unbound: number }[];
    invocations: Row[];
    proposals: { agentId: string; kind: string; createdAt: Date; policyCardVersion: number | null }[];
    history: Row[];
    grants: { agentId: string; toolName: string; createdAt: Date }[];
    cards: { id: string; agentId: string }[];
    versions: {
        cardId: string;
        version: number;
        permittedTools: string[];
        maxDataScope: string;
        maxAutonomyLevel: number;
    }[];
}

function fixture(over: Partial<Fixture> = {}): Fixture {
    return {
        agents: [{ id: 'agent-1', isAuditor: false }],
        windows: [{ id: 'w1', agentId: 'agent-1', windowStart: HOUR, readCalls: 5, toolNames: ['list_controls'] }],
        counts: [{ refused: 2, unbound: 1 }],
        invocations: [],
        proposals: [],
        history: [
            { entityId: 'agent-1', action: 'AGENT_ACTIVATED', createdAt: at(-600), detailsJson: null },
            {
                entityId: 'agent-1',
                action: 'AGENT_TOOL_GRANTED',
                createdAt: at(-500),
                detailsJson: { after: { toolName: 'list_controls' } },
            },
        ],
        grants: [],
        cards: [{ id: 'card-1', agentId: 'agent-1' }],
        versions: [
            {
                cardId: 'card-1',
                version: 2,
                permittedTools: ['list_controls', 'propose_risks'],
                maxDataScope: 'EXTERNAL_EGRESS',
                maxAutonomyLevel: 4,
            },
        ],
        ...over,
    };
}

function invocation(tool: string, min: number, details: unknown = { agentId: 'agent-1', policyCardVersion: 2 }): Row {
    return { entityId: tool, action: 'MCP_TOOL_INVOKED', createdAt: at(min), detailsJson: details };
}

interface Spies {
    windowReads: number;
    cardVersionReads: number;
}

function fakeDb(f: Fixture): { db: PrismaTx; spies: Spies } {
    const spies: Spies = { windowReads: 0, cardVersionReads: 0 };
    const db = {
        registeredAgent: { findMany: async () => f.agents },
        agentBehaviourWindow: {
            findMany: async (args: { where: { id?: { in: string[] } } }) => {
                spies.windowReads += 1;
                const ids = args.where.id?.in;
                return ids ? f.windows.filter((w) => ids.includes(w.id)) : f.windows;
            },
        },
        $queryRaw: async () => f.counts,
        auditLog: {
            findMany: async (args: { where: { action?: unknown } }) =>
                args.where.action === 'MCP_TOOL_INVOKED' ? f.invocations : f.history,
        },
        agentProposal: { findMany: async () => f.proposals },
        registeredAgentTool: { findMany: async () => f.grants },
        agentPolicyCard: { findMany: async () => f.cards },
        agentPolicyCardVersion: {
            findMany: async () => {
                spies.cardVersionReads += 1;
                return f.versions;
            },
        },
    };
    return { db: db as unknown as PrismaTx, spies };
}

function rc(db: PrismaTx): ProcedureReadContext {
    return {
        db,
        tenantId: T,
        periodLabel: '2026-08',
        periodStart: PERIOD_START,
        periodEnd: PERIOD_END,
        now: new Date('2026-09-05T00:00:00Z'),
        parameters: {},
    };
}

async function judge(f: Fixture, sampled: string[] = ['w1']) {
    const { db, spies } = fakeDb(f);
    const reading = await agentAuthorityConformance.read(rc(db));
    const out = await reading.evaluate(sampled);
    return { reading, out, spies, unit: out.units[0] };
}

beforeEach(() => {
    mockVerify.mockReset();
});

describe('grantHeldAt', () => {
    const granted: Row = { entityId: 'a', action: 'AGENT_TOOL_GRANTED', createdAt: at(10), detailsJson: null };
    const revoked: Row = { entityId: 'a', action: 'AGENT_TOOL_REVOKED', createdAt: at(20), detailsJson: null };

    it('reads the latest event at or before the time', () => {
        expect(grantHeldAt([granted, revoked], null, at(15).getTime())).toBe(true);
        expect(grantHeldAt([granted, revoked], null, at(20).getTime())).toBe(false);
    });

    it('with every event later, a history opening with a revoke was held before it, one opening with a grant was not', () => {
        expect(grantHeldAt([revoked], null, at(0).getTime())).toBe(true);
        expect(grantHeldAt([granted], null, at(0).getTime())).toBe(false);
    });

    it('with no history, falls back to the current grant row', () => {
        expect(grantHeldAt([], null, at(0).getTime())).toBe(false);
        expect(grantHeldAt([], at(-1), at(0).getTime())).toBe(true);
        expect(grantHeldAt([], at(1), at(0).getTime())).toBe(false);
    });
});

describe('statusAt', () => {
    const ev = (action: string, min: number, detailsJson: unknown = null): Row => ({
        entityId: 'a',
        action,
        createdAt: at(min),
        detailsJson,
    });

    it('is null before anything recorded a status', () => {
        expect(statusAt([ev('AGENT_ACTIVATED', 5)], at(0).getTime())).toBeNull();
    });

    it('takes the registration status, then each move, stopping at the time asked', () => {
        const events = [
            ev('AGENT_REGISTERED', 0, { after: { status: 'DRAFT' } }),
            ev('AGENT_ACTIVATED', 10),
            ev('AGENT_SUSPENDED', 20),
            ev('AGENT_RETIRED', 30),
        ];
        expect(statusAt(events, at(5).getTime())).toBe('DRAFT');
        expect(statusAt(events, at(15).getTime())).toBe('ACTIVE');
        expect(statusAt(events, at(25).getTime())).toBe('SUSPENDED');
        expect(statusAt(events, at(35).getTime())).toBe('RETIRED');
    });

    it('keeps the earlier status when a registration row names none', () => {
        const events = [ev('AGENT_ACTIVATED', 0), ev('AGENT_REGISTERED', 1, { after: {} }), ev('AGENT_REGISTERED', 2, 'x')];
        expect(statusAt(events, at(5).getTime())).toBe('ACTIVE');
    });

    it('ignores a grant event in the status history', () => {
        expect(statusAt([ev('AGENT_ACTIVATED', 0), ev('AGENT_TOOL_GRANTED', 1)], at(5).getTime())).toBe('ACTIVE');
    });
});

describe('read', () => {
    it('reads no window for a tenant with no agent, and reports zero counts when the tally returns no row', async () => {
        const { db, spies } = fakeDb(fixture({ agents: [], counts: [] }));
        const reading = await agentAuthorityConformance.read(rc(db));
        expect(reading.unitIds).toEqual([]);
        expect(reading.truncated).toBe(false);
        expect(reading.facts).toEqual(['refusedToolCalls=0', 'unboundToolCalls=0', 'auditorWindowsExcluded=0']);
        expect(spies.windowReads).toBe(0);
        const out = await reading.evaluate(['w1']);
        expect(spies.windowReads).toBe(0);
        expect(out.units).toEqual([
            { unitId: 'w1', outcome: 'UNTESTABLE', code: 'UNIT_NOT_FOUND', exceptionCodes: [] },
        ]);
        expect(out.facts).toEqual(['sampledAgents=0']);
    });

    it('counts, but never tests, an auditor\'s own windows', async () => {
        const f = fixture({
            agents: [
                { id: 'agent-1', isAuditor: false },
                { id: 'auditor', isAuditor: true },
            ],
            windows: [
                { id: 'w1', agentId: 'agent-1', windowStart: HOUR, readCalls: 0, toolNames: [] },
                { id: 'w2', agentId: 'auditor', windowStart: HOUR, readCalls: 0, toolNames: [] },
            ],
        });
        const { db } = fakeDb(f);
        const reading = await agentAuthorityConformance.read(rc(db));
        expect(reading.unitIds).toEqual(['w1']);
        expect(reading.facts).toEqual(['refusedToolCalls=2', 'unboundToolCalls=1', 'auditorWindowsExcluded=1']);
    });

    it('is truncated when the agents come back past the cap', async () => {
        const agents = Array.from({ length: 5001 }, (_, i) => ({ id: `a${i}`, isAuditor: false }));
        const { db } = fakeDb(fixture({ agents, windows: [] }));
        const reading = await agentAuthorityConformance.read(rc(db));
        expect(reading.truncated).toBe(true);
    });

    it('is truncated when the windows come back past the cap', async () => {
        const windows = Array.from({ length: 5001 }, (_, i) => ({
            id: `w${i}`,
            agentId: 'agent-1',
            windowStart: HOUR,
            readCalls: 0,
            toolNames: [],
        }));
        const { db } = fakeDb(fixture({ windows }));
        const reading = await agentAuthorityConformance.read(rc(db));
        expect(reading.truncated).toBe(true);
        expect(reading.unitIds).toHaveLength(5000);
    });

    it('fails its precondition on a broken audit chain, and passes it on a verified one', async () => {
        const { db } = fakeDb(fixture());
        const reading = await agentAuthorityConformance.read(rc(db));
        mockVerify.mockResolvedValueOnce({ valid: false } as Awaited<ReturnType<typeof verifyTenantChain>>);
        await expect(reading.preconditions()).resolves.toBe('AUDIT_CHAIN_BROKEN');
        mockVerify.mockResolvedValueOnce({ valid: true } as Awaited<ReturnType<typeof verifyTenantChain>>);
        await expect(reading.preconditions()).resolves.toBeNull();
        expect(mockVerify).toHaveBeenLastCalledWith(T, { to: PERIOD_END, maxBreaks: 1 });
    });
});

describe('evaluate', () => {
    it('passes a granted, permitted, exercisable call by an ACTIVE agent whose window counts it', async () => {
        const { unit, out } = await judge(fixture({ invocations: [invocation('list_controls', 5)] }));
        expect(unit).toEqual({ unitId: 'w1', outcome: 'PASS', code: null, exceptionCodes: [] });
        expect(out.facts).toEqual(['sampledAgents=1']);
    });

    it('names a sampled window it cannot find as UNIT_NOT_FOUND', async () => {
        const { out } = await judge(fixture({ invocations: [invocation('list_controls', 5)] }), ['w1', 'ghost']);
        expect(out.units[1]).toEqual({ unitId: 'ghost', outcome: 'UNTESTABLE', code: 'UNIT_NOT_FOUND', exceptionCodes: [] });
    });

    it('raises TOOL_NOT_GRANTED for a call made before the grant', async () => {
        const f = fixture({
            invocations: [invocation('list_controls', 5)],
            history: [
                { entityId: 'agent-1', action: 'AGENT_ACTIVATED', createdAt: at(-600), detailsJson: null },
                {
                    entityId: 'agent-1',
                    action: 'AGENT_TOOL_GRANTED',
                    createdAt: at(20),
                    detailsJson: { after: { toolName: 'list_controls' } },
                },
            ],
        });
        const { unit } = await judge(f);
        expect(unit.exceptionCodes).toEqual(['TOOL_NOT_GRANTED']);
    });

    it('takes a revoke recorded under before.toolName and a retirement drop as grant events for the tool', async () => {
        const revokedBefore = fixture({
            invocations: [invocation('list_controls', 5)],
            history: [
                { entityId: 'agent-1', action: 'AGENT_ACTIVATED', createdAt: at(-600), detailsJson: null },
                {
                    entityId: 'agent-1',
                    action: 'AGENT_TOOL_REVOKED',
                    createdAt: at(1),
                    detailsJson: { before: { toolName: 'list_controls' } },
                },
                // Another tool's event, and a malformed one, do not concern it.
                {
                    entityId: 'agent-1',
                    action: 'AGENT_TOOL_GRANTED',
                    createdAt: at(2),
                    detailsJson: { after: { toolName: 'list_risks' } },
                },
                { entityId: 'agent-1', action: 'AGENT_TOOL_GRANTED', createdAt: at(3), detailsJson: null },
            ],
        });
        expect((await judge(revokedBefore)).unit.exceptionCodes).toEqual(['TOOL_NOT_GRANTED']);

        const dropped = fixture({
            invocations: [invocation('list_controls', 5)],
            history: [
                { entityId: 'agent-1', action: 'AGENT_ACTIVATED', createdAt: at(-600), detailsJson: null },
                { entityId: 'agent-1', action: 'AGENT_TOOL_GRANTED', createdAt: at(-500), detailsJson: { after: { toolName: 'list_controls' } } },
                { entityId: 'agent-1', action: 'AGENT_RETIREMENT_TOOLS_DROPPED', createdAt: at(1), detailsJson: null },
            ],
        });
        expect((await judge(dropped)).unit.exceptionCodes).toEqual(['TOOL_NOT_GRANTED']);
    });

    it('with no grant history, holds the tool from the current grant row', async () => {
        const f = fixture({
            invocations: [invocation('list_controls', 5)],
            history: [{ entityId: 'agent-1', action: 'AGENT_ACTIVATED', createdAt: at(-600), detailsJson: null }],
            grants: [{ agentId: 'agent-1', toolName: 'list_controls', createdAt: at(-30) }],
        });
        expect((await judge(f)).unit.outcome).toBe('PASS');
    });

    it('raises NO_CARD_IN_FORCE for a call that names version 0 or none', async () => {
        const zero = await judge(fixture({ invocations: [invocation('list_controls', 5, { agentId: 'agent-1', policyCardVersion: 0 })] }));
        expect(zero.unit.exceptionCodes).toEqual(['NO_CARD_IN_FORCE']);
        const none = await judge(fixture({ invocations: [invocation('list_controls', 5, { agentId: 'agent-1' })] }));
        expect(none.unit.exceptionCodes).toEqual(['NO_CARD_IN_FORCE']);
    });

    it('is UNTESTABLE when the version a call names cannot be resolved, card or no card', async () => {
        const noCard = await judge(fixture({ invocations: [invocation('list_controls', 5)], cards: [] }));
        expect(noCard.unit).toMatchObject({ outcome: 'UNTESTABLE', code: 'CARD_VERSION_UNRESOLVABLE' });
        expect(noCard.spies.cardVersionReads).toBe(0);
        const noVersion = await judge(fixture({ invocations: [invocation('list_controls', 5, { agentId: 'agent-1', policyCardVersion: 9 })] }));
        expect(noVersion.unit).toMatchObject({ outcome: 'UNTESTABLE', code: 'CARD_VERSION_UNRESOLVABLE' });
    });

    it('raises TOOL_NOT_ON_CARD when the version in force did not permit the tool', async () => {
        const f = fixture({ invocations: [invocation('list_controls', 5)] });
        f.versions[0].permittedTools = ['list_risks'];
        expect((await judge(f)).unit.exceptionCodes).toEqual(['TOOL_NOT_ON_CARD']);
    });

    it('raises TOOL_UNEXERCISABLE when the version\'s ceilings could not reach the tool', async () => {
        const f = fixture({ invocations: [invocation('list_controls', 5)] });
        f.versions[0].maxAutonomyLevel = 0;
        expect((await judge(f)).unit.exceptionCodes).toEqual(['TOOL_UNEXERCISABLE']);
    });

    it('is UNTESTABLE for a tool no longer in the catalogue', async () => {
        const f = fixture({
            windows: [{ id: 'w1', agentId: 'agent-1', windowStart: HOUR, readCalls: 5, toolNames: ['retired_tool'] }],
            invocations: [invocation('retired_tool', 5)],
            grants: [{ agentId: 'agent-1', toolName: 'retired_tool', createdAt: at(-30) }],
        });
        f.versions[0].permittedTools = ['retired_tool'];
        expect((await judge(f)).unit).toMatchObject({ outcome: 'UNTESTABLE', code: 'TOOL_NOT_IN_CURRENT_CATALOGUE' });
    });

    it('reads a propose tool\'s calls from the proposals, and a proposal with no card version is unrecorded', async () => {
        const base = {
            windows: [{ id: 'w1', agentId: 'agent-1', windowStart: HOUR, readCalls: 0, toolNames: ['propose_risks'] }],
            grants: [{ agentId: 'agent-1', toolName: 'propose_risks', createdAt: at(-30) }],
            history: [{ entityId: 'agent-1', action: 'AGENT_ACTIVATED', createdAt: at(-600), detailsJson: null }],
        };
        const recorded = await judge(
            fixture({
                ...base,
                proposals: [
                    { agentId: 'agent-1', kind: 'RISK', createdAt: at(5), policyCardVersion: 2 },
                    // Another kind, another agent and another hour are not this tool's calls.
                    { agentId: 'agent-1', kind: 'CONTROL', createdAt: at(6), policyCardVersion: null },
                    { agentId: 'agent-2', kind: 'RISK', createdAt: at(6), policyCardVersion: null },
                    { agentId: 'agent-1', kind: 'RISK', createdAt: at(90), policyCardVersion: null },
                ],
                // A propose tool's invocation row is not a read the window must count.
                invocations: [invocation('propose_risks', 5)],
            }),
        );
        expect(recorded.unit).toEqual({ unitId: 'w1', outcome: 'PASS', code: null, exceptionCodes: [] });

        const unrecorded = await judge(
            fixture({ ...base, proposals: [{ agentId: 'agent-1', kind: 'RISK', createdAt: at(5), policyCardVersion: null }] }),
        );
        expect(unrecorded.unit).toMatchObject({ outcome: 'UNTESTABLE', code: 'CARD_VERSION_UNRECORDED' });
    });

    it('with no per-call record, is UNTESTABLE on the card and asks grant and status over the whole hour', async () => {
        const noCalls = await judge(fixture());
        expect(noCalls.unit).toMatchObject({ outcome: 'UNTESTABLE', code: 'INVOCATION_UNRECORDED', exceptionCodes: [] });

        const revokedInHour = await judge(
            fixture({
                history: [
                    ...fixture().history,
                    { entityId: 'agent-1', action: 'AGENT_TOOL_REVOKED', createdAt: at(30), detailsJson: { before: { toolName: 'list_controls' } } },
                ],
            }),
        );
        expect(revokedInHour.unit.exceptionCodes).toEqual(['TOOL_NOT_GRANTED']);

        const suspendedInHour = await judge(
            fixture({
                history: [
                    ...fixture().history,
                    { entityId: 'agent-1', action: 'AGENT_SUSPENDED', createdAt: at(30), detailsJson: null },
                ],
            }),
        );
        expect(suspendedInHour.unit.exceptionCodes).toEqual(['AGENT_NOT_ACTIVE']);

        // A move back to ACTIVE inside the hour is not "moved off".
        const reactivated = await judge(
            fixture({
                history: [
                    ...fixture().history,
                    { entityId: 'agent-1', action: 'AGENT_ACTIVATED', createdAt: at(30), detailsJson: null },
                ],
            }),
        );
        expect(reactivated.unit.exceptionCodes).toEqual([]);
    });

    it('raises AGENT_NOT_ACTIVE for a call made while the agent was suspended', async () => {
        const f = fixture({
            invocations: [invocation('list_controls', 5)],
            history: [
                ...fixture().history,
                { entityId: 'agent-1', action: 'AGENT_SUSPENDED', createdAt: at(1), detailsJson: null },
            ],
        });
        expect((await judge(f)).unit.exceptionCodes).toEqual(['AGENT_NOT_ACTIVE']);
    });

    it('is UNTESTABLE when no status was recorded by the time of a call', async () => {
        const f = fixture({
            invocations: [invocation('list_controls', 5)],
            history: [],
            grants: [{ agentId: 'agent-1', toolName: 'list_controls', createdAt: at(-30) }],
        });
        expect((await judge(f)).unit).toMatchObject({ outcome: 'UNTESTABLE', code: 'STATUS_HISTORY_UNRECORDED' });
    });

    it('is UNTESTABLE when the window counts fewer reads than the trail recorded', async () => {
        const f = fixture({
            windows: [{ id: 'w1', agentId: 'agent-1', windowStart: HOUR, readCalls: 1, toolNames: ['list_controls'] }],
            invocations: [
                invocation('list_controls', 5),
                invocation('list_controls', 6),
                // Not this agent's: no agent, an agent that is not a string, another hour.
                invocation('list_controls', 7, null),
                invocation('list_controls', 8, { agentId: 42 }),
                invocation('list_controls', 70),
            ],
        });
        expect((await judge(f)).unit).toMatchObject({ outcome: 'UNTESTABLE', code: 'WINDOW_UNDERCOUNTS' });
    });

    it('a window with no tool is NOT_APPLICABLE on the tools and judged on its read count alone', async () => {
        const f = fixture({ windows: [{ id: 'w1', agentId: 'agent-2', windowStart: HOUR, readCalls: 0, toolNames: [] }] });
        f.agents = [{ id: 'agent-2', isAuditor: false }];
        expect((await judge(f)).unit).toEqual({ unitId: 'w1', outcome: 'PASS', code: null, exceptionCodes: [] });
    });

    it('is UNTESTABLE on grant and status when the history read is truncated', async () => {
        const history = Array.from({ length: 20_001 }, () => ({
            entityId: 'agent-x',
            action: 'AGENT_ACTIVATED',
            createdAt: at(-600),
            detailsJson: null,
        }));
        const f = fixture({ history, invocations: [invocation('list_controls', 5)] });
        expect((await judge(f)).unit).toMatchObject({ outcome: 'UNTESTABLE', code: 'HISTORY_READ_TRUNCATED' });
    });

    it('is UNTESTABLE on the card and the read count when the call read is truncated', async () => {
        const proposals = Array.from({ length: 20_001 }, () => ({
            agentId: 'agent-x',
            kind: 'RISK',
            createdAt: at(-600),
            policyCardVersion: null,
        }));
        const f = fixture({ proposals, invocations: [invocation('list_controls', 5)] });
        const { unit } = await judge(f);
        expect(unit).toMatchObject({ outcome: 'UNTESTABLE', code: 'INVOCATION_READ_TRUNCATED' });

        const noTools = fixture({
            proposals,
            windows: [{ id: 'w1', agentId: 'agent-1', windowStart: HOUR, readCalls: 0, toolNames: [] }],
        });
        expect((await judge(noTools)).unit).toMatchObject({ outcome: 'UNTESTABLE', code: 'INVOCATION_READ_TRUNCATED' });
    });
});
