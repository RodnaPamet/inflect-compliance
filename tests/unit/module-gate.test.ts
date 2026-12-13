/**
 * The module gate (Inflect Business P01.1, decision D3 of
 * docs/inflect-business/module-contracts.md).
 *
 * CRM and ERP are reached only by grant, in every edition, and the gate is
 * asked before the edition because the Compliance edition admits every tenant
 * path. Held here:
 *   1. which paths need a grant, including the spellings that try to hide one;
 *   2. the grant source until P02: the deployment's allowlist, read in one place;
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
import {
    assertModuleAdmitsRequest,
    moduleRefusalFor,
    tenantGrantedModules,
    tenantHoldsModule,
} from '@/lib/modules/tenant-modules';
import { codeOf, functionBodyOf } from '../helpers/source-blocks';
import { repoRelativeFiles } from '../helpers/repo-files';

const mockGetToken = getToken as jest.Mock;
const ROOT = path.resolve(__dirname, '../..');

const ENV_KEYS = ['MODULE_PREVIEW_CRM_TENANTS', 'MODULE_PREVIEW_ERP_TENANTS'] as const;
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
        // Case and encoding never hide a root.
        ['/t/acme/CRM/accounts', 'CRM', false],
        ['/t/acme/%63rm/accounts', 'CRM', false],
        ['/api/t/acme/%45RP', 'ERP', true],
        // Nor do empty segments.
        ['/t/acme//crm', 'CRM', false],
        ['/t/acme/crm/', 'CRM', false],
    ])('%s is a %s path', (p, module, api) => {
        expect(classifyModulePath(p)).toEqual({ kind: 'module', module, tenantSlug: 'acme', api });
    });

    it.each([
        '/t/acme/%2e%2e/crm',
        '/t/acme/.',
        '/t/acme/evidence/%E0%A4%A',
        '/api/t/acme/controls/%2E%2E',
        '/org/acme-org/%zz',
    ])('%s cannot be read and is refused', (p) => {
        expect(classifyModulePath(p).kind).toBe('unreadable');
    });

    it.each(['/api/crm', '/api/erp/journals', '/api/org/acme-org/crm', '/api/org/acme-org/erp/x', '/api/%63rm'])(
        '%s is a module root outside the workspace tree, refused for everybody',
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

    it('registers exactly CRM and ERP as granted modules', () => {
        expect([...GRANTED_MODULES].sort()).toEqual(['CRM', 'ERP']);
    });
});

describe('2. the grant source until P02', () => {
    it('reads an allowlist as trimmed, lower-cased slugs, and unset as nobody', () => {
        expect([...moduleTenantAllowlist(' Acme , ,beta ')].sort()).toEqual(['acme', 'beta']);
        expect(moduleTenantAllowlist(undefined).size).toBe(0);
        expect(moduleTenantAllowlist('').size).toBe(0);
    });

    it('holds nothing while the deployment names nobody', () => {
        setAllowlists(undefined, undefined);
        expect(tenantGrantedModules('acme')).toEqual([]);
    });

    it('holds each module only for the slugs its own list names', () => {
        setAllowlists('acme', 'beta');
        expect(tenantGrantedModules('acme')).toEqual(['CRM']);
        expect(tenantGrantedModules('beta')).toEqual(['ERP']);
        expect(tenantGrantedModules('ACME')).toEqual(['CRM']);
        expect(tenantHoldsModule('CRM', '')).toBe(false);
        expect(tenantHoldsModule('CRM', null)).toBe(false);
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

    it('refuses a module root outside the workspace tree even to a granted workspace', async () => {
        setAllowlists('acme', 'acme');
        expect((await atEdge('/api/crm/accounts')).status).toBe(404);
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

    it('does not judge an API key at the edge: the key’s context builder does', async () => {
        const res = await atEdge('/api/t/acme/crm/accounts', 'GET', { authorization: 'Bearer iflk_test_key' });
        expect(res.status).toBe(200);
    });
});

describe('4. the server half', () => {
    const request = (p: string) => new NextRequest(`http://localhost:3000${p}`);

    it('refuses a module path the context’s workspace does not hold, as a 404 naming the reason', () => {
        let thrown: unknown;
        try {
            assertModuleAdmitsRequest('acme', request('/api/t/acme/crm/accounts'));
        } catch (err) {
            thrown = err;
        }
        expect(thrown).toMatchObject({ status: 404, details: { reason: MODULE_NOT_GRANTED } });
    });

    it('admits it once the workspace holds the module', () => {
        setAllowlists('acme', undefined);
        expect(() => assertModuleAdmitsRequest('acme', request('/api/t/acme/crm/accounts'))).not.toThrow();
        expect(() => assertModuleAdmitsRequest('acme', request('/api/t/acme/erp/x'))).toThrow();
    });

    it('never opens one workspace’s module with another workspace’s grant', () => {
        setAllowlists('acme', 'acme');
        // A key or a session for `beta`, at a path naming `acme`.
        expect(() => assertModuleAdmitsRequest('beta', request('/api/t/acme/crm/accounts'))).toThrow();
        // A flat module root, whatever the context holds.
        expect(() => assertModuleAdmitsRequest('acme', request('/api/crm/accounts'))).toThrow();
    });

    it('has nothing to say about other paths, or about a server component with no request', () => {
        expect(() => assertModuleAdmitsRequest('acme', request('/api/t/acme/controls'))).not.toThrow();
        expect(() => assertModuleAdmitsRequest('acme', undefined)).not.toThrow();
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
    });

    it('the (app) layout', () => {
        const body = functionBodyOf(read('src/app/t/[tenantSlug]/(app)/layout.tsx'), 'AppLayout');
        expect(order(body, 'moduleRefusalFor(pathname)', 'editionAdmitsPage(edition, pathname)')).toEqual(BOTH);
    });
});
