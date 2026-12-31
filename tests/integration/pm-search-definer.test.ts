/**
 * The PM module's search functions against the migrated database (Islestone
 * module A11a; migration `20270116100100_pm_search_vectors`;
 * docs/rls-tenant-isolation.md, "The PM search functions: a named exception"):
 *
 *   - the catalogue: each function is SECURITY DEFINER, never LEAKPROOF, sets
 *     exactly the fixed `search_path`, is owned by `app_search_definer`, is
 *     executable by that owner and `app_user` alone, takes no workspace
 *     argument, and its body is the migration's, which passes
 *     `definerProblems`;
 *   - the owner: cannot log in, is no superuser, inherits nothing, has no
 *     members, owns no table, holds SELECT on exactly the columns the
 *     functions read; the tables keep row-level security enabled and FORCED;
 *   - two workspaces, as `app_user`: each read returns its own workspace's
 *     live, visible rows whatever context the repository is handed; a project
 *     outside the visibility, a deleted item or comment and an archived
 *     project never appear; with no workspace, or without the module held,
 *     every function returns nothing. The two page functions' own reads are in
 *     `pm-page-search.test.ts` (A11d).
 *
 * Islestone's `tests/integration/search-definer.test.ts` (its owner decision
 * 245), same licensor; the module's grant is this repository's own condition.
 */
import fs from 'node:fs';
import path from 'node:path';

import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { SEARCH_DEFINER_FUNCTIONS, SEARCH_DEFINER_ROLE, SEARCH_DEFINER_SEARCH_PATH, definerProblems, definitionsIn } from '../helpers/pm-search-definer';
import { DB_AVAILABLE } from './db-helper';
import type { ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { SearchVectorRepository } from '@/app-layer/repositories/pm/SearchVectorRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import { createProject } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem } from '@/app-layer/usecases/pm/work-item';
import { addComment } from '@/app-layer/usecases/pm/work-item-collab';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { runInTenantContext } from '@/lib/db-context';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { hashForLookup } from '@/lib/security/encryption';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-sdef-a-${SUITE}`;
const B = `pm-sdef-b-${SUITE}`;
const ORG = `pm-sdef-org-${SUITE}`;
const MIGRATIONS = path.resolve(__dirname, '../../prisma/migrations');
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

/** Each search function's latest definition across the migrations, in migration order. */
function latestDefinitions() {
    const latest = new Map<string, ReturnType<typeof definitionsIn>[number]>();
    for (const dir of fs.readdirSync(MIGRATIONS).sort()) {
        const file = path.join(MIGRATIONS, dir, 'migration.sql');
        if (!fs.existsSync(file)) continue;
        for (const def of definitionsIn(fs.readFileSync(file, 'utf8'))) latest.set(def.name, def);
    }
    return latest;
}

/** The columns the owner may read, and nothing else. */
const OWNER_COLUMNS: Readonly<Record<string, readonly string[]>> = {
    Attachment: ['deletedAt', 'id', 'placement', 'tenantId'],
    AttachmentSearchVector: ['attachmentId', 'commentId', 'configName', 'id', 'lexemes', 'pageId', 'tenantId', 'updatedAt', 'workItemId'],
    Page: ['deletedAt', 'id', 'projectId', 'tenantId', 'title'],
    PageSearchVector: ['commentId', 'configName', 'id', 'lexemes', 'pageId', 'tenantId', 'updatedAt'],
    PmComment: ['deletedAt', 'id', 'tenantId'],
    Project: ['archivedAt', 'deletedAt', 'id', 'keyPrefix', 'name', 'tenantId'],
    SearchVector: ['commentId', 'configName', 'id', 'lexemes', 'tenantId', 'updatedAt', 'workItemId'],
    WorkItem: ['deletedAt', 'id', 'projectId', 'tenantId', 'title'],
};

describeFn('the PM search functions', () => {
    describe('the catalogue', () => {
        const migrated = latestDefinitions();

        it.each(SEARCH_DEFINER_FUNCTIONS.map((s) => [s.name, s] as const))('%s: definer, fixed search path, owner, EXECUTE and body as the migration says', async (_name, spec) => {
            const rows = await prisma.$queryRaw<
                Array<{ prosecdef: boolean; proleakproof: boolean; proconfig: string[] | null; owner: string; acl: string[]; args: string; identity: string; prosrc: string }>
            >`
                SELECT p.prosecdef, p.proleakproof, p.proconfig, r.rolname::text AS owner,
                       COALESCE(p.proacl::text[], '{}') AS acl,
                       pg_get_function_arguments(p.oid) AS args,
                       pg_get_function_identity_arguments(p.oid) AS identity,
                       p.prosrc
                  FROM pg_proc p
                  JOIN pg_roles r ON r.oid = p.proowner
                  JOIN pg_namespace n ON n.oid = p.pronamespace
                 WHERE p.proname = ${spec.name} AND n.nspname = 'pm'`;
            expect(rows).toHaveLength(1);
            const fn = rows[0]!;
            expect({ definer: fn.prosecdef, leakproof: fn.proleakproof, owner: fn.owner }).toEqual({ definer: true, leakproof: false, owner: SEARCH_DEFINER_ROLE });
            expect(fn.proconfig).toEqual([`search_path=${SEARCH_DEFINER_SEARCH_PATH}`, ...(spec.planSettings ? ['plan_cache_mode=force_custom_plan', 'jit=off'] : [])]);
            expect([...fn.acl].sort()).toEqual([`${SEARCH_DEFINER_ROLE}=X/${SEARCH_DEFINER_ROLE}`, `app_user=X/${SEARCH_DEFINER_ROLE}`]);
            // No argument names or carries a workspace.
            expect(fn.args).not.toMatch(/tenant|module/i);
            expect(fn.identity.replace(/\b\w+ (text|boolean|integer)/g, '$1')).toBe(spec.argTypes);
            // The body that runs is the migration's, and it isolates.
            const def = migrated.get(spec.name)!;
            expect(fn.prosrc).toBe(def.body);
            expect(definerProblems(spec, { ...def, body: fn.prosrc })).toEqual([]);
        });

        it('the definer role owns the pinned functions and no other', async () => {
            const owned = await prisma.$queryRaw<Array<{ proname: string }>>`
                SELECT p.proname::text AS proname FROM pg_proc p JOIN pg_roles r ON r.oid = p.proowner WHERE r.rolname = ${SEARCH_DEFINER_ROLE} ORDER BY 1`;
            expect(owned.map((o) => o.proname)).toEqual(SEARCH_DEFINER_FUNCTIONS.map((s) => s.name).sort());
        });

        it('the owner cannot log in, bypasses nothing but RLS, inherits nothing, has no members and owns no table', async () => {
            const [role] = await prisma.$queryRaw<
                Array<{ rolcanlogin: boolean; rolsuper: boolean; rolinherit: boolean; rolbypassrls: boolean; rolcreaterole: boolean; rolcreatedb: boolean; rolreplication: boolean }>
            >`SELECT rolcanlogin, rolsuper, rolinherit, rolbypassrls, rolcreaterole, rolcreatedb, rolreplication FROM pg_roles WHERE rolname = ${SEARCH_DEFINER_ROLE}`;
            expect(role).toEqual({ rolcanlogin: false, rolsuper: false, rolinherit: false, rolbypassrls: true, rolcreaterole: false, rolcreatedb: false, rolreplication: false });
            const [counts] = await prisma.$queryRaw<Array<{ memberships: number; tables: number }>>`
                SELECT (SELECT count(*)::int FROM pg_auth_members m JOIN pg_roles r ON r.oid IN (m.roleid, m.member) WHERE r.rolname = ${SEARCH_DEFINER_ROLE}) AS memberships,
                       (SELECT count(*)::int FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner WHERE r.rolname = ${SEARCH_DEFINER_ROLE}) AS tables`;
            expect(counts).toEqual({ memberships: 0, tables: 0 });
        });

        it('the owner holds SELECT on exactly the columns the functions read, and no table privilege', async () => {
            const cols = await prisma.$queryRaw<Array<{ table_name: string; column_name: string; privilege_type: string }>>`
                SELECT table_name::text, column_name::text, privilege_type::text FROM information_schema.column_privileges
                 WHERE grantee = ${SEARCH_DEFINER_ROLE} ORDER BY table_name, column_name`;
            expect(cols.filter((c) => c.privilege_type !== 'SELECT')).toEqual([]);
            const byTable: Record<string, string[]> = {};
            for (const c of cols) (byTable[c.table_name] ??= []).push(c.column_name);
            expect(byTable).toEqual(OWNER_COLUMNS);
            const tables = await prisma.$queryRaw<Array<{ n: number }>>`
                SELECT count(*)::int AS n FROM information_schema.table_privileges WHERE grantee = ${SEARCH_DEFINER_ROLE}`;
            expect(tables).toEqual([{ n: 0 }]);
        });

        it('the tables the functions read keep row-level security enabled and forced; the search operators stay not LEAKPROOF', async () => {
            const rls = await prisma.$queryRaw<Array<{ relname: string; on: boolean; forced: boolean }>>`
                SELECT c.relname::text AS relname, c.relrowsecurity AS "on", c.relforcerowsecurity AS forced FROM pg_class c
                  JOIN pg_namespace n ON n.oid = c.relnamespace
                 WHERE n.nspname = 'pm' AND c.relname = ANY(${Object.keys(OWNER_COLUMNS)}::text[]) AND c.relkind = 'r' ORDER BY 1`;
            expect(rls).toEqual(Object.keys(OWNER_COLUMNS).map((relname) => ({ relname, on: true, forced: true })));
            const leaky = await prisma.$queryRaw<Array<{ proname: string }>>`
                SELECT DISTINCT proname::text FROM pg_proc WHERE proname IN ('texticlike', 'ts_match_vq', 'similarity_op', 'similarity') AND proleakproof`;
            expect(leaky).toEqual([]);
        });
    });

    describe('two workspaces, as app_user', () => {
        const users: Record<string, string> = {};
        const ids: Record<string, string> = {};
        const projects: Record<string, string> = {};
        const ALL: ProjectVisibility = { kind: 'ALL' };
        const WORD = 'квокка';
        const PATTERN_WORD = 'Quokka';
        let orgId = '';

        const as = (key: string, tenantId: string, heldModules: GrantedModuleId[] = ['PM']): RequestContext =>
            makeRequestContext('OWNER', {
                tenantId,
                tenantSlug: tenantId,
                userId: users[key],
                heldModules,
                moduleRoles: { PM: 'OWNER' },
                appPermissions: withModuleRoles(getPermissionsForRole('OWNER'), { PM: 'OWNER' } as never),
            });
        const ana = () => as('ana', A);
        const bob = () => as('bob', B);

        beforeAll(async () => {
            process.env.MODULE_PREVIEW_PM_TENANTS = `${A},${B}`;
            orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
            await prisma.tenant.createMany({ data: [A, B].map((id) => ({ id, name: id, slug: id, organizationId: orgId })) });
            await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
            for (const [key, tenantId] of [['ana', A], ['bob', B]] as const) {
                const email = `pm-sdef-${key}-${SUITE}@example.com`;
                users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } })).id;
                await prisma.tenantMembership.create({ data: { tenantId, userId: users[key]!, role: 'OWNER' } });
            }
            const seed = async (ctx: RequestContext, key: string, prefix: string) => {
                const team = await createTeam(ctx, { name: `Team ${key}` });
                const projectId = (await createProject(ctx, { teamId: team.id, name: `${PATTERN_WORD} ${key}`, keyPrefix: prefix })).id;
                projects[key] = projectId;
                const typeId = (await listWorkItemTypes(ctx))[0]!.id;
                const item = await createWorkItem(ctx, { projectId, typeId, title: `${PATTERN_WORD} report ${key}`, description: `${WORD} описание ${key}` });
                ids[key] = item.id;
                ids[`${key}:comment`] = (await addComment(ctx, item.id, { body: `${WORD} коментар ${key}` })).id;
                return { projectId, typeId };
            };
            await seed(ana(), 'a1', 'SDA');
            await seed(ana(), 'a2', 'SDB');
            const a3 = await seed(ana(), 'a3', 'SDC');
            await seed(bob(), 'b1', 'SDX');
            // a3's item is deleted; a second item in a3's project keeps the project matching.
            await prisma.workItem.update({ where: { id: ids.a3! }, data: { deletedAt: new Date(), deletionId: `${SUITE}-del` } });
            ids['a3:live'] = (await createWorkItem(ana(), { projectId: a3.projectId, typeId: a3.typeId, title: `${PATTERN_WORD} live a3` })).id;
            // a2's comment is deleted under its vector (one that raced the delete).
            await prisma.pmComment.update({ where: { id: ids['a2:comment']! }, data: { deletedAt: new Date() } });
            // A fourth project, archived.
            const archived = await seed(ana(), 'a4', 'SDD');
            await prisma.project.update({ where: { id: archived.projectId }, data: { archivedAt: new Date() } });
        });

        afterAll(async () => {
            if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
            else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
            await deleteAuditRowsForTenants(prisma, [A, B]);
            await prisma.tenant.updateMany({ where: { id: { in: [A, B] } }, data: { deletedAt: new Date() } });
            await prisma.notification.deleteMany({ where: { tenantId: { in: [A, B] } } });
            await prisma.notificationOutbox.deleteMany({ where: { tenantId: { in: [A, B] } } });
            await prisma.tenantMembership.deleteMany({ where: { tenantId: { in: [A, B] } } });
            await prisma.tenant.deleteMany({ where: { id: { in: [A, B] } } });
            await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
            await prisma.organization.deleteMany({ where: { id: orgId } });
            const uids = Object.values(users);
            await deleteAuditRowsForUsers(prisma, uids);
            await prisma.user.deleteMany({ where: { id: { in: uids } } });
            await prisma.$disconnect();
        });

        /** Every search read in `ctx`'s transaction, `named` being the context the repositories are handed. */
        const readAll = (ctx: RequestContext, named: RequestContext, v: ProjectVisibility) =>
            runInTenantContext(ctx, async (db) => ({
                titles: (await WorkItemRepository.searchTitleIds(db, named, v, PATTERN_WORD, { limit: 50 })).map((t) => t.id).sort(),
                words: (await WorkItemRepository.titleFullTextIds(db, named, v, 'quokka report', 100)).sort(),
                substring: (await WorkItemRepository.titleSubstringIds(db, named, v, PATTERN_WORD, 100)).sort(),
                projects: (await ProjectRepository.searchNameIds(db, named, v, PATTERN_WORD, { limit: 50 })).map((p) => p.id).sort(),
                contents: (await SearchVectorRepository.matchItems(db, named, v, WORD, 100)).matches.map((m) => `${m.workItemId}:${m.commentId ?? 'description'}`).sort(),
            }));
        const NOTHING = { titles: [], words: [], substring: [], projects: [], contents: [] };

        it("each read returns its own workspace's live, visible rows: never a deleted item or comment, nor an archived project", async () => {
            const a = await readAll(ana(), ana(), ALL);
            const items = [ids.a1!, ids.a2!, ids['a3:live']!].sort();
            expect(a.titles).toEqual(items);
            expect(a.words).toEqual([ids.a1!, ids.a2!].sort());
            expect(a.substring).toEqual(items);
            expect(a.projects).toEqual([projects.a1!, projects.a2!, projects.a3!].sort());
            // An item is found once, by its best source.
            expect(a.contents).toEqual([`${ids.a1}:description`, `${ids.a2}:description`].sort());
            const b = await readAll(bob(), bob(), ALL);
            expect(b).toEqual({ titles: [ids.b1], words: [ids.b1], substring: [ids.b1], projects: [projects.b1], contents: [`${ids.b1}:description`] });
        });

        it("the workspace is the transaction's, never the context the repository is handed", async () => {
            const forged = await readAll(bob(), ana(), ALL);
            expect(forged).toEqual(await readAll(bob(), bob(), ALL));
            expect(JSON.stringify(forged)).not.toContain(ids.a1!);
        });

        it('a project outside the visibility never appears; an empty grant, or one naming another workspace\'s project, matches nothing', async () => {
            const onlyA2 = await readAll(ana(), ana(), { kind: 'GRANTED', projectIds: [projects.a2!] });
            expect(onlyA2).toEqual({ titles: [ids.a2], words: [ids.a2], substring: [ids.a2], projects: [projects.a2], contents: [`${ids.a2}:description`] });
            expect(await readAll(ana(), ana(), { kind: 'GRANTED', projectIds: [] })).toEqual(NOTHING);
            expect(await readAll(ana(), ana(), { kind: 'GRANTED', projectIds: [projects.b1!] })).toEqual(NOTHING);
        });

        it('a comment match counts while its comment is live', async () => {
            const contents = await runInTenantContext(ana(), (db) => SearchVectorRepository.matchItems(db, ana(), ALL, 'коментар', 100));
            // a1's comment is live; a2's is deleted (its vector left behind), a3's item is deleted, a4's project archived.
            expect(contents.matches.map((m) => `${m.workItemId}:${m.commentId}`)).toEqual([`${ids.a1}:${ids['a1:comment']}`]);
        });

        it('a context that does not hold the module finds nothing', async () => {
            expect(await readAll(as('ana', A, []), ana(), ALL)).toEqual(NOTHING);
            expect(await readAll(as('ana', A, ['CRM', 'ERP']), ana(), ALL)).toEqual(NOTHING);
        });

        it.each([
            ['no workspace', null, 'PM'],
            ['an empty workspace', '', 'PM'],
            ['no module setting', A, null],
            ['an empty module setting', A, ''],
            ["another module whose name holds this one's", A, 'PMX,XPM'],
        ])('with %s every function returns nothing, as app_user', async (_what, tenant, held) => {
            const counts = await prisma.$transaction(async (tx) => {
                await tx.$executeRawUnsafe('SET LOCAL ROLE app_user');
                if (tenant !== null) await tx.$executeRawUnsafe(`SELECT set_config('app.tenant_id', $1, true)`, tenant);
                if (held !== null) await tx.$executeRawUnsafe(`SELECT set_config('app.held_modules', $1, true)`, held);
                const n = async (sql: string) => Number((await tx.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM "pm".${sql}`))[0]!.n);
                return [
                    await n(`search_work_item_titles('${PATTERN_WORD}', '%${PATTERN_WORD}%', '${PATTERN_WORD}%', NULL, true, '{}', 100)`),
                    await n(`search_work_item_title_words('quokka', true, '{}', 1000)`),
                    await n(`search_work_item_title_substring('%${PATTERN_WORD}%', true, '{}', 1000)`),
                    await n(`search_project_names('${PATTERN_WORD}', '%${PATTERN_WORD}%', '${PATTERN_WORD}%', true, '{}', 100)`),
                    await n(`search_item_contents('${WORD}', true, '{}', 1000)`),
                ];
            });
            expect(counts).toEqual([0, 0, 0, 0, 0]);
        });
    });
});
