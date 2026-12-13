/**
 * Inflect Business P02.1 — the module grant tables have one writer and one
 * access reader.
 *
 * `OrganizationModuleGrant` decides which organizations hold CRM or ERP, and
 * `TenantModuleOptOut` which of their workspaces switched one off (U26). A
 * second writer would be a second way to grant a module; a second reader
 * would be a second answer to "does this workspace hold it", and the gates
 * disagreeing is how a page shows a link to a 404, or a route serves a module
 * its workspace was refused. This guard holds the shape over the source:
 *
 *   - only `src/app-layer/usecases/org-module-grants.ts` writes either table,
 *     through any client, and no raw SQL in `src/` names either;
 *   - only that file and `src/lib/server/module-grants.server.ts` read them
 *     (the usecase reads for the organization's settings page, never to decide
 *     access);
 *   - the grant command has exactly one caller, a platform-key route outside
 *     the tenant and organization trees that checks the key before it calls;
 *   - the per-workspace switch is reached only through the organization route
 *     that asks `canManageModules`.
 *
 * The behaviour is in `tests/integration/org-module-grants.test.ts`.
 */
import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';
import * as fs from 'node:fs';

const WRITER = 'src/app-layer/usecases/org-module-grants.ts';
const READER = 'src/lib/server/module-grants.server.ts';
const PLATFORM_ROUTE = 'src/app/api/admin/organizations/[slug]/modules/route.ts';
const ORG_ROUTE = 'src/app/api/org/[orgSlug]/modules/route.ts';

const sources = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] })
    .map(repoRelative)
    .map((rel) => ({ rel, code: codeOf(fs.readFileSync(rel, 'utf8')) }));

const DELEGATE = /\.(organizationModuleGrant|tenantModuleOptOut)\.(\w+)\s*\(/g;
const WRITE_VERBS = new Set(['create', 'createMany', 'createManyAndReturn', 'update', 'updateMany', 'upsert', 'delete', 'deleteMany']);

function delegateCalls(code: string): Array<{ table: string; verb: string }> {
    return [...code.matchAll(DELEGATE)].map((m) => ({ table: m[1], verb: m[2] }));
}

describe('the module grant tables', () => {
    it('finds the writer and the reader it judges', () => {
        // The denominator: an empty population would pass every check below.
        const writer = sources.find((s) => s.rel === WRITER);
        const reader = sources.find((s) => s.rel === READER);
        expect(delegateCalls(writer?.code ?? '').some((c) => WRITE_VERBS.has(c.verb))).toBe(true);
        expect(delegateCalls(reader?.code ?? '').length).toBeGreaterThan(0);
    });

    it('are written by the grant usecase alone', () => {
        const offenders = sources
            .filter((s) => s.rel !== WRITER && delegateCalls(s.code).some((c) => WRITE_VERBS.has(c.verb)))
            .map((s) => s.rel);
        expect(offenders).toEqual([]);
    });

    it('are read by the grant usecase and the server reader alone', () => {
        const readers = sources
            .filter((s) => delegateCalls(s.code).length > 0)
            .map((s) => s.rel)
            .sort();
        expect(readers).toEqual([WRITER, READER].sort());
    });

    it('the server reader writes nothing', () => {
        const reader = sources.find((s) => s.rel === READER)?.code ?? '';
        expect(delegateCalls(reader).filter((c) => WRITE_VERBS.has(c.verb))).toEqual([]);
    });

    it('no raw SQL in src names either table', () => {
        const offenders = sources
            .filter((s) => /"(OrganizationModuleGrant|TenantModuleOptOut)"/.test(s.code))
            .map((s) => s.rel);
        expect(offenders).toEqual([]);
    });

    it('the grant command is called from the platform route alone, which checks the key first', () => {
        const callers = sources
            .filter((s) => s.rel !== WRITER && /\bsetOrganizationModuleGrantAsPlatform\b/.test(s.code))
            .map((s) => s.rel);
        expect(callers).toEqual([PLATFORM_ROUTE]);
        const route = sources.find((s) => s.rel === PLATFORM_ROUTE)?.code ?? '';
        const keyAt = route.indexOf('verifyPlatformApiKey(');
        const writeAt = route.indexOf('setOrganizationModuleGrantAsPlatform(');
        expect(keyAt).toBeGreaterThan(-1);
        expect(writeAt).toBeGreaterThan(keyAt);
        expect(route).not.toMatch(/\b(getTenantCtx|getLegacyCtx|getOrgCtx|getServerSession|auth\(\))/);
    });

    it('the per-workspace switch is called from the organization route alone, behind canManageModules', () => {
        const callers = sources
            .filter((s) => s.rel !== WRITER && /\bsetWorkspaceModuleOptOut\b/.test(s.code))
            .map((s) => s.rel);
        expect(callers).toEqual([ORG_ROUTE]);
        const route = sources.find((s) => s.rel === ORG_ROUTE)?.code ?? '';
        expect(route).toMatch(/requireOrgPermission<\{ orgSlug: string \}>\('canManageModules'/);
    });
});
