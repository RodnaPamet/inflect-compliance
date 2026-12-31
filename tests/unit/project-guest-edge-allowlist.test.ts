/* eslint-disable @typescript-eslint/no-explicit-any -- middleware test harness
 * mirrors tests/unit/client-edge-allowlist.test.ts (NextRequest fixtures +
 * mocked rate-limiters + getToken). */
/**
 * The edge admits a guest of a project to the listed routes and pages of the
 * Islestone module and to the MFA paths, and to nothing else (module map, 8.4f).
 *
 * The list is `src/lib/modules/pm/contract/guest-routes.ts`, and
 * `tests/guards/pm-guest-routes.test.ts` holds it to the module's folders. This
 * file asks the REAL middleware about every tenant API route on disk, by every
 * method its file exports, and about every `(app)` page: the population is the
 * filesystem (`repoFiles`), so a route added tomorrow is refused by construction.
 * What passes is exactly the list, in both directions.
 *
 * The edge only pre-filters; `tests/unit/project-guest-server-gates.test.ts` holds
 * the server to the same list.
 */
import { readFileSync } from 'fs';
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
import { checkProjectGuestAccess, isMfaAllowedPath, isPublicPath } from '@/lib/auth/guard';
import { PM_GUEST_API, PM_GUEST_PAGES } from '@/lib/modules/pm/contract/guest-routes';
import { codeOf } from '../helpers/source-blocks';
import { repoFiles, repoRelative } from '../helpers/repo-files';

const mockGetToken = getToken as jest.Mock;

/** A person who holds `role` in `acme` and in `other`, and is an EDITOR of `beta`, which holds the module's flag no more than `other`. */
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
            { slug: 'other', role, tenantId: 'tenant-3' },
            { slug: 'beta', role: 'EDITOR', tenantId: 'tenant-2' },
        ],
        orgMemberships: [],
        ...extra,
    };
}

async function run(role: string, pathname: string, method = 'GET', extra: Record<string, unknown> = {}, site = 'same-origin') {
    mockGetToken.mockResolvedValue(tokenFor(role, extra));
    return middleware(new NextRequest(`http://localhost:3000${pathname}`, { method, headers: new Headers({ 'sec-fetch-site': site }) }), {} as any);
}

/** The middleware let the request through to the route or page. */
const passedThrough = (res: Response) => res.headers.get('x-middleware-next') === '1';
const goesTo = (res: Response) => {
    const at = res.headers.get('location');
    return at === null ? null : new URL(at, 'http://localhost:3000').pathname;
};

/** A route's or page's folder on disk as a URL of `acme`, each parameter an id. */
const urlOf = (rel: string) =>
    rel
        .replace(/^src\/app/, '')
        .replace(/\/\([^)]+\)/g, '')
        .replace(/\/(route\.ts|page\.tsx)$/, '')
        .replace('[tenantSlug]', 'acme')
        .replace(/\[\[?\.\.\.([^\]]+)\]?\]/g, '$1-1')
        .replace(/\[([^\]]+)\]/g, '$1-1');

const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
const exportedMethods = (rel: string) => {
    const code = codeOf(readFileSync(rel, 'utf8'));
    return HTTP_METHODS.filter((m) => new RegExp(`export\\s+(?:const|async\\s+function|function)\\s+${m}\\b`).test(code));
};

const apiRoutes = repoFiles({ under: 'src/app/api/t/[tenantSlug]', extensions: ['route.ts'] }).map(repoRelative);
const appPages = repoFiles({ under: 'src/app/t/[tenantSlug]/(app)', extensions: ['page.tsx'] }).map(repoRelative);
const API = 'src/app/api/t/[tenantSlug]/pm/';
const PAGES = 'src/app/t/[tenantSlug]/(app)/pm/';

const LISTED_CALLS = Object.entries(PM_GUEST_API).flatMap(([folder, methods]) => Object.keys(methods).map((m) => `${m} ${urlOf(`${API}${folder}/route.ts`)}`));
const LISTED_PAGES = Object.keys(PM_GUEST_PAGES).map((folder) => urlOf(`${PAGES}${folder}/page.tsx`));

/** The module's release flag names `acme`, and neither `other` nor `beta`. */
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;
beforeAll(() => {
    process.env.MODULE_PREVIEW_PM_TENANTS = 'acme';
});
afterAll(() => {
    if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
    else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
});
beforeEach(() => jest.clearAllMocks());

describe('the real middleware, for a guest of a project', () => {
    it('the population read from disk is not empty (an empty one would pass everything below)', () => {
        expect(apiRoutes.length).toBeGreaterThan(300);
        expect(appPages.length).toBeGreaterThan(100);
        expect(LISTED_CALLS.length).toBeGreaterThan(50);
    });

    it('passes exactly the listed calls, and the MFA and self-authenticating ones, over every route and method on disk', async () => {
        const admitted: string[] = [];
        let asked = 0;
        for (const rel of apiRoutes) {
            const url = urlOf(rel);
            const methods = exportedMethods(rel);
            // A file whose handlers this reads none of would be passed over in silence.
            expect({ rel, exportsAHandler: methods.length > 0 }).toEqual({ rel, exportsAHandler: true });
            for (const method of methods) {
                asked += 1;
                const res = await run('PROJECT_GUEST', url, method);
                if (passedThrough(res)) admitted.push(`${method} ${url}`);
                else if (!url.startsWith('/api/t/acme/admin')) {
                    // The admin gate answers admin paths first; every other refusal is this gate's.
                    expect({ method, url, status: res.status, body: await res.clone().json() }).toEqual({ method, url, status: 403, body: { error: 'project_guest_scope' } });
                }
            }
        }
        expect(asked).toBeGreaterThan(800);
        const ofTheList = admitted.filter((a) => {
            const url = a.split(' ')[1]!;
            return !isMfaAllowedPath(url) && !isPublicPath(url);
        });
        expect(ofTheList.sort()).toEqual([...LISTED_CALLS].sort());
    }, 120_000);

    it('sends every page on disk but the listed ones and the two MFA pages to the projects', async () => {
        const admitted: string[] = [];
        for (const rel of appPages) {
            const url = urlOf(rel);
            const res = await run('PROJECT_GUEST', url);
            if (passedThrough(res)) {
                admitted.push(url);
                continue;
            }
            if (url.startsWith('/t/acme/admin')) continue; // the admin gate answers first
            expect({ url, status: res.status, to: goesTo(res) }).toEqual({ url, status: 303, to: '/t/acme/pm/projects' });
        }
        expect(admitted.sort()).toEqual([...LISTED_PAGES, '/t/acme/auth/mfa', '/t/acme/security/mfa'].sort());
    }, 60_000);

    it('a listed page is read and never written to, and a write never comes from another site', async () => {
        for (const url of LISTED_PAGES) {
            expect({ url, head: passedThrough(await run('PROJECT_GUEST', url, 'HEAD')) }).toEqual({ url, head: true });
            // A link in somebody's webmail. Refused, it would be sent home, which is as cross-site, for ever.
            expect({ url, fromAMail: passedThrough(await run('PROJECT_GUEST', url, 'GET', {}, 'cross-site')) }).toEqual({ url, fromAMail: true });
            for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
                expect({ url, method, through: passedThrough(await run('PROJECT_GUEST', url, method)) }).toEqual({ url, method, through: false });
            }
        }
        for (const call of LISTED_CALLS) {
            const [method, url] = call.split(' ') as [string, string];
            const cross = await run('PROJECT_GUEST', url, method, {}, 'cross-site');
            expect({ call, cross: passedThrough(cross) }).toEqual({ call, cross: method === 'GET' });
        }
    });

    it('a folder of the module that stands beside an id is not taken for one', async () => {
        for (const url of ['/api/t/acme/pm/work-items/deleted', '/api/t/acme/pm/work-items/csv', '/api/t/acme/pm/projects/find', '/t/acme/pm/checklists/records/link']) {
            expect({ url, through: passedThrough(await run('PROJECT_GUEST', url)) }).toEqual({ url, through: false });
        }
    });

    it('a pending MFA session goes to the challenge, and the challenge is not bounced back', async () => {
        expect(goesTo(await run('PROJECT_GUEST', '/t/acme/pm/projects', 'GET', { mfaPending: true }))).toBe('/t/acme/auth/mfa');
        expect(passedThrough(await run('PROJECT_GUEST', '/t/acme/auth/mfa', 'GET', { mfaPending: true }))).toBe(true);
        expect(passedThrough(await run('PROJECT_GUEST', '/api/t/acme/security/mfa/challenge', 'POST'))).toBe(true);
        expect(passedThrough(await run('PROJECT_GUEST', '/api/t/acme/security/mfa/policy'))).toBe(false);
    });
});

describe('paths that are not in canonical form fail closed', () => {
    it.each([
        '/t/acme/pm',
        '/t/acme/pm/projectsX',
        '/t/acme/pm/Projects',
        '/t/acme/pm/projects/%2e%2e/time',
        '/t/acme/pm%2Fprojects',
        '/t/acme//pm/projects',
        '/t/acme/pm/projects//milestones',
        '/t/acme/pm/projects/./x',
        '/t/acme/pm\\projects',
        '/t/acme/projects',
        '/pm/projects',
        '/api/t/acme/pm/work-items/i-1/state/x',
        '/api/t/acme/pm/work-items//activity',
        '/api/t/acme/pm/projects/%5Bslug%5D',
        '/api/t/acme/pm/projects/CORE?x=/pm/time',
    ])('refuses %s', (p) => expect(checkProjectGuestAccess(p, 'GET')).toBe('deny'));

    it.each(['/t/acme/pm/projects', '/t/acme/pm/projects/', '/t/acme/pm/projects/CORE', '/api/t/acme/pm/work-items/i-1'])('admits %s', (p) =>
        expect(checkProjectGuestAccess(p, 'GET')).toBe('allow'),
    );

    it('an absent method admits nothing outside the MFA paths', () => {
        expect(checkProjectGuestAccess('/t/acme/pm/projects', undefined)).toBe('deny');
    });
});

describe('a refused page never sends a guest round and round', () => {
    /** Follows redirects as a browser does, until a page answers. */
    async function whereItEnds(from: string, extra: Record<string, unknown> = {}) {
        let at = from;
        for (let i = 0; i < 6; i += 1) {
            const res = await run('PROJECT_GUEST', at, 'GET', extra);
            const next = goesTo(res);
            if (passedThrough(res) || next === null) return at;
            at = next;
        }
        return 'it never ends';
    }

    it('in a workspace that shows the module they end at their projects', async () => {
        for (const from of ['/t/acme/dashboard', '/t/acme/pm/time', '/t/acme/tasks', '/t/acme/pm']) expect(await whereItEnds(from)).toBe('/t/acme/pm/projects');
    });

    it('in one that does not, at the page for somebody with no workspace', async () => {
        for (const from of ['/t/other/pm/projects', '/t/other/dashboard']) expect(await whereItEnds(from)).toBe('/no-tenant');
        // Anybody else is sent to the dashboard, as before.
        expect(goesTo(await run('EDITOR', '/t/other/pm/projects'))).toBe('/t/other/dashboard');
    });

    it('nor in one whose edition or module policy has no place for them', async () => {
        const held = (extra: Record<string, unknown>) => ({ memberships: [{ slug: 'acme', role: 'PROJECT_GUEST', tenantId: 'tenant-1', ...extra }] });
        for (const extra of [{ edition: 'AUDIT' }, { modules: 'EXPLICIT' }]) {
            expect(['/t/acme/pm/projects', '/no-tenant']).toContain(await whereItEnds('/t/acme/dashboard', held(extra)));
        }
    });
});

describe('the role that counts is the one in the workspace the path names', () => {
    it('a guest of acme is an EDITOR of beta, unaffected there', async () => {
        expect(passedThrough(await run('PROJECT_GUEST', '/t/beta/dashboard'))).toBe(true);
        expect(passedThrough(await run('PROJECT_GUEST', '/api/t/beta/risks', 'POST'))).toBe(true);
    });

    it('a capped claim with no entry for the workspace defers to the server', async () => {
        const extra = { memberships: [{ slug: 'beta', role: 'EDITOR', tenantId: 'tenant-2' }], membershipsTruncated: true };
        expect(passedThrough(await run('PROJECT_GUEST', '/t/gamma/dashboard', 'GET', extra))).toBe(true);
    });

    it('every other role passes a path the list does not name', async () => {
        for (const role of ['OWNER', 'ADMIN', 'EDITOR', 'READER', 'AUDITOR', 'AI_ADMIN']) {
            expect({ role, page: passedThrough(await run(role, '/t/acme/pm/time')), api: passedThrough(await run(role, '/api/t/acme/pm/goals', 'POST')) }).toEqual({ role, page: true, api: true });
        }
    });
});
