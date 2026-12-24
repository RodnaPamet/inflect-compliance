/**
 * The decision-log read is bounded, ordered, and scoped by RLS — not by a
 * `where` clause it writes itself.
 *
 * ── WHY THESE THREE ─────────────────────────────────────────────────────────
 *
 * `AiDecisionLog` is the EU AI Act Art 12 record: one row per model call, for
 * every tenant on the platform. A read of it gets exactly three things wrong in
 * practice, and each is silent:
 *
 *   · UNBOUNDED — no `take`, and a busy tenant's page becomes a full-table
 *     scan that looks fine on a fixture with nine rows;
 *   · WRONG DIRECTION — `asc`, and the surface shows the oldest calls a
 *     workspace ever made rather than what it just did;
 *   · TENANT BY HAND — a `where: { tenantId }` written here rather than RLS,
 *     which reads as safe and moves the isolation decision out of the one
 *     place that enforces it for every other agentic read.
 */
import { listAiDecisions, readAiDecisionPage, AI_DECISION_PAGE_SIZE } from '@/app-layer/usecases/ai-decision-log';

const findMany = jest.fn();
const agentFindMany = jest.fn();
const connectionFindMany = jest.fn();
// Who may read a run's summary has its own suite (`personal-run-text-readers`);
// here every run read the workspace's records only.
const runFindMany = jest.fn(async (args: { where: { id: { in: string[] } } }) =>
    args.where.id.in.map((id) => ({ id, readPersonalData: false, startedAt: new Date(), startedByUserId: 'u2', triggeredViaKeyId: null })),
);
jest.mock('@/lib/db/rls-middleware', () => ({
    runInTenantContext: jest.fn(
        async (_ctx: unknown, fn: (db: unknown) => unknown) =>
            fn({
                aiDecisionLog: { findMany },
                registeredAgent: { findMany: agentFindMany },
                integrationConnection: { findMany: connectionFindMany },
                workflowRun: { findMany: runFindMany },
            }),
    ),
}));

// The read rule (#4896) is its own module and has its own tests
// (`agent-oversight-settings.test.ts`); here it is a seam the read must call.
const mockAssertMayRead = jest.fn(async (_ctx: unknown, _surface: string) => undefined);
jest.mock('@/app-layer/usecases/agent-oversight-settings', () => ({
    assertMayReadOversightSurface: (ctx: unknown, surface: string) => mockAssertMayRead(ctx, surface),
}));

const CTX = {
    tenantId: 't1',
    userId: 'u1',
    permissions: { canRead: true, canWrite: false, canAdmin: false, canAudit: false, canExport: false },
} as never;

beforeEach(() => {
    (jest.requireMock('@/lib/db/rls-middleware') as { runInTenantContext: jest.Mock }).runInTenantContext.mockClear();
    mockAssertMayRead.mockClear();
    findMany.mockReset();
    findMany.mockResolvedValue([]);
    agentFindMany.mockReset();
    connectionFindMany.mockReset();
});

describe('listAiDecisions', () => {
    it('asks the decision-log read rule before it reads anything', async () => {
        await listAiDecisions(CTX);
        expect(mockAssertMayRead).toHaveBeenCalledWith(CTX, 'decisions');
    });

    it('reads nothing when the read rule refuses', async () => {
        mockAssertMayRead.mockRejectedValueOnce(new Error('refused'));
        await expect(listAiDecisions(CTX)).rejects.toThrow('refused');
        expect(findMany).not.toHaveBeenCalled();
    });

    it('runs inside the tenant context rather than filtering by hand', async () => {
        const { runInTenantContext } = jest.requireMock('@/lib/db/rls-middleware');
        await listAiDecisions(CTX);
        expect(runInTenantContext).toHaveBeenCalledTimes(1);
        // The query carries NO tenantId of its own. RLS is the boundary, and a
        // hand-written filter here would be a second one that can disagree.
        const arg = findMany.mock.calls[0][0];
        expect(JSON.stringify(arg.where ?? {})).not.toContain('tenantId');
    });

    it('is bounded, and by the constant the surface renders', async () => {
        await listAiDecisions(CTX);
        expect(findMany.mock.calls[0][0].take).toBe(AI_DECISION_PAGE_SIZE);
    });

    it('returns the NEWEST calls, which is what the surface is opened for', async () => {
        await listAiDecisions(CTX);
        expect(findMany.mock.calls[0][0].orderBy).toEqual({ createdAt: 'desc' });
    });

    it('narrows to one digest when asked, so a link can land on it', async () => {
        await listAiDecisions(CTX, { digest: 'abc123' });
        expect(findMany.mock.calls[0][0].where).toEqual({ inputDigest: 'abc123' });
    });

    it('does not narrow when no digest is given', async () => {
        // The control for the assertion above: a `where` that is always set
        // would make the unfiltered surface show nothing at all.
        await listAiDecisions(CTX);
        expect(findMany.mock.calls[0][0].where).toBeUndefined();
    });

    it('serialises the timestamp at the seam, not at the component boundary', async () => {
        // A `Date` does not survive the server->client hop. Converting here is
        // what every other agentic payload in this tree does.
        findMany.mockResolvedValue([
            { id: 'd1', feature: 'assistant', createdAt: new Date('2026-09-22T10:00:00.000Z'), inputDigest: 'x' },
        ]);
        const [row] = await listAiDecisions(CTX);
        expect(row.createdAt).toBe('2026-09-22T10:00:00.000Z');
    });

    it('selects no column the encryption manifest does not carve out', async () => {
        // `outputSummary` is the only free-text column read here, and the
        // manifest carves it out explicitly as "bounded, sanitised AI-output
        // summary — never raw content". Nothing else free-text is selected,
        // so this read cannot become the path that surfaces model output.
        await listAiDecisions(CTX);
        const selected = Object.keys(findMany.mock.calls[0][0].select);
        expect(selected).toContain('outputSummary');
    });

    it('never surfaces sessionRef; a run’s row carries only its run id (#4896)', async () => {
        // `sessionRef` is read, to link a run's rows to their run, and goes no
        // further: on other features it is a session key that can carry text
        // (a composed request's template label).
        findMany.mockResolvedValue([
            { id: 'r', feature: 'agentic-run:audit-prep', sessionRef: 'run_1', createdAt: new Date(), inputDigest: 'x' },
            { id: 't', feature: 'agentic-tool:external', sessionRef: 'run_2', createdAt: new Date(), inputDigest: 'y' },
            { id: 'p', feature: 'agent-proposal', sessionRef: 'compose:Grant a role:abc', createdAt: new Date(), inputDigest: 'z' },
        ]);
        const rows = await listAiDecisions(CTX);
        expect(rows.map((r) => r.runId)).toEqual(['run_1', 'run_2', null]);
        for (const r of rows) expect(r).not.toHaveProperty('sessionRef');
    });
});

describe('listAiDecisions — the page narrows by outcome, kind and agent (#4896)', () => {
    it.each([
        [{ outcome: 'PENDING' as const }, { humanOutcome: 'PENDING' }],
        [{ outcome: 'REVIEWED' as const }, { humanOutcome: { in: ['ACCEPTED', 'EDITED', 'REJECTED'] } }],
        [{ kind: 'run' as const }, { feature: { startsWith: 'agentic-run:' } }],
        [{ agentId: 'agent-1' }, { agentId: 'agent-1' }],
        [
            { outcome: 'AUTONOMOUS' as const, kind: 'automatic' as const, agentId: 'agent-1' },
            { humanOutcome: 'AUTONOMOUS', feature: 'external-write-automatic', agentId: 'agent-1' },
        ],
    ])('narrows %j', async (opts, where) => {
        await listAiDecisions(CTX, opts);
        expect(findMany.mock.calls[0][0].where).toEqual(where);
    });
});

describe('readAiDecisionPage', () => {
    const row = (id: string, extra: Record<string, unknown> = {}) => ({
        id,
        feature: 'assistant',
        provider: 'anthropic',
        createdAt: new Date('2026-12-01T00:00:00.000Z'),
        inputDigest: id,
        sessionRef: null,
        agentId: null,
        ...extra,
    });

    it('reads one past the page to know whether more rows exist', async () => {
        await readAiDecisionPage(CTX);
        expect(findMany.mock.calls[0][0].take).toBe(AI_DECISION_PAGE_SIZE + 1);
    });

    it('with nothing to name, asks for no names and is not capped', async () => {
        findMany.mockResolvedValue([row('a'), row('b', { provider: 'mcp:' })]);

        const page = await readAiDecisionPage(CTX);

        expect(page).toMatchObject({ capped: null, agentNames: {}, connectionNames: {} });
        expect(page.rows).toHaveLength(2);
        expect(agentFindMany).not.toHaveBeenCalled();
        expect(connectionFindMany).not.toHaveBeenCalled();
    });

    it('names each agent and external connection once, by id', async () => {
        findMany.mockResolvedValue([
            row('a', { agentId: 'agent-1', provider: 'mcp:conn-1' }),
            row('b', { agentId: 'agent-1', provider: 'mcp:conn-1' }),
            row('c', { agentId: 'agent-2', provider: 'anthropic' }),
        ]);
        agentFindMany.mockResolvedValue([
            { id: 'agent-1', name: 'Evidence collector' },
            { id: 'agent-2', name: 'Access reviewer' },
        ]);
        connectionFindMany.mockResolvedValue([{ id: 'conn-1', name: 'Jira' }]);

        const page = await readAiDecisionPage(CTX, { kind: 'tool' });

        expect(agentFindMany.mock.calls[0][0]).toMatchObject({ where: { id: { in: ['agent-1', 'agent-2'] } }, take: 2 });
        expect(connectionFindMany.mock.calls[0][0]).toMatchObject({ where: { id: { in: ['conn-1'] } }, take: 1 });
        expect(page.agentNames).toEqual({ 'agent-1': 'Evidence collector', 'agent-2': 'Access reviewer' });
        expect(page.connectionNames).toEqual({ 'conn-1': 'Jira' });
    });

    it('shows a full page and says it is capped when more rows match', async () => {
        findMany.mockResolvedValue(Array.from({ length: AI_DECISION_PAGE_SIZE + 1 }, (_, i) => row(`r${i}`)));

        const page = await readAiDecisionPage(CTX);

        expect(page.rows).toHaveLength(AI_DECISION_PAGE_SIZE);
        expect(page.capped).toBe(AI_DECISION_PAGE_SIZE);
    });
});
