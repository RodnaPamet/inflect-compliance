/**
 * The module registry (Inflect Business P01.1).
 *
 * Each granted module (CRM, ERP) declares what it owns in its manifest, and
 * this suite holds the manifest equal to the repository in both directions:
 * a page, API route or job cannot land under a module without being
 * registered, a registration cannot name something that does not exist, and
 * nothing of a module may live outside the workspace tree, where the module
 * gate refuses it for everybody, but its organization pages (P01.4), which
 * its manifest names and whose layout asks the organization.
 *
 * It also holds that every module page renders under a layout that asks the
 * gate, and every module API route builds a tenant context (which asks it):
 * a layout is not re-rendered on a client navigation inside it, so the
 * `(app)` layout alone does not hold a module's pages.
 */
import * as fs from 'fs';
import * as path from 'path';
import { JOB_DEFAULTS } from '@/app-layer/jobs/types';
import { PERMISSION_SCHEMA, moduleOfPermissionDomain } from '@/lib/permissions';
import { GRANTED_MODULE_ROOTS, GRANTED_MODULES, classifyModulePath, moduleOfAdminSection, type GrantedModuleId } from '@/lib/modules/gate';
import {
    EDITION_MODULE_MANIFESTS,
    GRANTED_MODULE_MANIFESTS,
    MODULE_ORDER,
    PLATFORM_MANIFEST,
    grantedManifestOfRoot,
} from '@/lib/modules/registry';
import { routePopulation } from '../helpers/module-ownership';
import { codeOf } from '../helpers/source-blocks';

const ROOT = path.resolve(__dirname, '../..');
const population = routePopulation();
const firstSegment = (template: string) => template.split('/')[0];
const read = (rel: string) => codeOf(fs.readFileSync(path.join(ROOT, rel), 'utf8'));

describe.each(GRANTED_MODULES)('%s manifest', (id: GrantedModuleId) => {
    const manifest = GRANTED_MODULE_MANIFESTS[id];
    const under = (surface: string) =>
        population.filter((r) => r.surface === surface && firstSegment(r.template) === manifest.root);

    it('names the root the gate refuses without a grant', () => {
        expect(manifest.id).toBe(id);
        expect(GRANTED_MODULE_ROOTS[manifest.root as keyof typeof GRANTED_MODULE_ROOTS]).toBe(id);
        expect(grantedManifestOfRoot(manifest.root)).toBe(manifest);
    });

    it('registers exactly the pages on disk under its root', () => {
        expect(under('page').map((r) => r.template).sort()).toEqual([...manifest.pages].sort());
    });

    it('registers exactly the API routes on disk under its root', () => {
        expect([...new Set(under('api').map((r) => r.template))].sort()).toEqual([...manifest.apis].sort());
    });

    it('owns nothing outside the workspace tree but its registered organization pages and APIs', () => {
        const outside = population
            .filter((r) => r.surface !== 'page' && r.surface !== 'api')
            .filter((r) => firstSegment(r.template).toLowerCase() === manifest.root);
        const stray = outside.filter((r) => r.surface !== 'org-page' && r.surface !== 'org-api').map((r) => r.rel);
        expect(stray).toEqual([]);
        expect(outside.filter((r) => r.surface === 'org-page').map((r) => r.template).sort()).toEqual(
            [...manifest.orgPages].sort(),
        );
        expect([...new Set(outside.filter((r) => r.surface === 'org-api').map((r) => r.template))].sort()).toEqual(
            [...manifest.orgApis].sort(),
        );
    });

    it('builds an organization context in every organization API route (P11.3b)', () => {
        // The edge refuses the module's organization API where the
        // organization does not hold it; the handler builds the organization
        // context, whose membership read decides the person.
        const ungated = population
            .filter((r) => r.surface === 'org-api' && firstSegment(r.template) === manifest.root)
            .map((r) => r.rel)
            .filter((rel) => !/\b(getOrgCtx|requireOrgPermission)\b/.test(read(rel)));
        expect(ungated).toEqual([]);
    });

    it('opens its organization page on its root, which the organization switcher links to (P01.4)', () => {
        // A module with no page yet (PM until F1) has no organization page either.
        if (manifest.pages.length === 0) {
            expect(manifest.orgPages).toEqual([]);
            return;
        }
        expect(manifest.orgPages).toContain(manifest.root);
    });

    it('renders every organization page under its own layout, which asks the organization', () => {
        if (manifest.orgPages.length === 0) return;
        const layout = `src/app/org/[orgSlug]/(app)/${manifest.root}/layout.tsx`;
        const body = fs.existsSync(path.join(ROOT, layout)) ? read(layout) : '';
        const asks = body.includes(`orgModulePageRefusal(orgSlug, '${id}')`) && body.includes('if (refusal) redirect(refusal);');
        expect({ layout, asks }).toEqual({ layout, asks: true });
    });

    it('opens on its own dashboard, and its rail lists only its own pages', () => {
        if (manifest.pages.length === 0) {
            expect({ home: manifest.home, navigation: manifest.navigation }).toEqual({ home: manifest.root, navigation: [] });
            return;
        }
        expect(manifest.pages).toContain(manifest.home);
        const outside = manifest.navigation.filter((n) => !manifest.pages.includes(n.href)).map((n) => n.href);
        expect(outside).toEqual([]);
        // A count beside an entry (Islestone module A12f) is read from one of the module's own routes.
        const apis: readonly string[] = manifest.apis;
        expect(manifest.navigation.flatMap((n) => (n.count && !apis.includes(n.count.api) ? [n.count.api] : []))).toEqual([]);
    });

    it('links a task reminder only to one of its own static pages (P05.3)', () => {
        // The reminder's link is `/t/<slug>/<taskPage>?task=<id>`, built by the
        // dispatcher from this field, so the link guard cannot read it: this is
        // where it is judged. A page on disk (the test above) and no dynamic segment.
        if (manifest.taskPage === null) return;
        expect(manifest.pages).toContain(manifest.taskPage);
        expect(manifest.taskPage).not.toMatch(/\[/);
    });

    it('registers exactly the background jobs named for it', () => {
        const named = Object.keys(JOB_DEFAULTS).filter((j) => j.startsWith(`${manifest.root}-`)).sort();
        expect(named).toEqual([...manifest.jobs].sort());
    });

    it('names only its own permission keys and search providers', () => {
        // A key is its module's when its domain is (`moduleOfPermissionDomain`,
        // P02.2b: the root, or the root and an underscore).
        const foreignKeys = manifest.permissions.filter(
            (k) => moduleOfPermissionDomain(k.slice(0, k.indexOf('.'))) !== id,
        );
        const foreignSearch = manifest.search.filter((k) => !k.startsWith(`${manifest.root}.`));
        expect([...foreignKeys, ...foreignSearch]).toEqual([]);
    });

    it('declares exactly the permission keys of its own domains (P02.1c, P02.2b)', () => {
        const own = Object.entries(PERMISSION_SCHEMA as Record<string, readonly string[]>)
            .filter(([domain]) => moduleOfPermissionDomain(domain) === id)
            .flatMap(([domain, actions]) => actions.map((a) => `${domain}.${a}`));
        expect([...manifest.permissions].sort()).toEqual(own.sort());
    });

    it('renders every page under its own layout, which asks the gate', () => {
        if (manifest.pages.length === 0) return;
        const layout = `src/app/t/[tenantSlug]/(app)/${manifest.root}/layout.tsx`;
        const body = fs.existsSync(path.join(ROOT, layout)) ? read(layout) : '';
        const asksGate = body.includes(`modulePageRefusalTarget('${id}', tenantSlug, session?.user?.id)`) && body.includes('if (refusal) redirect(refusal);');
        expect({ layout, asksGate }).toEqual({ layout, asksGate: true });
        const elsewhere = under('page')
            .map((r) => r.rel)
            .filter((rel) => !rel.startsWith(`src/app/t/[tenantSlug]/(app)/${manifest.root}/`));
        expect(elsewhere).toEqual([]);
    });

    it('builds a tenant context in every API route, which asks the gate', () => {
        const ungated = under('api')
            .map((r) => r.rel)
            .filter((rel) => !/\b(getTenantCtx|requirePermission|requireAnyPermission)\b/.test(read(rel)));
        expect(ungated).toEqual([]);
    });

    // Its section of the one admin console (U24, P04.2b): `admin/<root>` or
    // `admin/<root>-…`, which the gate classifies as the module's.
    const inAdminSection = (surface: string) =>
        population.filter((r) => {
            const [first, second] = r.template.split('/');
            return r.surface === surface && first === 'admin' && moduleOfAdminSection(second) === id;
        });

    it('registers exactly the admin console section pages and API routes on disk (U24, P04.2b)', () => {
        expect(inAdminSection('page').map((r) => r.template).sort()).toEqual([...manifest.adminPages].sort());
        expect([...new Set(inAdminSection('api').map((r) => r.template))].sort()).toEqual([...manifest.adminApis].sort());
    });

    it('holds every admin console section route behind the gate and its own key', () => {
        for (const r of inAdminSection('api')) {
            const url = `/api/t/acme/${r.template}`;
            expect({ url, path: classifyModulePath(url) }).toEqual({
                url,
                path: { kind: 'module', module: id, tenantSlug: 'acme', api: true, adminSection: true },
            });
        }
        // Every literal key a route asks for is one of the module's own (`crm.…`,
        // or a domain of its root such as `erp_accounting.…`), and it asks for one.
        const ungated = inAdminSection('api')
            .map((r) => r.rel)
            .filter((rel) => {
                const keys = [...read(rel).matchAll(/\brequirePermission(?:<[^(]*>)?\(\s*'([^']+)'/g)].map((m) => m[1]);
                return keys.length === 0 || !keys.every((key) => (manifest.permissions as readonly string[]).includes(key));
            });
        expect(ungated).toEqual([]);
    });

    it('renders every admin console section page under a layout that asks the gate', () => {
        if (manifest.adminPages.length === 0) return;
        const layout = `src/app/t/[tenantSlug]/(app)/admin/${manifest.root}/layout.tsx`;
        const body = fs.existsSync(path.join(ROOT, layout)) ? read(layout) : '';
        const asksGate = body.includes(`modulePageRefusalTarget('${id}', tenantSlug, session?.user?.id)`) && body.includes('if (refusal) redirect(refusal);');
        expect({ layout, asksGate }).toEqual({ layout, asksGate: true });
    });

    it('links the admin landing only into its own admin pages, behind its own keys, labelled in both languages (P04.2c)', () => {
        const label = (file: string, key: string): unknown =>
            `modules.${key}`.split('.').reduce<unknown>(
                (o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
                JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8')),
            );
        for (const item of manifest.adminNavigation) {
            expect({
                href: item.href,
                adminPage: manifest.adminPages.includes(item.href),
                ownKey: manifest.permissions.includes(item.permission),
                en: typeof label('messages/en.json', item.labelKey),
                bg: typeof label('messages/bg.json', item.labelKey),
            }).toEqual({ href: item.href, adminPage: true, ownKey: true, en: 'string', bg: 'string' });
        }
    });
});

describe('the registry', () => {
    it('lists the five modules once, and GRC and Audit are tagged in place by the ownership map', () => {
        expect([...MODULE_ORDER].sort()).toEqual(['AUDIT', 'CRM', 'ERP', 'GRC', 'PM']);
        for (const m of Object.values(EDITION_MODULE_MANIFESTS)) {
            expect(fs.existsSync(path.join(ROOT, m.taggedIn))).toBe(true);
        }
    });

    it('registers each platform service once', () => {
        expect(new Set(PLATFORM_MANIFEST.services).size).toBe(PLATFORM_MANIFEST.services.length);
    });

    it('gives every module a named owner for its rollback', () => {
        const owners = [
            ...Object.values(GRANTED_MODULE_MANIFESTS).map((m) => m.owner),
            ...Object.values(EDITION_MODULE_MANIFESTS).map((m) => m.owner),
            PLATFORM_MANIFEST.owner,
        ];
        expect(owners.filter((o) => o.trim() === '')).toEqual([]);
    });
});
