/**
 * The module gate (Inflect Business P01.1, decision D3 of
 * docs/inflect-business/module-contracts.md).
 *
 * CRM and ERP are reached only by grant, in every edition, and the gate is
 * asked before the edition because the Compliance edition admits every tenant
 * path. Held here:
 *   1. which paths need a grant, including the spellings that try to hide one;
 *   2. the release flag: the deployment's allowlist, read in one place (the
 *      organization grant behind it is `module-grants-reader.test.ts`'s);
 *   3. the real edge middleware refusing a module path for a workspace without
 *      the grant, admitting it for one with it, and leaving every other path alone;
 *   4. the server half: a context names one workspace, and only that
 *      workspace's grant opens that workspace's module;
 *   5. the four server placements ask the gate before the edition.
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
// The server half's grant read: every organization holds every module, no
// workspace has opted out and no organization has a subscription row (the
// self-hosted default holds the module, P12.1b), so these cases judge the
// flag and the path alone.
jest.mock('@/lib/prisma', () => ({
    __esModule: true,
    default: {
        organizationModuleGrant: {
            findMany: jest.fn(async (args: { where: { module: { in: string[] } } }) =>
                args.where.module.in.map((module) => ({ module })),
            ),
        },
        organizationModuleSubscription: { findMany: jest.fn(async () => []) },
        tenantModuleOptOut: { findMany: jest.fn(async () => []) },
        // Every organization is in LEGACY module mode (P02.1b) here; explicit
        // mode is `module-policy-edge.test.ts`'s.
        organization: { findUnique: jest.fn(async () => ({ modulePolicy: 'LEGACY' })) },
    },
}));

import * as fs from 'fs';
import * as path from 'path';
import middleware from '../../src/middleware';
import { getToken } from 'next-auth/jwt';
import {
    GRANTED_MODULES,
    MODULE_NOT_GRANTED,
    classifyModulePath,
    moduleGateRefusal,
    moduleTenantAllowlist,
    orgModuleOfPathname,
} from '@/lib/modules/gate';
import { moduleFlagAdmits, moduleRefusalFor } from '@/lib/modules/tenant-modules';
import { assertModuleAdmitsRequest } from '@/lib/server/module-grants.server';
import { codeOf, functionBodyOf } from '../helpers/source-blocks';
import { repoRelativeFiles } from '../helpers/repo-files';

const mockGetToken = getToken as jest.Mock;
const ROOT = path.resolve(__dirname, '../..');

const ENV_KEYS = ['MODULE_PREVIEW_CRM_TENANTS', 'MODULE_PREVIEW_ERP_TENANTS', 'MODULE_PREVIEW_PM_TENANTS'] as const;
function setAllowlists(crm: string | undefined, erp: string | undefined) {
    if (crm === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = crm;
    if (erp === undefined) delete process.env.MODULE_PREVIEW_ERP_TENANTS;
    else process.env.MODULE_PREVIEW_ERP_TENANTS = erp;
}
afterEach(() => setAllowlists(undefined, undefined));

describe('1. which paths need a grant', () => {
    it.each([
        ['/t/acme/crm', 'CRM', false],
        ['/t/acme/crm/accounts', 'CRM', false],
        ['/t/acme/erp/accounting', 'ERP', false],
        ['/api/t/acme/crm/accounts', 'CRM', true],
        ['/api/t/acme/erp/accounting/journals', 'ERP', true],
        // Islestone's root (owner decision 798): its paths need the PM grant.
        ['/t/acme/pm', 'PM', false],
        ['/t/acme/pm/work-items', 'PM', false],
        ['/api/t/acme/pm/work-items', 'PM', true],
        ['/t/acme/PM/projects', 'PM', false],
        // Case and encoding never hide a root.
        ['/t/acme/CRM/accounts', 'CRM', false],
        ['/t/acme/%63rm/accounts', 'CRM', false],
        ['/api/t/acme/%45RP', 'ERP', true],
        // Nor do empty segments.
        ['/t/acme//crm', 'CRM', false],
        ['/t/acme/crm/', 'CRM', false],
    ])('%s is a %s path', (p, module, api) => {
        expect(classifyModulePath(p)).toEqual({ kind: 'module', module, tenantSlug: 'acme', api, adminSection: false });
    });

    it.each([
        ['/t/acme/admin/crm', 'CRM', false],
        ['/t/acme/admin/crm-pipelines', 'CRM', false],
        ['/api/t/acme/admin/crm/pipelines', 'CRM', true],
        ['/api/t/acme/admin/erp/periods', 'ERP', true],
        ['/t/acme/admin/pm', 'PM', false],
        ['/api/t/acme/admin/pm-teams', 'PM', true],
        // Case and encoding never hide a section either.
        ['/t/acme/ADMIN/Crm', 'CRM', false],
        ['/api/t/acme/admin/%63rm/stages/s1', 'CRM', true],
        ['/t/acme/admin//crm/', 'CRM', false],
    ])('%s is a %s admin console section (U24, P04.2b): judged by grant', (p, module, api) => {
        expect(classifyModulePath(p)).toEqual({ kind: 'module', module, tenantSlug: 'acme', api, adminSection: true });
        expect(moduleGateRefusal(p, () => false)).not.toBeNull();
        expect(moduleGateRefusal(p, (m, slug) => m === module && slug === 'acme')).toBeNull();
    });

    it.each(['/t/acme/admin', '/t/acme/admin/members', '/t/acme/admin/crmish', '/t/acme/admin/pmish', '/api/t/acme/admin/modules', '/t/acme/settings/crm'])(
        '%s is not a module section: the console and its Platform settings need no grant',
        (p) => {
            expect(classifyModulePath(p)).toEqual({ kind: 'outside' });
        },
    );

    it.each([
        '/t/acme/%2e%2e/crm',
        '/t/acme/.',
        '/t/acme/evidence/%E0%A4%A',
        '/api/t/acme/controls/%2E%2E',
        '/org/acme-org/%zz',
    ])('%s cannot be read and is refused', (p) => {
        expect(classifyModulePath(p).kind).toBe('unreadable');
    });

    it.each(['/api/crm', '/api/erp/journals', '/api/%63rm', '/api/CRM/x'])(
        '%s is a module root outside the workspace and organization trees, refused for everybody',
        (p) => {
            expect(classifyModulePath(p).kind).toBe('stray');
            expect(moduleGateRefusal(p, () => true, () => true)).not.toBeNull();
        },
    );

    it.each([
        ['/org/acme-org/crm', 'CRM'],
        ['/org/acme-org/erp', 'ERP'],
        ['/org/acme-org/crm/anything', 'CRM'],
        ['/org/acme-org/%63rm', 'CRM'],
    ])('%s is an organization’s %s page (P01.4), never an API', (p, module) => {
        expect(classifyModulePath(p)).toEqual({ kind: 'org-module', module, orgSlug: 'acme-org', api: false });
    });

    it.each([
        ['/api/org/acme-org/crm', 'CRM'],
        ['/api/org/acme-org/erp/x', 'ERP'],
        ['/api/org/acme-org/crm/rule-templates/t1', 'CRM'],
        ['/api/org/acme-org/%63rm', 'CRM'],
    ])('%s is an organization’s %s API (P11.3b), judged as its pages are', (p, module) => {
        expect(classifyModulePath(p)).toEqual({ kind: 'org-module', module, orgSlug: 'acme-org', api: true });
        expect(moduleGateRefusal(p, () => true, () => true)).toBeNull();
        // The workspaces' answer never admits it: only the organization's does.
        expect(moduleGateRefusal(p, () => true)).toEqual(expect.objectContaining({ kind: 'org-module', api: true }));
    });

    it('admits an organization’s module page only on the organization’s own answer, asked of its own module', () => {
        const asked: string[] = [];
        const orgHolds = (m: string, slug: string) => {
            asked.push(`${m}@${slug}`);
            return m === 'ERP';
        };
        expect(moduleGateRefusal('/org/acme-org/erp', () => true, orgHolds)).toBeNull();
        expect(moduleGateRefusal('/org/acme-org/crm', () => true, orgHolds)).toEqual(
            expect.objectContaining({ kind: 'org-module', module: 'CRM', orgSlug: 'acme-org' }),
        );
        expect(asked).toEqual(['ERP@acme-org', 'CRM@acme-org']);
        // A caller that does not ask the organization refuses every such page,
        // whatever the workspaces hold.
        expect(moduleGateRefusal('/org/acme-org/erp', () => true)).not.toBeNull();
    });

    it('reads which module an organization page is under, and nothing else', () => {
        expect(orgModuleOfPathname('/org/acme-org/crm?x=1')).toBe('CRM');
        expect(orgModuleOfPathname('/org/acme-org/tenants')).toBeNull();
        expect(orgModuleOfPathname('/t/acme/crm')).toBeNull();
        expect(orgModuleOfPathname('/api/org/acme-org/crm')).toBeNull();
        expect(orgModuleOfPathname(null)).toBeNull();
    });

    it.each([
        '/t/acme',
        '/t/acme/dashboard',
        '/t/acme/crmx',
        '/t/acme/controls/crm',
        '/api/t/acme/erpnext',
        '/api/t/acme/risks',
        '/org/acme-org/tenants',
        '/api/health',
        '/login',
        '/crm',
    ])('%s is outside every module', (p) => {
        expect(classifyModulePath(p)).toEqual({ kind: 'outside' });
        expect(moduleGateRefusal(p, () => false)).toBeNull();
    });

    it('asks the holder only about the path’s own module and workspace', () => {
        const asked: string[] = [];
        moduleGateRefusal('/t/acme/erp/x', (m, slug) => {
            asked.push(`${m}@${slug}`);
            return false;
        });
        expect(asked).toEqual(['ERP@acme']);
    });

    it('registers exactly CRM, ERP and PM as granted modules', () => {
        expect([...GRANTED_MODULES].sort()).toEqual(['CRM', 'ERP', 'PM']);
    });
});

describe('2. the release flag', () => {
    it('reads an allowlist as trimmed, lower-cased slugs, and unset as nobody', () => {
        expect([...moduleTenantAllowlist(' Acme , ,beta ')].sort()).toEqual(['acme', 'beta']);
        expect(moduleTenantAllowlist(undefined).size).toBe(0);
        expect(moduleTenantAllowlist('').size).toBe(0);
    });

    it('admits nothing while the deployment names nobody', () => {
        setAllowlists(undefined, undefined);
        expect(moduleFlagAdmits('CRM', 'acme')).toBe(false);
        expect(moduleFlagAdmits('ERP', 'acme')).toBe(false);
    });

    it('admits each module only for the slugs its own list names', () => {
        setAllowlists('acme', 'beta');
        expect(moduleFlagAdmits('CRM', 'acme')).toBe(true);
        expect(moduleFlagAdmits('ERP', 'acme')).toBe(false);
        expect(moduleFlagAdmits('ERP', 'beta')).toBe(true);
        expect(moduleFlagAdmits('CRM', 'ACME')).toBe(true);
        expect(moduleFlagAdmits('CRM', '')).toBe(false);
        expect(moduleFlagAdmits('CRM', null)).toBe(false);
    });

    it('is read in one place: no other file under src/ names either variable', () => {
        const readers = repoRelativeFiles()
            .filter((f) => f.startsWith('src/') && /\.(ts|tsx|js|jsx|mjs)$/.test(f))
            .filter((f) => ENV_KEYS.some((k) => codeOf(fs.readFileSync(path.join(ROOT, f), 'utf8')).includes(k)))
            .sort();
        expect(readers).toEqual(['src/env.ts', 'src/lib/modules/tenant-modules.ts']);
    });
});

describe('3. the real edge middleware', () => {
    const TOKEN = {
        sub: 'user-1',
        userId: 'user-1',
        role: 'OWNER',
        mfaPending: false,
        tenantId: 'tenant-1',
        tenantSlug: 'acme',
        memberships: [
            { slug: 'acme', role: 'OWNER', tenantId: 'tenant-1' },
            { slug: 'firm', role: 'OWNER', tenantId: 'tenant-2', edition: 'AUDIT' },
            { slug: 'beta', role: 'READER', tenantId: 'tenant-3', edition: 'COMPLIANCE' },
        ],
        orgMemberships: [{ slug: 'acme-org', role: 'ORG_ADMIN' }],
    };

    async function atEdge(pathname: string, method = 'GET', headers: Record<string, string> = {}) {
        mockGetToken.mockResolvedValue(TOKEN);
        const req = new NextRequest(`http://localhost:3000${pathname}`, {
            method,
            headers: new Headers({ 'sec-fetch-site': 'same-origin', ...headers }),
        });
        return middleware(req, {} as NextFetchEvent);
    }

    const MODULE_PATHS = ['crm', 'crm/accounts', 'erp', 'erp/accounting'];

    it.each(['acme', 'firm', 'beta'])(
        'refuses every module API path to %s, a workspace without a grant, as a 404',
        async (slug) => {
            for (const p of MODULE_PATHS) {
                for (const method of ['GET', 'POST', 'DELETE']) {
                    const res = await atEdge(`/api/t/${slug}/${p}`, method);
                    expect({ p, method, status: res.status }).toEqual({ p, method, status: 404 });
                }
            }
        },
    );

    it.each(['acme', 'firm', 'beta'])('sends every module page of %s back to its dashboard', async (slug) => {
        for (const p of MODULE_PATHS) {
            const res = await atEdge(`/t/${slug}/${p}`);
            expect({ p, status: res.status, location: res.headers.get('location') }).toEqual({
                p,
                status: 303,
                location: `http://localhost:3000/t/${slug}/dashboard`,
            });
        }
    });

    it('admits a module path to the workspace its list names, and to no other', async () => {
        setAllowlists('acme', 'acme');
        for (const p of MODULE_PATHS) {
            expect((await atEdge(`/api/t/acme/${p}`)).status).toBe(200);
            expect((await atEdge(`/api/t/beta/${p}`)).status).toBe(404);
        }
    });

    it('a grant never widens the edition: an audit firm named in the list is still refused by the edition', async () => {
        setAllowlists('firm', 'firm');
        const res = await atEdge('/api/t/firm/crm/accounts');
        expect(res.status).toBe(403);
        expect(await res.json()).toEqual({ error: 'not_in_edition' });
    });

    it('refuses a module root outside the workspace and organization trees even to a granted workspace', async () => {
        setAllowlists('acme', 'acme');
        expect((await atEdge('/api/crm/accounts')).status).toBe(404);
        expect((await atEdge('/api/erp/journals')).status).toBe(404);
    });

    it('answers an organization’s module API 404 while no workspace anywhere holds the module (P11.3b)', async () => {
        setAllowlists(undefined, undefined);
        for (const p of ['/api/org/acme-org/crm/rule-templates', '/api/org/acme-org/erp']) {
            const res = await atEdge(p);
            expect({ p, status: res.status }).toEqual({ p, status: 404 });
        }
        // Once a workspace holds it, the route's own organization gate decides.
        setAllowlists('acme', undefined);
        expect((await atEdge('/api/org/acme-org/crm/rule-templates')).status).toBe(200);
        expect((await atEdge('/api/org/acme-org/erp')).status).toBe(404);
    });

    it('sends an organization’s module page home while no workspace anywhere holds the module (P01.4)', async () => {
        setAllowlists(undefined, undefined);
        for (const p of ['/org/acme-org/crm', '/org/acme-org/erp']) {
            const res = await atEdge(p);
            expect({ p, status: res.status, location: res.headers.get('location') }).toEqual({
                p,
                status: 303,
                location: 'http://localhost:3000/org/acme-org',
            });
        }
    });

    it('leaves an organization’s module page to its layout once some workspace holds the module', async () => {
        setAllowlists('acme', undefined);
        expect((await atEdge('/org/acme-org/crm')).status).toBe(200);
        expect((await atEdge('/org/acme-org/erp')).status).toBe(303);
    });

    it('leaves every other path to the gates behind it', async () => {
        for (const p of ['/api/t/acme/controls', '/t/acme/dashboard', '/api/t/beta/risks']) {
            expect({ p, status: (await atEdge(p)).status }).toEqual({ p, status: 200 });
        }
    });

    it('holds a module’s admin console section like its root (U24, P04.2b)', async () => {
        // Without the grant: a 404 for the API, the dashboard for the page,
        // even for the OWNER, whom the edge admits to every other admin path.
        for (const p of ['admin/crm/pipelines', 'admin/crm/stages/st-1/retire']) {
            for (const method of ['GET', 'POST', 'PUT', 'PATCH']) {
                expect({ p, method, status: (await atEdge(`/api/t/acme/${p}`, method)).status }).toEqual({ p, method, status: 404 });
            }
        }
        const page = await atEdge('/t/acme/admin/crm');
        expect({ status: page.status, location: page.headers.get('location') }).toEqual({
            status: 303,
            location: 'http://localhost:3000/t/acme/dashboard',
        });
        expect((await atEdge('/api/t/acme/admin/members')).status).toBe(200);
        // With it, the section reaches the admin gates behind: the OWNER
        // passes, a READER is refused by the console's own role gate.
        setAllowlists('acme,beta', undefined);
        expect((await atEdge('/api/t/acme/admin/crm/pipelines', 'POST')).status).toBe(200);
        expect((await atEdge('/api/t/beta/admin/crm/pipelines', 'POST')).status).toBe(403);
        expect((await atEdge('/api/t/acme/admin/erp/periods')).status).toBe(404);
    });

    it('does not judge an API key at the edge: the key’s context builder does', async () => {
        const res = await atEdge('/api/t/acme/crm/accounts', 'GET', { authorization: 'Bearer iflk_test_key' });
        expect(res.status).toBe(200);
    });
});

describe('4. the server half', () => {
    const request = (p: string) => new NextRequest(`http://localhost:3000${p}`);
    const ws = (slug: string) => ({ id: `t-${slug}`, slug, organizationId: 'org-1' });

    it('refuses a module path the context’s workspace does not hold, as a 404 naming the reason', async () => {
        await expect(assertModuleAdmitsRequest(ws('acme'), request('/api/t/acme/crm/accounts'))).rejects.toMatchObject({
            status: 404,
            details: { reason: MODULE_NOT_GRANTED },
        });
    });

    it('admits it once the workspace holds the module', async () => {
        setAllowlists('acme', undefined);
        await expect(assertModuleAdmitsRequest(ws('acme'), request('/api/t/acme/crm/accounts'))).resolves.toBeUndefined();
        await expect(assertModuleAdmitsRequest(ws('acme'), request('/api/t/acme/erp/x'))).rejects.toMatchObject({ status: 404 });
    });

    it('never opens one workspace’s module with another workspace’s grant', async () => {
        setAllowlists('acme,beta', 'acme,beta');
        // A key or a session for `beta`, at a path naming `acme`.
        await expect(assertModuleAdmitsRequest(ws('beta'), request('/api/t/acme/crm/accounts'))).rejects.toMatchObject({ status: 404 });
        // A flat module root, whatever the context holds.
        await expect(assertModuleAdmitsRequest(ws('acme'), request('/api/crm/accounts'))).rejects.toMatchObject({ status: 404 });
    });

    it('refuses a module’s admin console section the workspace does not hold, and admits it once held (P04.2b)', async () => {
        await expect(assertModuleAdmitsRequest(ws('acme'), request('/api/t/acme/admin/crm/pipelines'))).rejects.toMatchObject({
            status: 404,
            details: { reason: MODULE_NOT_GRANTED },
        });
        setAllowlists('acme', undefined);
        await expect(assertModuleAdmitsRequest(ws('acme'), request('/api/t/acme/admin/crm/pipelines'))).resolves.toBeUndefined();
        await expect(assertModuleAdmitsRequest(ws('beta'), request('/api/t/acme/admin/crm/pipelines'))).rejects.toMatchObject({ status: 404 });
    });

    it('has nothing to say about other paths, or about a server component with no request', async () => {
        await expect(assertModuleAdmitsRequest(ws('acme'), request('/api/t/acme/controls'))).resolves.toBeUndefined();
        await expect(assertModuleAdmitsRequest(ws('acme'), undefined)).resolves.toBeUndefined();
        expect(moduleRefusalFor('/t/acme/risks')).toBeNull();
    });
});

describe('5. every server placement asks the gate before the edition', () => {
    const read = (rel: string) => codeOf(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
    const order = (body: string, first: string, second: string) => {
        const a = body.indexOf(first);
        const b = body.indexOf(second);
        return { asksGate: a >= 0, asksEdition: b >= 0, gateFirst: a >= 0 && b >= 0 && a < b };
    };
    const BOTH = { asksGate: true, asksEdition: true, gateFirst: true };

    it.each(['getTenantCtx', 'getLegacyCtx', 'tryApiKeyAuth'])('%s', (fn) => {
        const body = functionBodyOf(read('src/app-layer/context.ts'), fn);
        expect(order(body, 'assertModuleAdmitsRequest(', 'assertEditionAdmitsRequest(')).toEqual(BOTH);
    });

    it('the edge middleware', () => {
        const body = functionBodyOf(read('src/middleware.ts'), 'authMiddleware');
        expect(order(body, 'moduleRefusalFor(pathname)', 'editionRefusalSlug(pathname')).toEqual(BOTH);
        // A workspace module path is refused after the confined-role gates, so
        // an External auditor and a Client meet their own refusal first, and
        // still before the edition gate.
        expect(order(body, "moduleRefusal?.kind === 'module'", 'editionRefusalSlug(pathname')).toEqual(BOTH);
        expect(order(body, 'clientRefusalSlug(pathname', "moduleRefusal?.kind === 'module'")).toEqual(BOTH);
        // The explicit module policy (P02.1b) after the module gate, before the edition.
        expect(order(body, "moduleRefusal?.kind === 'module'", 'modulePolicyRefusalSlug(pathname')).toEqual(BOTH);
        expect(order(body, 'modulePolicyRefusalSlug(pathname', 'editionRefusalSlug(pathname')).toEqual(BOTH);
    });

    it('the (app) layout', () => {
        const body = functionBodyOf(read('src/app/t/[tenantSlug]/(app)/layout.tsx'), 'AppLayout');
        expect(order(body, 'moduleRefusalFor(pathname)', 'editionAdmitsPage(edition, pathname)')).toEqual(BOTH);
        expect(order(body, 'moduleRefusalFor(pathname)', 'explicitPolicyRefusesPage(')).toEqual(BOTH);
        expect(order(body, 'explicitPolicyRefusesPage(', 'editionAdmitsPage(edition, pathname)')).toEqual(BOTH);
    });
});
