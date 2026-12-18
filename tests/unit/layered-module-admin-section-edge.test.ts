/* eslint-disable @typescript-eslint/no-explicit-any -- middleware test harness
 * mirrors tests/unit/dsar-view-key-edge.test.ts (NextRequest fixtures + mocked
 * rate-limiters + getToken). */
/**
 * Owner decision 822: a role-layered module's admin section (`admin/pm`,
 * `admin/pm-…`) is configured by the module's own Admins, who may hold any
 * product role in the workspace. So the edge's admin gate and the admin layout
 * leave it to the handler or page, which asks the module's key, while the
 * module gate still refuses a workspace that does not hold the module.
 *
 * Pinned here: the deferral admits every product role on a layered module's
 * section and nothing else: not a module without a layer (CRM), not a path
 * that merely starts with the root's letters, not an unreadable path, and
 * never a confined role.
 */
import { NextRequest } from 'next/server';

jest.mock('../../src/lib/rate-limit/authRateLimit', () => ({
    checkAuthRateLimit: jest.fn().mockResolvedValue({ ok: true }),
}));
jest.mock('../../src/lib/rate-limit/apiReadRateLimit', () => ({
    checkApiReadRateLimit: jest.fn().mockResolvedValue({ ok: true }),
    isApiReadRateLimited: jest.fn().mockReturnValue(false),
    extractTenantSlug: jest.fn().mockReturnValue(null),
}));
jest.mock('next-auth/jwt', () => ({ getToken: jest.fn() }));

import middleware from '../../src/middleware';
import { getToken } from 'next-auth/jwt';
import { checkAdminAccess } from '@/lib/auth/guard';
import { layeredModuleAdminSectionOf } from '@/lib/modules/layered-admin-section';

const mockGetToken = getToken as jest.Mock;
const PRODUCT_ROLES = ['OWNER', 'ADMIN', 'EDITOR', 'READER', 'AUDITOR', 'AI_ADMIN'];
const CONFINED_ROLES = ['EXTERNAL_AUDITOR', 'CLIENT'];
const at = (role: string) => [{ slug: 'acme', role }];

describe('layeredModuleAdminSectionOf', () => {
    it.each([
        ['/t/acme/admin/pm', 'PM'],
        ['/api/t/acme/admin/pm/settings', 'PM'],
        ['/t/acme/admin/pm-intake', 'PM'],
        ['/api/t/acme/admin/PM/settings', 'PM'],
        ['/t/acme/admin/crm', null],
        ['/t/acme/admin/pmx', null],
        ['/t/acme/admin/members', null],
        ['/t/acme/pm', null],
        ['/t/acme/admin/%zz/pm', null],
    ])('%s → %s', (path, module) => {
        expect(layeredModuleAdminSectionOf(path)).toBe(module);
    });
});

describe('checkAdminAccess and a layered module section', () => {
    it.each(PRODUCT_ROLES)('admits %s to admin/pm, for its handler to decide', (role) => {
        expect(checkAdminAccess('/api/t/acme/admin/pm/settings', role, at(role), 'POST')).toBe('allow');
        expect(checkAdminAccess('/t/acme/admin/pm-intake', role, at(role), 'GET')).toBe('allow');
    });

    it.each(CONFINED_ROLES)('never admits %s', (role) => {
        expect(checkAdminAccess('/api/t/acme/admin/pm/settings', role, at(role), 'GET')).toBe('deny');
    });

    it.each(['EDITOR', 'READER'])('still refuses %s every other admin path, CRM\'s section included', (role) => {
        for (const p of ['/api/t/acme/admin/members', '/api/t/acme/admin/crm/channels', '/api/t/acme/admin/pmx']) {
            expect({ p, gate: checkAdminAccess(p, role, at(role), 'GET') }).toEqual({ p, gate: 'deny' });
        }
    });

    it('judges the role in the workspace the path names', () => {
        expect(checkAdminAccess('/api/t/acme/admin/pm/x', 'EDITOR', [{ slug: 'beta', role: 'EDITOR' }], 'GET')).toBe('defer');
    });
});

describe('the real middleware', () => {
    function tokenFor(role: string) {
        return {
            sub: 'user-1',
            userId: 'user-1',
            role,
            mfaPending: false,
            tenantId: 'tenant-1',
            tenantSlug: 'acme',
            memberships: [{ slug: 'acme', role, tenantId: 'tenant-1' }],
            orgMemberships: [],
        };
    }
    async function adminRefused(role: string, pathname: string, method = 'GET') {
        mockGetToken.mockResolvedValue(tokenFor(role));
        const res = await middleware(
            new NextRequest(`http://localhost:3000${pathname}`, { method, headers: new Headers({ 'sec-fetch-site': 'same-origin' }) }),
            {} as any,
        );
        if (res.status !== 403) return false;
        const body = await res.clone().json().catch(() => ({}));
        return (body as { error?: string }).error === 'Admin access required';
    }

    beforeEach(() => jest.clearAllMocks());

    it('an EDITOR passes the admin gate on admin/pm and is refused it on admin/members', async () => {
        expect(await adminRefused('EDITOR', '/api/t/acme/admin/pm/settings', 'PUT')).toBe(false);
        expect(await adminRefused('EDITOR', '/api/t/acme/admin/members')).toBe(true);
    });
});
