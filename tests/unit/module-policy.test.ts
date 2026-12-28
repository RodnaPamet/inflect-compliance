/**
 * Inflect Business P02.1b — the explicit module policy's allowlists and path
 * rules (`src/lib/modules/policy.ts`, decision D2).
 *
 * Each allowlist is held EQUAL to the roots the ownership map gives to
 * PLATFORM, read from `docs/inflect-business/ownership-map.json`. So a new
 * Platform root fails here until somebody decides it in the policy, and a
 * root the map gives to GRC or Audit can never be listed: listing one is the
 * way a CRM-only workspace would inherit GRC.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { readOwnershipMap, routePopulation, routeTemplateId } from '../helpers/module-ownership';
import {
    EXPLICIT_ADMIN_API_ROOTS,
    EXPLICIT_ADMIN_PAGE_ROOTS,
    EXPLICIT_API_ROOTS,
    EXPLICIT_FLAT_API_FAMILIES,
    EXPLICIT_FLAT_API_ROOTS,
    EXPLICIT_PAGE_FAMILIES,
    EXPLICIT_PAGE_ROOTS,
    MODULE_FLAT_API_PATHS,
    coerceModulePolicy,
    explicitPolicyAdmitsFlatApiPath,
    explicitPolicyAdmitsPath,
    explicitPolicyAdmitsTenantPath,
    explicitPolicyHome,
    modulePolicyRefusalSlug,
} from '@/lib/modules/policy';

const map = readOwnershipMap();

/** The map's Platform keys for one surface, without the `<surface>:` prefix. */
function platformKeys(surface: string): string[] {
    return Object.entries(map.routes)
        .filter(([key, entry]) => key.startsWith(`${surface}:`) && entry.owner === 'PLATFORM')
        .map(([key]) => key.slice(surface.length + 1));
}

const sorted = (xs: readonly string[]) => [...new Set(xs)].sort();

describe('the explicit allowlists equal the ownership map', () => {
    it('tenant page roots', () => {
        const roots = platformKeys('page').map((k) => k.split('/')[0]);
        expect(sorted(EXPLICIT_PAGE_ROOTS)).toEqual(sorted(roots));
    });

    it('admin page sections', () => {
        const sections = platformKeys('page')
            .filter((k) => k.startsWith('admin/'))
            .map((k) => k.slice('admin/'.length));
        expect(sorted(EXPLICIT_ADMIN_PAGE_ROOTS)).toEqual(sorted(sections));
    });

    it("Platform pages under a GRC root, by their first two segments: the map's overrides, whole", () => {
        const pages = routePopulation().filter((r) => r.surface === 'page');
        const familyOf = (template: string) => template.split('/').slice(0, 2).join('/');
        const overridden = pages.filter((r) => map.routeOverrides[routeTemplateId(r)]?.owner === 'PLATFORM').map((r) => r.template);
        const listed = Object.entries(EXPLICIT_PAGE_FAMILIES).flatMap(([root, seconds]) => seconds.map((s) => `${root}/${s}`));
        expect(listed.length).toBeGreaterThan(0);
        expect(sorted(listed)).toEqual(sorted(overridden.map(familyOf)));
        // The policy admits everything below a listed pair, so the map gives
        // all of it to Platform; and a root whole in one list is in no other.
        const under = pages.filter((r) => listed.includes(familyOf(r.template))).map((r) => r.template);
        expect(sorted(under)).toEqual(sorted(overridden));
        expect(Object.keys(EXPLICIT_PAGE_FAMILIES).filter((root) => EXPLICIT_PAGE_ROOTS.includes(root))).toEqual([]);
    });

    it('a page that only sends its reader on sends them to a page explicit mode admits (#6796)', () => {
        const sends: Array<[string, string]> = [];
        for (const route of routePopulation().filter((r) => r.surface === 'page')) {
            if (!explicitPolicyAdmitsTenantPath(route.url)) continue;
            const source = fs.readFileSync(path.join(process.cwd(), route.rel), 'utf8');
            for (const [, to] of source.matchAll(/\bredirect\(`\/t\/\$\{tenantSlug\}(\/[^`?#]*)/g)) {
                sends.push([route.template, to.replace(/\$\{[^}]+\}/g, 'x')]);
            }
        }
        expect(sends.map(([page]) => page)).toEqual(expect.arrayContaining(['agent-proposals', 'agent-runs']));
        expect(sends.filter(([, to]) => !explicitPolicyAdmitsTenantPath(`/t/acme${to}`))).toEqual([]);
    });

    it('tenant API roots, admin by its sections', () => {
        const roots = platformKeys('api').map((k) => k.split('/')[0]);
        expect(sorted(EXPLICIT_API_ROOTS)).toEqual(sorted(roots));
    });

    it('admin API sections', () => {
        const sections = platformKeys('api')
            .filter((k) => k.startsWith('admin/'))
            .map((k) => k.slice('admin/'.length));
        expect(sorted(EXPLICIT_ADMIN_API_ROOTS)).toEqual(sorted(sections));
    });

    it('flat API roots and two-segment families', () => {
        const keys = platformKeys('flat');
        const families = new Set(Object.keys(EXPLICIT_FLAT_API_FAMILIES));
        // A family is keyed by two segments in the map for every route under it.
        for (const family of families) {
            const underFamily = Object.keys(map.routes).filter((k) => k.startsWith(`flat:${family}`));
            expect(underFamily.every((k) => k.startsWith(`flat:${family}/`))).toBe(true);
        }
        expect(sorted(EXPLICIT_FLAT_API_ROOTS)).toEqual(sorted(keys.filter((k) => !k.includes('/'))));
        const pairs = Object.entries(EXPLICIT_FLAT_API_FAMILIES).flatMap(([f, seconds]) => seconds.map((s) => `${f}/${s}`));
        expect(sorted(pairs)).toEqual(sorted(keys.filter((k) => k.includes('/'))));
    });

    it("a module's own flat paths: each a module's in the map, admitted whole and nothing beside it", () => {
        const owners = MODULE_FLAT_API_PATHS.map((p) => map.routes[`flat:${p.split('/')[0]}`]?.owner);
        expect(owners).toEqual(['PM', 'PM', 'PM']);
        expect(MODULE_FLAT_API_PATHS.filter((p) => !explicitPolicyAdmitsFlatApiPath(`/api/${p}`))).toEqual([]);
        expect(MODULE_FLAT_API_PATHS.filter((p) => explicitPolicyAdmitsFlatApiPath(`/api/${p}/more`) || explicitPolicyAdmitsFlatApiPath(`/api/${p.split('/')[0]}`))).toEqual([]);
    });

    it('lists no module root and no reserved root', () => {
        const reserved = Object.keys(map.reservedRoots);
        for (const list of [EXPLICIT_PAGE_ROOTS, EXPLICIT_API_ROOTS, EXPLICIT_FLAT_API_ROOTS]) {
            expect(list.filter((r) => reserved.includes(r))).toEqual([]);
        }
    });
});

describe('coerceModulePolicy', () => {
    it.each([
        [null, 'LEGACY'],
        [undefined, 'LEGACY'],
        ['LEGACY', 'LEGACY'],
        ['EXPLICIT', 'EXPLICIT'],
        ['SOMETHING_NEW', 'EXPLICIT'],
        ['', 'EXPLICIT'],
    ])('%p is %s', (value, mode) => {
        expect(coerceModulePolicy(value)).toBe(mode);
    });
});

describe('explicitPolicyAdmitsTenantPath', () => {
    it.each([
        ['/t/acme', true],
        ['/t/acme/', true],
        ['/t/acme/tasks', true],
        ['/t/acme/tasks/abc', true],
        ['/t/acme/admin', true],
        ['/t/acme/admin/members', true],
        ['/t/acme/admin/modules', true],
        ['/t/acme/crm/accounts', true], // the module gate decides it
        ['/t/acme/erp', true],
        ['/t/acme/dashboard', false],
        ['/t/acme/controls', false],
        ['/t/acme/audits', false],
        ['/t/acme/client', false],
        ['/t/acme/external-audit', false],
        ['/t/acme/admin/agents', false],
        // The proposal queue and the runs, under a root that stays GRC's.
        ['/t/acme/agents', false],
        ['/t/acme/agents/', false],
        ['/t/acme/agents/proposals', true],
        ['/t/acme/agents/runs', true],
        ['/t/acme/agents/runs/r1', true],
        ['/t/acme/agents/ask', false],
        ['/t/acme/agents/agent-1', false],
        ['/api/t/acme/agents', false],
        ['/api/t/acme/agents/runs', false],
        ['/t/acme/admin/trust-center', false],
        ['/t/acme/admin/not-a-section', false],
        ['/api/t/acme', false],
        ['/api/t/acme/', false],
        ['/api/t/acme/tasks', true],
        ['/api/t/acme/admin', false],
        ['/api/t/acme/admin/members', true],
        ['/api/t/acme/admin/agents', false],
        ['/api/t/acme/admin/client-people', false],
        ['/api/t/acme/controls', false],
        ['/api/t/acme/crm/accounts', true],
        // A module's admin console section (U24, P04.2b): the module gate decides it.
        ['/t/acme/admin/crm', true],
        ['/t/acme/admin/crm-pipelines', true],
        ['/api/t/acme/admin/crm/pipelines', true],
        ['/api/t/acme/admin/erp/periods', true],
        ['/api/t/acme/admin/crmish', false],
        ['/t/acme/tasks/../controls', false],
        ['/t/acme//tasks', false],
        ['/t/acme/%74asks', false],
        ['/t/acme/tasks\\x', false],
        ['/t/acme/./tasks', false],
        ['/org/acme', false],
    ])('%s → %s', (pathname, admitted) => {
        expect(explicitPolicyAdmitsTenantPath(pathname)).toBe(admitted);
    });
});

describe('explicitPolicyAdmitsFlatApiPath and explicitPolicyAdmitsPath', () => {
    it.each([
        ['/api/tasks', true],
        ['/api/account/profile', true],
        ['/api/org/acme/modules', true],
        ['/api/integrations/calendar/feed', true],
        ['/api/integrations/webhooks/github', true],
        ['/api/integrations/sharepoint/x', false],
        ['/api/integrations', false],
        ['/api/controls', false],
        ['/api', false],
        ['/api/%2e%2e/tasks', false],
        ['/tasks', false],
    ])('flat %s → %s', (pathname, admitted) => {
        expect(explicitPolicyAdmitsFlatApiPath(pathname)).toBe(admitted);
    });

    it('routes a tenant path to the tenant rule and anything else to the flat rule', () => {
        expect(explicitPolicyAdmitsPath('/api/t/acme/tasks')).toBe(true);
        expect(explicitPolicyAdmitsPath('/api/t/acme/controls')).toBe(false);
        expect(explicitPolicyAdmitsPath('/api/tasks')).toBe(true);
        expect(explicitPolicyAdmitsPath('/api/controls')).toBe(false);
    });
});

describe('the edge question', () => {
    const explicit = [{ slug: 'acme', modules: 'EXPLICIT' }, { slug: 'old' }];

    it('refuses a GRC path in an explicit workspace, by its own slug', () => {
        expect(modulePolicyRefusalSlug('/t/acme/controls', explicit)).toBe('acme');
        expect(modulePolicyRefusalSlug('/api/t/acme/risks', explicit)).toBe('acme');
    });

    it('says nothing of a Platform path, a module path, a legacy workspace or a capped claim', () => {
        expect(modulePolicyRefusalSlug('/t/acme/tasks', explicit)).toBeNull();
        expect(modulePolicyRefusalSlug('/t/acme/crm/accounts', explicit)).toBeNull();
        expect(modulePolicyRefusalSlug('/t/old/controls', explicit)).toBeNull();
        expect(modulePolicyRefusalSlug('/t/missing/controls', explicit)).toBeNull();
        expect(modulePolicyRefusalSlug('/t/acme/controls', null)).toBeNull();
        expect(modulePolicyRefusalSlug('/api/controls', explicit)).toBeNull();
    });

    it('reads an unknown claimed value as explicit', () => {
        expect(modulePolicyRefusalSlug('/t/acme/controls', [{ slug: 'acme', modules: 'SOMETHING' }])).toBe('acme');
    });

    it('sends a refused page to the workspace tasks, which the policy admits', () => {
        expect(explicitPolicyHome('acme')).toBe('/t/acme/tasks');
        expect(explicitPolicyAdmitsTenantPath(explicitPolicyHome('acme'))).toBe(true);
    });
});
