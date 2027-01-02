/* eslint-disable @typescript-eslint/no-explicit-any -- middleware test harness */
/**
 * Infleqt Audit 0H — every route on disk, walked.
 *
 * The edition's allowlist (`src/lib/edition/edition.ts`) is only as good as
 * the gates that apply it and the routes that reach a gate at all. This file
 * proves both from the population on disk, so a page or route added later is
 * walked without anybody remembering to add it:
 *
 *   1. THE EDGE. The real middleware, for every page and API route under the
 *      tenant tree, as each role, with a session whose claim says the
 *      workspace runs Infleqt Audit: off the allowlist is never let through,
 *      and is refused BY THE EDITION wherever no earlier gate refused it; on
 *      the allowlist the edition refuses nothing.
 *   2. NOTHING CHANGES FOR ANYBODY ELSE. The same walk with no edition on the
 *      workspace, and with ANOTHER workspace of the session on Infleqt Audit,
 *      produces no edition refusal at all.
 *   3. THE API CONTEXT. `assertEditionAdmitsRequest` (what `getTenantCtx`,
 *      `getLegacyCtx` and an API key's context ask) over every tenant API
 *      route and every flat API route that builds a context.
 *   4. THE LAYOUT. `editionAdmitsPage` over every page.
 *   5. THE POPULATION. Every tenant API route reaches a context builder, or is
 *      named below with the reason it does not; every top-level API directory
 *      and public page tree is classified; every side door names the check
 *      that refuses it, and that check is in the code it names.
 *
 * Behaviour at each side door is proved in `edition-side-doors.test.ts`.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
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
const mockOrgFindUnique = jest.fn();
jest.mock('@/lib/prisma', () => ({
    __esModule: true,
    default: { organization: { findUnique: (a: unknown) => mockOrgFindUnique(a) } },
    prisma: { organization: { findUnique: (a: unknown) => mockOrgFindUnique(a) } },
}));

import middleware from '../../src/middleware';
import { getToken } from 'next-auth/jwt';
import {
    EDITION_SIDE_DOORS,
    editionAdmitsFlatApiPath,
    editionAdmitsOrgPath,
    editionAdmitsPage,
    editionAdmitsTenantPath,
    type EditionSideDoor,
} from '@/lib/edition/edition';
import { assertEditionAdmitsRequest } from '@/lib/edition/tenant-edition';
import { classifyModulePath, orgModuleOfPathname } from '@/lib/modules/gate';
import { repoFiles, repoRelative, REPO_ROOT } from '../helpers/repo-files';
import { SIDE_DOORS } from '../helpers/edition-side-doors';
import { codeOf, functionBodyOf } from '../helpers/source-blocks';

const mockGetToken = getToken as jest.Mock;

const ROLES = ['OWNER', 'ADMIN', 'EDITOR', 'READER', 'AUDITOR', 'AI_ADMIN', 'EXTERNAL_AUDITOR'] as const;
/** The roles the admin console's edge gate admits to a module's admin section. */
const CONSOLE_ROLES: ReadonlySet<string> = new Set(['OWNER', 'ADMIN']);
type Role = (typeof ROLES)[number];

const API_TREE = 'src/app/api/t/[tenantSlug]';
const PAGE_TREE = 'src/app/t/[tenantSlug]';

const apiRoutes = repoFiles({ under: API_TREE, extensions: ['route.ts'] }).map(repoRelative).sort();
const pages = repoFiles({ under: PAGE_TREE, extensions: ['page.tsx'] }).map(repoRelative).sort();

/** `src/app/api/t/[tenantSlug]/a/[id]/route.ts` → `/api/t/acme/a/id-1`. */
function apiUrlOf(rel: string): string {
    return rel
        .replace(/^src\/app/, '')
        .replace(/\/route\.ts$/, '')
        .replace('[tenantSlug]', 'acme')
        .replace(/\[\.\.\.([^\]]+)\]/g, '$1-1')
        .replace(/\[([^\]]+)\]/g, '$1-1');
}

/** `src/app/t/[tenantSlug]/(app)/a/page.tsx` → `/t/acme/a`; every route group dropped. */
function pageUrlOf(rel: string): string {
    return rel
        .replace(/^src\/app/, '')
        .replace(/\/\([^)]+\)/g, '')
        .replace(/\/page\.tsx$/, '')
        .replace('[tenantSlug]', 'acme')
        .replace(/\[\.\.\.([^\]]+)\]/g, '$1-1')
        .replace(/\[([^\]]+)\]/g, '$1-1');
}

/**
 * A session for `acme` (the workspace walked) and `beta`. `acmeEdition` /
 * `betaEdition` set each one's claim; absent is a workspace with no edition
 * entry, which is how every Inflect Compliance workspace's claim looks.
 */
function tokenFor(role: Role, acmeEdition?: 'AUDIT', betaEdition?: 'AUDIT') {
    return {
        sub: 'user-1',
        userId: 'user-1',
        role,
        mfaPending: false,
        tenantId: 'tenant-1',
        tenantSlug: 'acme',
        memberships: [
            { slug: 'acme', role, tenantId: 'tenant-1', ...(acmeEdition ? { edition: acmeEdition } : {}) },
            { slug: 'beta', role: 'READER', tenantId: 'tenant-2', ...(betaEdition ? { edition: betaEdition } : {}) },
        ],
        orgMemberships: [],
    };
}

function req(pathname: string, method = 'GET') {
    return new NextRequest(`http://localhost:3000${pathname}`, {
        method,
        headers: new Headers({ 'sec-fetch-site': 'same-origin' }),
    });
}

interface EdgeOutcome {
    passed: boolean;
    refusedByEdition: boolean;
    /** Refused by the module gate (Inflect Business P01), which is asked before the edition. */
    refusedByModule: boolean;
    /**
     * Refused by an External auditor's own gate, which answers every path
     * outside its namespace before the module gate does (set for module paths
     * only).
     */
    refusedByOwnScope?: boolean;
    /**
     * Refused by the admin console's role gate, which answers an API path of
     * a module's admin section (`/api/t/:slug/admin/crm…`, P04.2b) before the
     * module gate does, for a role the console does not admit (set for module
     * paths only).
     */
    refusedByAdminConsole?: boolean;
}

/** A module's section of the admin console (`admin/crm…`, Inflect Business P04.2b). */
function isModuleAdminSection(pathname: string): boolean {
    const path = classifyModulePath(pathname);
    return path.kind === 'module' && path.adminSection;
}

/** A page or API path under a granted module's root (`crm`, `erp`). */
function isModulePath(pathname: string): boolean {
    return classifyModulePath(pathname).kind === 'module';
}

async function atEdge(token: object, pathname: string): Promise<EdgeOutcome> {
    mockGetToken.mockResolvedValue(token);
    const res = await middleware(req(pathname), {} as any);
    const passed = res.headers.get('x-middleware-next') === '1';
    let refusedByEdition = false;
    if (isModulePath(pathname)) {
        // The module gate answers before the edition, for every edition: an
        // API path is a 404 `not_found`, a page a 303 to the workspace's home.
        // The edition gate never sees the request, so it never refuses it. An
        // External auditor's own gate answers before the module gate.
        const body = pathname.startsWith('/api/')
            ? ((await res.clone().json().catch(() => ({}))) as { error?: string })
            : {};
        const location = new URL(res.headers.get('location') ?? 'http://x/').pathname;
        const refusedByModule = pathname.startsWith('/api/')
            ? res.status === 404 && body.error === 'not_found'
            : res.status === 303 && location === '/t/acme/dashboard';
        const refusedByOwnScope = pathname.startsWith('/api/')
            ? res.status === 403 && body.error === 'external_auditor_scope'
            : res.status === 303 && location === '/t/acme/external-audit';
        const refusedByAdminConsole =
            isModuleAdminSection(pathname) &&
            pathname.startsWith('/api/') &&
            res.status === 403 &&
            body.error === 'Admin access required';
        return { passed, refusedByEdition: false, refusedByModule, refusedByOwnScope, refusedByAdminConsole };
    }
    if (pathname.startsWith('/api/')) {
        if (res.status === 403) {
            const body = await res
                .clone()
                .json()
                .catch(() => ({}));
            refusedByEdition = (body as { error?: string }).error === 'not_in_edition';
        }
    } else {
        refusedByEdition =
            res.status === 303 && new URL(res.headers.get('location') ?? 'http://x/').pathname === '/t/acme/dashboard';
    }
    return { passed, refusedByEdition, refusedByModule: false };
}

const URLS = [...pages.map(pageUrlOf), ...apiRoutes.map(apiUrlOf)];

beforeEach(() => {
    mockGetToken.mockReset();
    mockOrgFindUnique.mockReset();
});

describe('the population walked is the routes on disk', () => {
    it('finds the tenant pages and API routes', () => {
        // A floor, not a count: an empty walk would pass every assertion below.
        expect(pages.length).toBeGreaterThan(100);
        expect(apiRoutes.length).toBeGreaterThan(500);
        expect(URLS.every((u) => !u.includes('['))).toBe(true);
    });

    it('both halves of the allowlist are non-empty on disk', () => {
        expect(URLS.filter((u) => editionAdmitsTenantPath('AUDIT', u)).length).toBeGreaterThan(50);
        expect(URLS.filter((u) => !editionAdmitsTenantPath('AUDIT', u)).length).toBeGreaterThan(50);
    });
});

describe('1. the edge, as every role, in an Infleqt Audit workspace', () => {
    it.each(ROLES)('%s: nothing off the allowlist passes, and the allowlist is never refused by the edition', async (role) => {
        const leaks: string[] = [];
        const wrongRefusals: string[] = [];
        for (const url of URLS) {
            const out = await atEdge(tokenFor(role, 'AUDIT'), url);
            const admitted = editionAdmitsTenantPath('AUDIT', url);
            if (!admitted && out.passed && !(url in EDGE_PUBLIC_SIDE_DOORS)) leaks.push(url);
            if (admitted && out.refusedByEdition) wrongRefusals.push(url);
        }
        expect(leaks).toEqual([]);
        expect(wrongRefusals).toEqual([]);
    });

    it('an OWNER is refused by the edition itself on every route off the allowlist, and let through on every one on it', async () => {
        // The OWNER passes every role gate, so for this role the edition is
        // the only thing that can refuse: a route off the list that some other
        // gate happened to refuse would hide a missing edition refusal.
        const notRefusedByEdition: string[] = [];
        const notPassed: string[] = [];
        for (const url of URLS) {
            const out = await atEdge(tokenFor('OWNER', 'AUDIT'), url);
            if (editionAdmitsTenantPath('AUDIT', url)) {
                if (!out.passed) notPassed.push(url);
            } else if (isModulePath(url)) {
                // Off the allowlist too, but the module gate refuses it first;
                // held by the module walk below.
                if (!out.refusedByModule) notRefusedByEdition.push(url);
            } else if (!out.refusedByEdition && !(url in EDGE_PUBLIC_SIDE_DOORS)) {
                notRefusedByEdition.push(url);
            }
        }
        expect(notRefusedByEdition).toEqual([]);
        expect(notPassed).toEqual([]);
    });

    it('the refusal does not depend on the method', async () => {
        mockGetToken.mockResolvedValue(tokenFor('OWNER', 'AUDIT'));
        for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
            const res = await middleware(req('/api/t/acme/vendors', method), {} as any);
            expect(res.status).toBe(403);
            expect(await res.json()).toEqual({ error: 'not_in_edition' });
        }
    });
});

/**
 * What owner decision 6 hides from an audit firm, written out. The walks above
 * take their expected answer from the edition's own rule, so they cannot see a
 * hidden page the rule admits; this list says it independently. Add to it when
 * the owner hides something, never to make a failing walk pass.
 */
const HIDDEN_BY_DECISION_6 = [
    '/t/acme/agents',
    '/t/acme/agent-runs',
    '/t/acme/agent-proposals',
    '/api/t/acme/agents',
    '/api/t/acme/agent-runs',
    '/api/t/acme/agent-proposals',
    '/api/t/acme/ai',
    '/api/t/acme/assistant',
    '/t/acme/risks/ai',
    '/t/acme/risks/ai-systems',
    '/api/t/acme/ai-systems',
    '/t/acme/audits/nis2-gap',
    '/t/acme/frameworks/frameworkKey-1/self-assessment',
    '/t/acme/frameworks/frameworkKey-1/readiness',
    '/api/t/acme/audits/nis2-gap',
    '/t/acme/vulnerabilities',
    '/api/t/acme/vulnerabilities',
    '/t/acme/assets',
    '/api/t/acme/assets',
    '/t/acme/policies',
    '/api/t/acme/policies',
    '/t/acme/vendors',
    '/api/t/acme/vendors',
    '/t/acme/incidents',
    '/api/t/acme/incidents',
    '/t/acme/processes',
    '/api/t/acme/processes',
];

describe('1b. what decision 6 hides, by name', () => {
    const under = (root: string) => URLS.filter((u) => u === root || u.startsWith(`${root}/`));

    it.each(HIDDEN_BY_DECISION_6)('%s and everything under it is refused: at the edge, by the API context and by the layout', async (root) => {
        const urls = under(root);
        // A root that is not on disk would hide nothing.
        expect(urls.length).toBeGreaterThan(0);
        mockOrgFindUnique.mockResolvedValue({ productEdition: 'AUDIT' });
        const open: string[] = [];
        for (const url of urls) {
            if (!(await atEdge(tokenFor('OWNER', 'AUDIT'), url)).refusedByEdition) open.push(`edge ${url}`);
            if (url.startsWith('/api/')) {
                const refused = await assertEditionAdmitsRequest({ organizationId: 'org-1' }, req(url)).then(
                    () => false,
                    () => true,
                );
                if (!refused) open.push(`api ${url}`);
            } else if (editionAdmitsPage('AUDIT', url)) {
                open.push(`layout ${url}`);
            }
        }
        expect(open).toEqual([]);
    });

    it('the rest of Audits and Risks stays open (decision 5)', async () => {
        for (const url of [
            '/t/acme/audits',
            '/t/acme/audits/business-continuity',
            '/t/acme/audits/cycles',
            '/t/acme/audits/readiness',
            '/t/acme/risks',
            '/t/acme/risks/dashboard',
            '/t/acme/risks/import',
            '/api/t/acme/audits/cycles',
            '/api/t/acme/risks',
        ]) {
            expect(URLS).toContain(url);
            expect([url, (await atEdge(tokenFor('OWNER', 'AUDIT'), url)).passed]).toEqual([url, true]);
        }
    });
});

describe('2. nothing changes for any other workspace', () => {
    it.each(ROLES)('%s: a workspace with no edition is refused by the edition nowhere', async (role) => {
        const refused: string[] = [];
        for (const url of URLS) {
            if ((await atEdge(tokenFor(role), url)).refusedByEdition) refused.push(url);
        }
        expect(refused).toEqual([]);
    });

    it.each(ROLES)('%s: another workspace of the session being on Infleqt Audit changes nothing here', async (role) => {
        const changed: string[] = [];
        for (const url of URLS) {
            const plain = await atEdge(tokenFor(role), url);
            const neighbour = await atEdge(tokenFor(role, undefined, 'AUDIT'), url);
            if (plain.passed !== neighbour.passed || neighbour.refusedByEdition) changed.push(url);
        }
        expect(changed).toEqual([]);
    });
});

describe('2b. the module gate is asked before the edition, for every edition (Inflect Business P01)', () => {
    const moduleUrls = URLS.filter(isModulePath);

    it('walks the module pages and API routes on disk', () => {
        expect(moduleUrls.length).toBeGreaterThanOrEqual(6);
        expect(moduleUrls.some((u) => u.startsWith('/api/t/acme/crm/'))).toBe(true);
        expect(moduleUrls.some((u) => u.startsWith('/t/acme/erp'))).toBe(true);
    });

    it.each(ROLES)('%s: no module path passes for a workspace holding no module, in either edition, and the module gate (or an External auditor\'s own gate) is what refuses it', async (role) => {
        const wrong: string[] = [];
        for (const url of moduleUrls) {
            for (const token of [tokenFor(role), tokenFor(role, 'AUDIT')]) {
                const out = await atEdge(token, url);
                // A module's admin section is the console's too: a role the
                // console does not admit is refused by its role gate first.
                const refused =
                    (role === 'EXTERNAL_AUDITOR' ? out.refusedByOwnScope : out.refusedByModule) ||
                    (isModuleAdminSection(url) && !CONSOLE_ROLES.has(role) && out.refusedByAdminConsole);
                if (out.passed || !refused || out.refusedByEdition) wrong.push(url);
            }
        }
        expect(wrong).toEqual([]);
    });
});

describe('3. the API context, for a session and an API key alike', () => {
    async function refused(url: string): Promise<boolean> {
        try {
            await assertEditionAdmitsRequest({ organizationId: 'org-1' }, req(url));
            return false;
        } catch (err) {
            return (err as { details?: { reason?: string } }).details?.reason === 'NOT_IN_EDITION';
        }
    }

    it('refuses exactly the tenant API routes off the allowlist, for an Infleqt Audit organization', async () => {
        mockOrgFindUnique.mockResolvedValue({ productEdition: 'AUDIT' });
        const wrong: string[] = [];
        for (const url of apiRoutes.map(apiUrlOf)) {
            if ((await refused(url)) === editionAdmitsTenantPath('AUDIT', url)) wrong.push(url);
        }
        expect(wrong).toEqual([]);
    });

    it('refuses exactly the flat API routes off the flat allowlist', async () => {
        mockOrgFindUnique.mockResolvedValue({ productEdition: 'AUDIT' });
        const wrong: string[] = [];
        for (const rel of FLAT_CONTEXT_ROUTES) {
            const url = apiUrlOf(rel);
            if ((await refused(url)) === editionAdmitsFlatApiPath('AUDIT', url)) wrong.push(url);
        }
        expect(wrong).toEqual([]);
        // The calendar's OAuth callbacks are in the edition; the rest of
        // /api/integrations is not (found by this walk).
        expect(await refused('/api/integrations/calendar/callback')).toBe(false);
        expect(await refused('/api/integrations/workday/callback')).toBe(true);
    });

    it('refuses nothing for an Inflect Compliance organization, or a workspace with none', async () => {
        mockOrgFindUnique.mockResolvedValue({ productEdition: 'COMPLIANCE' });
        for (const url of [...apiRoutes.map(apiUrlOf), ...FLAT_CONTEXT_ROUTES.map(apiUrlOf)]) {
            expect(await refused(url)).toBe(false);
        }
        mockOrgFindUnique.mockReset();
        for (const url of apiRoutes.map(apiUrlOf)) {
            await assertEditionAdmitsRequest({ organizationId: null }, req(url));
        }
        // No organization is Inflect Compliance by construction: nothing read.
        expect(mockOrgFindUnique).not.toHaveBeenCalled();
    });
});

describe('4. the (app) layout', () => {
    it('admits exactly the allowlisted pages for Infleqt Audit, and every page otherwise', () => {
        for (const url of pages.map(pageUrlOf)) {
            expect([url, editionAdmitsPage('AUDIT', url)]).toEqual([url, editionAdmitsTenantPath('AUDIT', url)]);
            expect(editionAdmitsPage('COMPLIANCE', url)).toBe(true);
        }
        // With no path to judge, an audit page is refused, and only an audit one.
        expect(editionAdmitsPage('AUDIT', null)).toBe(false);
        expect(editionAdmitsPage('COMPLIANCE', null)).toBe(true);
    });

    it('the layout asks it, from the path the middleware stamps', () => {
        // Bound to the layout's own function, so a mention elsewhere in the
        // file cannot stand in for the call.
        const layout = functionBodyOf(read('src/app/t/[tenantSlug]/(app)/layout.tsx'), 'AppLayout');
        expect(layout).toContain('editionAdmitsPage(edition, pathname)');
        expect(layout).toContain('.get(PATHNAME_HEADER)');
    });
});

// ─── 5. The population ────────────────────────────────────────────────

function read(rel: string): string {
    return fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
}

/**
 * The names that put a request through `assertEditionAdmitsRequest`, or, for
 * `getClientCtx`, through the stricter `refuseOutsideAuditEdition` (a Client's
 * namespace exists only in the audit edition; asserted below).
 */
const CONTEXT_BUILDERS = /\b(getTenantCtx|getLegacyCtx|getExternalAuditCtx|getClientCtx|requirePermission|requireAnyPermission)\b/;

/**
 * Tenant API routes that build no context, each with the reason the edition
 * still holds for it. A new one fails until it is decided here.
 */
const TENANT_ROUTES_WITHOUT_A_CONTEXT: Record<string, string> = {
    'src/app/api/t/[tenantSlug]/devices/report/route.ts':
        'Device-agent token, a public path at the edge: side door `device-report`, refused in authorizeDeviceReport.',
    'src/app/api/t/[tenantSlug]/security/mfa/challenge/verify/route.ts':
        'The MFA challenge, by session: `security` is in the edition, and the edge applies it to the session.',
    'src/app/api/t/[tenantSlug]/security/mfa/challenge/passkey/start/route.ts':
        'The MFA challenge with a passkey, by session, as the code above.',
    'src/app/api/t/[tenantSlug]/security/mfa/challenge/passkey/verify/route.ts':
        'The MFA challenge with a passkey, by session, as the code above.',
    'src/app/api/t/[tenantSlug]/security/mfa/challenge/passkey/phone/start/route.ts':
        'The MFA challenge with a passkey on a phone, by session, as the code above.',
    'src/app/api/t/[tenantSlug]/security/mfa/challenge/passkey/phone/verify/route.ts':
        'The MFA challenge with a passkey on a phone, by session, as the code above.',
};

const FLAT_CONTEXT_DIRS = [
    'audit-log',
    'audits',
    'clauses',
    'dashboard',
    'evidence',
    'findings',
    'mapping',
    'notifications',
    'tasks',
] as const;

const FLAT_CONTEXT_ROUTES = FLAT_CONTEXT_DIRS.flatMap((d) =>
    repoFiles({ under: `src/app/api/${d}`, extensions: ['route.ts'] }).map(repoRelative),
).sort();

/**
 * Every top-level directory under `src/app/api`, classified. Exact set: a new
 * directory fails until it is triaged.
 */
const API_DIRS: Record<string, string> = {
    t: 'The tenant tree: walked above.',
    ...Object.fromEntries(
        FLAT_CONTEXT_DIRS.map((d) => [d, 'Legacy flat routes: getLegacyCtx applies the flat allowlist (section 3).']),
    ),
    mcp: 'Side door: `mcp` (API key) and `integration-inbound` (grant endpoints).',
    a2a: 'Side door: `a2a`.',
    agent365: 'Side door: `agent365-message` (the Agent 365 messaging endpoint).',
    trust: 'Side door: `trust-center`.',
    'vendor-assessment': 'Side door: `vendor-assessment`.',
    'crm-intake':
        'Public CRM intake form by its publicId: a module surface, refused (404) unless the form’s workspace holds CRM, which no audit-edition workspace can (P03.1b).',
    'dsar-export':
        'Public one-time link to a one-person export by its token (F4): a file a second person released to the person a data subject request is about, in any edition; delivered once, then deleted.',
    'crm-quote-document':
        'Public CRM quote customer link by its token: a module surface, refused (404) unless the link’s workspace holds CRM, which no audit-edition workspace can (P06.3a).',
    'crm-booking':
        'Public CRM booking link by its token: a module surface, refused (404) unless the link’s workspace holds CRM, which no audit-edition workspace can (P08.3b).',
    'pm-chat':
        'Slack’s signed deliveries and its two sign-in returns: a module surface, nothing read or stored unless the workspace of the Slack team or of the sealed state holds PM, which no audit-edition workspace can (Islestone module A38b).',
    'pm-email':
        'The inbound email provider’s signed webhook: a module surface, stored nowhere unless the recipient address’s workspace holds PM, which no audit-edition workspace can (Islestone module A9c).',
    'pm-intake':
        'Public PM intake form by its publicId, and its requester’s emailed token: a module surface, refused (404) unless the form’s workspace holds PM, which no audit-edition workspace can (Islestone module A9b).',
    'pm-share':
        'The pictures of a PM page shown by its public link’s token: a module surface, one 404 for a link whose workspace does not hold PM (`usecases/pm/public-link-read.ts`), which no audit-edition workspace can hold (Islestone module 8.4e).',
    webhooks: 'Side door: `integration-inbound`.',
    integrations: 'Side door: `integration-inbound`, except the calendar callbacks, which the edition keeps.',
    audit: 'Public audit-pack share link: Audits are in the edition.',
    scim: 'SCIM provisioning by its own token: SCIM is in the edition (admin `scim`).',
    invites: 'Joining a workspace by invitation: in every edition.',
    account: 'The signed-in person’s own profile and avatar: no workspace module.',
    auth: 'Sign-in, registration and account email: branded by host in 0d.',
    security: 'Browser CSP reports: no workspace.',
    'csp-report': 'Browser CSP reports: no workspace.',
    admin: 'Platform operator routes, by the platform key: not a workspace surface.',
    org: 'Organization console: above any workspace.',
    stripe: 'Billing state, platform-owned: audit firms are invoiced outside Stripe (owner decision 13).',
    'risk-templates': 'The global risk-template library: no workspace.',
    health: 'Liveness/readiness: no workspace.',
    livez: 'Liveness: no workspace.',
    readyz: 'Readiness: no workspace.',
    docs: 'API documentation: no workspace.',
    telemetry: 'Web-vitals beacons: no workspace data.',
    evals: 'Platform evaluation switches: no workspace.',
    staging: 'Staging seed, refused in production: not a workspace surface.',
};

/** Public page trees outside the tenant tree, classified. Exact set. */
const PAGE_DIRS: Record<string, string> = {
    t: 'The tenant tree: walked above.',
    trust: 'Side door: `trust-center` (getPublicTrustCenter / getPublicGatedDocuments).',
    'vendor-assessment': 'Side door: `vendor-assessment`; the page is a shell over its API.',
    audit: 'The public audit-pack share page: Audits are in the edition.',
    invite: 'Invitation pages: joining a workspace is in every edition.',
    'crm-booking':
        'Public CRM booking link page by its token: a shell over `/api/crm-booking/:token`, which refuses (404) a link whose workspace does not hold CRM, which no audit-edition workspace can (P08.3d).',
    'pm-forms':
        'Public PM intake form and its confirmation page: a form whose workspace does not hold PM is a 404 (`usecases/pm/intake-public.ts`), which no audit-edition workspace can hold (Islestone module A9b2).',
    'pm-share':
        'A PM project\'s roadmap or page by its public link\'s token: a link whose workspace does not hold PM is a 404 (`usecases/pm/public-link-read.ts`), which no audit-edition workspace can hold (Islestone module 8.4e).',
};

/**
 * Tenant paths that are PUBLIC at the edge (the request carries no session to
 * read an edition from), each refused at its side door instead.
 */
const EDGE_PUBLIC_SIDE_DOORS: Record<string, EditionSideDoor> = {
    '/api/t/acme/devices/report': 'device-report',
};

/** Not routes: where a door is refused for every caller of a usecase. */
const NON_ROUTE_REFUSALS: ReadonlyArray<{ readonly door: EditionSideDoor; readonly refusedIn: string }> = [
    { door: 'agent-run', refusedIn: 'src/app-layer/usecases/workflow-runs.ts' },
];

function refusesDoor(rel: string, door: EditionSideDoor): boolean {
    const code = codeOf(read(rel));
    const calls = [`sideDoorTenantWhere('${door}')`, `'${door}')`];
    return (
        code.includes(calls[0]) ||
        (/\b(tenantRefusesSideDoor|editionAdmitsSideDoor)\(/.test(code) && code.includes(calls[1]))
    );
}

describe('5. the population', () => {
    it('every tenant API route builds a context that asks the edition, or is named with its reason', () => {
        const without = apiRoutes.filter((rel) => !CONTEXT_BUILDERS.test(codeOf(read(rel))));
        expect(without.sort()).toEqual(Object.keys(TENANT_ROUTES_WITHOUT_A_CONTEXT).sort());
    });

    it('the context builders ask the edition', () => {
        const context = codeOf(read('src/app-layer/context.ts'));
        expect(context.split('assertEditionAdmitsRequest(').length - 1).toBeGreaterThanOrEqual(3);
        const clientBuilder = functionBodyOf(context, 'getClientCtx');
        expect(clientBuilder).toContain('refuseOutsideAuditEdition(await readTenantEdition(');
    });

    it('every flat context route builds a context', () => {
        expect(FLAT_CONTEXT_ROUTES.length).toBeGreaterThan(0);
        expect(FLAT_CONTEXT_ROUTES.filter((rel) => !CONTEXT_BUILDERS.test(codeOf(read(rel))))).toEqual([]);
    });

    it('every top-level API directory is classified', () => {
        const dirs = fs
            .readdirSync(path.join(REPO_ROOT, 'src/app/api'), { withFileTypes: true })
            .filter((d) => d.isDirectory())
            .map((d) => d.name)
            .filter((d) => repoFiles({ under: `src/app/api/${d}`, extensions: ['route.ts'] }).length > 0)
            .sort();
        expect(dirs).toEqual(Object.keys(API_DIRS).sort());
    });

    it('every public page tree that names a workspace is classified', () => {
        const named = fs
            .readdirSync(path.join(REPO_ROOT, 'src/app'), { withFileTypes: true })
            .filter((d) => d.isDirectory() && d.name !== 'api')
            .filter((d) =>
                repoFiles({ under: `src/app/${d.name}`, extensions: ['page.tsx'] })
                    .map(repoRelative)
                    .some((rel) => /\/\[(tenantSlug|slug|assessmentId|token)\]\//.test(rel)),
            )
            .map((d) => d.name)
            .sort();
        expect(named).toEqual(Object.keys(PAGE_DIRS).sort());
    });

    it('every route and page of a side-door directory is a side door the edition refuses', () => {
        const population = [
            ...['mcp', 'a2a', 'agent365', 'trust', 'vendor-assessment', 'webhooks', 'integrations'].flatMap((d) =>
                repoFiles({ under: `src/app/api/${d}`, extensions: ['route.ts'] }).map(repoRelative),
            ),
            ...['trust', 'vendor-assessment'].flatMap((d) =>
                repoFiles({ under: `src/app/${d}`, extensions: ['page.tsx'] }).map(repoRelative),
            ),
            'src/app/api/t/[tenantSlug]/devices/report/route.ts',
        ].filter((rel) => !rel.startsWith('src/app/api/integrations/calendar/'));
        const unclassified: string[] = [];
        const notRefused: string[] = [];
        for (const rel of population) {
            const doors = SIDE_DOORS.filter((d) => d.route.test(rel));
            if (doors.length === 0) {
                unclassified.push(rel);
                continue;
            }
            for (const d of doors) {
                if (!refusesDoor(d.refusedIn, d.door)) notRefused.push(`${rel} → ${d.refusedIn} (${d.door})`);
            }
        }
        expect(unclassified).toEqual([]);
        expect(notRefused).toEqual([]);
    });

    it('the calendar callbacks are the only integration routes the edition keeps', () => {
        const kept = repoFiles({ under: 'src/app/api/integrations/calendar', extensions: ['route.ts'] }).map(repoRelative);
        expect(kept.length).toBeGreaterThan(0);
        for (const rel of kept) expect(editionAdmitsFlatApiPath('AUDIT', apiUrlOf(rel))).toBe(true);
    });

    it('a tenant path public at the edge is a side door refused where its credential is checked', () => {
        for (const [url, door] of Object.entries(EDGE_PUBLIC_SIDE_DOORS)) {
            const rel = apiRoutes.find((r) => apiUrlOf(r) === url);
            expect(rel).toBeDefined();
            expect(SIDE_DOORS.some((d) => d.route.test(rel as string) && d.door === door && refusesDoor(d.refusedIn, door))).toBe(true);
        }
    });

    it('every side door is refused somewhere, and only declared doors are named', () => {
        const refused = new Set([...SIDE_DOORS, ...NON_ROUTE_REFUSALS].map((d) => d.door));
        expect([...refused].sort()).toEqual([...EDITION_SIDE_DOORS].sort());
        for (const { door, refusedIn } of NON_ROUTE_REFUSALS) expect([door, refusesDoor(refusedIn, door)]).toEqual([door, true]);
    });
});

// ─── 6. The organization console (Infleqt Audit 1a) ────────────────────

const ORG_API_TREE = 'src/app/api/org/[orgSlug]';
const ORG_PAGE_TREE = 'src/app/org/[orgSlug]';
const orgApiRoutes = repoFiles({ under: ORG_API_TREE, extensions: ['route.ts'] }).map(repoRelative).sort();
const orgPages = repoFiles({ under: ORG_PAGE_TREE, extensions: ['page.tsx'] }).map(repoRelative).sort();

function orgUrlOf(rel: string): string {
    return rel
        .replace(/^src\/app/, '')
        .replace(/\/\([^)]+\)/g, '')
        .replace(/\/(route\.ts|page\.tsx)$/, '')
        .replace('[orgSlug]', 'firm')
        .replace(/\[([^\]]+)\]/g, '$1-1');
}

const ORG_URLS = [...orgPages.map(orgUrlOf), ...orgApiRoutes.map(orgUrlOf)];
/** A granted module's organization page (P01.4) or API (P11.3b). */
const isOrgModuleUrl = (url: string) => classifyModulePath(url).kind === 'org-module';
const ORG_ROLES = ['ORG_OWNER', 'ORG_ADMIN', 'ORG_READER'] as const;

function orgTokenFor(role: (typeof ORG_ROLES)[number], firmEdition?: 'AUDIT') {
    return {
        ...tokenFor('READER'),
        orgMemberships: [{ slug: 'firm', role, organizationId: 'org-1', ...(firmEdition ? { edition: firmEdition } : {}) }],
    };
}

async function orgAtEdge(token: object, pathname: string): Promise<EdgeOutcome> {
    mockGetToken.mockResolvedValue(token);
    const res = await middleware(req(pathname), {} as any);
    const passed = res.headers.get('x-middleware-next') === '1';
    // An organization's module page (P01.4) goes home from the module gate
    // while no workspace anywhere holds the module; its API (P11.3b) is a 404.
    const refusedByModule =
        isOrgModuleUrl(pathname) &&
        (pathname.startsWith('/api/')
            ? res.status === 404
            : res.status === 303 && new URL(res.headers.get('location') ?? 'http://x/').pathname === '/org/firm');
    let refusedByEdition = false;
    if (pathname.startsWith('/api/')) {
        if (res.status === 403) {
            const body = await res.clone().json().catch(() => ({}));
            refusedByEdition = (body as { error?: string }).error === 'not_in_edition';
        }
    } else {
        // Both gates send a page home (since 4b the edition's home is the
        // firm dashboard, decision 85). A module page's redirect is the module
        // gate's until a workspace holds the module (6b sets the allowlists).
        const moduleGateOpen =
            process.env.MODULE_PREVIEW_CRM_TENANTS !== undefined || process.env.MODULE_PREVIEW_ERP_TENANTS !== undefined;
        refusedByEdition =
            (orgModuleOfPathname(pathname) === null || moduleGateOpen) &&
            res.status === 303 &&
            new URL(res.headers.get('location') ?? 'http://x/').pathname === '/org/firm';
    }
    return { passed, refusedByEdition, refusedByModule };
}

function setModuleAllowlists(crm: string | undefined, erp: string | undefined, pm: string | undefined = undefined) {
    if (crm === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = crm;
    if (erp === undefined) delete process.env.MODULE_PREVIEW_ERP_TENANTS;
    else process.env.MODULE_PREVIEW_ERP_TENANTS = erp;
    if (pm === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
    else process.env.MODULE_PREVIEW_PM_TENANTS = pm;
}

/** The console's pages and APIs that are not a granted module's (those are 6b's). */
const ORG_PRODUCT_URLS = ORG_URLS.filter((u) => !isOrgModuleUrl(u));
const ORG_MODULE_URLS = ORG_URLS.filter(isOrgModuleUrl);

describe('6. the organization console of an audit firm', () => {
    it('walks the console on disk', () => {
        expect(orgPages.length).toBeGreaterThan(5);
        expect(orgApiRoutes.length).toBeGreaterThan(10);
        expect(ORG_URLS.filter((u) => editionAdmitsOrgPath('AUDIT', u)).length).toBeGreaterThan(3);
        expect(ORG_URLS.filter((u) => !editionAdmitsOrgPath('AUDIT', u)).length).toBeGreaterThan(3);
    });

    it.each(ORG_ROLES)('%s: the edition refuses exactly what is off the list, and nothing else', async (role) => {
        const wrong: string[] = [];
        for (const url of ORG_PRODUCT_URLS) {
            const out = await orgAtEdge(orgTokenFor(role, 'AUDIT'), url);
            const admitted = editionAdmitsOrgPath('AUDIT', url);
            if (admitted ? out.refusedByEdition || !out.passed : !out.refusedByEdition) wrong.push(url);
        }
        expect(wrong).toEqual([]);
    });

    it.each(ORG_ROLES)('%s: an organization with no edition is refused nowhere', async (role) => {
        const refused: string[] = [];
        for (const url of ORG_PRODUCT_URLS) {
            const out = await orgAtEdge(orgTokenFor(role), url);
            if (out.refusedByEdition || !out.passed) refused.push(url);
        }
        expect(refused).toEqual([]);
    });

    it('every organization API route builds its context from the request, so getOrgCtx asks the edition', () => {
        const without = orgApiRoutes.filter((rel) => {
            const code = codeOf(read(rel));
            return !/\brequireOrgPermission\b/.test(code) && !/getOrgCtx\(.*,\s*req\)/.test(code);
        });
        expect(without).toEqual([]);
        const getOrgCtx = functionBodyOf(read('src/app-layer/context.ts'), 'getOrgCtx');
        expect(getOrgCtx).toContain('editionAdmitsOrgPath(edition, new URL(req.url).pathname)');
    });

    it('the organization layout asks it, from the path the middleware stamps', () => {
        const layout = functionBodyOf(read('src/app/org/[orgSlug]/layout.tsx'), 'OrgLayout');
        expect(layout).toContain('editionAdmitsOrgPath(orgCtx.edition, pathname)');
        expect(layout).toContain('.get(PATHNAME_HEADER)');
    });

    it('and an audit firm’s console wears Infleqt Audit’s initials, as its workspaces do (4UH)', () => {
        for (const [file, name] of [
            ['src/app/org/[orgSlug]/layout.tsx', 'OrgLayout'],
            ['src/app/t/[tenantSlug]/(app)/layout.tsx', 'AppLayout'],
        ]) {
            expect(functionBodyOf(read(file), name)).toMatch(/=== 'AUDIT'\s+\? \{ initials: AUDIT_BRAND_INITIALS,/);
        }
    });
});

describe('6b. an organization\'s module pages (Inflect Business P01.4, P11.3b2) and APIs (P11.3b)', () => {
    afterEach(() => setModuleAllowlists(undefined, undefined));

    it('walks them on disk', () => {
        expect(ORG_MODULE_URLS.sort()).toEqual([
            '/api/org/firm/crm/rule-templates',
            '/api/org/firm/crm/rule-templates/templateId-1',
            '/api/org/firm/crm/rule-templates/templateId-1/status',
            '/api/org/firm/crm/rule-templates/templateId-1/versions',
            '/org/firm/crm',
            '/org/firm/crm/templates',
            '/org/firm/erp',
            '/org/firm/pm',
        ]);
    });

    it.each(ORG_ROLES)('%s: the module gate sends them home while no workspace holds the module, in either edition', async (role) => {
        const wrong: string[] = [];
        for (const url of ORG_MODULE_URLS) {
            for (const token of [orgTokenFor(role), orgTokenFor(role, 'AUDIT')]) {
                const out = await orgAtEdge(token, url);
                if (out.passed || !out.refusedByModule || out.refusedByEdition) wrong.push(url);
            }
        }
        expect(wrong).toEqual([]);
    });

    it.each(ORG_ROLES)('%s: once a workspace holds it, the page is the layout\'s to judge, and a grant never widens the edition', async (role) => {
        setModuleAllowlists('acme', 'acme', 'acme');
        const wrong: string[] = [];
        for (const url of ORG_MODULE_URLS) {
            const plain = await orgAtEdge(orgTokenFor(role), url);
            if (!plain.passed) wrong.push(`${url} (no edition)`);
            const firm = await orgAtEdge(orgTokenFor(role, 'AUDIT'), url);
            const admitted = editionAdmitsOrgPath('AUDIT', url);
            if (admitted ? !firm.passed : !firm.refusedByEdition) wrong.push(`${url} (audit firm)`);
        }
        expect(wrong).toEqual([]);
    });
});
