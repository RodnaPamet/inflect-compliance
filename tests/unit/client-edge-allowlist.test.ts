/* eslint-disable @typescript-eslint/no-explicit-any -- middleware test harness
 * mirrors tests/unit/external-auditor-edge-allowlist.test.ts (NextRequest
 * fixtures + mocked rate-limiters + getToken). */
/**
 * The edge admits a CLIENT to its own namespace and the MFA paths, and to
 * nothing else in its tenant (Infleqt Audit 2a, #6231).
 *
 * `CLIENT_PATH_PREFIXES` is the whole allowlist. This file pins it by exact set
 * equality, then asks the REAL middleware about every tenant API route and
 * every `(app)` page on disk — the population is the filesystem
 * (`repoFiles`), not a list here — so a route added later is refused for the
 * role by construction. In deploy 1 the namespace is read-only: Phase 3 adds
 * its writes.
 *
 * The edge only pre-filters; `getTenantCtx`, `getLegacyCtx` and the `(app)`
 * layout refuse the role on the server (`tests/unit/client-server-gates.test.ts`).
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
import { CLIENT_PATH_PREFIXES, checkClientAccess, isMfaAllowedPath, isPublicPath } from '@/lib/auth/guard';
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

describe('CLIENT_PATH_PREFIXES — the whole allowlist, pinned', () => {
    it('is exactly the namespace, page and API (set equality, no duplicates)', () => {
        expect([...CLIENT_PATH_PREFIXES].sort()).toEqual(['/api/t/[slug]/client', '/t/[slug]/client'].sort());
    });

    it('no `(app)` page lives in the namespace (its pages have their own frame, outside `(app)`)', () => {
        expect(appPages.filter((p) => /\/client(\/|$)/.test(p))).toEqual([]);
    });

    it('the population read from disk is not empty (an empty one would pass everything below)', () => {
        expect(apiRoutes.length).toBeGreaterThan(300);
        expect(appPages.length).toBeGreaterThan(100);
    });
});

describe('the real middleware, for a CLIENT in the URL tenant', () => {
    // A public path (`PUBLIC_API_REGEXES`: the device agent's report) carries no
    // session at all and authenticates itself in its handler, so no role gate
    // reads it; it is outside this population by construction.
    it('refuses every tenant API route on disk but its namespace and the MFA ones (and self-authenticating public ones), by GET', async () => {
        const admitted: string[] = [];
        for (const rel of apiRoutes) {
            const url = apiUrlOf(rel);
            const res = await run('CLIENT', url);
            if (passedThrough(res)) admitted.push(url);
            else if (!url.startsWith('/api/t/acme/admin')) {
                // The admin gate answers admin paths first; every other refusal is this gate's.
                expect({ url, status: res.status, body: await res.clone().json() }).toEqual({
                    url,
                    status: 403,
                    body: { error: 'client_scope' },
                });
            }
        }
        expect(admitted.sort()).toEqual(
            apiRoutes
                .map(apiUrlOf)
                .filter((u) => isMfaAllowedPath(u) || isPublicPath(u) || u.startsWith('/api/t/acme/client/'))
                .sort(),
        );
        expect(admitted.length).toBeGreaterThan(0);
        // No route of its own exists yet (Phase 3): only the MFA and public ones.
        expect(admitted.filter((u) => u.startsWith('/api/t/acme/client'))).toEqual([]);
    });

    it('sends every `(app)` page on disk but the two MFA pages to the namespace home', async () => {
        const admitted: string[] = [];
        for (const rel of appPages) {
            const url = pageUrlOf(rel);
            const res = await run('CLIENT', url);
            if (passedThrough(res)) {
                admitted.push(url);
                continue;
            }
            if (url.startsWith('/t/acme/admin')) continue; // the admin gate answers first
            expect({ url, status: res.status, location: res.headers.get('location') }).toEqual({
                url,
                status: 303,
                location: 'http://localhost:3000/t/acme/client',
            });
        }
        expect(admitted.sort()).toEqual(['/t/acme/auth/mfa', '/t/acme/security/mfa']);
    });

    it('admits GET and HEAD of the namespace, and refuses every write to it', async () => {
        for (const p of ['/t/acme/client', '/t/acme/client/requests/r-1', '/api/t/acme/client/requests']) {
            expect(passedThrough(await run('CLIENT', p, 'GET'))).toBe(true);
            expect(passedThrough(await run('CLIENT', p, 'HEAD'))).toBe(true);
            for (const m of ['POST', 'PUT', 'PATCH', 'DELETE']) {
                expect({ p, m, through: passedThrough(await run('CLIENT', p, m)) }).toEqual({ p, m, through: false });
            }
        }
        const write = await run('CLIENT', '/t/acme/client', 'POST');
        expect(write.status).toBe(303); // a GET of the home, never a re-sent POST
    });

    it('admits the MFA challenge whatever the method, so a pending session can pass it', async () => {
        expect(passedThrough(await run('CLIENT', '/api/t/acme/security/mfa/challenge', 'POST'))).toBe(true);
        expect(passedThrough(await run('CLIENT', '/api/t/acme/security/mfa/policy', 'GET'))).toBe(false);
    });

    it('a pending MFA session goes to the challenge, and the challenge is not bounced back', async () => {
        const res = await run('CLIENT', '/t/acme/client', 'GET', {
            mfaPending: true,
        });
        expect(new URL(res.headers.get('location') ?? '', 'http://x').pathname).toBe('/t/acme/auth/mfa');
        expect(passedThrough(await run('CLIENT', '/t/acme/auth/mfa', 'GET', { mfaPending: true }))).toBe(true);
    });
});

describe('segment boundaries and non-canonical paths fail closed', () => {
    const refused = [
        '/t/acme/clientX',
        '/t/acme/client-evil',
        '/t/acme/Client',
        '/t/acme/client/%2e%2e/dashboard',
        '/t/acme/client%2F..%2Fdashboard',
        '/t/acme//client',
        '/t/acme/client//x',
        '/t/acme/client/./x',
        '/t/acme/client\\..\\dashboard',
        '/api/t/acme/clientX',
        '/api/t/acme/dashboard/client',
        '/t/acme/external-audit',
        '/t/acme/dashboard',
        '/client',
    ];
    const admitted = [
        '/t/acme/client',
        '/t/acme/client/',
        '/t/acme/client/requests/r-1',
        '/api/t/acme/client',
        '/api/t/acme/client/requests/r-1',
    ];
    it.each(refused)('refuses %s', (p) => expect(checkClientAccess(p, 'GET')).toBe('deny'));
    it.each(admitted)('admits %s', (p) => expect(checkClientAccess(p, 'GET')).toBe('allow'));
    it('an absent method admits nothing outside the MFA paths', () => {
        expect(checkClientAccess('/t/acme/client', undefined)).toBe('deny');
    });
});

describe('the role that counts is the one in the URL tenant', () => {
    it('a CLIENT in acme is a READER in beta, unaffected there', async () => {
        expect(passedThrough(await run('CLIENT', '/t/beta/dashboard'))).toBe(true);
        expect(passedThrough(await run('CLIENT', '/api/t/beta/risks'))).toBe(true);
    });

    it('a capped claim with no entry for the tenant defers to the server gates', async () => {
        mockGetToken.mockResolvedValue({
            ...tokenFor('CLIENT'),
            memberships: [{ slug: 'beta', role: 'READER', tenantId: 'tenant-2' }],
            membershipsTruncated: true,
        });
        expect(passedThrough(await middleware(req('GET', '/t/gamma/dashboard'), {} as any))).toBe(true);
    });
});

describe('in an audit firm\'s workspace', () => {
    const audit = (role: string) => ({ memberships: [{ slug: 'acme', role, tenantId: 'tenant-1', edition: 'AUDIT' }] });
    it('a CLIENT reaches its namespace past the edition gate, and nothing else', async () => {
        expect(passedThrough(await run('CLIENT', '/t/acme/client', 'GET', audit('CLIENT')))).toBe(true);
        const res = await run('CLIENT', '/t/acme/audits', 'GET', audit('CLIENT'));
        expect(res.headers.get('location')).toBe('http://localhost:3000/t/acme/client');
    });
    it('another role passes the edge into the namespace, whose frame refuses it on the server', async () => {
        expect(passedThrough(await run('AUDITOR', '/t/acme/client', 'GET', audit('AUDITOR')))).toBe(true);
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
