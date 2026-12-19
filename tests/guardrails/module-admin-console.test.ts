/**
 * One admin console for every module (Inflect Business, U24).
 *
 * WHY THIS EXISTS
 * ───────────────
 * Owner decision, 2026-12-13 (U24): one admin console. Platform settings
 * (members, roles, sign-in, keys, security, notifications, integrations,
 * billing, AI) span every module; each module adds its settings as a section
 * of that console, declared in its manifest. The way that decision dies is a
 * module shipping `crm/settings` because it is closer to the module's pages:
 * from then on an owner configures the workspace in two places, and a module
 * settings API outside `/api/t/:slug/admin/**` also misses the edge's admin
 * gate, which admits that subtree by the membership's built-in role before
 * any handler runs.
 *
 * So, held here:
 *
 *   1. The console and the Platform settings roots U24 names are PLATFORM in
 *      the ownership map, so a workspace holding only CRM or only ERP reaches
 *      them. The list is the decision; a root that leaves it, or leaves the
 *      map, fails.
 *   2. A module's settings live inside the console, as `admin/crm…` or
 *      `admin/erp…` (whose ownership `module-route-placement` already ties to
 *      the module), never as a settings, admin or configuration segment under
 *      the module's own pages or API.
 *   3. And directly there: the module segment comes right after `admin`. A
 *      section nested under another console root inherits that root's route
 *      rule by prefix, and `admin/modules` (the module switches) is OWNER-only,
 *      so `admin/modules/crm` would gate day-to-day CRM settings at the tenant
 *      lifecycle tier.
 *   4. The organization's module grants (U26: granted per organization, with a
 *      per-workspace opt-out; built in P02) are PLATFORM when they land.
 *
 * Which sections a given workspace shows (its grants and keys) is P02's.
 */
import { readOwnershipMap, routePopulation, type RouteOnDisk } from '../helpers/module-ownership';
import { mapRouteOwner, moduleOfPath } from '../helpers/module-boundaries';

/** The console and the settings U24 makes Platform's, by map route id. */
const ADMIN_PLATFORM_ROOTS = [
    'page:admin',
    'flat:admin',
    // Members, roles and invitations
    'page:admin/members',
    'api:admin/members',
    'page:admin/roles',
    'api:admin/roles',
    'page:admin/rbac',
    'api:admin/invites',
    // Sign-in
    'page:admin/sso',
    'page:admin/scim',
    'api:admin/scim',
    'page:admin/entra',
    'api:admin/entra-entitlement',
    // Keys and security
    'page:admin/api-keys',
    'api:admin/api-keys',
    'page:admin/security',
    'api:admin/security-settings',
    'api:admin/sessions',
    // Notifications, integrations, billing and workspace settings
    'page:admin/notifications',
    'page:admin/integrations',
    'api:admin/integrations',
    'page:admin/billing',
    'api:admin/settings',
    'api:admin/workspace-language',
    // A module's records, exported by the workspace owner after its term (P12.2a)
    'api:admin/module-exports',
    // Agents' use of each module, on the AI features page (P12.3c; U25)
    'api:admin/module-agent-usage',
    'page:admin/modules',
    'page:admin/audit-log',
    'page:admin/privacy',
    'page:admin/dsar-requests',
    'api:admin/dsar-requests',
    // AI (the agentic engine's settings; module-agent-engine holds the rest)
    'page:admin/ai-features',
    'api:admin/ai-features',
    'api:admin/agent-driver',
    'api:admin/managed-agents',
    'api:admin/hosted-managed-agents',
    'api:admin/flue-wiring',
] as const;

/**
 * Organization roots that hold the module grants once P02 builds them (U26).
 * Neither is on disk today; the map gains each when it lands, as PLATFORM.
 */
const ORG_GRANT_ROOTS = ['org-api:modules', 'org-page:modules'] as const;

/** A path segment that makes a page or route a settings surface. */
const SETTINGS_SEGMENT = /^(?:admin|settings|configuration|config|preferences|setup)$/i;
const WORKSPACE_SURFACES = new Set(['page', 'api', 'flat']);

type RouteShape = Pick<RouteOnDisk, 'surface' | 'key' | 'template' | 'rel'>;

/** "a CRM", "an ERP". */
function article(module: string): string {
    return /^[AEIOU]/.test(module) ? `an ${module}` : `a ${module}`;
}

/** Module settings surfaces outside the admin console. */
function settingsOutsideConsole(routes: readonly RouteShape[]): string[] {
    const problems: string[] = [];
    for (const route of routes) {
        const owner = moduleOfPath(route.rel);
        if (owner === null || !WORKSPACE_SURFACES.has(route.surface)) continue;
        if (route.key.split('/')[0] === 'admin') continue;
        const segments = route.template.split('/').filter((s) => !/^\(.*\)$/.test(s));
        const hit = segments.find((s) => SETTINGS_SEGMENT.test(s));
        if (hit !== undefined) {
            problems.push(`${route.rel}: ${article(owner)} "${hit}" surface outside the admin console; make it a section under admin/${owner.toLowerCase()}…`);
        }
    }
    return problems;
}

/** Module sections under the console that are not directly at admin/<module>…. */
function sectionsNestedInConsole(routes: readonly RouteShape[]): string[] {
    const problems: string[] = [];
    for (const route of routes) {
        const owner = moduleOfPath(route.rel);
        if (owner === null || !WORKSPACE_SURFACES.has(route.surface)) continue;
        const segments = route.template.split('/').filter((s) => !/^\(.*\)$/.test(s));
        if (segments[0] !== 'admin') continue;
        const id = owner.toLowerCase();
        const section = (segments[1] ?? '').toLowerCase();
        if (section !== id && !section.startsWith(`${id}-`)) {
            problems.push(
                `${route.rel}: ${article(owner)} section nested under admin/${segments[1]}, whose route rule it would inherit by prefix; put it at admin/${id}…`,
            );
        }
    }
    return problems;
}

const map = readOwnershipMap();
const population = routePopulation();

describe('the admin console and its Platform settings are PLATFORM (U24)', () => {
    it('every listed root is in the map and owned by PLATFORM', () => {
        const wrong = ADMIN_PLATFORM_ROOTS.filter((id) => map.routes[id]?.owner !== 'PLATFORM').map((id) => `${id}: ${map.routes[id]?.owner ?? 'not in the map'}`);
        expect(wrong).toEqual([]);
    });

    it('every page and route under a listed root resolves to PLATFORM', () => {
        const listed = new Set<string>(ADMIN_PLATFORM_ROOTS);
        const routes = population.filter((r) => listed.has(`${r.surface}:${r.key}`));
        expect(routes.length).toBeGreaterThan(60);
        const elsewhere = routes.filter((r) => mapRouteOwner(map, r) !== 'PLATFORM').map((r) => `${r.rel}: ${mapRouteOwner(map, r)}`);
        expect(elsewhere).toEqual([]);
    });

    it("the organization's module grants are PLATFORM when they land (U26)", () => {
        const wrong = ORG_GRANT_ROOTS.filter((id) => id in map.routes && map.routes[id].owner !== 'PLATFORM').map(
            (id) => `${id}: ${map.routes[id].owner}`,
        );
        expect(wrong).toEqual([]);
        const roots = new Set<string>(ORG_GRANT_ROOTS);
        const elsewhere = population
            .filter((r) => roots.has(`${r.surface}:${r.key}`) && mapRouteOwner(map, r) !== 'PLATFORM')
            .map((r) => `${r.rel}: ${mapRouteOwner(map, r)}`);
        expect(elsewhere).toEqual([]);
    });
});

describe("a module's settings are a section of the admin console", () => {
    it('holds of every page and route on disk', () => {
        expect(population.length).toBeGreaterThan(1000);
        expect(settingsOutsideConsole(population)).toEqual([]);
    });

    it('refuses a module settings page or API outside the console, and nothing else', () => {
        const route = (surface: RouteShape['surface'], template: string, rel: string): RouteShape => ({
            surface,
            key: template.startsWith('admin/') ? template.split('/').slice(0, 2).join('/') : template.split('/')[0],
            template,
            rel,
        });
        const fixtures: RouteShape[] = [
            route('page', 'crm/settings', 'src/app/t/[tenantSlug]/(app)/crm/settings/page.tsx'),
            route('api', 'erp/accounting/config', 'src/app/api/t/[tenantSlug]/erp/accounting/config/route.ts'),
            route('page', 'crm/pipelines/admin', 'src/app/t/[tenantSlug]/(app)/crm/pipelines/admin/page.tsx'),
            route('page', 'admin/crm-pipelines', 'src/app/t/[tenantSlug]/(app)/admin/crm-pipelines/page.tsx'),
            route('api', 'admin/erp-accounting/periods', 'src/app/api/t/[tenantSlug]/admin/erp-accounting/periods/route.ts'),
            route('page', 'crm/accounts', 'src/app/t/[tenantSlug]/(app)/crm/accounts/page.tsx'),
            route('page', 'risks/settings', 'src/app/t/[tenantSlug]/(app)/risks/settings/page.tsx'),
        ];
        expect(settingsOutsideConsole(fixtures)).toEqual([
            'src/app/t/[tenantSlug]/(app)/crm/settings/page.tsx: a CRM "settings" surface outside the admin console; make it a section under admin/crm…',
            'src/app/api/t/[tenantSlug]/erp/accounting/config/route.ts: an ERP "config" surface outside the admin console; make it a section under admin/erp…',
            'src/app/t/[tenantSlug]/(app)/crm/pipelines/admin/page.tsx: a CRM "admin" surface outside the admin console; make it a section under admin/crm…',
        ]);
    });

    it('holds that every module section sits directly at admin/<module>…', () => {
        expect(sectionsNestedInConsole(population)).toEqual([]);
    });

    it('refuses a module section nested under another console root, and nothing else', () => {
        const route = (surface: RouteShape['surface'], template: string, rel: string): RouteShape => ({
            surface,
            key: template.split('/').slice(0, 2).join('/'),
            template,
            rel,
        });
        const fixtures: RouteShape[] = [
            route('page', 'admin/modules/crm', 'src/app/t/[tenantSlug]/(app)/admin/modules/crm/page.tsx'),
            route('api', 'admin/integrations/erp-bank-feeds', 'src/app/api/t/[tenantSlug]/admin/integrations/erp-bank-feeds/route.ts'),
            route('page', 'admin/crm', 'src/app/t/[tenantSlug]/(app)/admin/crm/page.tsx'),
            route('api', 'admin/erp-accounting/periods', 'src/app/api/t/[tenantSlug]/admin/erp-accounting/periods/route.ts'),
            route('page', 'admin/members', 'src/app/t/[tenantSlug]/(app)/admin/members/page.tsx'),
            route('page', 'crm/accounts', 'src/app/t/[tenantSlug]/(app)/crm/accounts/page.tsx'),
        ];
        expect(sectionsNestedInConsole(fixtures)).toEqual([
            'src/app/t/[tenantSlug]/(app)/admin/modules/crm/page.tsx: a CRM section nested under admin/modules, whose route rule it would inherit by prefix; put it at admin/crm…',
            'src/app/api/t/[tenantSlug]/admin/integrations/erp-bank-feeds/route.ts: an ERP section nested under admin/integrations, whose route rule it would inherit by prefix; put it at admin/erp…',
        ]);
    });
});
