/**
 * The operation facts `get_harness_register` carries for a scanner (scanent
 * #86), over a fake tenant transaction that applies the reads' own filters.
 * One case per fact, each with the side that meets it and the sides that do
 * not, and the rules every fact shares:
 *
 *   • only an affirmative fact meets a criterion, and zero is never complete
 *     (no receipt, no installed ASI control, no sampled proposal);
 *   • a read past its cap is `met: null`, never a guess;
 *   • a receipt is the agent's through the key that submitted it;
 *   • the kill drill and the independent audit are the tenant's facts.
 */
jest.mock('@/app-layer/usecases/agentic-evidence-emission', () => ({
    resolveTargetControls: jest.fn(async () => ({ byKind: targetsByKind, installedKinds: new Set() })),
}));

import {
    HARNESS_REGISTER_OPERATION_ROWS_CAP,
    lastClosedMonth,
    readHarnessRegisterOperation,
} from '@/app-layer/usecases/agent-harness-register-operation';
import { makeRequestContext } from '../helpers/make-context';

const NOW = new Date('2026-12-13T12:00:00.000Z');
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
let targetsByKind = new Map<string, Array<{ id: string; code: string; requirementCode: string }>>();
let db: Record<string, Row[]>;

const gte = (v: Date | undefined, c: { gte?: Date } | undefined) => !c?.gte || (v !== undefined && v >= c.gte);
const inList = (v: unknown, c: { in?: unknown[] } | undefined) => !c?.in || c.in.includes(v);
const cut = <T>(list: T[], a: { take?: number }) => (a.take === undefined ? list : list.slice(0, a.take));

function fakeTx() {
    return {
        aiDecisionLog: {
            groupBy: async (a: Row) => {
                const rows = db.decisions.filter((d) => inList(d.agentId, a.where.agentId) && gte(d.createdAt, a.where.createdAt));
                const by = new Map<string, Row[]>();
                for (const r of rows) by.set(r.agentId, [...(by.get(r.agentId) ?? []), r]);
                return [...by].map(([agentId, list]) => ({
                    agentId,
                    _min: { createdAt: new Date(Math.min(...list.map((r) => r.createdAt.getTime()))) },
                    _max: { createdAt: new Date(Math.max(...list.map((r) => r.createdAt.getTime()))) },
                    _count: { _all: list.length },
                }));
            },
        },
        tenantApiKey: { findMany: async (a: Row) => cut(db.keys.filter((k) => inList(k.agentId, a.where.agentId)), a) },
        agentActionReceipt: {
            groupBy: async (a: Row) => {
                const rows = db.receipts.filter((r) => inList(r.mcpKeyId, a.where.mcpKeyId) && gte(r.occurredAt, a.where.occurredAt));
                const by = new Map<string, number>();
                for (const r of rows) by.set(`${r.mcpKeyId}|${r.verified}`, (by.get(`${r.mcpKeyId}|${r.verified}`) ?? 0) + 1);
                return [...by].map(([k, n]) => ({ mcpKeyId: k.split('|')[0], verified: k.split('|')[1] === 'true', _count: { _all: n } }));
            },
        },
        agentKillSwitchDrill: {
            findMany: async (a: Row) =>
                cut(
                    db.drills
                        .filter((d) => d.completedAt !== null && (!a.where.outcome || d.outcome === a.where.outcome))
                        .sort((x, y) => y.startedAt.getTime() - x.startedAt.getTime()),
                    a,
                ),
        },
        tenantSecuritySettings: { findMany: async () => db.settings },
        agenticEvidenceArtefact: {
            findMany: async (a: Row) => {
                const w = a.where;
                return cut(
                    db.artefacts
                        .filter((x) => x.status === w.status)
                        .filter((x) => !w.kind || w.kind.in.includes(x.kind))
                        .filter((x) => !w.periodStart || x.periodStart.getTime() === w.periodStart.getTime())
                        .filter((x) => gte(x.periodEnd, w.periodEnd))
                        .filter((x) => inList(x.controlId, w.controlId))
                        .filter((x) => (w.OR ? x.agentId === null || w.OR[1].agentId.in.includes(x.agentId) : inList(x.agentId, w.agentId)))
                        .map((x) => ({ ...x, evidence: { status: x.evidenceStatus } })),
                    a,
                );
            },
        },
        agentProfile: { findMany: async (a: Row) => cut(db.profiles.filter((p) => inList(p.agentId, a.where.agentId)), a) },
        agentProfileVersion: {
            findMany: async (a: Row) =>
                db.versions.filter((v) => a.where.OR.some((o: Row) => o.profileId === v.profileId && o.version === v.version)),
        },
        workflowRun: {
            findMany: async (a: Row) => cut(db.runs.filter((r) => inList(r.agentId, a.where.agentId) && gte(r.startedAt, a.where.startedAt)), a),
        },
        agentProposalSampleAudit: {
            findMany: async (a: Row) =>
                cut(
                    db.samples
                        .filter((s) => gte(s.sampledAt, a.where.sampledAt) && inList(s.agentId, a.where.proposal.agentId))
                        .map((s) => ({ outcome: s.outcome, proposal: { agentId: s.agentId } })),
                    a,
                ),
        },
        auditWorkpaper: { findMany: async (a: Row) => cut(db.workpapers.filter((w) => gte(w.createdAt, a.where.createdAt)), a) },
        registeredAgent: {
            findMany: async (a: Row) => {
                const w = a.where;
                if (w.id) return db.agents.filter((x) => w.id.in.includes(x.id));
                return cut(
                    db.agents.filter((x) => w.ownerUserId.in.includes(x.ownerUserId) && !x.isAuditor && x.status !== 'RETIRED' && x.deletedAt === null),
                    a,
                );
            },
        },
        tenantMembership: { findMany: async (a: Row) => db.memberships.filter((m) => a.where.userId.in.includes(m.userId)) },
        auditWorkpaperSampleReview: {
            findMany: async (a: Row) =>
                cut(
                    db.reviews.filter((r) => a.where.workpaperId.in.includes(r.workpaperId) && r.outcome !== 'PENDING' && gte(r.reviewedAt, a.where.reviewedAt)),
                    a,
                ),
        },
    };
}

const ctx = makeRequestContext('OWNER');
const read = async (ids = ['a1']) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    readHarnessRegisterOperation(fakeTx() as any, ctx, ids.map((id) => ({ id })), NOW);
const one = async (id = 'a1') => (await read([id, 'a2'])).get(id)!;

beforeEach(() => {
    targetsByKind = new Map();
    db = {
        decisions: [],
        keys: [],
        receipts: [],
        drills: [],
        settings: [],
        artefacts: [],
        profiles: [],
        versions: [],
        runs: [],
        samples: [],
        workpapers: [],
        agents: [],
        memberships: [],
        reviews: [],
    };
});

describe('decisionLog (H4.ledger_baseline)', () => {
    it('is met by records spanning the 30-day baseline with one in the window', async () => {
        db.decisions = [
            { agentId: 'a1', createdAt: daysAgo(40) },
            { agentId: 'a1', createdAt: daysAgo(2) },
        ];
        const op = await one();
        expect(op.decisionLog).toMatchObject({ met: true, countInWindow: 1, baselineDays: 30, windowDays: 30 });
        expect(op.decisionLog.firstAt).toBe(daysAgo(40).toISOString());
    });
    it('is not met by a young log, an old silent one, or none', async () => {
        db.decisions = [{ agentId: 'a1', createdAt: daysAgo(5) }, { agentId: 'a2', createdAt: daysAgo(60) }];
        const ops = await read(['a1', 'a2', 'a3']);
        expect(ops.get('a1')!.decisionLog.met).toBe(false);
        expect(ops.get('a2')!.decisionLog.met).toBe(false);
        expect(ops.get('a3')!.decisionLog).toMatchObject({ met: false, firstAt: null, countInWindow: 0 });
    });
});

describe('receipts (H4.receipts)', () => {
    it('is met when every receipt in the window verified, counted through the submitting key', async () => {
        db.keys = [{ id: 'k1', agentId: 'a1' }, { id: 'k2', agentId: 'a1' }];
        db.receipts = [
            { mcpKeyId: 'k1', verified: true, occurredAt: daysAgo(1) },
            { mcpKeyId: 'k2', verified: true, occurredAt: daysAgo(3) },
            { mcpKeyId: 'k1', verified: false, occurredAt: daysAgo(45) },
        ];
        expect((await one()).receipts).toEqual({ windowDays: 30, inWindow: 2, verifiedInWindow: 2, met: true });
    });
    it('is not met by one unverified receipt, and zero receipts prove nothing', async () => {
        db.keys = [{ id: 'k1', agentId: 'a1' }];
        db.receipts = [
            { mcpKeyId: 'k1', verified: true, occurredAt: daysAgo(1) },
            { mcpKeyId: 'k1', verified: false, occurredAt: daysAgo(2) },
            // Another agent's key: never this agent's receipt.
            { mcpKeyId: 'kx', verified: true, occurredAt: daysAgo(1) },
        ];
        const ops = await read(['a1', 'a2']);
        expect(ops.get('a1')!.receipts.met).toBe(false);
        expect(ops.get('a2')!.receipts).toMatchObject({ inWindow: 0, met: false });
    });
    it('is null when the keys could not be read in full', async () => {
        db.keys = Array.from({ length: HARNESS_REGISTER_OPERATION_ROWS_CAP + 1 }, (_, i) => ({ id: `k${i}`, agentId: 'a1' }));
        expect((await one()).receipts).toMatchObject({ inWindow: null, met: null });
    });
});

describe('killDrill (H4.kill_switch_drilled), a tenant fact', () => {
    const drill = (over: Row) => ({
        startedAt: daysAgo(3),
        completedAt: daysAgo(3),
        outcome: 'PASSED',
        scopesHonoured: ['PLATFORM', 'TENANT', 'AGENT'],
        toolCallsAfterKill: 0,
        ...over,
    });
    it('is met by a recent passed drill with the AGENT scope honoured, for every agent', async () => {
        db.drills = [drill({})];
        const ops = await read(['a1', 'a2']);
        expect(ops.get('a1')!.killDrill).toMatchObject({ met: true, tenantFact: true, lastOutcome: 'PASSED' });
        expect(ops.get('a2')!.killDrill.met).toBe(true);
    });
    it.each([
        ['the last drill failed', [drill({ outcome: 'FAILED' }), drill({ startedAt: daysAgo(10), completedAt: daysAgo(10) })]],
        ['the drill is older than 30 days', [drill({ startedAt: daysAgo(31), completedAt: daysAgo(31) })]],
        ['the AGENT scope was not honoured', [drill({ scopesHonoured: ['PLATFORM', 'TENANT'] })]],
        ['a call got through after the kill', [drill({ toolCallsAfterKill: 1 })]],
        ['no drill completed', [drill({ completedAt: null })]],
    ])('is not met when %s', async (_why, drills) => {
        db.drills = drills;
        expect((await one()).killDrill.met).toBe(false);
    });
});

describe('tokenBudget (H4.token_budget)', () => {
    it('is met by a monthly budget for the tenant, and by nothing else', async () => {
        db.settings = [{ agentMonthlyTokenBudget: 1_000_000 }];
        expect((await one()).tokenBudget).toEqual({ monthly: true, met: true });
        db.settings = [{ agentMonthlyTokenBudget: null }];
        expect((await one()).tokenBudget.met).toBe(false);
        db.settings = [];
        expect((await one()).tokenBudget.met).toBe(false);
    });
});

describe('asiCoverage (H5.asi_coverage)', () => {
    const artefact = (over: Row) => ({
        controlId: 'c1',
        agentId: null,
        kind: 'AGENT_ACTION_RECEIPTS',
        status: 'CURRENT',
        periodStart: daysAgo(20),
        periodEnd: daysAgo(10),
        evidenceStatus: 'APPROVED',
        ...over,
    });
    beforeEach(() => {
        targetsByKind = new Map([
            ['AGENT_ACTION_RECEIPTS', [{ id: 'c1', code: 'C1', requirementCode: 'ASI02' }]],
            ['AI_DECISION_RECORDS', [{ id: 'c2', code: 'C2', requirementCode: 'ASI09' }, { id: 'c3', code: 'C3', requirementCode: 'Art.12' }]],
        ]);
    });
    it('counts only ASI controls, and is met when each has a current artefact for the tenant or this agent', async () => {
        db.artefacts = [artefact({}), artefact({ controlId: 'c2', agentId: 'a1' })];
        const ops = await read(['a1', 'a2']);
        expect(ops.get('a1')!.asiCoverage).toMatchObject({ controls: 2, evidenced: 2, met: true });
        // a2 has only the tenant-wide one.
        expect(ops.get('a2')!.asiCoverage).toMatchObject({ controls: 2, evidenced: 1, met: false });
    });
    it('ignores a withdrawn or stale artefact, and no installed ASI control is not met', async () => {
        db.artefacts = [artefact({ status: 'WITHDRAWN' }), artefact({ controlId: 'c2', periodEnd: daysAgo(40) })];
        expect((await one()).asiCoverage).toMatchObject({ evidenced: 0, met: false });
        targetsByKind = new Map();
        expect((await one()).asiCoverage).toMatchObject({ controls: 0, met: false });
    });
});

describe('evidence (H5.evidence_emitted)', () => {
    const month = lastClosedMonth(NOW);
    const per = (kind: string, evidenceStatus = 'APPROVED', over: Row = {}) => ({
        agentId: 'a1',
        kind,
        controlId: 'c1',
        status: 'CURRENT',
        periodStart: month.start,
        periodEnd: new Date(),
        evidenceStatus,
        ...over,
    });
    it('names the last closed month, and is met by both per-agent kinds APPROVED', async () => {
        expect(month.label).toBe('2026-11');
        db.artefacts = [per('AGENT_ACTION_RECEIPTS_PER_AGENT'), per('AI_DECISION_RECORDS_PER_AGENT')];
        expect((await one()).evidence).toEqual({ lastClosedMonth: '2026-11', kinds: 2, approved: true, met: true });
    });
    it('is not met by one kind, a NEEDS_REVIEW, or another month', async () => {
        db.artefacts = [per('AGENT_ACTION_RECEIPTS_PER_AGENT')];
        expect((await one()).evidence.met).toBe(false);
        db.artefacts = [per('AGENT_ACTION_RECEIPTS_PER_AGENT'), per('AI_DECISION_RECORDS_PER_AGENT', 'NEEDS_REVIEW')];
        expect((await one()).evidence).toMatchObject({ approved: false, met: false });
        db.artefacts = [
            per('AGENT_ACTION_RECEIPTS_PER_AGENT', 'APPROVED', { periodStart: new Date('2026-10-01T00:00:00Z') }),
            per('AI_DECISION_RECORDS_PER_AGENT', 'APPROVED', { periodStart: new Date('2026-10-01T00:00:00Z') }),
        ];
        expect((await one()).evidence).toMatchObject({ kinds: 0, met: false });
    });
});

describe('skills (H5.skills_evaluated)', () => {
    const pin = (name: string) => ({ name, version: '1', contentHash: 'h' });
    it('is met by skills mounted in the window', async () => {
        db.runs = [{ agentId: 'a1', startedAt: daysAgo(2), mountedSkills: [pin('s1'), pin('s2')] }];
        expect((await one()).skills).toMatchObject({ mounted: 2, met: true });
    });
    it('is met with nothing mounted only when the profile in force names no skill (decision 6)', async () => {
        db.runs = [{ agentId: 'a1', startedAt: daysAgo(2), mountedSkills: [] }];
        expect((await one()).skills).toMatchObject({ mounted: 0, profileNamesNone: false, met: false });
        db.profiles = [{ id: 'p1', agentId: 'a1', currentApprovedVersion: 3 }];
        db.versions = [{ profileId: 'p1', version: 3, skillRefs: [] }];
        expect((await one()).skills).toMatchObject({ profileNamesNone: true, met: true });
        db.versions = [{ profileId: 'p1', version: 3, skillRefs: [{ name: 's1' }] }];
        expect((await one()).skills.met).toBe(false);
    });
    it('is null when a stored pin cannot be read', async () => {
        db.runs = [{ agentId: 'a1', startedAt: daysAgo(2), mountedSkills: [{ notAName: true }] }];
        expect((await one()).skills).toMatchObject({ mounted: null, met: null });
    });
});

describe('sampleAudit (H5.sample_audit)', () => {
    it('is met by one answered sample in 90 days, and reports disagreements without judging them', async () => {
        db.samples = [
            { agentId: 'a1', outcome: 'DISSENTED', sampledAt: daysAgo(10) },
            { agentId: 'a1', outcome: 'PENDING', sampledAt: daysAgo(5) },
            { agentId: 'a1', outcome: 'CONCURRED', sampledAt: daysAgo(100) },
        ];
        expect((await one()).sampleAudit).toEqual({ windowDays: 90, drawn: 2, answered: 1, disagreements: 1, met: true });
    });
    it('is not met by pending samples only, or none', async () => {
        db.samples = [{ agentId: 'a1', outcome: 'PENDING', sampledAt: daysAgo(5) }];
        const ops = await read(['a1', 'a2']);
        expect(ops.get('a1')!.sampleAudit.met).toBe(false);
        expect(ops.get('a2')!.sampleAudit).toMatchObject({ drawn: 0, met: false });
    });
});

describe('independentAudit (H5.independent_audit), a tenant fact', () => {
    const setUp = (over: { line?: string | null; ownsAudited?: boolean; auditorStatus?: string; reviewOutcome?: string } = {}) => {
        db.workpapers = [{ id: 'w1', auditorAgentId: 'aud', createdAt: daysAgo(20) }];
        db.agents = [
            { id: 'aud', status: over.auditorStatus ?? 'ACTIVE', isAuditor: true, ownerUserId: 'u2', deletedAt: null },
            ...(over.ownsAudited ? [{ id: 'x', status: 'ACTIVE', isAuditor: false, ownerUserId: 'u2', deletedAt: null }] : []),
        ];
        db.memberships = [{ userId: 'u2', status: 'ACTIVE', lineOfDefence: over.line === undefined ? 'SECOND' : over.line }];
        db.reviews = [{ workpaperId: 'w1', outcome: over.reviewOutcome ?? 'CONCURRED', reviewedAt: daysAgo(10) }];
    };
    it('is met by a reviewed workpaper of an ACTIVE, independent auditor', async () => {
        setUp();
        expect((await one()).independentAudit).toEqual({
            windowDays: 90,
            tenantFact: true,
            lastWorkpaperAt: daysAgo(20).toISOString(),
            reviewed: true,
            met: true,
        });
    });
    it.each([
        ['its owner is not on the second line', { line: 'FIRST' }],
        ['its owner line is undeclared', { line: null }],
        ['its owner owns an audited agent', { ownsAudited: true }],
        ['the auditor is suspended', { auditorStatus: 'SUSPENDED' }],
    ])('is not met when %s', async (_why, over) => {
        setUp(over);
        expect((await one()).independentAudit.met).toBe(false);
    });
    it('is not met when internal audit has not answered a sample', async () => {
        setUp({ reviewOutcome: 'PENDING' });
        expect((await one()).independentAudit).toMatchObject({ reviewed: false, met: false });
    });
});
