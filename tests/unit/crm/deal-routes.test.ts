/**
 * CRM's deal API (Inflect Business P04.2): the ROUTES. The usecases' gates,
 * scoping, version checks and command replays are proved against the database
 * in `tests/integration/crm-deals.test.ts`; this file proves what only the
 * route decides:
 *
 *   • each handler asks its CRM key before the usecase runs, so a caller
 *     without it gets a 403, never the usecase's answer;
 *   • every body is strict, and an amount is decimal text, never a JSON number;
 *   • a move needs one command id, in the body or the `Idempotency-Key`
 *     header, and its `stageId` and `reason` reach the command as its
 *     destination and note; a replay answers 200 where a new move answers 201;
 *   • a stale move answers 409 carrying the deal as it is now;
 *   • the pipeline report passes `asOf` as a time and the same filters the
 *     list takes.
 */

import { strictMock } from '../../helpers/strict-mock';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const getTenantCtxMock = jest.fn<any, [unknown, unknown]>();
jest.mock('@/app-layer/context', () => ({
    getTenantCtx: (params: unknown, req: unknown) => getTenantCtxMock(params, req),
}));
jest.mock('@/lib/audit', () =>
    strictMock('@/lib/audit', jest.requireActual('@/lib/audit'), {
        appendAuditEntryOrQueue: jest.fn(async () => ({ recorded: 'chain' as const, auditId: 'audit-x' })),
        appendAuditEntry: jest.fn(async () => ({ id: 'audit-x', entryHash: 'hash-x', previousHash: null })),
    }),
);

const calls: { name: string; args: unknown[] }[] = [];
function stub(name: string, result: unknown = { ok: true }) {
    return jest.fn(async (...args: unknown[]) => {
        calls.push({ name, args });
        return typeof result === 'function' ? (result as (...a: unknown[]) => unknown)(...args) : result;
    });
}
jest.mock('@/app-layer/usecases/crm/deals', () => ({
    listCrmDeals: stub('listCrmDeals', { pipelineId: 'pl-1', items: [], nextCursor: null }),
    createCrmDeal: stub('createCrmDeal', (_ctx: unknown, input: { createKey?: string }) => ({
        deal: { id: 'deal-1' },
        replayed: input.createKey === 'seen-before',
    })),
    getCrmDeal: stub('getCrmDeal', { deal: { id: 'deal-1' }, history: [], historyTruncated: false }),
    updateCrmDeal: stub('updateCrmDeal', { id: 'deal-1' }),
    summarizeCrmPipeline: stub('summarizeCrmPipeline', { pipelineId: 'pl-1' }),
}));
jest.mock('@/app-layer/usecases/crm/deal-moves', () => ({
    moveCrmDeal: stub('moveCrmDeal', (_ctx: unknown, _id: unknown, input: { commandId: string; expectedVersion: number }) => {
        if (input.expectedVersion === 9) {
            const { ConflictError } = require('@/lib/errors/types');
            throw new ConflictError('This deal was changed by someone else. It is shown as it is now.', {
                reason: 'CRM_STALE_VERSION',
                latest: { id: 'deal-1', version: 10, stageId: 'stage-quote' },
            });
        }
        return {
            deal: { id: 'deal-1' },
            change: { id: 'chg-1' },
            result: { stageId: 'stage-negotiation', version: 2 },
            replayed: input.commandId === 'seen-before-1',
        };
    }),
}));
jest.mock('@/app-layer/usecases/crm/pipelines', () => ({
    listCrmPipelines: stub('listCrmPipelines', []),
    getCrmPipeline: stub('getCrmPipeline', { id: 'pl-1' }),
}));

import { NextRequest } from 'next/server';
import { getPermissionsForRole } from '@/lib/permissions';
import * as deals from '@/app/api/t/[tenantSlug]/crm/deals/route';
import * as deal from '@/app/api/t/[tenantSlug]/crm/deals/[dealId]/route';
import * as moves from '@/app/api/t/[tenantSlug]/crm/deals/[dealId]/moves/route';
import * as report from '@/app/api/t/[tenantSlug]/crm/reports/pipeline/route';
import * as pipelines from '@/app/api/t/[tenantSlug]/crm/pipelines/route';
import * as pipeline from '@/app/api/t/[tenantSlug]/crm/pipelines/[pipelineId]/route';
import { CRM_DEAL_LOST_REASON_VALUES } from '@/app-layer/schemas/crm/deal.schemas';

type CrmKey = 'view' | 'deals_manage';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Handler = (req: NextRequest, args: { params: Promise<any> }) => Promise<Response>;

function ctxWithout(missing: CrmKey | null) {
    const base = getPermissionsForRole('OWNER');
    return {
        requestId: 'req-1',
        userId: 'user-1',
        tenantId: 'tenant-A',
        tenantSlug: 'acme',
        role: 'OWNER',
        permissions: { canRead: true, canWrite: true, canAdmin: true, canAudit: true, canExport: true },
        appPermissions: { ...base, crm: { ...base.crm, ...(missing ? { [missing]: false } : {}) } },
        heldModules: ['CRM'],
    };
}

const P = { tenantSlug: 'acme', dealId: 'deal-1', pipelineId: 'pl-1' };

interface Case {
    name: string;
    handler: Handler;
    method: 'GET' | 'POST' | 'PATCH';
    key: CrmKey;
    usecase: string;
    body?: Record<string, unknown>;
    query?: string;
}

const MOVE = { stageId: 'stage-negotiation', expectedVersion: 1, commandId: 'cmd-00001' };

const CASES: Case[] = [
    {
        name: 'deals GET',
        handler: deals.GET,
        method: 'GET',
        key: 'view',
        usecase: 'listCrmDeals',
        query: '?outcome=open&currency=eur&ownerUserId=none&limit=20',
    },
    {
        name: 'deals POST',
        handler: deals.POST,
        method: 'POST',
        key: 'deals_manage',
        usecase: 'createCrmDeal',
        body: { accountId: 'acc-1', title: 'Website rebuild', amount: '1250' },
    },
    { name: 'deal GET', handler: deal.GET, method: 'GET', key: 'view', usecase: 'getCrmDeal' },
    {
        name: 'deal PATCH',
        handler: deal.PATCH,
        method: 'PATCH',
        key: 'deals_manage',
        usecase: 'updateCrmDeal',
        body: { expectedVersion: 1, amount: '1300.50' },
    },
    { name: 'moves POST', handler: moves.POST, method: 'POST', key: 'deals_manage', usecase: 'moveCrmDeal', body: MOVE },
    {
        name: 'report GET',
        handler: report.GET,
        method: 'GET',
        key: 'view',
        usecase: 'summarizeCrmPipeline',
        query: '?ownerUserId=user-2&currency=EUR',
    },
    { name: 'pipelines GET', handler: pipelines.GET, method: 'GET', key: 'view', usecase: 'listCrmPipelines' },
    { name: 'pipeline GET', handler: pipeline.GET, method: 'GET', key: 'view', usecase: 'getCrmPipeline' },
];

function byName(name: string): Case {
    return CASES.find((c) => c.name === name) as Case;
}

function call(c: Case, body: Record<string, unknown> | undefined = c.body, headers: Record<string, string> = {}, query = c.query) {
    const req = new NextRequest(`http://localhost/api/t/acme/crm/x${query ?? ''}`, {
        method: c.method,
        ...(body !== undefined ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } } : {}),
    });
    return c.handler(req, { params: Promise.resolve(P) });
}

beforeEach(() => {
    calls.length = 0;
    getTenantCtxMock.mockReset();
    getTenantCtxMock.mockResolvedValue(ctxWithout(null));
});

describe('CRM deal routes', () => {
    it('covers every deal, pipeline and report handler on disk', () => {
        const exported = [deals, deal, moves, report, pipelines, pipeline].flatMap((m) =>
            Object.values(m).filter((v) => typeof v === 'function'),
        );
        expect(new Set(CASES.map((c) => c.handler))).toEqual(new Set(exported));
    });

    it.each(CASES.map((c) => [c.name, c] as const))('%s refuses a caller without its key, before the usecase', async (_n, c) => {
        getTenantCtxMock.mockResolvedValue(ctxWithout(c.key));
        const res = await call(c);
        expect(res.status).toBe(403);
        expect(calls).toEqual([]);
    });

    it.each(CASES.map((c) => [c.name, c] as const))('%s reaches its usecase with the key', async (_n, c) => {
        const res = await call(c);
        expect(res.status).toBeLessThan(300);
        expect(calls.map((x) => x.name)).toEqual([c.usecase]);
        expect(calls[0].args[0]).toMatchObject({ tenantId: 'tenant-A', userId: 'user-1' });
    });

    it.each(CASES.filter((c) => c.body).map((c) => [c.name, c] as const))(
        '%s refuses a body naming a workspace, a version it did not read or a history',
        async (_n, c) => {
            for (const extra of [{ tenantId: 'tenant-B' }, { version: 7 }, { createdByUserId: 'someone' }, { history: [] }]) {
                const res = await call(c, { ...c.body, ...extra });
                expect(res.status).toBe(400);
            }
            expect(calls).toEqual([]);
        },
    );

    it('refuses an amount sent as a JSON number, so no amount passes through a float', async () => {
        for (const c of [byName('deals POST'), byName('deal PATCH')]) {
            const res = await call(c, { ...c.body, amount: 1250.1 });
            expect(res.status).toBe(400);
        }
        expect(calls).toEqual([]);
    });

    it('passes the list filters through parsed, and refuses an unknown outcome', async () => {
        await call(byName('deals GET'));
        expect(calls[0].args[1]).toEqual({ outcome: 'open', currency: 'eur', ownerUserId: 'none', limit: 20 });
        calls.length = 0;
        expect((await call(byName('deals GET'), undefined, {}, '?outcome=maybe')).status).toBe(400);
        expect(calls).toEqual([]);
    });

    it('takes a deal’s Idempotency-Key as its create key; a replay answers 200, a new deal 201', async () => {
        const c = byName('deals POST');
        expect((await call(c, c.body, { 'idempotency-key': 'k-00000001' })).status).toBe(201);
        expect(calls[0].args[1]).toMatchObject({ title: 'Website rebuild', amount: '1250', createKey: 'k-00000001' });
        expect((await call(c, c.body, { 'idempotency-key': 'seen-before' })).status).toBe(200);
        await call(c, { ...c.body, createKey: 'from-body-1' }, { 'idempotency-key': 'from-header' });
        expect(calls[2].args[1]).toMatchObject({ createKey: 'from-body-1' });
    });

    it('hands the move command its destination, version, command id and note', async () => {
        const res = await call(byName('moves POST'), { ...MOVE, reason: 'Back to negotiation', lostReason: undefined });
        expect(res.status).toBe(201);
        expect(calls[0].args.slice(1)).toEqual([
            'deal-1',
            {
                toStageId: 'stage-negotiation',
                expectedVersion: 1,
                commandId: 'cmd-00001',
                lostReason: undefined,
                moveNote: 'Back to negotiation',
                transfer: undefined,
                correctsChangeId: undefined,
            },
        ]);
        const body = await res.json();
        expect(body.result).toEqual({ stageId: 'stage-negotiation', version: 2 });
    });

    it('takes the move’s command id from the Idempotency-Key header, the body winning, and refuses neither', async () => {
        const c = byName('moves POST');
        const { commandId: _drop, ...noId } = MOVE;
        void _drop;
        const missing = await call(c, noId);
        expect(missing.status).toBe(400);
        expect((await missing.json()).error.details).toMatchObject({ reason: 'CRM_COMMAND_ID_REQUIRED' });
        expect(calls).toEqual([]);

        expect((await call(c, noId, { 'idempotency-key': 'from-header-1' })).status).toBe(201);
        expect(calls[0].args[2]).toMatchObject({ commandId: 'from-header-1' });
        await call(c, MOVE, { 'idempotency-key': 'from-header-1' });
        expect(calls[1].args[2]).toMatchObject({ commandId: 'cmd-00001' });
    });

    it('answers a replayed move 200', async () => {
        const res = await call(byName('moves POST'), { ...MOVE, commandId: 'seen-before-1' });
        expect(res.status).toBe(200);
    });

    it('answers a stale move 409 with the deal as it is now', async () => {
        const res = await call(byName('moves POST'), { ...MOVE, expectedVersion: 9 });
        expect(res.status).toBe(409);
        const body = await res.json();
        expect(body.error.details).toMatchObject({ reason: 'CRM_STALE_VERSION', latest: { version: 10, stageId: 'stage-quote' } });
    });

    it('refuses a lost reason the usecase does not know, and keeps its list equal to the usecase’s', async () => {
        const res = await call(byName('moves POST'), { ...MOVE, lostReason: 'BAD_LUCK' });
        expect(res.status).toBe(400);
        expect(calls).toEqual([]);
        const actual = jest.requireActual('@/app-layer/usecases/crm/deal-moves') as { CRM_DEAL_LOST_REASONS: readonly string[] };
        expect([...CRM_DEAL_LOST_REASON_VALUES]).toEqual([...actual.CRM_DEAL_LOST_REASONS]);
    });

    it('passes the report its filters and asOf as a time, and refuses an asOf that is not one', async () => {
        await call(byName('report GET'), undefined, {}, '?ownerUserId=user-2&currency=EUR&asOf=2026-12-13T10:00:00Z');
        expect(calls[0].args[1]).toEqual({ ownerUserId: 'user-2', currency: 'EUR', asOf: new Date('2026-12-13T10:00:00Z') });
        calls.length = 0;
        await call(byName('report GET'));
        expect(calls[0].args[1]).toEqual({ ownerUserId: 'user-2', currency: 'EUR', asOf: null });
        calls.length = 0;
        expect((await call(byName('report GET'), undefined, {}, '?asOf=yesterday')).status).toBe(400);
        expect(calls).toEqual([]);
    });
});
