/**
 * Inflect Business P02.1b — the explicit module policy at the real edge
 * middleware and in the server API gate, with the database mocked.
 *
 * A workspace whose claim entry says `modules: 'EXPLICIT'` reaches the
 * Platform surfaces and the modules it holds, and nothing of GRC or Audit:
 * a GRC API path is a 404, a GRC page goes to the workspace's tasks. A legacy
 * workspace and a capped claim are left to the gates behind. The server gate
 * reads the mode from the organization only for a path explicit mode would
 * refuse. The database behaviour is `tests/integration/org-module-policy.test.ts`.
 */
import { NextRequest, type NextFetchEvent } from 'next/server';

jest.mock('../../src/lib/rate-limit/authRateLimit', () => ({
    checkAuthRateLimit: jest.fn().mockResolvedValue({ ok: true }),
}));
jest.mock('../../src/lib/rate-limit/apiReadRateLimit', () => ({
    checkApiReadRateLimit: jest.fn().mockResolvedValue({ ok: true }),
    isApiReadRateLimited: jest.fn().mockReturnValue(false),
    extractTenantSlug: jest.fn().mockReturnValue(null),
}));
jest.mock('next-auth/jwt', () => ({ getToken: jest.fn() }));
const mockOrgFind = jest.fn();
jest.mock('@/lib/prisma', () => ({
    __esModule: true,
    default: {
        organizationModuleGrant: {
            findMany: jest.fn(async (args: { where: { module: { in: string[] } } }) =>
                args.where.module.in.map((module) => ({ module })),
            ),
        },
        tenantModuleOptOut: { findMany: jest.fn(async () => []) },
        organization: { findUnique: (...args: unknown[]) => mockOrgFind(...args) },
    },
}));

import { moduleClosedHome } from '@/lib/modules/closed-home';
import middleware from '../../src/middleware';
import { getToken } from 'next-auth/jwt';
import { assertModuleAdmitsRequest } from '@/lib/server/module-grants.server';
import { MODULE_NOT_GRANTED } from '@/lib/modules/gate';

const mockGetToken = getToken as jest.Mock;
const savedCrm = process.env.MODULE_PREVIEW_CRM_TENANTS;

beforeAll(() => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = 'sales';
});
afterAll(() => {
    if (savedCrm === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = savedCrm;
});
beforeEach(() => mockOrgFind.mockReset());

describe('the real edge middleware', () => {
    const TOKEN = {
        sub: 'user-1',
        userId: 'user-1',
        role: 'OWNER',
        mfaPending: false,
        tenantId: 'tenant-1',
        tenantSlug: 'sales',
        memberships: [
            { slug: 'sales', role: 'OWNER', tenantId: 'tenant-1', modules: 'EXPLICIT' },
            { slug: 'grc', role: 'OWNER', tenantId: 'tenant-2' },
        ],
        orgMemberships: [],
    };

    async function atEdge(pathname: string, method = 'GET', token: Record<string, unknown> = TOKEN) {
        mockGetToken.mockResolvedValue(token);
        const req = new NextRequest(`http://localhost:3000${pathname}`, {
            method,
            headers: new Headers({ 'sec-fetch-site': 'same-origin' }),
        });
        return middleware(req, {} as NextFetchEvent);
    }

    it.each(['controls', 'risks/abc', 'audits/cycles', 'admin/agents', 'admin/trust-center'])(
        'refuses the GRC or Audit API path %s in the explicit workspace, as a 404',
        async (p) => {
            for (const method of ['GET', 'POST', 'DELETE']) {
                const res = await atEdge(`/api/t/sales/${p}`, method);
                expect({ p, method, status: res.status }).toEqual({ p, method, status: 404 });
            }
        },
    );

    it.each(['dashboard', 'controls', 'policies/new', 'admin/agents', 'agents'])(
        'sends the GRC page %s of the explicit workspace to its tasks',
        async (p) => {
            const res = await atEdge(`/t/sales/${p}`);
            expect({ p, status: res.status, location: res.headers.get('location') }).toEqual({
                p,
                status: 303,
                location: 'http://localhost:3000/t/sales/tasks',
            });
        },
    );

    it('keeps the reason of somebody whom a module page sent home, and nothing else of the address', async () => {
        const res = await atEdge(`${moduleClosedHome('sales')}&next=/t/other`);
        expect(res.headers.get('location')).toBe('http://localhost:3000/t/sales/tasks?notice=module-closed');
    });

    it('admits the Platform pages and APIs and the granted module there', async () => {
        for (const p of ['/t/sales/tasks', '/t/sales/agents/proposals', '/t/sales/agents/runs/r1', '/t/sales/admin/members', '/api/t/sales/tasks', '/api/t/sales/admin/members', '/api/t/sales/crm/accounts', '/t/sales/crm/accounts']) {
            const res = await atEdge(p);
            expect({ p, status: res.status }).toEqual({ p, status: 200 });
        }
    });

    it('leaves a legacy workspace, and a workspace past a capped claim, to the gates behind it', async () => {
        expect((await atEdge('/api/t/grc/controls')).status).toBe(200);
        expect((await atEdge('/t/grc/controls')).status).toBe(200);
        const capped = { ...TOKEN, memberships: [TOKEN.memberships[1]], membershipsTruncated: true };
        expect((await atEdge('/api/t/sales/controls', 'GET', capped)).status).toBe(200);
    });

    it('reads no database at the edge', async () => {
        await atEdge('/api/t/sales/controls');
        expect(mockOrgFind).not.toHaveBeenCalled();
    });
});

describe('the server API gate', () => {
    const request = (p: string) => new NextRequest(`http://localhost:3000${p}`);
    const ws = { id: 't-sales', slug: 'sales', organizationId: 'org-1' };

    it('refuses a GRC path when the organization is explicit, naming the reason', async () => {
        mockOrgFind.mockResolvedValue({ modulePolicy: 'EXPLICIT' });
        await expect(assertModuleAdmitsRequest(ws, request('/api/t/sales/controls'))).rejects.toMatchObject({
            status: 404,
            details: { reason: MODULE_NOT_GRANTED },
        });
        await expect(assertModuleAdmitsRequest(ws, request('/api/controls'))).rejects.toMatchObject({ status: 404 });
    });

    it('admits it when the organization is legacy', async () => {
        mockOrgFind.mockResolvedValue({ modulePolicy: 'LEGACY' });
        await expect(assertModuleAdmitsRequest(ws, request('/api/t/sales/controls'))).resolves.toBeUndefined();
    });

    it('reads nothing for a Platform path, or for a workspace with no organization', async () => {
        mockOrgFind.mockResolvedValue({ modulePolicy: 'EXPLICIT' });
        await expect(assertModuleAdmitsRequest(ws, request('/api/t/sales/tasks'))).resolves.toBeUndefined();
        await expect(
            assertModuleAdmitsRequest({ ...ws, organizationId: null }, request('/api/t/sales/controls')),
        ).resolves.toBeUndefined();
        expect(mockOrgFind).not.toHaveBeenCalled();
    });

    it('refuses when the named organization cannot be found (the narrower mode)', async () => {
        mockOrgFind.mockResolvedValue(null);
        await expect(assertModuleAdmitsRequest(ws, request('/api/t/sales/controls'))).rejects.toMatchObject({ status: 404 });
    });
});
