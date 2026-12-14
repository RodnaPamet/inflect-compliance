/**
 * CRM's pipeline settings, its section of the one admin console (Inflect
 * Business P04.2b, U24): the ROUTES. The usecases' version claims, stage rules
 * and deal migration are proved against the database in
 * `tests/integration/crm-deals.test.ts`; this file proves what only the route
 * decides:
 *
 *   • each handler asks `crm.team_manage` before the usecase runs, so a seller
 *     holding every other CRM key gets a 403, never the usecase's answer;
 *   • every body is strict and names the pipeline version it read;
 *   • each route hands its usecase the record its address names;
 *   • every template is the CRM module's to the gate and its route rule, so a
 *     workspace without CRM is refused before any handler runs.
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
function stub(name: string, result: unknown = { id: 'pl-1' }) {
    return jest.fn(async (...args: unknown[]) => {
        calls.push({ name, args });
        return result;
    });
}
jest.mock('@/app-layer/usecases/crm/pipelines', () => ({
    createCrmPipeline: stub('createCrmPipeline'),
    addCrmStage: stub('addCrmStage'),
    reorderCrmStages: stub('reorderCrmStages'),
    renameCrmStage: stub('renameCrmStage'),
    retireCrmStage: stub('retireCrmStage', { pipeline: { id: 'pl-1' }, migratedDeals: 2 }),
}));

import { NextRequest } from 'next/server';
import { getPermissionsForRole } from '@/lib/permissions';
import { classifyModulePath } from '@/lib/modules/gate';
import { ROUTE_PERMISSIONS } from '@/lib/security/route-permissions';
import { CRM_MANIFEST } from '@/lib/modules/crm/manifest';
import * as pipelines from '@/app/api/t/[tenantSlug]/admin/crm/pipelines/route';
import * as stages from '@/app/api/t/[tenantSlug]/admin/crm/pipelines/[pipelineId]/stages/route';
import * as stageOrder from '@/app/api/t/[tenantSlug]/admin/crm/pipelines/[pipelineId]/stage-order/route';
import * as stage from '@/app/api/t/[tenantSlug]/admin/crm/stages/[stageId]/route';
import * as retire from '@/app/api/t/[tenantSlug]/admin/crm/stages/[stageId]/retire/route';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Handler = (req: NextRequest, args: { params: Promise<any> }) => Promise<Response>;

/** An OWNER's keys, with `crm.team_manage` taken away or not. A seller holds every other CRM key. */
function ctx(teamManage: boolean) {
    const base = getPermissionsForRole('OWNER');
    return {
        requestId: 'req-1',
        userId: 'user-1',
        tenantId: 'tenant-A',
        tenantSlug: 'acme',
        role: 'OWNER',
        permissions: { canRead: true, canWrite: true, canAdmin: true, canAudit: true, canExport: true },
        appPermissions: { ...base, crm: { ...base.crm, team_manage: teamManage } },
        heldModules: ['CRM'],
    };
}

const P = { tenantSlug: 'acme', pipelineId: 'pl-1', stageId: 'st-2' };

interface Case {
    name: string;
    handler: Handler;
    method: 'POST' | 'PUT' | 'PATCH';
    template: string;
    usecase: string;
    body: Record<string, unknown>;
    /** What the usecase is handed: the record named by the address, then the body. */
    args: unknown[];
    status: number;
}

const CASES: Case[] = [
    {
        name: 'pipelines POST',
        handler: pipelines.POST,
        method: 'POST',
        template: 'admin/crm/pipelines',
        usecase: 'createCrmPipeline',
        body: { name: 'Renewals' },
        args: [{ name: 'Renewals' }],
        status: 201,
    },
    {
        name: 'stages POST',
        handler: stages.POST,
        method: 'POST',
        template: 'admin/crm/pipelines/[pipelineId]/stages',
        usecase: 'addCrmStage',
        body: { name: 'Proposal', expectedVersion: 3, position: 2 },
        args: ['pl-1', { name: 'Proposal', expectedVersion: 3, position: 2 }],
        status: 201,
    },
    {
        name: 'stage-order PUT',
        handler: stageOrder.PUT,
        method: 'PUT',
        template: 'admin/crm/pipelines/[pipelineId]/stage-order',
        usecase: 'reorderCrmStages',
        body: { stageIds: ['st-2', 'st-1', 'st-3'], expectedVersion: 4 },
        args: ['pl-1', { stageIds: ['st-2', 'st-1', 'st-3'], expectedVersion: 4 }],
        status: 200,
    },
    {
        name: 'stage PATCH',
        handler: stage.PATCH,
        method: 'PATCH',
        template: 'admin/crm/stages/[stageId]',
        usecase: 'renameCrmStage',
        body: { name: 'Offer', expectedVersion: 5 },
        args: ['st-2', { name: 'Offer', expectedVersion: 5 }],
        status: 200,
    },
    {
        name: 'retire POST',
        handler: retire.POST,
        method: 'POST',
        template: 'admin/crm/stages/[stageId]/retire',
        usecase: 'retireCrmStage',
        body: { expectedVersion: 6, moveDealsToStageId: 'st-3' },
        args: ['st-2', { expectedVersion: 6, moveDealsToStageId: 'st-3' }],
        status: 200,
    },
];

function call(c: Case, body: Record<string, unknown> = c.body) {
    const req = new NextRequest(`http://localhost/api/t/acme/${c.template}`, {
        method: c.method,
        body: JSON.stringify(body),
        headers: { 'content-type': 'application/json' },
    });
    return c.handler(req, { params: Promise.resolve(P) });
}

beforeEach(() => {
    calls.length = 0;
    getTenantCtxMock.mockReset();
    getTenantCtxMock.mockResolvedValue(ctx(true));
});

describe('CRM pipeline settings routes (admin console section)', () => {
    it('covers every handler of the section on disk, and the manifest names each template', () => {
        const exported = [pipelines, stages, stageOrder, stage, retire].flatMap((m) =>
            Object.values(m).filter((v) => typeof v === 'function'),
        );
        expect(new Set(CASES.map((c) => c.handler))).toEqual(new Set(exported));
        // The pipeline settings are the section's `pipelines` and `stages`
        // templates; products and quote settings (P06.1) are its others.
        const pipelineApis = CRM_MANIFEST.adminApis.filter((t) => /^admin\/crm\/(pipelines|stages)(\/|$)/.test(t));
        expect([...pipelineApis].sort()).toEqual(CASES.map((c) => c.template).sort());
    });

    it.each(CASES.map((c) => [c.name, c] as const))('%s refuses a caller without crm.team_manage, before the usecase', async (_n, c) => {
        getTenantCtxMock.mockResolvedValue(ctx(false));
        const res = await call(c);
        expect(res.status).toBe(403);
        expect(calls).toEqual([]);
    });

    it.each(CASES.map((c) => [c.name, c] as const))('%s hands its usecase the record its address names, and the body', async (_n, c) => {
        const res = await call(c);
        expect(res.status).toBe(c.status);
        expect(calls.map((x) => x.name)).toEqual([c.usecase]);
        expect(calls[0].args[0]).toMatchObject({ tenantId: 'tenant-A', userId: 'user-1' });
        expect(calls[0].args.slice(1)).toEqual(c.args);
    });

    it.each(CASES.map((c) => [c.name, c] as const))('%s refuses a body naming a workspace, a pipeline or a member it does not take', async (_n, c) => {
        for (const extra of [{ tenantId: 'tenant-B' }, { pipelineId: 'pl-9' }, { kind: 'WON' }, { retiredAt: null }]) {
            expect((await call(c, { ...c.body, ...extra })).status).toBe(400);
        }
        expect(calls).toEqual([]);
    });

    it('refuses a stage change that names no version it read', async () => {
        for (const c of CASES.filter((x) => 'expectedVersion' in x.body)) {
            const rest = { ...c.body };
            delete rest.expectedVersion;
            expect((await call(c, rest)).status).toBe(400);
            expect((await call(c, { ...c.body, expectedVersion: '3' })).status).toBe(400);
        }
        expect(calls).toEqual([]);
    });

    it.each(CASES.map((c) => [c.name, c] as const))('%s is the CRM module’s to the gate and to its route rule', (_n, c) => {
        const url = `/api/t/acme/${c.template.replace('[pipelineId]', 'pl-1').replace('[stageId]', 'st-2')}`;
        expect(classifyModulePath(url)).toEqual({ kind: 'module', module: 'CRM', tenantSlug: 'acme', api: true, adminSection: true });
        expect(ROUTE_PERMISSIONS.find((r) => r.path.test(url))?.permission).toBe('crm.team_manage');
    });
});
