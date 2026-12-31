/**
 * One request asks once what its workspace holds (`src/lib/server/request-module-access.ts`
 * and `module-grants.server.ts`): the answer its own context was made from serves the API
 * gate and the data gates of that request. These say what it must never do: serve another
 * context, another workspace, another module, a request that has stayed open, or a refusal.
 */
import path from 'node:path';

import { gateFactsRow } from '../helpers/gate-facts';

const mockPrisma = {
    tenant: { findUnique: jest.fn() },
    organization: { findUnique: jest.fn() },
    organizationModuleGrant: { findMany: jest.fn() },
    tenantModuleOptOut: { findMany: jest.fn() },
    organizationModuleSubscription: { findMany: jest.fn() },
    /** What a workspace and one of its people hold, in one statement (`gate-facts.server`). */
    $queryRaw: jest.fn(async () => [gateFactsRow({ granted: ['CRM'] })]),
};
jest.mock('@/lib/prisma', () => ({ __esModule: true, default: mockPrisma, prisma: mockPrisma }));
jest.mock('@/lib/billing/billing-mode', () => ({ getBillingMode: () => 'SELFHOSTED' }));
// The build of React that server components run on, where `cache` lives for one render.
jest.mock('react', () => jest.requireActual<object>(path.join(path.dirname(require.resolve('react/package.json')), 'cjs/react.react-server.production.js')));

import type { NextRequest } from 'next/server';
import * as React from 'react';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import { MODULE_NOT_GRANTED, type GrantedModuleId } from '@/lib/modules/gate';
import { assertModuleAdmitsRequest, assertTenantHoldsModule, readModuleAccess, readTenantModulePolicy } from '@/lib/server/module-grants.server';
import { REQUEST_ACCESS_STANDS_MS, keepModuleAccess } from '@/lib/server/request-module-access';

const ACME = { id: 't-acme', slug: 'acme', organizationId: 'org-1' };
const ALLOWLISTS = ['MODULE_PREVIEW_CRM_TENANTS', 'MODULE_PREVIEW_ERP_TENANTS'] as const;
const context = () => ({ tenantId: 't-acme', tenantSlug: 'acme' });
const granted = (modules: GrantedModuleId[]) => mockPrisma.organizationModuleGrant.findMany.mockResolvedValue(modules.map((module) => ({ module })));
const { $queryRaw: facts, ...models } = mockPrisma;
const reads = () => facts.mock.calls.length + Object.values(models).reduce((n, model) => n + Object.values(model).reduce((m, f) => m + f.mock.calls.length, 0), 0);
const refused = { status: 404, details: { reason: MODULE_NOT_GRANTED } };

beforeEach(() => {
    jest.clearAllMocks();
    for (const name of ALLOWLISTS) process.env[name] = 'acme,beta';
    granted(['CRM']);
    mockPrisma.tenantModuleOptOut.findMany.mockResolvedValue([]);
    mockPrisma.organizationModuleSubscription.findMany.mockResolvedValue([]);
    mockPrisma.tenant.findUnique.mockResolvedValue({ ...ACME, deletedAt: null });
    mockPrisma.organization.findUnique.mockResolvedValue({ productEdition: 'COMPLIANCE', modulePolicy: 'LEGACY' });
});
afterEach(() => {
    jest.restoreAllMocks();
    for (const name of ALLOWLISTS) delete process.env[name];
});

describe('the data gate takes the request’s own answer', () => {
    it('and reads nothing for a module the request has just read it holds', async () => {
        const ctx = keepModuleAccess(context(), await readModuleAccess(ACME));
        const before = reads();
        await assertTenantHoldsModule(ctx, 'CRM');
        await assertTenantHoldsModule(ctx, 'CRM');
        expect(reads()).toBe(before);
    });

    it.each([
        ['read-only', { full: [], readOnly: ['CRM' as const] }],
        ['held by the workspace, with no seat for this person', { full: [], readOnly: [], unseated: ['CRM' as const] }],
    ])('for a module %s too: the gate asks about the workspace', async (_label, access) => {
        await assertTenantHoldsModule(keepModuleAccess(context(), access), 'CRM');
        expect(reads()).toBe(0);
    });

    it('never a refusal: a module the answer lacks is read, and refused by what is read', async () => {
        const ctx = keepModuleAccess(context(), { full: ['CRM'], readOnly: [] });
        await expect(assertTenantHoldsModule(ctx, 'ERP')).rejects.toMatchObject(refused);
        expect(reads()).toBeGreaterThan(0);
    });

    it('never for a copy of the context, or a context that kept nothing', async () => {
        granted([]);
        const kept = keepModuleAccess(context(), { full: ['CRM'], readOnly: [] });
        await expect(assertTenantHoldsModule({ ...kept }, 'CRM')).rejects.toMatchObject(refused);
        await expect(assertTenantHoldsModule(keepModuleAccess(context(), undefined), 'CRM')).rejects.toMatchObject(refused);
    });

    it('never for another workspace than the one the answer was read for', async () => {
        granted([]);
        const ctx = keepModuleAccess(context(), { full: ['CRM'], readOnly: [] });
        ctx.tenantId = 't-beta';
        await expect(assertTenantHoldsModule(ctx, 'CRM')).rejects.toMatchObject(refused);
    });

    it('never once the request has stayed open: a module withdrawn meanwhile is refused', async () => {
        const clock = jest.spyOn(performance, 'now').mockReturnValue(1_000);
        const ctx = keepModuleAccess(context(), { full: ['CRM'], readOnly: [] });
        granted([]);
        clock.mockReturnValue(1_000 + REQUEST_ACCESS_STANDS_MS);
        await expect(assertTenantHoldsModule(ctx, 'CRM')).resolves.toBeUndefined();
        clock.mockReturnValue(1_001 + REQUEST_ACCESS_STANDS_MS);
        await expect(assertTenantHoldsModule(ctx, 'CRM')).rejects.toMatchObject(refused);
    });
});

describe('the API gate judges by the answer it is handed', () => {
    const ask = (module: string, method = 'GET') => ({ url: `https://app.test/api/t/acme/${module}/x`, method }) as unknown as NextRequest;

    it('admits and refuses as if it had read it, reading nothing', async () => {
        await expect(assertModuleAdmitsRequest(ACME, ask('crm'), undefined, { full: ['CRM'], readOnly: [] })).resolves.toBeUndefined();
        await expect(assertModuleAdmitsRequest(ACME, ask('erp'), undefined, { full: ['CRM'], readOnly: [] })).rejects.toMatchObject(refused);
        await expect(assertModuleAdmitsRequest(ACME, ask('crm', 'POST'), undefined, { full: [], readOnly: ['CRM'] })).rejects.toMatchObject({ status: 403 });
        await expect(assertModuleAdmitsRequest(ACME, ask('crm'), undefined, { full: [], readOnly: [], unseated: ['CRM'] })).rejects.toMatchObject({ status: 403 });
        expect(reads()).toBe(0);
    });

    it('and still refuses a path that names another workspace', async () => {
        const other = { url: 'https://app.test/api/t/beta/crm/x', method: 'GET' } as unknown as NextRequest;
        await expect(assertModuleAdmitsRequest(ACME, other, undefined, { full: ['CRM'], readOnly: [] })).rejects.toMatchObject(refused);
    });
});

describe('the layouts and the page of one render ask once', () => {
    /** What Next gives React for one render: a place that `cache` keeps its answers in. */
    async function render<T>(run: () => Promise<T>): Promise<T> {
        const shared = (React as unknown as Record<string, { A: unknown }>).__SERVER_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
        const kept = new Map<unknown, unknown>();
        const outside = shared.A;
        shared.A = { getCacheForType: (create: () => unknown) => (kept.has(create) ? kept : kept.set(create, create())).get(create) };
        try {
            return await run();
        } finally {
            shared.A = outside;
        }
    }
    const question = async () => {
        await readModuleAccess(ACME);
        await readTenantEdition({ organizationId: 'org-1' });
        await readTenantModulePolicy({ organizationId: 'org-1' });
    };

    it('and the next render asks again', async () => {
        await render(question);
        const once = reads();
        expect(once).toBeGreaterThan(0);
        await render(async () => {
            await question();
            await question();
        });
        expect(reads()).toBe(2 * once);
    });

    it('and another person, or another workspace, is another question', async () => {
        await render(async () => {
            await readModuleAccess(ACME);
            const one = mockPrisma.organizationModuleGrant.findMany.mock.calls.length;
            await readModuleAccess({ ...ACME, id: 't-beta', slug: 'beta' });
            expect(mockPrisma.organizationModuleGrant.findMany.mock.calls.length).toBe(2 * one);
            for (const userId of ['u-1', 'u-2', 'u-1']) expect((await readModuleAccess(ACME, { userId })).full).toEqual(['CRM']);
            expect(facts).toHaveBeenCalledTimes(2);
        });
    });

    it('and what a context builder read already is not read again', async () => {
        const known = { ...gateFactsRow(), granted: ['CRM', 'ERP'], optedOut: ['ERP'] };
        expect((await readModuleAccess(ACME, { userId: 'u-1' }, known)).full).toEqual(['CRM']);
        expect(reads()).toBe(0);
    });

    it('and outside a render, in an API route or a job, every call reads', async () => {
        await question();
        const once = reads();
        await question();
        expect(reads()).toBe(2 * once);
    });
});
