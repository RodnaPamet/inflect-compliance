/**
 * The reviewer-pack evidence read over a fake client: who may read it, which
 * population a page covers, and how each section is assembled from its rows —
 * proposal and guard counts summed per agent, card versions since the last
 * closed campaign, the time-bounded grants' states, kills and grants capped per
 * agent, harness drift and the spending envelopes. The per-section behaviour
 * against Postgres is in `tests/integration/agent-recertification-*.test.ts`.
 */
const db = {
    accessReview: { findFirst: jest.fn() },
    accessReviewConnectedDecision: { count: jest.fn(), findMany: jest.fn() },
    registeredAgentTool: { findMany: jest.fn() },
    agentBehaviourWindow: { findMany: jest.fn() },
    agentProposal: { groupBy: jest.fn() },
    agentPolicyCard: { findMany: jest.fn() },
    externalWriteJournal: { findMany: jest.fn() },
    agentCircuitBreaker: { findMany: jest.fn() },
    agentKillSwitch: { findMany: jest.fn() },
    discoveredAgent: { findMany: jest.fn() },
    agentHarnessScanItem: { findMany: jest.fn() },
    agentSpendingAuthority: { findMany: jest.fn() },
};
jest.mock('@/lib/db-context', () => ({
    runInTenantContext: jest.fn(async (_ctx: unknown, run: (client: typeof db) => unknown) => run(db)),
}));

import {
    GRANTS_PER_AGENT,
    KILLS_PER_AGENT,
    TIME_BOUNDED_PER_AGENT,
    readAgentRecertificationEvidence,
} from '@/app-layer/usecases/agent-recertification-evidence';
import { PACK_PAGE_SIZE, TOOL_NAME_IN_PACK, CONNECTION_NAME_IN_PACK } from '@/lib/agentic/agent-recertification';
import type { RequestContext } from '@/app-layer/types';
import { makeRequestContext } from '../helpers/make-context';

const DAY = 24 * 60 * 60 * 1000;
const CREATED = new Date('2026-10-01T00:00:00.000Z');
const WINDOW_START = new Date(CREATED.getTime() - 90 * DAY);
const inWindow = (days: number) => new Date(CREATED.getTime() - days * DAY);
const afterWindow = (days: number) => new Date(CREATED.getTime() + days * DAY);

const admin = makeRequestContext('ADMIN');
const reviewer = makeRequestContext('READER', { userId: 'reviewer-1' });

function review(over: Record<string, unknown> = {}) {
    return { id: 'ar-1', scope: 'AGENT', reviewerUserId: 'reviewer-1', createdAt: CREATED, dueAt: null, ...over };
}

/** Every read answers "nothing" unless a test says otherwise. */
function emptyReads() {
    db.accessReviewConnectedDecision.count.mockResolvedValue(0);
    db.accessReviewConnectedDecision.findMany.mockResolvedValue([]);
    db.registeredAgentTool.findMany.mockResolvedValue([]);
    db.agentBehaviourWindow.findMany.mockResolvedValue([]);
    db.agentProposal.groupBy.mockResolvedValue([]);
    db.agentPolicyCard.findMany.mockResolvedValue([]);
    db.externalWriteJournal.findMany.mockResolvedValue([]);
    db.agentCircuitBreaker.findMany.mockResolvedValue([]);
    db.agentKillSwitch.findMany.mockResolvedValue([]);
    db.discoveredAgent.findMany.mockResolvedValue([]);
    db.agentHarnessScanItem.findMany.mockResolvedValue([]);
    db.agentSpendingAuthority.findMany.mockResolvedValue([]);
}

/** The page's subject rows, the first `count` of them, as `findMany` hands them back. */
function subjects(...agentIds: Array<string | null>) {
    db.accessReviewConnectedDecision.count.mockResolvedValue(agentIds.length);
    db.accessReviewConnectedDecision.findMany.mockImplementation(async (args: { where: { subjectAgentId?: unknown } }) =>
        // The prior-campaign read names `accessReviewId: { not }`; the page read names the campaign.
        'accessReview' in args.where ? [] : agentIds.map((agentId, i) => ({ id: `d${i + 1}`, subjectAgentId: agentId })),
    );
}

beforeEach(() => {
    jest.clearAllMocks();
    db.accessReview.findFirst.mockResolvedValue(review());
    emptyReads();
});

describe('who may read a pack, and which campaign', () => {
    it('refuses a page that is not a non-negative integer before reading anything', async () => {
        await expect(readAgentRecertificationEvidence(admin, 'ar-1', -1)).rejects.toMatchObject({ status: 400 });
        await expect(readAgentRecertificationEvidence(admin, 'ar-1', 1.5)).rejects.toMatchObject({ status: 400 });
        expect(db.accessReview.findFirst).not.toHaveBeenCalled();
    });

    it('refuses an agent asking for its own subject by name', async () => {
        const agent = makeRequestContext('ADMIN', { agentId: 'agent-1' });
        await expect(readAgentRecertificationEvidence(agent, 'ar-1', 0, 'agent-1'))
            .rejects.toMatchObject({ status: 403, message: expect.stringContaining('SELF_PACK_REFUSED') });
        expect(db.accessReview.findFirst).not.toHaveBeenCalled();
    });

    it('answers 404 for a campaign the workspace does not hold', async () => {
        db.accessReview.findFirst.mockResolvedValue(null);
        await expect(readAgentRecertificationEvidence(admin, 'nope')).rejects.toMatchObject({ status: 404 });
    });

    it('refuses a campaign that is not an AGENT campaign', async () => {
        db.accessReview.findFirst.mockResolvedValue(review({ scope: 'TENANT_MEMBERS' }));
        await expect(readAgentRecertificationEvidence(admin, 'ar-1'))
            .rejects.toMatchObject({ status: 400, message: expect.stringContaining('NOT_AN_AGENT_CAMPAIGN') });
    });

    it('lets the reviewer and a register holder read, and nobody else', async () => {
        await expect(readAgentRecertificationEvidence(reviewer, 'ar-1')).resolves.toMatchObject({ subjects: [] });
        await expect(readAgentRecertificationEvidence(admin, 'ar-1')).resolves.toMatchObject({ subjects: [] });

        await expect(readAgentRecertificationEvidence(makeRequestContext('READER'), 'ar-1'))
            .rejects.toMatchObject({ status: 403 });
        // A context carrying no permission bag holds no register key.
        const bare = { ...makeRequestContext('READER'), appPermissions: undefined } as unknown as RequestContext;
        await expect(readAgentRecertificationEvidence(bare, 'ar-1')).rejects.toMatchObject({ status: 403 });
        const noAdmin = {
            ...makeRequestContext('READER'),
            appPermissions: { ...makeRequestContext('READER').appPermissions, admin: undefined },
        } as unknown as RequestContext;
        await expect(readAgentRecertificationEvidence(noAdmin, 'ar-1')).rejects.toMatchObject({ status: 403 });
    });
});

describe('the population a page covers', () => {
    it('reads every subject for a person, and states the window and the total', async () => {
        db.accessReviewConnectedDecision.count.mockResolvedValue(7);
        const out = await readAgentRecertificationEvidence(admin, 'ar-1', 3);

        expect(db.accessReviewConnectedDecision.count).toHaveBeenCalledWith({
            where: { tenantId: admin.tenantId, accessReviewId: 'ar-1' },
        });
        const page = db.accessReviewConnectedDecision.findMany.mock.calls[0][0];
        expect(page.skip).toBe(3 * PACK_PAGE_SIZE);
        expect(page.take).toBe(PACK_PAGE_SIZE);
        expect(out).toEqual({
            accessReviewId: 'ar-1',
            page: 3,
            pageSize: PACK_PAGE_SIZE,
            total: 7,
            window: { start: WINDOW_START.toISOString(), end: CREATED.toISOString() },
            subjects: [],
        });
        expect(db.registeredAgentTool.findMany).not.toHaveBeenCalled();
    });

    it('leaves out the calling agent\'s own subject, or reads only the one asked for', async () => {
        const agent = makeRequestContext('ADMIN', { agentId: 'agent-1' });
        await readAgentRecertificationEvidence(agent, 'ar-1');
        expect(db.accessReviewConnectedDecision.count.mock.calls[0][0].where).toEqual({
            tenantId: agent.tenantId, accessReviewId: 'ar-1', NOT: { subjectAgentId: 'agent-1' },
        });

        await readAgentRecertificationEvidence(agent, 'ar-1', 0, 'agent-2');
        expect(db.accessReviewConnectedDecision.count.mock.calls[1][0].where).toEqual({
            tenantId: agent.tenantId, accessReviewId: 'ar-1', subjectAgentId: 'agent-2',
        });
    });

    it('describes nobody when the page\'s subjects name no agent', async () => {
        subjects(null);
        const out = await readAgentRecertificationEvidence(admin, 'ar-1');
        expect(out.total).toBe(1);
        expect(out.subjects).toEqual([]);
        expect(db.registeredAgentTool.findMany).not.toHaveBeenCalled();
    });
});

describe('a page of two agents', () => {
    const longTool = 'x'.repeat(TOOL_NAME_IN_PACK + 16);
    const longConnection = 'c'.repeat(CONNECTION_NAME_IN_PACK + 16);
    const grant = (id: string, agentId: string, toolName: string, createdAt: Date) =>
        ({ id, agentId, toolName, grantedByUserId: 'granter', automaticByUserId: null, automaticAt: null, createdAt });
    const journal = (id: string, over: Record<string, unknown>) => ({
        id,
        advertisedToolName: 'grant_time_bounded_access',
        connectionName: 'Entra',
        argumentsJson: '{}',
        attemptedAt: inWindow(30),
        expiryVerifiedAt: null,
        expiryRaisedAt: null,
        ...over,
    });
    const kill = (id: string, engagedAt: Date, liftedAt: Date | null) =>
        ({ id, engagedAt, liftedAt, engagedByUserId: 'owner', liftedByUserId: liftedAt ? 'owner' : null });
    const envelope = (over: Record<string, unknown>) => ({
        agentId: 'a1',
        rail: 'AGENT_PAY_TOKEN',
        status: 'ACTIVE',
        perTransactionLimitMinor: BigInt(5000),
        periodBudgetMinor: BigInt(100000),
        budgetPeriod: 'MONTH',
        currency: 'EUR',
        merchantDomains: ['shop.example'],
        merchantCategoryCodes: [],
        expiresAt: afterWindow(400),
        tokenRequestor: 'VISA',
        consentedByUserId: 'owner',
        declaredByUserId: 'owner',
        declaredAt: inWindow(60),
        reviewedByUserId: 'reviewer-1',
        reviewedAt: inWindow(59),
        suspensionRequestedAt: null,
        withdrawnAt: null,
        ...over,
    });

    beforeEach(() => {
        subjects('a1', 'a2', null);

        db.registeredAgentTool.findMany.mockImplementation(async ({ where }: { where: { agentId: string } }) =>
            where.agentId === 'a1'
                ? [
                    grant('g1', 'a1', 'propose_risks', inWindow(120)),
                    grant('g2', 'a1', longTool, inWindow(10)),
                    { ...grant('g3', 'a1', 'list_controls', inWindow(5)), automaticByUserId: 'owner', automaticAt: inWindow(4) },
                ]
                : Array.from({ length: GRANTS_PER_AGENT + 1 }, (_, i) => grant(`h${i}`, 'a2', `tool_${i}`, inWindow(100))),
        );
        db.agentBehaviourWindow.findMany.mockImplementation(async ({ where }: { where: { toolNames: { has: string } } }) =>
            where.toolNames.has === 'propose_risks' ? [{ windowStart: inWindow(3) }] : [],
        );
        db.agentProposal.groupBy.mockImplementation(async ({ by }: { by: string[] }) =>
            by.includes('kind')
                ? [
                    { agentId: 'a1', kind: 'RISK', status: 'PENDING', _count: { _all: 2 } },
                    { agentId: 'a1', kind: 'RISK', status: 'PENDING', _count: { _all: 1 } },
                    { agentId: 'a1', kind: 'RISK', status: 'ACCEPTED', _count: { _all: 4 } },
                    { agentId: 'a1', kind: 'POLICY', status: 'ACCEPTED', _count: { _all: 3 } },
                    { agentId: 'a1', kind: 'POLICY', status: 'ACCEPTED', _count: { _all: 1 } },
                    { agentId: 'a1', kind: 'POLICY', status: 'REJECTED', _count: { _all: 1 } },
                    { agentId: 'a2', kind: 'RISK', status: 'REJECTED', _count: { _all: 9 } },
                ]
                : [
                    { agentId: 'a1', guardVerdict: 'FLAGGED', _count: { _all: 2 } },
                    { agentId: 'a1', guardVerdict: 'FLAGGED', _count: { _all: 1 } },
                    { agentId: 'a2', guardVerdict: 'BLOCKED', _count: { _all: 5 } },
                ],
        );
        db.accessReviewConnectedDecision.findMany.mockImplementation(async (args: { where: Record<string, unknown> }) =>
            'accessReview' in args.where
                ? [
                    { subjectAgentId: 'a1', accessReview: { closedAt: inWindow(70) } },
                    { subjectAgentId: 'a1', accessReview: { closedAt: inWindow(40) } },
                    { subjectAgentId: 'a1', accessReview: { closedAt: inWindow(80) } },
                    { subjectAgentId: null, accessReview: { closedAt: inWindow(20) } },
                    { subjectAgentId: 'a2', accessReview: { closedAt: null } },
                ]
                : [
                    { id: 'd1', subjectAgentId: 'a1' },
                    { id: 'd2', subjectAgentId: 'a2' },
                    { id: 'd3', subjectAgentId: null },
                ],
        );
        const version = (v: number, createdAt: Date) => ({
            version: v, createdAt, createdByUserId: 'owner', approvalRung: 'OWNER',
            maxAutonomyLevel: 'PROPOSE_ONLY', maxDataScope: 'TENANT', permittedTools: ['a', 'b'],
        });
        db.agentPolicyCard.findMany.mockResolvedValue([{
            agentId: 'a1',
            currentVersion: 5,
            versions: [
                version(5, afterWindow(1)),
                version(4, inWindow(20)),
                version(3, inWindow(50)),
                version(2, inWindow(30)),
            ],
        }]);
        db.externalWriteJournal.findMany.mockImplementation(async ({ where }: { where: { agentId: string } }) =>
            where.agentId === 'a1'
                ? [
                    journal('j1', { expiryRaisedAt: inWindow(2), attemptedAt: inWindow(40) }),
                    journal('j2', { expiryVerifiedAt: inWindow(10), attemptedAt: inWindow(40) }),
                    journal('j3', { argumentsJson: 'not json', attemptedAt: inWindow(50) }),
                    journal('j4', { argumentsJson: '{"endDateTime": 42}', attemptedAt: inWindow(51) }),
                    journal('j5', { argumentsJson: '{"endDateTime": "not a date"}', attemptedAt: inWindow(52) }),
                    journal('j6', { argumentsJson: JSON.stringify({ endDateTime: afterWindow(5).toISOString() }), attemptedAt: inWindow(53) }),
                    journal('j7', { argumentsJson: JSON.stringify({ endDateTime: inWindow(1).toISOString() }), attemptedAt: inWindow(54) }),
                    journal('j8', {
                        advertisedToolName: 'some_other_grant',
                        argumentsJson: JSON.stringify({ endDateTime: inWindow(1).toISOString() }),
                        attemptedAt: inWindow(55),
                        connectionName: longConnection,
                    }),
                ]
                : Array.from({ length: TIME_BOUNDED_PER_AGENT + 1 }, (_, i) => journal(`k${i}`, { attemptedAt: inWindow(10) })),
        );
        db.agentCircuitBreaker.findMany.mockResolvedValue([
            { agentId: 'a1', state: 'OPEN', trippedAt: inWindow(5), trippedSignals: ['DENIALS'], closedAt: null },
        ]);
        db.agentKillSwitch.findMany.mockImplementation(async ({ where }: { where: { agentId: string } }) =>
            where.agentId === 'a1'
                ? [kill('k2', inWindow(20), null), kill('k1', inWindow(20), inWindow(10)), kill('k0', inWindow(60), inWindow(50))]
                : Array.from({ length: KILLS_PER_AGENT + 1 }, (_, i) => kill(`q${i}`, inWindow(30), inWindow(29))),
        );
        db.discoveredAgent.findMany.mockResolvedValue([
            { id: 'disc-old', registeredAgentId: 'a1', lastLevel: 'H1', lastSeenAt: inWindow(30) },
            { id: 'disc-new', registeredAgentId: 'a1', lastLevel: 'H2', lastSeenAt: inWindow(2) },
        ]);
        db.agentHarnessScanItem.findMany.mockResolvedValue([
            { discoveredAgentId: 'disc-new', level: 'H2', scan: { asOf: inWindow(9) } },
            { discoveredAgentId: 'disc-new', level: 'H3', scan: { asOf: inWindow(2) } },
            { discoveredAgentId: 'someone-else', level: 'H5', scan: { asOf: inWindow(1) } },
        ]);
        db.agentSpendingAuthority.findMany.mockResolvedValue([
            envelope({ status: 'DECLARED', reviewedAt: null, reviewedByUserId: null, merchantDomains: [], expiresAt: inWindow(1) }),
            envelope({ rail: 'AP4M', status: 'SUSPENDED_REQUESTED', reviewedAt: null, suspensionRequestedAt: inWindow(4) }),
            envelope({ rail: 'OTHER', status: 'SUSPENDED_REQUESTED', expiresAt: afterWindow(20), withdrawnAt: inWindow(1) }),
        ]);
    });

    it('assembles each agent\'s sections from its own rows only', async () => {
        const readAt = afterWindow(10);
        jest.useFakeTimers({ now: readAt, doNotFake: ['nextTick', 'setImmediate'] });
        db.accessReview.findFirst.mockResolvedValue(review({ dueAt: afterWindow(30) }));
        try {
            const out = await readAgentRecertificationEvidence(admin, 'ar-1');
            expect(out.total).toBe(3);
            expect(out.subjects.map((s) => s.agentId)).toEqual(['a1', 'a2']);
            const [a1, a2] = out.subjects;

            // Grants: the long name is cut and says so; a propose tool carries its kind's counts.
            expect(a1.grants).toEqual([
                {
                    grantId: 'g1', toolName: 'propose_risks', grantedByUserId: 'granter',
                    grantedAt: inWindow(120).toISOString(), lastCalledAt: inWindow(3).toISOString(),
                    heldForWholeWindow: true, proposals: { PENDING: 3, ACCEPTED: 4 },
                },
                expect.objectContaining({
                    grantId: 'g2', toolName: 'x'.repeat(TOOL_NAME_IN_PACK), toolNameTruncated: true,
                    lastCalledAt: null, heldForWholeWindow: false, proposals: null,
                }),
                expect.objectContaining({
                    grantId: 'g3', toolName: 'list_controls', proposals: null,
                    withoutApproval: { allowedByUserId: 'owner', since: inWindow(4).toISOString() },
                }),
            ]);
            expect(a1.grants[1]).not.toHaveProperty('withoutApproval');
            expect(a1.grants[2]).not.toHaveProperty('toolNameTruncated');
            expect(a1.grantsTruncated).toBe(false);
            expect(a2.grants).toHaveLength(GRANTS_PER_AGENT);
            expect(a2.grantsTruncated).toBe(true);

            // Proposals of a kind the agent holds no tool for, summed per status.
            expect(a1.otherProposals).toEqual({ POLICY: { ACCEPTED: 4, REJECTED: 1 } });
            expect(a2.otherProposals).toEqual({ RISK: { REJECTED: 9 } });
            expect(a1.guardFlags).toEqual({ FLAGGED: 3 });
            expect(a2.guardFlags).toEqual({ BLOCKED: 5 });

            // Card versions after the LATEST prior campaign and before the window's end, ascending.
            expect(a1.cardVersions).toEqual({
                since: inWindow(40).toISOString(),
                currentVersion: 5,
                versions: [
                    expect.objectContaining({ version: 2, permittedToolCount: 2 }),
                    expect.objectContaining({ version: 4, createdAt: inWindow(20).toISOString() }),
                ],
            });
            expect(a2.cardVersions).toEqual({ since: null, currentVersion: null, versions: [] });

            // Time-bounded grants, newest first, each with its state.
            expect(a1.timeBoundedGrants.map((t) => [t.journalId, t.state, t.expiredOnTime])).toEqual([
                ['j1', 'OUTLIVED_WINDOW', false],
                ['j2', 'EXPIRED_VERIFIED', true],
                ['j3', 'END_UNREADABLE', null],
                ['j4', 'END_UNREADABLE', null],
                ['j5', 'END_UNREADABLE', null],
                ['j6', 'RUNNING', null],
                ['j7', 'AWAITING_VERIFICATION', null],
                ['j8', 'END_UNREADABLE', null],
            ]);
            const byId = Object.fromEntries(a1.timeBoundedGrants.map((t) => [t.journalId, t]));
            expect(byId.j6.endsAt).toBe(afterWindow(5).toISOString());
            expect(byId.j7.endsAt).toBe(inWindow(1).toISOString());
            expect(byId.j8).toMatchObject({ connectionName: 'c'.repeat(CONNECTION_NAME_IN_PACK), connectionNameTruncated: true });
            expect(byId.j1).not.toHaveProperty('connectionNameTruncated');
            expect(a1.timeBoundedTruncated).toBe(false);
            expect(a2.timeBoundedGrants).toHaveLength(TIME_BOUNDED_PER_AGENT);
            expect(a2.timeBoundedTruncated).toBe(true);

            expect(a1.breaker).toEqual({
                state: 'OPEN', trippedAt: inWindow(5).toISOString(), trippedInWindow: true,
                trippedSignals: ['DENIALS'], closedAt: null,
            });
            expect(a2.breaker).toBeNull();

            // Kills shown oldest first, a tie broken by id.
            expect(a1.killEngagements.map((k) => [k.engagedAt, k.liftedAt])).toEqual([
                [inWindow(60).toISOString(), inWindow(50).toISOString()],
                [inWindow(20).toISOString(), inWindow(10).toISOString()],
                [inWindow(20).toISOString(), null],
            ]);
            expect(a1.killsTruncated).toBe(false);
            expect(a2.killEngagements).toHaveLength(KILLS_PER_AGENT);
            expect(a2.killsTruncated).toBe(true);

            // Harness: the newest scan's level against the one before it.
            expect(a1.harness).toEqual({
                level: 'H3', previousLevel: 'H2', drift: 'UP', lastSeenAt: inWindow(2).toISOString(),
            });
            expect(a2.harness).toEqual({ level: null, previousLevel: null, drift: 'NOT_SCANNED', lastSeenAt: null });

            // Spending: unreviewed when DECLARED or a suspension nobody reviewed.
            expect(a1.spendingAuthority).toBeDefined();
            const spend = a1.spendingAuthority ?? [];
            expect(spend.map((e) => [e.rail, e.unreviewed, e.expiredAtWindowEnd, e.expiresDuringCampaign]))
                .toEqual([
                    ['AGENT_PAY_TOKEN', true, true, false],
                    ['AP4M', true, false, false],
                    ['OTHER', false, false, true],
                ]);
            expect(spend[0]).toMatchObject({
                perTransactionLimitMinor: '5000', periodBudgetMinor: '100000',
                merchantDomainCount: 0, merchantScopeUnrestricted: true, reviewedAt: null,
            });
            expect(spend[1]).toMatchObject({
                merchantScopeUnrestricted: false, suspensionRequestedAt: inWindow(4).toISOString(),
            });
            expect(spend[2].withdrawnAt).toBe(inWindow(1).toISOString());
            expect(a2.spendingAuthority).toEqual([]);
        } finally {
            jest.useRealTimers();
        }
    });

    it('measures "expires during the campaign" to this read when the campaign is overdue', async () => {
        const readAt = afterWindow(30);
        jest.useFakeTimers({ now: readAt, doNotFake: ['nextTick', 'setImmediate'] });
        // Due before the read: the campaign ends at the read, so an envelope
        // ending after the due date but before the read still counts.
        db.accessReview.findFirst.mockResolvedValue(review({ dueAt: afterWindow(10) }));
        try {
            const out = await readAgentRecertificationEvidence(admin, 'ar-1');
            expect((out.subjects[0].spendingAuthority ?? [])[2]).toMatchObject({ rail: 'OTHER', expiresDuringCampaign: true });
        } finally {
            jest.useRealTimers();
        }
    });
});

describe('harness drift and breaker windows, one agent at a time', () => {
    beforeEach(() => subjects('a1'));

    async function harnessFor(levels: Array<string | null>, lastLevel: string | null = 'H0') {
        db.discoveredAgent.findMany.mockResolvedValue([
            { id: 'disc', registeredAgentId: 'a1', lastLevel, lastSeenAt: inWindow(1) },
        ]);
        db.agentHarnessScanItem.findMany.mockResolvedValue(
            levels.map((level, i) => ({ discoveredAgentId: 'disc', level, scan: { asOf: inWindow(1 + i) } })),
        );
        const out = await readAgentRecertificationEvidence(admin, 'ar-1', 0, 'a1');
        return out.subjects[0].harness;
    }

    it('reads a first scan, a fall, no change, and a level it cannot rank', async () => {
        expect(await harnessFor(['H2'])).toMatchObject({ level: 'H2', previousLevel: null, drift: 'FIRST_SCAN' });
        expect(await harnessFor(['H1', 'H4'])).toMatchObject({ drift: 'DOWN' });
        expect(await harnessFor(['H3', 'H3'])).toMatchObject({ drift: 'SAME' });
        // An unrankable level sorts below every real one.
        expect(await harnessFor(['H9', 'H0'])).toMatchObject({ drift: 'DOWN' });
        expect(await harnessFor([null, 'H0'])).toMatchObject({ level: 'H0', drift: 'SAME' });
    });

    it('falls back to the discovered agent\'s last level when no scan item was read', async () => {
        expect(await harnessFor([], 'H1')).toMatchObject({ level: 'H1', previousLevel: null, drift: 'FIRST_SCAN' });
        expect(await harnessFor([], null)).toMatchObject({ level: null, drift: 'FIRST_SCAN' });
    });

    it('does not read scan items when no discovered agent is linked', async () => {
        await readAgentRecertificationEvidence(admin, 'ar-1', 0, 'a1');
        expect(db.agentHarnessScanItem.findMany).not.toHaveBeenCalled();
    });

    it('calls a breaker tripped before the window, or never, not tripped in it', async () => {
        db.agentCircuitBreaker.findMany.mockResolvedValue([
            { agentId: 'a1', state: 'CLOSED', trippedAt: inWindow(120), trippedSignals: [], closedAt: inWindow(110) },
        ]);
        let out = await readAgentRecertificationEvidence(admin, 'ar-1', 0, 'a1');
        expect(out.subjects[0].breaker).toMatchObject({ trippedInWindow: false, closedAt: inWindow(110).toISOString() });

        db.agentCircuitBreaker.findMany.mockResolvedValue([
            { agentId: 'a1', state: 'CLOSED', trippedAt: afterWindow(1), trippedSignals: [], closedAt: null },
        ]);
        out = await readAgentRecertificationEvidence(admin, 'ar-1', 0, 'a1');
        expect(out.subjects[0].breaker).toMatchObject({ trippedInWindow: false });

        db.agentCircuitBreaker.findMany.mockResolvedValue([
            { agentId: 'a1', state: 'CLOSED', trippedAt: null, trippedSignals: [], closedAt: null },
        ]);
        out = await readAgentRecertificationEvidence(admin, 'ar-1', 0, 'a1');
        expect(out.subjects[0].breaker).toMatchObject({ trippedAt: null, trippedInWindow: false });
    });

    it('lists every card version before the window\'s end when the agent has no prior campaign', async () => {
        db.agentPolicyCard.findMany.mockResolvedValue([{
            agentId: 'a1',
            currentVersion: 2,
            versions: [
                { version: 2, createdAt: inWindow(200), createdByUserId: 'o', approvalRung: 'OWNER', maxAutonomyLevel: 'X', maxDataScope: 'Y', permittedTools: [] },
                { version: 1, createdAt: inWindow(300), createdByUserId: 'o', approvalRung: 'OWNER', maxAutonomyLevel: 'X', maxDataScope: 'Y', permittedTools: [] },
            ],
        }]);
        const out = await readAgentRecertificationEvidence(admin, 'ar-1', 0, 'a1');
        expect(out.subjects[0].cardVersions.since).toBeNull();
        expect(out.subjects[0].cardVersions.versions.map((v) => v.version)).toEqual([1, 2]);
    });

    it('keeps time-bounded grants and kills of one instant in id order', async () => {
        const same = inWindow(10);
        db.externalWriteJournal.findMany.mockResolvedValue([
            { id: 'j-b', advertisedToolName: 'grant_time_bounded_access', connectionName: 'E', argumentsJson: '{}', attemptedAt: same, expiryVerifiedAt: null, expiryRaisedAt: null },
            { id: 'j-a', advertisedToolName: 'grant_time_bounded_access', connectionName: 'E', argumentsJson: '{}', attemptedAt: same, expiryVerifiedAt: null, expiryRaisedAt: null },
            { id: 'j-a', advertisedToolName: 'grant_time_bounded_access', connectionName: 'E', argumentsJson: '{}', attemptedAt: same, expiryVerifiedAt: null, expiryRaisedAt: null },
        ]);
        db.agentKillSwitch.findMany.mockResolvedValue([
            { id: 'k-b', engagedAt: same, liftedAt: null, engagedByUserId: 'o', liftedByUserId: null },
            { id: 'k-a', engagedAt: same, liftedAt: null, engagedByUserId: 'p', liftedByUserId: null },
            { id: 'k-a', engagedAt: same, liftedAt: null, engagedByUserId: 'p', liftedByUserId: null },
        ]);
        const out = await readAgentRecertificationEvidence(admin, 'ar-1', 0, 'a1');
        expect(out.subjects[0].timeBoundedGrants.map((t) => t.journalId)).toEqual(['j-a', 'j-a', 'j-b']);
        expect(out.subjects[0].killEngagements.map((k) => k.engagedByUserId)).toEqual(['p', 'p', 'o']);
    });
});
