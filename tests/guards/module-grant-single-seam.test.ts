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
 *     through any client, and no raw SQL in `src/` names either, but the
 *     gates' one read (`isGateFactsRead`);
 *   - only that file and `src/lib/server/module-grants.server.ts` read them
 *     (the usecase reads for the organization's settings page, never to decide
 *     access);
 *   - the grant command has exactly one caller, a platform-key route outside
 *     the tenant and organization trees that checks the key before it calls;
 *   - the per-workspace switch is reached only through the organization route
 *     that asks `canManageModules`;
 *   - a new workspace's module choice (P12.3b) is reached only from the
 *     workspace creation usecase, inside its transaction;
 *   - `Organization.modulePolicy` (P02.1b) is written by that usecase alone,
 *     read for access by the server reader and the sign-in claims alone, and
 *     its command has one caller, a platform-key route like the grant's.
 *
 * The behaviour is in `tests/integration/org-module-grants.test.ts`.
 */
import { isGateFactsRead } from '../helpers/gate-facts';
import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';
import * as fs from 'node:fs';

const WRITER = 'src/app-layer/usecases/org-module-grants.ts';
const READER = 'src/lib/server/module-grants.server.ts';
const PLATFORM_ROUTE = 'src/app/api/admin/organizations/[slug]/modules/route.ts';
const ORG_ROUTE = 'src/app/api/org/[orgSlug]/modules/route.ts';
const POLICY_ROUTE = 'src/app/api/admin/organizations/[slug]/module-policy/route.ts';
const CLAIMS = 'src/auth.ts';
const JOB_FILTER = "OR: [{ organizationId: null }, { organization: { modulePolicy: 'LEGACY' } }]";
const CREATION = 'src/app-layer/usecases/org-tenants.ts';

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

    it('no raw SQL in src names either table, but the gates’ one read', () => {
        const offenders = sources
            .filter((s) => /"(OrganizationModuleGrant|TenantModuleOptOut)"/.test(s.code) && !isGateFactsRead(s))
            .map((s) => s.rel);
        expect(offenders).toEqual([]);
        // It passes as a read alone: a second statement in its file, or one that changes a row, does not.
        const read = sources.filter(isGateFactsRead);
        expect(read).toHaveLength(1);
        for (const more of ['prisma.$queryRaw`SELECT 1`', 'prisma.$executeRaw`x`', '`UPDATE "x" SET y = 1`', 'prisma.$queryRawUnsafe(x)']) {
            expect(isGateFactsRead({ ...read[0]!, code: `${read[0]!.code}\n${more}` })).toBe(false);
        }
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

    it("a new workspace's module choice is reached from the workspace creation usecase alone, inside its transaction", () => {
        for (const verb of ['planNewWorkspaceModulesInTx', 'applyNewWorkspaceModulesInTx', 'auditNewWorkspaceModuleChoice']) {
            const callers = sources
                .filter((s) => s.rel !== WRITER && new RegExp(`\\b${verb}\\b`).test(s.code))
                .map((s) => s.rel);
            expect({ verb, callers }).toEqual({ verb, callers: [CREATION] });
        }
        const creation = sources.find((s) => s.rel === CREATION)?.code ?? '';
        const txAt = creation.indexOf('prisma.$transaction(');
        const planAt = creation.indexOf('planNewWorkspaceModulesInTx(tx');
        const tenantAt = creation.indexOf('tx.tenant.create(');
        const applyAt = creation.indexOf('applyNewWorkspaceModulesInTx(tx');
        // Planned inside the transaction before the workspace row, applied after it.
        expect(txAt).toBeGreaterThan(-1);
        expect(planAt).toBeGreaterThan(txAt);
        expect(tenantAt).toBeGreaterThan(planAt);
        expect(applyAt).toBeGreaterThan(tenantAt);
    });

    it('the module policy is named in code by the usecase, the server reader and the claims alone', () => {
        const namers = sources
            .filter((s) => /\bmodulePolicy\b/.test(s.code))
            .map((s) => s.rel)
            .sort();
        expect(namers).toEqual([WRITER, READER, CLAIMS].sort());
    });

    it('the module policy is given a value by the usecase alone', () => {
        // `modulePolicy: true` is a select; any other value after the key is a
        // filter or a write, and only the usecase does either. The one filter
        // elsewhere is the server reader's: the workspaces a scheduled GRC job
        // covers, which it alone spells.
        const reader = sources.find((s) => s.rel === READER)?.code ?? '';
        expect(reader.split(JOB_FILTER)).toHaveLength(2);
        const offenders = sources
            .map((s) => (s.rel === READER ? { ...s, code: s.code.replace(JOB_FILTER, '') } : s))
            .filter((s) => s.rel !== WRITER && /\bmodulePolicy\s*:(?!\s*true\b)/.test(s.code))
            .map((s) => s.rel);
        expect(offenders).toEqual([]);
        const writer = sources.find((s) => s.rel === WRITER)?.code ?? '';
        expect(writer).toMatch(/data:\s*\{\s*modulePolicy:\s*'EXPLICIT'\s*\}/);
        expect(sources.filter((s) => /"modulePolicy"/.test(s.code)).map((s) => s.rel)).toEqual([]);
    });

    it('the module policy command is called from its platform route alone, which checks the key first', () => {
        const callers = sources
            .filter((s) => s.rel !== WRITER && /\bsetOrganizationModulePolicyAsPlatform\b/.test(s.code))
            .map((s) => s.rel);
        expect(callers).toEqual([POLICY_ROUTE]);
        const route = sources.find((s) => s.rel === POLICY_ROUTE)?.code ?? '';
        const keyAt = route.indexOf('verifyPlatformApiKey(');
        const writeAt = route.indexOf('setOrganizationModulePolicyAsPlatform(');
        expect(keyAt).toBeGreaterThan(-1);
        expect(writeAt).toBeGreaterThan(keyAt);
        expect(route).not.toMatch(/\b(getTenantCtx|getLegacyCtx|getOrgCtx|getServerSession|auth\(\))/);
    });
});
