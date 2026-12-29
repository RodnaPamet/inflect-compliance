/* eslint-disable @typescript-eslint/no-explicit-any -- middleware test harness
 * mirrors tests/unit/client-edge-allowlist.test.ts (NextRequest fixtures +
 * mocked rate-limiters + getToken). */
/**
 * A Client reaches nothing outside its namespace that is not public or that
 * checks its own credential (Infleqt Audit 2H, #6235; owner decision 56).
 *
 * `client-edge-allowlist.test.ts` runs the real middleware over every TENANT
 * route and every `(app)` page. This file runs it over EVERYTHING ELSE on
 * disk: the organization console, top-level APIs, legacy APIs, sign-in and
 * invitation pages, webhooks, machine endpoints. The population is the
 * filesystem (`repoFiles`), so a route added later lands in it by
 * construction.
 *
 * The session is a Client and nothing more: one membership, CLIENT, in an
 * audit firm's workspace, and no organization membership. Every route the
 * edge lets it through to must be in exactly one class:
 *
 *   PUBLIC        the edge's own public list (`isPublicPath`): no session is
 *                 read, and the handler checks its own credential (an API key,
 *                 a signature, a token) or serves a public page. That every
 *                 such API route authorises SOMETHING is held for every route
 *                 by tests/guardrails/api-route-has-some-authorization.test.ts.
 *   NAMESPACE     its own namespace, `/t/<slug>/client`.
 *   SERVER_REFUSES every exported handler reaches `getTenantCtx` or
 *                 `getLegacyCtx`, which refuse a Client
 *                 (tests/unit/client-server-gates.test.ts), read through the
 *                 call graph (`route-authorization-graph`), per handler.
 *   OWN_ACCOUNT   pinned here by name with a reason: it acts only on the
 *                 caller's own account, or reads nothing of any workspace.
 *
 * A route in none of them fails, naming it. A new route a Client can reach is
 * a reviewed entry, never a silent one.
 *
 * A guest of a project (`PROJECT_GUEST`, module map 8.4f) is asked the same of the
 * same population: the classes are the Client's but for the namespace, which is not
 * theirs. The two builders refuse a guest too
 * (tests/unit/project-guest-server-gates.test.ts), and what a guest may open of the
 * module is tests/unit/project-guest-edge-allowlist.test.ts.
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
import { isMfaAllowedPath, isPublicPath } from '@/lib/auth/guard';
import { repoFiles, repoRelative } from '../helpers/repo-files';
import { createAnalyzer } from '../helpers/route-authorization-graph';
import { REPO_ROOT } from '../helpers/repo-files';

const mockGetToken = getToken as jest.Mock;

/** A Client of `acme`, an audit firm's workspace, and nothing else. */
const CLIENT_ONLY = {
    sub: 'client-1',
    userId: 'client-1',
    role: 'CLIENT',
    mfaPending: false,
    tenantId: 'tenant-1',
    tenantSlug: 'acme',
    memberships: [{ slug: 'acme', role: 'CLIENT', tenantId: 'tenant-1', edition: 'AUDIT' }],
    orgMemberships: [],
};

/** A guest of a project of `acme`, which holds the Islestone module, and nothing else. */
const GUEST_ONLY = {
    ...CLIENT_ONLY,
    sub: 'guest-1',
    userId: 'guest-1',
    role: 'PROJECT_GUEST',
    memberships: [{ slug: 'acme', role: 'PROJECT_GUEST', tenantId: 'tenant-1' }],
};

/** Covered by tests/unit/client-edge-allowlist.test.ts, route by route. */
const TENANT_POPULATIONS = ['src/app/api/t/[tenantSlug]/', 'src/app/t/[tenantSlug]/(app)/'];

const population = repoFiles({ under: 'src/app', extensions: ['route.ts', 'page.tsx'] })
    .map(repoRelative)
    .filter((rel) => !TENANT_POPULATIONS.some((p) => rel.startsWith(p)))
    .sort();

/** `src/app/org/[orgSlug]/(app)/x/page.tsx` → `/org/acme-org/x`. */
function urlOf(rel: string): string {
    return (
        rel
            .replace(/^src\/app/, '')
            .replace(/\/\([^)]+\)/g, '')
            .replace(/\/(route\.ts|page\.tsx)$/, '')
            .replace('[tenantSlug]', 'acme')
            .replace('[orgSlug]', 'acme-org')
            .replace(/\[\.\.\.([^\]]+)\]/g, '$1-1')
            .replace(/\[([^\]]+)\]/g, '$1-1') || '/'
    );
}

/** The middleware let the request through to the route or page. */
const passedThrough = (res: Response) => res.headers.get('x-middleware-next') === '1';

/**
 * Reached by a Client past the edge, outside its namespace, and refused by
 * no context builder: each acts only on the caller's own account, or reads
 * nothing that belongs to any workspace. Pinned by name.
 */
const OWN_ACCOUNT: Readonly<Record<string, string>> = {
    'src/app/page.tsx': 'the front door: sends a signed-in person to their own workspace home (a Client: its namespace)',
    'src/app/dashboard/page.tsx': 'a legacy redirect to the caller’s own workspace home',
    'src/app/tenants/page.tsx': 'the caller’s own workspaces, read by their own user id',
    'src/app/tenants/new-work-item/page.tsx': 'the caller’s own workspaces that hold the PM module, never one where they are a Client',
    'src/app/tenants/new-organization/page.tsx': 'the form of a new organization of the caller’s own (`POST /api/org`); reads nothing of any workspace',
    'src/app/account/profile/page.tsx': 'the caller’s own profile',
    'src/app/account/security/page.tsx': 'the caller’s own password and sessions',
    'src/app/api/account/profile/route.ts': 'the caller’s own profile',
    'src/app/api/account/avatar/route.ts': 'the caller’s own avatar',
    'src/app/api/account/avatar/[userId]/route.ts':
        'an avatar image of a person the caller shares a workspace with (#2108); no record of the workspace',
    'src/app/api/org/route.ts':
        'the caller’s own organizations (GET), or a new organization of their own (POST), over which it holds nothing of anybody else’s',
    'src/app/api/docs/route.ts': 'the API reference page, served outside production only',
    'src/app/api/risk-templates/route.ts': 'the global risk-template library, public by design; no workspace data',
};

const analyzer = createAnalyzer(REPO_ROOT);
const REFUSING_BUILDERS = /(^|\/)(getTenantCtx|getLegacyCtx)(\/|$)/;

/**
 * The source with every exported handler but `method` un-exported, so the
 * call graph is walked from that one handler alone. The analyzer visits each
 * body once across all handlers, so a builder reached by GET is not listed
 * again under POST; reading them one at a time is what makes this per handler.
 */
function onlyHandler(source: string, method: string): string {
    return source.replace(
        /\bexport\s+(const|async\s+function|function)\s+(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/g,
        (whole, kind: string, name: string) => (name === method ? whole : `${kind} __hidden_${name}`),
    );
}

/** Every exported handler of a route file reaches a builder that refuses a Client. */
function everyHandlerRefusesAClient(rel: string, source = readFileSync(rel, 'utf8')): boolean {
    if (!rel.endsWith('/route.ts')) return false;
    const methods = analyzer.classifyWithSource(rel, source).map((v) => v.method);
    if (methods.length === 0) return false;
    return methods.every((m) =>
        analyzer
            .reachedBodies(rel, { source: onlyHandler(source, m) })
            .some((b) => b.trail.startsWith(`${m}/`) && REFUSING_BUILDERS.test(b.trail)),
    );
}

type Verdict = 'PUBLIC' | 'NAMESPACE' | 'SERVER_REFUSES' | 'OWN_ACCOUNT' | 'UNCLASSIFIED';

function classOf(rel: string, url: string): Verdict {
    if (isPublicPath(url)) return 'PUBLIC';
    if (url === '/t/acme/client' || url.startsWith('/t/acme/client/') || url.startsWith('/api/t/acme/client/')) {
        return 'NAMESPACE';
    }
    if (everyHandlerRefusesAClient(rel)) return 'SERVER_REFUSES';
    if (rel in OWN_ACCOUNT) return 'OWN_ACCOUNT';
    return 'UNCLASSIFIED';
}

let admitted: { rel: string; url: string }[] = [];
let admittedToAGuest: { rel: string; url: string }[] = [];

/** What the edge lets this session through to, of everything in the population. */
async function reachedBy(token: unknown): Promise<{ rel: string; url: string }[]> {
    const reached: { rel: string; url: string }[] = [];
    mockGetToken.mockResolvedValue(token);
    for (const rel of population) {
        const url = urlOf(rel);
        const res = await middleware(
            new NextRequest(`http://localhost:3000${url}`, {
                method: 'GET',
                headers: new Headers({ 'sec-fetch-site': 'same-origin' }),
            }),
            {} as any,
        );
        if (passedThrough(res)) reached.push({ rel, url });
    }
    return reached;
}

beforeAll(async () => {
    admitted = await reachedBy(CLIENT_ONLY);
    admittedToAGuest = await reachedBy(GUEST_ONLY);
}, 120_000);

describe('a Client, over every route on disk outside its tenant’s populations', () => {
    it('the population is real, and covers the organization console and the top-level APIs', () => {
        expect(population.length).toBeGreaterThan(120);
        expect(population.some((r) => r.startsWith('src/app/api/org/[orgSlug]/'))).toBe(true);
        expect(population.some((r) => r.startsWith('src/app/org/[orgSlug]/'))).toBe(true);
        expect(population.some((r) => r.startsWith('src/app/api/evidence/'))).toBe(true);
        expect(admitted.length).toBeGreaterThan(0);
    });

    it('every route the edge lets it reach is public, its own namespace, refused on the server, or its own account', () => {
        const unclassified = admitted.filter(({ rel, url }) => classOf(rel, url) === 'UNCLASSIFIED').map((a) => a.rel);
        expect(unclassified).toEqual([]);
    });

    it('the organization console refuses it at the edge: it holds no organization', () => {
        const org = admitted.filter(({ url }) => url.startsWith('/org/') || url.startsWith('/api/org/acme-org'));
        expect(org).toEqual([]);
    });

    // The walk above asks by GET. The firm's settings are written here (its
    // three request fields, its members, its clients), so each organization
    // route is asked again by every method it exports. A partner of the same
    // firm asking the same thing passes the edge, so a refusal is about the
    // person and not about the path or the method.
    it('an organization route refuses it by every method it exports, and admits a partner of the firm', async () => {
        const orgRoutes = population.filter((r) => r.startsWith('src/app/api/org/[orgSlug]/'));
        const partner = {
            ...CLIENT_ONLY,
            role: 'OWNER',
            memberships: [{ slug: 'acme', role: 'OWNER', tenantId: 'tenant-1', edition: 'AUDIT' }],
            orgMemberships: [{ slug: 'acme-org', role: 'ORG_OWNER', organizationId: 'org-1', edition: 'AUDIT' }],
        };
        const ask = async (token: unknown, method: string, url: string) => {
            mockGetToken.mockResolvedValue(token);
            return middleware(
                new NextRequest(`http://localhost:3000${url}`, { method, headers: new Headers({ 'sec-fetch-site': 'same-origin' }) }),
                {} as any,
            );
        };
        const asked: string[] = [];
        const reachedByThePartner: string[] = [];
        for (const rel of orgRoutes) {
            const url = urlOf(rel);
            const methods = analyzer.classifyWithSource(rel, readFileSync(rel, 'utf8')).map((v) => v.method);
            expect({ rel, exportsAHandler: methods.length > 0 }).toEqual({ rel, exportsAHandler: true });
            for (const method of methods) {
                const what = `${method} ${rel.replace('src/app/api/org/[orgSlug]/', '').replace(/\/?route\.ts$/, '')}`;
                asked.push(what);
                const res = await ask(CLIENT_ONLY, method, url);
                expect({ what, through: passedThrough(res), status: res.status, body: await res.clone().json() }).toEqual({
                    what,
                    through: false,
                    status: 404,
                    body: { error: 'not_found' },
                });
                if (passedThrough(await ask(partner, method, url))) reachedByThePartner.push(what);
            }
        }
        const firmWrites = [
            'PUT request-fields/[slot]',
            'POST request-fields/[slot]',
            'PATCH request-fields/values/[valueId]',
        ];
        expect(asked).toEqual(expect.arrayContaining(['GET request-fields', ...firmWrites]));
        expect(reachedByThePartner).toEqual(expect.arrayContaining(['GET request-fields', ...firmWrites, 'POST members', 'POST tenants']));
    });

    it('the legacy evidence, finding, audit and task APIs are refused on the server, handler by handler', () => {
        for (const rel of [
            'src/app/api/evidence/route.ts',
            'src/app/api/evidence/[id]/route.ts',
            'src/app/api/findings/route.ts',
            'src/app/api/audits/route.ts',
            'src/app/api/tasks/route.ts',
        ]) {
            expect({ rel, refused: everyHandlerRefusesAClient(rel) }).toEqual({ rel, refused: true });
        }
    });

    it('every OWN_ACCOUNT entry is still on disk and still reached — a stale entry is removed, not kept', () => {
        const reached = new Set(admitted.map((a) => a.rel));
        for (const rel of Object.keys(OWN_ACCOUNT)) {
            expect({ rel, reached: reached.has(rel) }).toEqual({ rel, reached: true });
            expect({ rel, also: everyHandlerRefusesAClient(rel) }).toEqual({ rel, also: false });
        }
    });

    it('the per-handler check is not blind: one handler that builds no context fails the whole file', () => {
        const rel = 'src/app/api/audits/route.ts';
        const source = readFileSync(rel, 'utf8');
        expect(everyHandlerRefusesAClient(rel, source)).toBe(true);
        // A POST beside a GET that builds the context: GET's builder must not
        // be credited to POST.
        const unguardedPost = source.replace(
            /export const POST = [\s\S]*$/,
            "export const POST = withApiErrorHandling(async () => jsonResponse({ ok: true }));\n",
        );
        expect(unguardedPost).not.toBe(source);
        expect(everyHandlerRefusesAClient(rel, unguardedPost)).toBe(false);
    });
});

describe('a guest of a project, over the same routes', () => {
    it('every route the edge lets them reach is public, refused on the server, or their own account', () => {
        expect(admittedToAGuest.length).toBeGreaterThan(0);
        const elsewhere = admittedToAGuest.filter(({ rel, url }) => !['PUBLIC', 'SERVER_REFUSES', 'OWN_ACCOUNT'].includes(classOf(rel, url))).map((a) => a.rel);
        expect(elsewhere).toEqual([]);
    });

    it('nothing of the workspace outside the module’s list, and no organization: not at the edge', () => {
        const refused = admittedToAGuest.filter(({ url }) => !isPublicPath(url) && /^\/(api\/)?(org\/|t\/acme)/.test(url)).map((a) => a.url);
        // Its own two MFA pages alone, which every role reaches before anything is asked.
        expect(refused.filter((url) => !isMfaAllowedPath(url))).toEqual([]);
    });
});
