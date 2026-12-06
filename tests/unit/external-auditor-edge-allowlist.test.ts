/* eslint-disable @typescript-eslint/no-explicit-any -- middleware test harness
 * mirrors tests/unit/ai-admin-edge-allowlist.test.ts (NextRequest fixtures +
 * mocked rate-limiters + getToken). */
/**
 * The edge admits an EXTERNAL_AUDITOR to its own read namespace and the MFA
 * paths, and to nothing else in its tenant (#6041, auditor step 12).
 *
 * `EXTERNAL_AUDITOR_PATH_PREFIXES` is the whole allowlist. This file pins it by
 * exact set equality, then asks the REAL middleware about every tenant API
 * route and every `(app)` page on disk — the population is the filesystem
 * (`repoFiles`), not a list here — so a route added later is refused for the
 * role by construction.
 *
 * The edge only pre-filters; `getTenantCtx`, `getLegacyCtx` and the `(app)`
 * layout refuse the role on the server
 * (`tests/unit/external-auditor-server-gates.test.ts`).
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
import {
    EXTERNAL_AUDITOR_PATH_PREFIXES,
    PATHNAME_HEADER,
    checkExternalAuditorAccess,
    isMfaAllowedPath,
    isPublicPath,
} from '@/lib/auth/guard';
import { repoFiles, repoRelative } from '../helpers/repo-files';

const mockGetToken = getToken as jest.Mock;

/** A member of `acme` holding `role` there, and READER in `beta`. */
function tokenFor(role: string, extra: Record<string, unknown> = {}) {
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
        ...extra,
    };
}

function req(method: string, pathname: string) {
    return new NextRequest(`http://localhost:3000${pathname}`, {
        method,
        headers: new Headers({ 'sec-fetch-site': 'same-origin' }),
    });
}

async function run(role: string, pathname: string, method = 'GET', extra: Record<string, unknown> = {}) {
    mockGetToken.mockResolvedValue(tokenFor(role, extra));
    return middleware(req(method, pathname), {} as any);
}

/** The middleware let the request through to the route or page. */
const passedThrough = (res: Response) => res.headers.get('x-middleware-next') === '1';

/** `src/app/api/t/[tenantSlug]/a/[id]/route.ts` → `/api/t/acme/a/id-1`. */
function apiUrlOf(rel: string): string {
    return rel
        .replace(/^src\/app/, '')
        .replace(/\/route\.ts$/, '')
        .replace('[tenantSlug]', 'acme')
        .replace(/\[\.\.\.([^\]]+)\]/g, '$1-1')
        .replace(/\[([^\]]+)\]/g, '$1-1');
}

/** `src/app/t/[tenantSlug]/(app)/a/page.tsx` → `/t/acme/a`. */
function pageUrlOf(rel: string): string {
    return rel
        .replace(/^src\/app/, '')
        .replace(/\/\([^)]+\)/g, '')
        .replace(/\/page\.tsx$/, '')
        .replace('[tenantSlug]', 'acme')
        .replace(/\[\.\.\.([^\]]+)\]/g, '$1-1')
        .replace(/\[([^\]]+)\]/g, '$1-1');
}

const apiRoutes = repoFiles({ under: 'src/app/api/t/[tenantSlug]', extensions: ['route.ts'] }).map(repoRelative);
const appPages = repoFiles({ under: 'src/app/t/[tenantSlug]/(app)', extensions: ['page.tsx'] }).map(repoRelative);

beforeEach(() => jest.clearAllMocks());

describe('EXTERNAL_AUDITOR_PATH_PREFIXES — the whole allowlist, pinned', () => {
    it('is exactly the namespace, page and API (set equality, no duplicates)', () => {
        expect([...EXTERNAL_AUDITOR_PATH_PREFIXES].sort()).toEqual(
            ['/api/t/[slug]/external-audit', '/t/[slug]/external-audit'].sort(),
        );
    });

    it('no `(app)` page lives in the namespace (its pages have their own frame, outside `(app)`)', () => {
        // A whole path segment: `/admin/external-auditors` (#6044) is an admin
        // page about External auditors, not a page in their namespace.
        expect(appPages.filter((p) => /\/external-audit(\/|$)/.test(p))).toEqual([]);
    });

    it('the population read from disk is not empty (an empty one would pass everything below)', () => {
        expect(apiRoutes.length).toBeGreaterThan(300);
        expect(appPages.length).toBeGreaterThan(100);
    });
});

describe('the real middleware, for an EXTERNAL_AUDITOR in the URL tenant', () => {
    // A public path (`PUBLIC_API_REGEXES`: the device agent's report) carries no
    // session at all and authenticates itself in its handler, so no role gate
    // reads it; it is outside this population by construction.
    it('refuses every tenant API route on disk but its namespace and the MFA ones (and self-authenticating public ones), by GET', async () => {
        const admitted: string[] = [];
        for (const rel of apiRoutes) {
            const url = apiUrlOf(rel);
            const res = await run('EXTERNAL_AUDITOR', url);
            if (passedThrough(res)) admitted.push(url);
            else if (!url.startsWith('/api/t/acme/admin')) {
                // The admin gate answers admin paths first; every other refusal is this gate's.
                expect({ url, status: res.status, body: await res.clone().json() }).toEqual({
                    url,
                    status: 403,
                    body: { error: 'external_auditor_scope' },
                });
            }
        }
        expect(admitted.sort()).toEqual(
            apiRoutes
                .map(apiUrlOf)
                .filter((u) => isMfaAllowedPath(u) || isPublicPath(u) || u.startsWith('/api/t/acme/external-audit/'))
                .sort(),
        );
        expect(admitted.length).toBeGreaterThan(0);
    });

    it('admits its namespace routes by GET only (#6043): a write to one is refused', async () => {
        const namespace = apiRoutes.map(apiUrlOf).filter((u) => u.startsWith('/api/t/acme/external-audit/'));
        expect(namespace.length).toBeGreaterThanOrEqual(3);
        for (const url of namespace) {
            expect(passedThrough(await run('EXTERNAL_AUDITOR', url))).toBe(true);
            for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
                expect(passedThrough(await run('EXTERNAL_AUDITOR', url, method))).toBe(false);
            }
        }
    });

    it('sends every `(app)` page on disk but the two MFA pages to the namespace home', async () => {
        const admitted: string[] = [];
        for (const rel of appPages) {
            const url = pageUrlOf(rel);
            const res = await run('EXTERNAL_AUDITOR', url);
            if (passedThrough(res)) {
                admitted.push(url);
                continue;
            }
            if (url.startsWith('/t/acme/admin')) continue; // the admin gate answers first
            expect({ url, status: res.status, location: res.headers.get('location') }).toEqual({
                url,
                status: 303,
                location: 'http://localhost:3000/t/acme/external-audit',
            });
        }
        expect(admitted.sort()).toEqual(['/t/acme/auth/mfa', '/t/acme/security/mfa']);
    });

    it('admits GET and HEAD of the namespace, and refuses every write to it', async () => {
        for (const p of ['/t/acme/external-audit', '/t/acme/external-audit/requests/r-1', '/api/t/acme/external-audit/evidence']) {
            expect(passedThrough(await run('EXTERNAL_AUDITOR', p, 'GET'))).toBe(true);
            expect(passedThrough(await run('EXTERNAL_AUDITOR', p, 'HEAD'))).toBe(true);
            for (const m of ['POST', 'PUT', 'PATCH', 'DELETE']) {
                expect({ p, m, through: passedThrough(await run('EXTERNAL_AUDITOR', p, m)) }).toEqual({ p, m, through: false });
            }
        }
        const write = await run('EXTERNAL_AUDITOR', '/t/acme/external-audit', 'POST');
        expect(write.status).toBe(303); // a GET of the home, never a re-sent POST
    });

    it('admits the MFA challenge whatever the method, so a pending session can pass it', async () => {
        expect(passedThrough(await run('EXTERNAL_AUDITOR', '/api/t/acme/security/mfa/challenge', 'POST'))).toBe(true);
        expect(passedThrough(await run('EXTERNAL_AUDITOR', '/api/t/acme/security/mfa/policy', 'GET'))).toBe(false);
    });

    it('a pending MFA session goes to the challenge, and the challenge is not bounced back', async () => {
        const res = await run('EXTERNAL_AUDITOR', '/t/acme/external-audit', 'GET', {
            mfaPending: true,
        });
        expect(new URL(res.headers.get('location') ?? '', 'http://x').pathname).toBe('/t/acme/auth/mfa');
        expect(passedThrough(await run('EXTERNAL_AUDITOR', '/t/acme/auth/mfa', 'GET', { mfaPending: true }))).toBe(true);
    });

    it('stamps the request path for the `(app)` layout, overwriting what the client sent', async () => {
        mockGetToken.mockResolvedValue(tokenFor('READER'));
        const r = new NextRequest('http://localhost:3000/t/acme/dashboard', {
            headers: new Headers({ 'sec-fetch-site': 'same-origin', [PATHNAME_HEADER]: '/t/acme/auth/mfa' }),
        });
        const res = await middleware(r, {} as any);
        expect(res.headers.get(`x-middleware-request-${PATHNAME_HEADER}`)).toBe('/t/acme/dashboard');
    });
});

describe('segment boundaries and non-canonical paths fail closed', () => {
    const refused = [
        '/t/acme/external-auditX',
        '/t/acme/external-audit-evil',
        '/t/acme/External-audit',
        '/t/acme/external-audit/%2e%2e/dashboard',
        '/t/acme/external-audit%2F..%2Fdashboard',
        '/t/acme//external-audit',
        '/t/acme/external-audit//x',
        '/t/acme/external-audit/./x',
        '/t/acme/external-audit\\..\\dashboard',
        '/api/t/acme/external-auditX',
        '/api/t/acme/dashboard/external-audit',
        '/t/acme/dashboard',
        '/external-audit',
    ];
    const admitted = [
        '/t/acme/external-audit',
        '/t/acme/external-audit/',
        '/t/acme/external-audit/evidence/e-1',
        '/api/t/acme/external-audit',
        '/api/t/acme/external-audit/evidence/e-1/download',
    ];
    it.each(refused)('refuses %s', (p) => expect(checkExternalAuditorAccess(p, 'GET')).toBe('deny'));
    it.each(admitted)('admits %s', (p) => expect(checkExternalAuditorAccess(p, 'GET')).toBe('allow'));
    it('an absent method admits nothing outside the MFA paths', () => {
        expect(checkExternalAuditorAccess('/t/acme/external-audit', undefined)).toBe('deny');
    });
});

describe('the role that counts is the one in the URL tenant', () => {
    it('an EXTERNAL_AUDITOR in acme is a READER in beta, unaffected there', async () => {
        expect(passedThrough(await run('EXTERNAL_AUDITOR', '/t/beta/dashboard'))).toBe(true);
        expect(passedThrough(await run('EXTERNAL_AUDITOR', '/api/t/beta/risks'))).toBe(true);
    });

    it('a capped claim with no entry for the tenant defers to the server gates', async () => {
        mockGetToken.mockResolvedValue({
            ...tokenFor('EXTERNAL_AUDITOR'),
            memberships: [{ slug: 'beta', role: 'READER', tenantId: 'tenant-2' }],
            membershipsTruncated: true,
        });
        expect(passedThrough(await middleware(req('GET', '/t/gamma/dashboard'), {} as any))).toBe(true);
    });
});

describe('the other roles are unchanged', () => {
    it.each(['OWNER', 'ADMIN', 'EDITOR', 'READER', 'AUDITOR', 'AI_ADMIN'])(
        '%s still reaches the dashboard and a tenant API',
        async (role) => {
            expect(passedThrough(await run(role, '/t/acme/dashboard'))).toBe(true);
            expect(passedThrough(await run(role, '/api/t/acme/risks'))).toBe(true);
            expect(passedThrough(await run(role, '/api/t/acme/risks', 'POST'))).toBe(true);
        },
    );
});
