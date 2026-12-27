/* eslint-disable @typescript-eslint/no-explicit-any -- middleware test harness
 * mirrors tests/unit/external-auditor-edge-allowlist.test.ts (NextRequest
 * fixtures + mocked rate-limiters + getToken). */
/**
 * The edge admits a CLIENT to its own namespace and the MFA paths, and to
 * nothing else in its tenant (Infleqt Audit 2a, #6231).
 *
 * `CLIENT_PATH_PREFIXES` is the whole allowlist. This file pins it by exact set
 * equality, then asks the REAL middleware about every tenant API route, by GET
 * and by each write its file exports, and every `(app)` page on disk — the
 * population is the filesystem (`repoFiles`), not a list here — so a route
 * added later is refused for the role by construction. The namespace reads by GET and HEAD; its writes (3b,
 * #6237) are `CLIENT_WRITE_TEMPLATES`, each an exact method and template, held
 * here against the route handlers on disk in both directions.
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
import { readFileSync } from 'fs';
import {
    CLIENT_PATH_PREFIXES,
    CLIENT_WRITE_TEMPLATES,
    checkClientAccess,
    isMfaAllowedPath,
    isPublicPath,
} from '@/lib/auth/guard';
import { matchesClientWriteTemplate } from '@/lib/auth/client-paths';
import { codeOf } from '../helpers/source-blocks';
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

function req(method: string, pathname: string, site = 'same-origin') {
    return new NextRequest(`http://localhost:3000${pathname}`, {
        method,
        headers: new Headers({ 'sec-fetch-site': site }),
    });
}

async function run(role: string, pathname: string, method = 'GET', extra: Record<string, unknown> = {}, site = 'same-origin') {
    mockGetToken.mockResolvedValue(tokenFor(role, extra));
    return middleware(req(method, pathname, site), {} as any);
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

const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

/** The methods a route file exports a handler for. */
function exportedMethods(rel: string): string[] {
    const code = codeOf(readFileSync(rel, 'utf8'));
    return HTTP_METHODS.filter((m) => new RegExp(`export\\s+(?:const|async\\s+function|function)\\s+${m}\\b`).test(code));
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
        // The namespace's own routes (3b) are among them.
        expect(admitted).toContain('/api/t/acme/client/requests');
    });

    it('refuses every write a tenant API route on disk exports but the named templates and the MFA and public ones', async () => {
        const admitted: string[] = [];
        let asked = 0;
        for (const rel of apiRoutes) {
            const url = apiUrlOf(rel);
            const methods = exportedMethods(rel);
            // A file whose handlers this reads none of would be passed over in silence.
            expect({ rel, exportsAHandler: methods.length > 0 }).toEqual({ rel, exportsAHandler: true });
            for (const method of methods.filter((m) => m !== 'GET')) {
                asked += 1;
                const res = await run('CLIENT', url, method);
                if (passedThrough(res)) admitted.push(`${method} ${url}`);
                else if (!url.startsWith('/api/t/acme/admin')) {
                    expect({ method, url, status: res.status, body: await res.clone().json() }).toEqual({
                        method,
                        url,
                        status: 403,
                        body: { error: 'client_scope' },
                    });
                }
            }
        }
        expect(asked).toBeGreaterThan(400);
        const templates = CLIENT_WRITE_TEMPLATES.map((w) => `${w.method} ${w.template}`);
        // What is left once the MFA and self-authenticating public paths are set aside is the templates, each once.
        const namespace = admitted.filter((a) => {
            const url = a.split(' ')[1];
            return !isMfaAllowedPath(url) && !isPublicPath(url);
        });
        expect(
            namespace
                .map((a) => a.replace('/api/t/acme/', '/api/t/[slug]/').replace(/\/[A-Za-z]+-1(?=\/|$)/g, '/*'))
                .sort(),
        ).toEqual(templates.sort());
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

    it('admits GET and HEAD of the namespace, and no write outside the named templates', async () => {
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

    it('admits each named write, by its own method only, and never from another site (3b)', async () => {
        const writes: Array<[string, string]> = [
            ['POST', '/api/t/acme/client/requests/r-1/files'],
            ['POST', '/api/t/acme/client/requests/r-1/links'],
            ['DELETE', '/api/t/acme/client/requests/r-1/items/i-1'],
            ['POST', '/api/t/acme/client/requests/r-1/items/i-1/description'],
            ['POST', '/api/t/acme/client/requests/r-1/submit'],
            ['POST', '/api/t/acme/client/requests/r-1/recall'],
            ['POST', '/api/t/acme/client/requests/r-1/comments'],
            ['POST', '/api/t/acme/client/requests/r-1/colleagues'],
            ['POST', '/api/t/acme/client/notifications/n-1/read'],
            ['POST', '/api/t/acme/client/notification-settings'],
            ['POST', '/api/t/acme/client/uploads'],
            ['DELETE', '/api/t/acme/client/uploads/u-1'],
            ['POST', '/api/t/acme/client/uploads/u-1/parts'],
            ['PUT', '/api/t/acme/client/uploads/u-1/parts/1'],
            ['POST', '/api/t/acme/client/uploads/u-1/complete'],
        ];
        // Every template is walked, not a sample of them.
        expect(writes).toHaveLength(CLIENT_WRITE_TEMPLATES.length);
        for (const [method, p] of writes) {
            expect({ method, p, through: passedThrough(await run('CLIENT', p, method)) }).toEqual({ method, p, through: true });
            const other = method === 'POST' ? 'DELETE' : 'POST';
            expect({ other, p, through: passedThrough(await run('CLIENT', p, other)) }).toEqual({ other, p, through: false });
            const cross = await run('CLIENT', p, method, {}, 'cross-site');
            expect({ method, p, cross: passedThrough(cross), status: cross.status }).toEqual({ method, p, cross: false, status: 403 });
        }
        // A sub-path, a longer id chain, an empty id or the slug's own spelling is not the template.
        for (const p of [
            '/api/t/acme/client/requests/r-1/files/x',
            '/api/t/acme/client/requests/files',
            '/api/t/acme/client/requests/r-1/items',
            '/api/t/acme/client/requests//submit',
            '/api/t/acme/client/requests/r-1/r-2/submit',
            '/api/t/acme/client/uploads/u-1',
            '/api/t/acme/client/uploads/u-1/complete/x',
            '/api/t/acme/client/uploads//complete',
            '/api/t/acme/uploads',
        ]) {
            expect({ p, through: passedThrough(await run('CLIENT', p, 'POST')) }).toEqual({ p, through: false });
        }
    });

    it('the write templates and the namespace\'s write handlers on disk are the same set', () => {
        const namespaceRoutes = apiRoutes.filter((r) => r.startsWith('src/app/api/t/[tenantSlug]/client/'));
        const handlers: string[] = [];
        for (const rel of namespaceRoutes) {
            const code = codeOf(readFileSync(rel, 'utf8'));
            const template = rel
                .replace(/^src\/app/, '')
                .replace(/\/route\.ts$/, '')
                .replace(/\[(?!tenantSlug\])[^\]]+\]/g, '*')
                .replace('[tenantSlug]', '[slug]');
            for (const m of ['POST', 'PUT', 'PATCH', 'DELETE']) {
                if (new RegExp(`export\\s+(?:const|async\\s+function|function)\\s+${m}\\b`).test(code)) {
                    handlers.push(`${m} ${template}`);
                }
            }
        }
        expect(handlers.sort()).toEqual(CLIENT_WRITE_TEMPLATES.map((w) => `${w.method} ${w.template}`).sort());
        expect(handlers.length).toBe(15); // Infleqt Audit 5: a file sent in pieces.
    });

    it('the template matcher reads one id per star, and never the slug placeholder', () => {
        expect(matchesClientWriteTemplate('/api/t/[slug]/client/requests/r-1/files', '/api/t/[slug]/client/requests/*/files')).toBe(true);
        expect(matchesClientWriteTemplate('/api/t/[slug]/client/requests/[slug]/files', '/api/t/[slug]/client/requests/*/files')).toBe(false);
        expect(matchesClientWriteTemplate('/api/t/[slug]/client/requests//files', '/api/t/[slug]/client/requests/*/files')).toBe(false);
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

    // `getClientCtx` refuses every workspace outside the audit edition, so a
    // namespace route this edition refused was reachable nowhere at all: the
    // list, the uploads and the comments of 3b were 403 `not_in_edition`.
    it('a CLIENT reaches every namespace route on disk, by GET and by each named write', async () => {
        const namespace = apiRoutes.filter((r) => r.startsWith('src/app/api/t/[tenantSlug]/client/'));
        expect(namespace.length).toBeGreaterThan(0);
        const refused: string[] = [];
        for (const rel of namespace) {
            const code = codeOf(readFileSync(rel, 'utf8'));
            const url = apiUrlOf(rel);
            if (/export\s+(?:const|async\s+function|function)\s+GET\b/.test(code)) {
                if (!passedThrough(await run('CLIENT', url, 'GET', audit('CLIENT')))) refused.push(`GET ${url}`);
            }
        }
        for (const { method, template } of CLIENT_WRITE_TEMPLATES) {
            const url = template.replace('[slug]', 'acme').replace(/\*/g, 'id-1');
            if (!passedThrough(await run('CLIENT', url, method, audit('CLIENT')))) refused.push(`${method} ${url}`);
        }
        expect(refused).toEqual([]);
    });

    it('a CLIENT is still confined to its namespace there', async () => {
        const res = await run('CLIENT', '/api/t/acme/audits', 'GET', audit('CLIENT'));
        expect({ status: res.status, body: await res.json() }).toEqual({ status: 403, body: { error: 'client_scope' } });
    });

    // The firm's half of the evidence requests lives beside the client's, in the
    // edition a Client exists in: notes, tags, templates, relations, bells,
    // release dates, restrictions, both exports. An auditor of the same
    // workspace asking the same thing passes the edge, so each refusal below is
    // about the role and not about the path, the method or the edition.
    it('a CLIENT reaches no firm evidence-request route on disk, by any method it exports; an AUDITOR reaches each', async () => {
        const firm = apiRoutes.filter((r) => r.startsWith('src/app/api/t/[tenantSlug]/audits/evidence-requests/'));
        const asked: string[] = [];
        for (const rel of firm) {
            const url = apiUrlOf(rel);
            const methods = exportedMethods(rel);
            expect({ rel, exportsAHandler: methods.length > 0 }).toEqual({ rel, exportsAHandler: true });
            for (const method of methods) {
                asked.push(`${method} ${rel.replace(/^.*\/evidence-requests\/?/, '').replace(/\/?route\.ts$/, '')}`);
                const res = await run('CLIENT', url, method, audit('CLIENT'));
                expect({ method, url, through: passedThrough(res), status: res.status, body: await res.clone().json() }).toEqual({
                    method,
                    url,
                    through: false,
                    status: 403,
                    body: { error: 'client_scope' },
                });
                const auditor = await run('AUDITOR', url, method, audit('AUDITOR'));
                expect({ method, url, auditor: passedThrough(auditor) }).toEqual({ method, url, auditor: true });
            }
        }
        // The population is the real one: each feature's write is in it.
        expect(asked).toEqual(
            expect.arrayContaining([
                'POST ',
                'PATCH [requestId]',
                'POST [requestId]/notes',
                'DELETE [requestId]/notes/[noteId]',
                'POST [requestId]/tags',
                'POST [requestId]/templates',
                'POST template-uploads',
                'PUT template-uploads/[uploadId]/parts/[partNumber]',
                'PUT [requestId]/bell',
                'PUT [requestId]/restrictions',
                'POST [requestId]/related',
                'POST [requestId]/transition',
                'POST release',
                'POST copy-forward',
                'POST find-replace',
                'GET export/xlsx',
            ]),
        );
    });

    // The Client people section exists only in this edition (2c), so the same
    // holds for the Members page's calls to it.
    it('an OWNER reaches every Client people route on disk, by each method it exports', async () => {
        const people = apiRoutes.filter((r) => r.startsWith('src/app/api/t/[tenantSlug]/admin/client-people/'));
        expect(people.length).toBeGreaterThan(0);
        const refused: string[] = [];
        for (const rel of people) {
            const code = codeOf(readFileSync(rel, 'utf8'));
            const url = apiUrlOf(rel);
            for (const m of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
                if (!new RegExp(`export\\s+(?:const|async\\s+function|function)\\s+${m}\\b`).test(code)) continue;
                if (!passedThrough(await run('OWNER', url, m, audit('OWNER')))) refused.push(`${m} ${url}`);
            }
        }
        expect(refused).toEqual([]);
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
