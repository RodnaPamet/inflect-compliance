/* eslint-disable @typescript-eslint/no-explicit-any -- middleware test harness
 * mirrors tests/unit/reconciliation-view-key-edge.test.ts (NextRequest
 * fixtures + mocked rate-limiters + getToken). */
/**
 * #6033, owner decision 2026-11-29: the Auditor's `admin.compliance_dsar_view`
 * is made to work, so an auditor reads the DSAR register as compliance
 * evidence. Before this, the key was granted and unreachable: the page asked
 * for `admin.view`, and the edge answered 403 "Admin access required" to every
 * `/api/t/:slug/admin/**` call from an AUDITOR membership.
 *
 * This file pins the edge half: exactly one GET template, segment-exact, for
 * exactly the built-in roles below the admin roles that hold the view key
 * (AUDITOR), and nothing else. The route's POST and PATCH stay refused at the
 * edge; READER, EDITOR and AI_ADMIN stay refused; a custom role granting the
 * key on a READER membership stays refused, because the edge reads the
 * membership role.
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

import type { Role } from '@prisma/client';
import middleware from '../../src/middleware';
import { getToken } from 'next-auth/jwt';
import {
    DSAR_VIEW_EDGE_ROLES,
    DSAR_VIEW_READ_PATHS,
    EDGE_ADMIN_ROLES,
    checkAdminAccess,
    isDsarViewReadPath,
} from '@/lib/auth/guard';
import { getPermissionsForRole } from '@/lib/permissions';
import { readFileSync } from 'fs';
import { codeOf } from '../helpers/source-blocks';

const mockGetToken = getToken as jest.Mock;

const ALL_ROLES: Role[] = ['OWNER', 'ADMIN', 'EDITOR', 'READER', 'AUDITOR', 'AI_ADMIN' as Role];
const VIEW_HOLDERS_BELOW_ADMIN = ALL_ROLES.filter(
    (r) => !EDGE_ADMIN_ROLES.has(r) && getPermissionsForRole(r).admin.compliance_dsar_view,
);
const NON_HOLDERS = ALL_ROLES.filter(
    (r) => !EDGE_ADMIN_ROLES.has(r) && !getPermissionsForRole(r).admin.compliance_dsar_view,
);

const REGISTER = '/api/t/acme/admin/dsar-requests';
const PAGE = '/t/acme/admin/dsar-requests';
const ROUTE_FILE = 'src/app/api/t/[tenantSlug]/admin/dsar-requests/route.ts';

function tokenFor(role: string) {
    return {
        sub: 'user-1',
        userId: 'user-1',
        role,
        mfaPending: false,
        tenantId: 'tenant-1',
        tenantSlug: 'acme',
        memberships: [
            { slug: 'acme', role, tenantId: 'tenant-1' },
            { slug: 'beta', role: 'READER', tenantId: 'tenant-2' },
        ],
        orgMemberships: [],
    };
}

function req(method: string, pathname: string) {
    return new NextRequest(`http://localhost:3000${pathname}`, {
        method,
        headers: new Headers({ 'sec-fetch-site': 'same-origin' }),
    });
}

async function edge(role: string, pathname: string, method = 'GET') {
    mockGetToken.mockResolvedValue(tokenFor(role));
    return middleware(req(method, pathname), {} as any);
}

async function refusedAtEdge(role: string, pathname: string, method = 'GET'): Promise<boolean> {
    const res = await edge(role, pathname, method);
    if (res.status !== 403) return false;
    const body = await res
        .clone()
        .json()
        .catch(() => ({}));
    return (body as { error?: string }).error === 'Admin access required';
}

beforeEach(() => jest.clearAllMocks());

describe('who holds the view key (the population this change admits)', () => {
    it('is OWNER, ADMIN and AUDITOR; AUDITOR is the one the edge newly admits', () => {
        expect(ALL_ROLES.filter((r) => getPermissionsForRole(r).admin.compliance_dsar_view).sort()).toEqual(
            ['ADMIN', 'AUDITOR', 'OWNER'],
        );
        expect(VIEW_HOLDERS_BELOW_ADMIN).toEqual(['AUDITOR']);
        expect(NON_HOLDERS.sort()).toEqual(['AI_ADMIN', 'EDITOR', 'READER']);
    });

    it('the edge role set is exactly those holders — derived, not hand-copied', () => {
        expect([...DSAR_VIEW_EDGE_ROLES].sort()).toEqual([...VIEW_HOLDERS_BELOW_ADMIN].sort());
    });

    it('none of them holds the manage key, so admitting them to the read admits them to no write', () => {
        for (const r of VIEW_HOLDERS_BELOW_ADMIN) {
            expect({ r, manage: getPermissionsForRole(r).admin.compliance_dsar_manage }).toEqual({ r, manage: false });
        }
    });
});

describe('DSAR_VIEW_READ_PATHS — the whole allowance, pinned', () => {
    it('is exactly the register route', () => {
        expect([...DSAR_VIEW_READ_PATHS]).toEqual(['/api/t/[slug]/admin/dsar-requests']);
    });

    it('is a route on disk whose GET is a literal requirePermission on the view key, and whose writes take the manage key', () => {
        const route = codeOf(readFileSync(ROUTE_FILE, 'utf8'));
        expect(route).toMatch(/export const GET = withApiErrorHandling\(\s*requirePermission\('admin\.compliance_dsar_view'/);
        expect(route).toMatch(/export const POST = withApiErrorHandling\(\s*requirePermission\('admin\.compliance_dsar_manage'/);
        expect(route).toMatch(/export const PATCH = withApiErrorHandling\(\s*requirePermission\('admin\.compliance_dsar_manage'/);
    });
});

describe('the real middleware', () => {
    it.each(VIEW_HOLDERS_BELOW_ADMIN)('%s reaches the register read (GET and HEAD, with or without a trailing slash)', async (role) => {
        for (const p of [REGISTER, `${REGISTER}/`]) {
            expect({ p, refused: await refusedAtEdge(role, p) }).toEqual({ p, refused: false });
            expect({ p, refused: await refusedAtEdge(role, p, 'HEAD') }).toEqual({ p, refused: false });
        }
    });

    it.each(VIEW_HOLDERS_BELOW_ADMIN)('%s is refused every write method on the register', async (role) => {
        for (const m of ['POST', 'PATCH', 'PUT', 'DELETE']) {
            expect({ m, refused: await refusedAtEdge(role, REGISTER, m) }).toEqual({ m, refused: true });
        }
    });

    it.each(VIEW_HOLDERS_BELOW_ADMIN)('%s is let through to the page (the edge never answers an admin page)', async (role) => {
        const res = await edge(role, PAGE);
        expect(res.status).toBe(200);
        expect(res.headers.get('location')).toBeNull();
    });

    it.each(['EDITOR', 'READER', 'AI_ADMIN'])('%s is refused the register read', async (role) => {
        expect(await refusedAtEdge(role, REGISTER)).toBe(true);
        expect(await refusedAtEdge(role, REGISTER, 'HEAD')).toBe(true);
        expect(checkAdminAccess(REGISTER, role, tokenFor(role).memberships, 'GET')).toBe('deny');
    });

    it('a custom role granting the key on a READER membership is still refused: the edge reads the membership role', async () => {
        // The token carries the MEMBERSHIP role; a custom role's keys never
        // reach the edge, so this is a READER whatever its custom role grants.
        expect(await refusedAtEdge('READER', REGISTER)).toBe(true);
    });

    it('the role that counts is the one in the URL tenant', async () => {
        // tokenFor() makes the caller READER in `beta`.
        expect(await refusedAtEdge('AUDITOR', '/api/t/beta/admin/dsar-requests')).toBe(true);
        expect(checkAdminAccess('/api/t/gamma/admin/dsar-requests', 'AUDITOR', tokenFor('AUDITOR').memberships, 'GET')).toBe(
            'defer',
        );
    });

    it('AUDITOR is still refused the rest of the admin API it was refused before', async () => {
        for (const p of ['/api/t/acme/admin/members', '/api/t/acme/admin/integrations', '/api/t/acme/admin/privacy']) {
            expect({ p, refused: await refusedAtEdge('AUDITOR', p) }).toEqual({ p, refused: true });
        }
    });

    it.each(['ADMIN', 'OWNER'])('%s is unchanged: the read and every write', async (role) => {
        for (const m of ['GET', 'POST', 'PATCH']) {
            expect({ m, refused: await refusedAtEdge(role, REGISTER, m) }).toEqual({ m, refused: false });
        }
    });
});

describe('segment boundaries and non-canonical paths fail closed', () => {
    it.each([
        '/api/t/acme/admin/dsar-requestsX',
        '/api/t/acme/admin/dsar-requests-export',
        '/api/t/acme/admin/dsar-requests/r-1',
        '/api/t/acme/admin/dsar-requests/..',
        '/api/t/acme/admin/dsar-requests/%2e%2e/members',
        '/api/t/acme/admin//dsar-requests',
        '/api/t/acme/admin/DSAR-requests',
        '/api/t/acme/dsar-requests',
        '/t/acme/admin/dsar-requests',
        '/api/admin/dsar-requests',
    ])('refuses %s', (p) => expect(isDsarViewReadPath(p, 'GET')).toBe(false));

    it('admits the template on GET and HEAD only', () => {
        expect(isDsarViewReadPath(REGISTER, 'GET')).toBe(true);
        expect(isDsarViewReadPath(REGISTER, 'head')).toBe(true);
        for (const m of ['POST', 'PATCH', 'PUT', 'DELETE', '', undefined, null]) {
            expect({ m, admitted: isDsarViewReadPath(REGISTER, m as string) }).toEqual({ m, admitted: false });
        }
    });
});
