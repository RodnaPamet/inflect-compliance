/**
 * The ownership map and the path rule agree about CRM and ERP (Inflect Business).
 *
 * WHY THIS EXISTS
 * ───────────────
 * Two things say which module owns something. `docs/inflect-business/ownership-map.json`
 * gives every route root, route override, job and schema file an owner, and
 * the access gates and baselines read it. The path rule in
 * `eslint-rules/module-boundaries.js` (a `crm` / `erp` segment) decides which
 * files the import rule and the data guard treat as module code. If they
 * disagree, one of them is protecting the wrong thing:
 *
 *   - a CRM route the map owns but whose file is not under a `crm` segment is
 *     legacy code to the import rule, so it cannot import CRM code and may not
 *     touch a CRM model, and in practice somebody "fixes" that by importing
 *     around the rule;
 *   - a file under a `crm` segment the map gives to GRC is held to CRM's
 *     boundaries while every gate treats it as GRC.
 *
 * So, in both directions:
 *
 *   - every page and route handler under a CRM or ERP path is owned by that
 *     module in the map (its root, or a `routeOverrides` entry), and every
 *     route the map gives CRM or ERP lives under that module's path;
 *   - a schema file is owned by CRM or ERP exactly when its name says so
 *     (`crm.prisma`, `erp-accounting.prisma`), and a model is never moved to
 *     CRM or ERP from another module's file;
 *   - a job is owned by CRM or ERP exactly when its name says so
 *     (`crm-…`, `erp-…`), so its queue, its logs and its executor's file all
 *     carry the module.
 *
 * Today CRM and ERP own nothing and their roots are reserved, so the live
 * checks hold of empty sets; the fixtures prove they bite.
 */
import {
    readOwnershipMap,
    routeId,
    routePopulation,
    routeTemplateId,
    type OwnershipMap,
    type RouteOnDisk,
} from '../helpers/module-ownership';
import { modelOwnership, moduleOfPath, modulesOfPath } from '../helpers/module-boundaries';
import { modelsBySchemaFile } from '../helpers/module-ownership';

const isPathModule = (m: string | undefined): m is 'CRM' | 'ERP' => m === 'CRM' || m === 'ERP';

/** The map's owner of one route: its override, its root, or its reserved root. */
function mapOwner(map: OwnershipMap, route: Pick<RouteOnDisk, 'surface' | 'key' | 'template'>): string | undefined {
    const firstSegment = route.key.split('/')[0];
    return (
        map.routeOverrides[routeTemplateId(route)]?.owner ??
        map.routes[routeId(route)]?.owner ??
        map.reservedRoots[firstSegment]
    );
}

function routeProblems(map: OwnershipMap, routes: readonly Pick<RouteOnDisk, 'surface' | 'key' | 'template' | 'rel'>[]): string[] {
    const problems: string[] = [];
    for (const route of routes) {
        const byPath = moduleOfPath(route.rel);
        const byMap = mapOwner(map, route);
        if (modulesOfPath(route.rel).length > 1) problems.push(`${route.rel}: names both CRM and ERP`);
        else if (byPath !== null && byMap !== byPath) problems.push(`${route.rel}: under a ${byPath} path, owned by ${byMap ?? 'nobody'} in the map`);
        else if (isPathModule(byMap) && byPath !== byMap) problems.push(`${route.rel}: owned by ${byMap} in the map, not under a ${byMap} path`);
    }
    return problems;
}

function schemaProblems(map: OwnershipMap, modelFiles: ReadonlyMap<string, readonly string[]>): string[] {
    const problems: string[] = [];
    for (const [file, owner] of Object.entries(map.schemaFiles)) {
        const byPath = moduleOfPath(`prisma/schema/${file}`);
        if ((byPath !== null || isPathModule(owner)) && byPath !== owner) {
            problems.push(`schemaFiles.${file}: owned by ${owner}, named for ${byPath ?? 'no module'}`);
        }
    }
    const fileOf = new Map<string, string>();
    for (const [file, models] of modelFiles) for (const m of models) fileOf.set(m, file);
    for (const [model, entry] of Object.entries(map.modelOverrides)) {
        const file = fileOf.get(model);
        if (isPathModule(entry.owner) && (file === undefined || map.schemaFiles[file] !== entry.owner)) {
            problems.push(`modelOverrides.${model}: a ${entry.owner} model lives in ${entry.owner}'s schema file, not in ${file ?? 'no file'}`);
        }
    }
    return problems;
}

function jobProblems(map: OwnershipMap): string[] {
    return Object.entries(map.jobs)
        .filter(([name, entry]) => (moduleOfPath(name) !== null || isPathModule(entry.owner)) && moduleOfPath(name) !== entry.owner)
        .map(([name, entry]) => `jobs.${name}: owned by ${entry.owner}, named for ${moduleOfPath(name) ?? 'no module'}`);
}

const map = readOwnershipMap();
const routes = routePopulation();

describe('the live map and the live tree', () => {
    it('the population is real', () => {
        expect(routes.length).toBeGreaterThan(500);
        expect(Object.keys(map.schemaFiles).length).toBeGreaterThan(20);
        expect(Object.keys(map.jobs).length).toBeGreaterThan(50);
        expect(modelOwnership().size).toBeGreaterThan(250);
    });

    it('every CRM or ERP route is where the path rule sees it, and owned as it says', () => {
        expect(routeProblems(map, routes)).toEqual([]);
    });

    it('schema files and model overrides agree with the path rule', () => {
        expect(schemaProblems(map, modelsBySchemaFile())).toEqual([]);
    });

    it('jobs agree with the path rule', () => {
        expect(jobProblems(map)).toEqual([]);
    });
});

describe('the checks bite (fixtures)', () => {
    const base: OwnershipMap = {
        ...map,
        routes: { ...map.routes, 'page:crm': { owner: 'CRM' }, 'page:reports': { owner: 'GRC', shared: ['AUDIT'] } },
        routeOverrides: { ...map.routeOverrides },
        schemaFiles: { ...map.schemaFiles },
        modelOverrides: { ...map.modelOverrides },
        jobs: { ...map.jobs },
    };
    const page = (template: string, rel: string) => ({ surface: 'page' as const, key: template.split('/')[0], template, rel });

    it('a CRM page under the crm root is fine; one under a GRC root needs an override, and lives under a crm path', () => {
        expect(routeProblems(base, [page('crm/accounts', 'src/app/t/[tenantSlug]/(app)/crm/accounts/page.tsx')])).toEqual([]);
        const report = page('reports/crm-pipeline', 'src/app/t/[tenantSlug]/(app)/reports/crm-pipeline/page.tsx');
        expect(routeProblems(base, [report])).toHaveLength(1);
        const withOverride = { ...base, routeOverrides: { ...base.routeOverrides, 'page:reports/crm-pipeline': { owner: 'CRM' as const } } };
        expect(routeProblems(withOverride, [report])).toEqual([]);
        const misplaced = { ...base, routeOverrides: { ...base.routeOverrides, 'page:reports/pipeline': { owner: 'CRM' as const } } };
        expect(routeProblems(misplaced, [page('reports/pipeline', 'src/app/t/[tenantSlug]/(app)/reports/pipeline/page.tsx')])).toHaveLength(1);
    });

    it('a reserved root counts as its module, and a file naming both modules is refused', () => {
        const reservedOnly = { ...map, routes: { ...map.routes } };
        expect(routeProblems(reservedOnly, [page('erp/ledger', 'src/app/t/[tenantSlug]/(app)/erp/ledger/page.tsx')])).toEqual([]);
        expect(routeProblems(base, [page('crm/erp-sync', 'src/app/t/[tenantSlug]/(app)/crm/erp-sync/page.tsx')])).toHaveLength(1);
    });

    it('a schema file is owned by a module exactly when it is named for it', () => {
        const files = new Map<string, string[]>([['crm.prisma', ['Lead']], ['risk.prisma', ['Risk']]]);
        expect(schemaProblems({ ...base, schemaFiles: { 'crm.prisma': 'CRM', 'risk.prisma': 'GRC' }, modelOverrides: {} }, files)).toEqual([]);
        expect(schemaProblems({ ...base, schemaFiles: { 'crm.prisma': 'GRC', 'risk.prisma': 'CRM' }, modelOverrides: {} }, files)).toHaveLength(2);
        expect(schemaProblems({ ...base, schemaFiles: { 'crm.prisma': 'CRM', 'risk.prisma': 'GRC' }, modelOverrides: { Risk: { owner: 'CRM', note: 'moved' } } }, files)).toHaveLength(1);
    });

    it('a job is owned by a module exactly when it is named for it', () => {
        expect(jobProblems({ ...base, jobs: { 'crm-lead-reminder': { owner: 'CRM' }, 'compliance-digest': { owner: 'GRC' } } })).toEqual([]);
        expect(jobProblems({ ...base, jobs: { 'lead-reminder': { owner: 'CRM' }, 'erp-close': { owner: 'GRC' } } })).toHaveLength(2);
    });
});
