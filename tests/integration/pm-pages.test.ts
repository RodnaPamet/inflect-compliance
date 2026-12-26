/**
 * The PM module's pages and their tree (Islestone module A24), against a real
 * database:
 *
 *   - what migration `20261226100000_pm_pages` declares that Prisma cannot,
 *     read from the catalogue and proved by its bite: the C collation of the
 *     order, the deferred parent key, the deferred trigger `page_same_scope`,
 *     the CHECKs, the partial tree indexes, the policies and the grants;
 *   - the isolation both tables carry: another workspace's rows, and a
 *     transaction whose context does not hold PM, see and change nothing;
 *   - create (with its empty content row), the order among siblings, the ten
 *     levels, the cycle refusal, a parent in another tree;
 *   - rename: the version required, a stale one refused, both titles audited;
 *   - moves within a tree and across trees, the whole subtree (deleted rows
 *     included) taking the new tree;
 *   - visibility: a project's pages with its project, an archived project's
 *     read-only, and who may do what;
 *   - delete as a group, restore through its root and under a live parent
 *     only, the Deleted list, the purge past the window, the rebalance;
 *   - thirty tree writes at once, and two pages moved under each other;
 *   - what the browser's pages read on the server (A24b): a tree, a page and
 *     the trees it may move to, and the 404s.
 *
 * Islestone's `tests/integration/pages.test.ts` and
 * `concurrency/page-tree.test.ts`, same licensor, on the module's tables,
 * keys and contexts. The title search is a plain title read here until the
 * module's search (A11) brings Islestone's `search_page_titles`.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { DB_AVAILABLE } from './db-helper';
import { runInTenantContext } from '@/lib/db-context';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { hashForLookup } from '@/lib/security/encryption';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createProject, deleteProject, setProjectArchived } from '@/app-layer/usecases/pm/project';
import {
    createPage,
    deletePage,
    getPage,
    getPageTree,
    listDeletedPages,
    listPageChildren,
    movePage,
    renamePage,
    restorePage,
    searchPageTitles,
} from '@/app-layer/usecases/pm/page';
import { PAGE_PURGE_DAYS, purgeWorkspacePages, rebalanceWorkspacePageSortKeys } from '@/app-layer/usecases/pm/page-purge';
import { PAGE_TREE_WRITES_PER_WORKSPACE } from '@/app-layer/usecases/pm/page-tree-lock';
import { pagePageContext, pageTreePageContext } from '@/lib/pm/server/page-pages.server';

// The page readers resolve their context from the session; here a test names it.
let mockCtx: unknown;
jest.mock('@/app-layer/context', () => ({ ...jest.requireActual('@/app-layer/context'), getTenantCtx: async () => mockCtx }));
jest.mock('next/navigation', () => ({
    ...jest.requireActual('next/navigation'),
    notFound: () => {
        throw new Error('NEXT_NOT_FOUND');
    },
}));

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-pg-a-${SUITE}`;
const B = `pm-pg-b-${SUITE}`;
const ORG = `pm-pg-org-${SUITE}`;
const DAY = 86_400_000;
const users: Record<string, string> = {};
let orgId = '';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

/** A context of `key` in `tenantId`, holding `pmRole`'s keys. */
function as(key: string, pmRole: string | null, tenantId = A, inflectRole: Role = 'OWNER', heldModules: GrantedModuleId[] = ['PM']) {
    const moduleRoles = pmRole ? { PM: pmRole } : {};
    return makeRequestContext(inflectRole, {
        tenantId,
        tenantSlug: tenantId,
        userId: users[key],
        heldModules,
        moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole(inflectRole), moduleRoles as never),
    });
}

const reason = (p: Promise<unknown>) =>
    p.then(
        () => 'written',
        (e: { details?: { reason?: string }; status?: number; message: string }) => e.details?.reason ?? `${e.status}: ${e.message}`,
    );
const status = (p: Promise<unknown>) => p.then(() => 200, (e: { status?: number }) => e.status ?? 500);
const refusal = (p: Promise<unknown>) => p.then(() => 'written', (e: Error) => e.message);

describeFn('the PM pages and their tree', () => {
    let teamId = '';
    let projectId = '';
    let otherProjectId = '';
    const member = () => as('member', 'MEMBER');
    const viewer = () => as('viewer', 'VIEWER');

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = `${A},${B}`;
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        for (const t of [A, B]) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const key of ['owner', 'member', 'viewer', 'ownerB']) {
            const email = `pm-pg-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
        }
        await prisma.tenantMembership.create({ data: { tenantId: A, userId: users.owner, role: 'OWNER' } });
        await prisma.tenantMembership.create({ data: { tenantId: A, userId: users.member, role: 'EDITOR' } });
        await prisma.tenantMembership.create({ data: { tenantId: A, userId: users.viewer, role: 'READER' } });
        await prisma.tenantMembership.create({ data: { tenantId: B, userId: users.ownerB, role: 'OWNER' } });
        const owner = as('owner', 'OWNER');
        teamId = (await createTeam(owner, { name: 'Core' })).id;
        projectId = (await createProject(owner, { teamId, name: 'Pages', keyPrefix: 'PAG' })).id;
        otherProjectId = (await createProject(owner, { teamId, name: 'Elsewhere', keyPrefix: 'ELS' })).id;
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        await deleteAuditRowsForTenants(prisma, [A, B]);
        await prisma.tenant.updateMany({ where: { id: { in: [A, B] } }, data: { deletedAt: new Date() } });
        await prisma.notification.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: { in: [A, B] } } });
        // The pages go with their workspace: the parent key is checked at commit.
        await prisma.tenant.deleteMany({ where: { id: { in: [A, B] } } });
        expect(await prisma.page.count({ where: { tenantId: { in: [A, B] } } })).toBe(0);
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, Object.values(users));
        await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
        await prisma.$disconnect();
    });

    /** The titles under a parent (the top level without one), in order. */
    const titles = async (spot: { projectId?: string; parentId?: string }) => (await listPageChildren(member(), spot)).pages.map((p) => p.title);

    describe('what the migration declares', () => {
        it('both tables are in `pm`, forced, with the canonical policies and the RESTRICTIVE module policy', async () => {
            const rows = await prisma.$queryRaw<Array<{ tablename: string; policyname: string; permissive: string }>>`
                SELECT tablename, policyname, permissive FROM pg_policies WHERE schemaname = 'pm' AND tablename IN ('Page', 'PageContent')`;
            for (const table of ['Page', 'PageContent']) {
                const own = rows.filter((r) => r.tablename === table);
                expect(own.map((r) => r.policyname).sort()).toEqual(['module_visibility', 'superuser_bypass', 'tenant_isolation', 'tenant_isolation_insert']);
                expect(own.find((r) => r.policyname === 'module_visibility')?.permissive).toBe('RESTRICTIVE');
            }
            const forced = await prisma.$queryRaw<Array<{ relname: string }>>`
                SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                 WHERE n.nspname = 'pm' AND c.relrowsecurity AND c.relforcerowsecurity AND c.relname IN ('Page', 'PageContent') ORDER BY c.relname`;
            expect(forced.map((r) => r.relname)).toEqual(['Page', 'PageContent']);
        });

        it('the order compares in the C collation; the parent key and the scope trigger are checked at commit', async () => {
            const collation = await prisma.$queryRaw<Array<{ collation_name: string | null }>>`
                SELECT collation_name FROM information_schema.columns WHERE table_schema = 'pm' AND table_name = 'Page' AND column_name = 'sortKey'`;
            expect(collation).toEqual([{ collation_name: 'C' }]);
            const fk = await prisma.$queryRaw<Array<{ condeferrable: boolean; condeferred: boolean; confdeltype: string }>>`
                SELECT condeferrable, condeferred, confdeltype::text FROM pg_constraint
                 WHERE conname = 'Page_parentId_tenantId_fkey' AND conrelid = 'pm."Page"'::regclass`;
            expect(fk).toEqual([{ condeferrable: true, condeferred: true, confdeltype: 'a' }]);
            const trigger = await prisma.$queryRaw<Array<{ tgdeferrable: boolean; tginitdeferred: boolean }>>`
                SELECT tgdeferrable, tginitdeferred FROM pg_trigger WHERE tgname = 'page_same_scope' AND tgrelid = 'pm."Page"'::regclass`;
            expect(trigger).toEqual([{ tgdeferrable: true, tginitdeferred: true }]);
        });

        it('the two partial indexes hold the live trees only', async () => {
            const rows = await prisma.$queryRaw<Array<{ indexname: string; indexdef: string }>>`
                SELECT indexname, indexdef FROM pg_indexes
                 WHERE schemaname = 'pm' AND tablename = 'Page' AND indexname IN ('Page_live_project_tree', 'Page_live_workspace_tree') ORDER BY indexname`;
            expect(rows.map((r) => r.indexname)).toEqual(['Page_live_project_tree', 'Page_live_workspace_tree']);
            expect(rows[0]!.indexdef).toMatch(/\("tenantId", "projectId", "parentId", "sortKey"\) WHERE \(\("deletedAt" IS NULL\) AND \("projectId" IS NOT NULL\)\)/);
            expect(rows[1]!.indexdef).toMatch(/\("tenantId", "parentId", "sortKey"\) WHERE \(\("deletedAt" IS NULL\) AND \("projectId" IS NULL\)\)/);
        });

        it('app_user deletes pages (the purge) and never a content row on its own', async () => {
            const grants = await prisma.$queryRaw<Array<{ table_name: string; privilege_type: string }>>`
                SELECT table_name, privilege_type FROM information_schema.role_table_grants
                 WHERE table_schema = 'pm' AND grantee = 'app_user' AND table_name IN ('Page', 'PageContent')`;
            const of = (table: string) => grants.filter((g) => g.table_name === table).map((g) => g.privilege_type).sort();
            expect(of('Page')).toEqual(['DELETE', 'INSERT', 'SELECT', 'UPDATE']);
            expect(of('PageContent')).toEqual(['INSERT', 'SELECT', 'UPDATE']);
        });

        it('the CHECKs and the scope trigger bite whatever the writer', async () => {
            const base = { tenantId: A, createdByUserId: users.owner, sortKey: 'a0' };
            expect(await refusal(prisma.page.create({ data: { ...base, title: '' } }))).toMatch(/Page_title_length/);
            expect(await refusal(prisma.page.create({ data: { ...base, title: 'x'.repeat(201) } }))).toMatch(/Page_title_length/);
            expect(await refusal(prisma.page.create({ data: { ...base, title: 'Half deleted', deletedAt: new Date() } }))).toMatch(/Page_deletion_group/);
            const p = await prisma.page.create({ data: { ...base, title: 'Self' } });
            expect(await refusal(prisma.page.update({ where: { id: p.id }, data: { parentId: p.id } }))).toMatch(/Page_not_own_parent/);
            expect(await refusal(prisma.pageContent.create({ data: { tenantId: A, pageId: p.id, stateBytes: -1 } }))).toMatch(/PageContent_sizes/);
            // A project page under a workspace page: refused at commit.
            expect(await refusal(prisma.page.create({ data: { ...base, title: 'Elsewhere', projectId, parentId: p.id } }))).toMatch(/PAGE_SCOPE/);
            // The parent alone moved to a project, its child left in the workspace's tree: refused too.
            const child = await prisma.page.create({ data: { ...base, title: 'Child', parentId: p.id } });
            expect(await refusal(prisma.page.update({ where: { id: p.id }, data: { projectId } }))).toMatch(/PAGE_SCOPE/);
            // Both in one transaction pass.
            await prisma.$transaction([prisma.page.update({ where: { id: p.id }, data: { projectId } }), prisma.page.update({ where: { id: child.id }, data: { projectId } })]);
            // A page still named by a live child is not deleted out from under it.
            expect(await refusal(prisma.page.delete({ where: { id: p.id } }))).toMatch(/Page_parentId_tenantId_fkey|Foreign key/i);
            await prisma.page.deleteMany({ where: { id: { in: [p.id, child.id] } } });
        });
    });

    describe('isolation', () => {
        it('another workspace, and a context without PM, neither read, change, remove nor create pages or content', async () => {
            const p = await createPage(as('owner', 'OWNER'), { projectId: null, title: 'Isolated quokka page' });
            const outsiders = [as('ownerB', 'OWNER', B), as('owner', 'OWNER', A, 'OWNER', ['CRM'])];
            for (const ctx of outsiders) {
                expect(await runInTenantContext(ctx, (db) => db.page.count({ where: { tenantId: A } }))).toBe(0);
                expect(await runInTenantContext(ctx, (db) => db.pageContent.count({ where: { tenantId: A } }))).toBe(0);
                expect((await runInTenantContext(ctx, (db) => db.page.updateMany({ where: { tenantId: A }, data: { title: 'Taken' } }))).count).toBe(0);
                expect((await runInTenantContext(ctx, (db) => db.pageContent.updateMany({ where: { tenantId: A }, data: { stateBytes: 9 } }))).count).toBe(0);
                expect((await runInTenantContext(ctx, (db) => db.page.deleteMany({ where: { id: p.id } }))).count).toBe(0);
                await expect(
                    runInTenantContext(ctx, (db) => db.page.create({ data: { tenantId: A, title: 'Planted', sortKey: 'a0', createdByUserId: users.ownerB } })),
                ).rejects.toThrow(/row-level security/);
                await expect(runInTenantContext(ctx, (db) => db.pageContent.create({ data: { tenantId: A, pageId: p.id } }))).rejects.toThrow(/row-level security/);
            }
            const own = as('owner', 'OWNER');
            expect(await runInTenantContext(own, (db) => db.page.count({ where: { id: p.id } }))).toBe(1);
            expect(await runInTenantContext(own, (db) => db.pageContent.count({ where: { pageId: p.id } }))).toBe(1);
        });

        it("B's usecases read A's page as absent, and each search answers its own workspace", async () => {
            const ownerB = as('ownerB', 'OWNER', B);
            const p = await createPage(member(), { projectId: null, title: 'Lonely numbat page' });
            await createPage(ownerB, { projectId: null, title: 'Their numbat page' });
            expect(await reason(getPage(ownerB, p.id))).toBe('PAGE_NOT_FOUND');
            expect(await reason(renamePage(ownerB, p.id, 'Theirs', p.version))).toBe('PAGE_NOT_FOUND');
            expect(await reason(movePage(ownerB, p.id, { projectId: null, parentId: null }))).toBe('PAGE_NOT_FOUND');
            expect(await reason(deletePage(ownerB, p.id))).toBe('PAGE_NOT_FOUND');
            expect(await reason(createPage(ownerB, { projectId: null, parentId: p.id }))).toBe('PARENT_NOT_FOUND');
            expect(await reason(createPage(ownerB, { projectId }))).toBe('PROJECT_NOT_FOUND');
            expect((await searchPageTitles(member(), 'numbat')).pages.map((x) => x.title)).toEqual(['Lonely numbat page']);
            expect((await searchPageTitles(ownerB, 'NUMBAT')).pages.map((x) => x.title)).toEqual(['Their numbat page']);
        });
    });

    describe('create, order, depth and cycles', () => {
        it('creates a page with its empty content row, last among its siblings by default; after and before place it', async () => {
            const a = await createPage(member(), { projectId, title: 'Alpha' });
            expect(a).toMatchObject({ projectId, parentId: null, version: 1, contentUpdatedAt: null });
            // The shape A25's editor takes over from: no state, no projection, revision 0.
            expect(await prisma.pageContent.findUniqueOrThrow({ where: { pageId: a.id } })).toMatchObject({
                tenantId: A,
                yjsState: null,
                contentJson: null,
                plainText: null,
                schemaRevision: 0,
                stateBytes: 0,
            });
            const untitled = await createPage(member(), { projectId, parentId: a.id });
            expect(untitled.title).toBe('Untitled');
            const c = await createPage(member(), { projectId, parentId: a.id, title: 'Charlie' });
            await createPage(member(), { projectId, parentId: a.id, title: 'Bravo', afterId: untitled.id });
            await createPage(member(), { projectId, parentId: a.id, title: 'Zero', beforeId: untitled.id });
            expect(await titles({ projectId, parentId: a.id })).toEqual(['Zero', 'Untitled', 'Bravo', 'Charlie']);
            expect((await listPageChildren(member(), { projectId })).pages.find((x) => x.id === a.id)?.childCount).toBe(4);
            expect(await reason(createPage(member(), { projectId, parentId: a.id, title: 'Nowhere', afterId: a.id }))).toBe('PLACEMENT_NOT_SIBLING');
            // A parent in another tree reads as absent.
            expect(await reason(createPage(member(), { projectId: otherProjectId, parentId: c.id }))).toBe('PARENT_NOT_FOUND');
            expect(await reason(createPage(member(), { projectId: null, parentId: c.id }))).toBe('PARENT_NOT_FOUND');
            // Titles are sanitised and bounded.
            const s = await createPage(member(), { projectId, title: '  Notes <script>x</script>  ' });
            expect(s.title).toBe('Notes');
            expect(await reason(createPage(member(), { projectId, title: 'x'.repeat(201) }))).toBe('TITLE_TOO_LONG');
            expect(await prisma.auditLog.count({ where: { tenantId: A, action: 'PAGE_CREATED', entityId: a.id } })).toBe(1);
        });

        it('pages through a long list by its last page, and refuses a cursor from another list', async () => {
            const parent = await createPage(member(), { projectId, title: 'Long list' });
            const keys = Array.from({ length: 203 }, (_, i) => `a${String(i).padStart(3, '0')}V`);
            await prisma.page.createMany({ data: keys.map((sortKey, i) => ({ tenantId: A, projectId, parentId: parent.id, sortKey, title: `Row ${i}`, createdByUserId: users.member })) });
            const first = await listPageChildren(member(), { projectId, parentId: parent.id });
            expect(first.pages).toHaveLength(200);
            expect(first.nextAfter).toBe(first.pages[199]!.id);
            const second = await listPageChildren(member(), { projectId, parentId: parent.id, after: first.nextAfter! });
            expect(second.pages.map((x) => x.title)).toEqual(['Row 200', 'Row 201', 'Row 202']);
            expect(second.nextAfter).toBeNull();
            expect(await reason(listPageChildren(member(), { projectId, after: first.nextAfter! }))).toBe('CURSOR_INVALID');
            await deletePage(member(), parent.id);
        });

        it('nests at most ten levels, deleted pages counted, and refuses a cycle', async () => {
            const chain: string[] = [];
            let parentId: string | undefined;
            for (let level = 1; level <= 10; level++) {
                const p = await createPage(member(), { projectId: null, parentId, title: `Level ${level}` });
                chain.push(p.id);
                parentId = p.id;
            }
            expect(await reason(createPage(member(), { projectId: null, parentId: chain[9], title: 'Level 11' }))).toBe('PAGE_TOO_DEEP');
            const deepest = await getPage(member(), chain[9]!);
            expect(deepest).toMatchObject({ level: 10, subpageFits: false });
            expect(deepest.ancestors.map((a) => a.id)).toEqual(chain.slice(0, 9));
            expect(await reason(movePage(member(), chain[0]!, { projectId: null, parentId: chain[5]! }))).toBe('PAGE_WOULD_CYCLE');
            expect(await reason(movePage(member(), chain[0]!, { projectId: null, parentId: chain[0]! }))).toBe('PAGE_WOULD_CYCLE');
            // A root with one deleted child, two levels high, cannot go under level 9.
            const root = await createPage(member(), { projectId: null, title: 'Loose root' });
            const kid = await createPage(member(), { projectId: null, parentId: root.id, title: 'Loose kid' });
            await deletePage(member(), kid.id);
            expect(await reason(movePage(member(), root.id, { projectId: null, parentId: chain[8]! }))).toBe('PAGE_TOO_DEEP');
            expect((await movePage(member(), root.id, { projectId: null, parentId: chain[7]! })).parentId).toBe(chain[7]);
        });
    });

    describe('rename', () => {
        it('needs the version it was based on, refuses a stale one, sanitises, audits both titles', async () => {
            const p = await createPage(member(), { projectId, title: 'Draft spec' });
            expect(await status(renamePage(member(), p.id, 'Spec', undefined))).toBe(428);
            const renamed = await renamePage(member(), p.id, 'Spec <b>v1</b>', p.version);
            expect(renamed).toMatchObject({ title: 'Spec v1', version: p.version + 1 });
            // The same title again is no change and no version.
            expect((await renamePage(member(), p.id, 'Spec v1', renamed.version)).version).toBe(renamed.version);
            expect(await reason(renamePage(member(), p.id, 'Spec v2', p.version))).toBe('VERSION_CONFLICT');
            expect(await reason(renamePage(member(), p.id, '   ', renamed.version))).toBe('TITLE_REQUIRED');
            const entries = await prisma.auditLog.findMany({ where: { tenantId: A, action: 'PAGE_RENAMED', entityId: p.id } });
            expect(entries).toHaveLength(1);
            expect(JSON.stringify(entries[0])).toContain('Draft spec');
        });
    });

    describe('moves', () => {
        it('reorders among siblings, and moves a subtree to another tree with its deleted rows', async () => {
            const top = await createPage(member(), { projectId, title: 'Move me' });
            const child = await createPage(member(), { projectId, parentId: top.id, title: 'Its child' });
            const gone = await createPage(member(), { projectId, parentId: child.id, title: 'Deleted grandchild' });
            await deletePage(member(), gone.id);
            const first = await createPage(member(), { projectId: otherProjectId, title: 'First there' });
            const moved = await movePage(member(), top.id, { projectId: otherProjectId, parentId: null, beforeId: first.id });
            expect(moved).toMatchObject({ projectId: otherProjectId, parentId: null, version: top.version + 1 });
            const rows = await prisma.page.findMany({ where: { id: { in: [top.id, child.id, gone.id] } }, select: { projectId: true } });
            expect(rows.map((r) => r.projectId)).toEqual([otherProjectId, otherProjectId, otherProjectId]);
            expect(await titles({ projectId: otherProjectId })).toEqual(['Move me', 'First there']);
            // Reorder within the same parent, then to the workspace's tree.
            await movePage(member(), top.id, { projectId: otherProjectId, parentId: null, afterId: first.id });
            expect(await titles({ projectId: otherProjectId })).toEqual(['First there', 'Move me']);
            await movePage(member(), top.id, { projectId: null, parentId: null });
            expect((await prisma.page.findUniqueOrThrow({ where: { id: gone.id } })).projectId).toBeNull();
            const entry = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: A, action: 'PAGE_MOVED', entityId: top.id }, orderBy: { createdAt: 'asc' } });
            expect(JSON.stringify(entry)).toContain(otherProjectId);
            // A move may leave the version out; one that names a stale version is refused.
            expect(await reason(movePage(member(), top.id, { projectId: null, parentId: null }, 1))).toBe('VERSION_CONFLICT');
            expect(await reason(movePage(member(), top.id, { projectId: 'nowhere', parentId: null }))).toBe('PROJECT_NOT_FOUND');
            expect(await reason(movePage(member(), top.id, { projectId, parentId: first.id }))).toBe('PARENT_NOT_FOUND');
        });
    });

    describe('visibility, archived and deleted projects', () => {
        it('the keys: a Viewer reads and writes nothing, a Guest and a person without a role read nothing', async () => {
            const p = await createPage(member(), { projectId: null, title: 'Readable' });
            expect((await getPage(viewer(), p.id)).affordances).toEqual({ view: true, create: false, edit: false, delete: false });
            expect((await getPage(member(), p.id)).affordances).toEqual({ view: true, create: true, edit: true, delete: true });
            expect(await reason(createPage(viewer(), { projectId: null, title: 'No' }))).toBe('PM_PAGES_CREATE_REQUIRED');
            expect(await reason(renamePage(viewer(), p.id, 'No', p.version))).toBe('PM_PAGES_EDIT_REQUIRED');
            expect(await reason(movePage(viewer(), p.id, { projectId, parentId: null }))).toBe('PM_PAGES_EDIT_REQUIRED');
            expect(await reason(deletePage(viewer(), p.id))).toBe('PM_PAGES_DELETE_REQUIRED');
            expect(await reason(restorePage(viewer(), p.id))).toBe('PM_PAGES_DELETE_REQUIRED');
            expect(await reason(listDeletedPages(viewer(), { kind: 'workspace' }))).toBe('PM_PAGES_DELETE_REQUIRED');
            for (const role of ['GUEST', null]) {
                expect(await reason(getPage(as('viewer', role), p.id))).toBe('PM_PAGES_VIEW_REQUIRED');
                expect(await reason(listPageChildren(as('viewer', role), {}))).toBe('PM_PAGES_VIEW_REQUIRED');
                expect(await reason(searchPageTitles(as('viewer', role), 'Readable'))).toBe('PM_PAGES_VIEW_REQUIRED');
            }
            expect(await prisma.auditLog.count({ where: { tenantId: A, userId: users.viewer, action: 'AUTHZ_DENIED' } })).toBeGreaterThanOrEqual(12);
        });

        it("an archived project's pages read and take no write; a deleted project hides its pages", async () => {
            const owner = as('owner', 'OWNER');
            const archived = await createProject(owner, { teamId, name: 'Archived', keyPrefix: 'ARC' });
            const p = await createPage(member(), { projectId: archived.id, title: 'Kept wombat' });
            const gone = await createPage(member(), { projectId: archived.id, title: 'Gone wombat' });
            await deletePage(member(), gone.id);
            expect((await searchPageTitles(member(), 'wombat')).pages.map((x) => x.title)).toEqual(['Kept wombat']);
            await setProjectArchived(owner, archived.id, true);
            expect((await getPage(member(), p.id)).affordances).toEqual({ view: true, create: false, edit: false, delete: false });
            expect((await getPageTree(member(), { kind: 'project', projectId: archived.id })).affordances.create).toBe(false);
            const loose = await createPage(member(), { projectId: null, title: 'Loose' });
            for (const write of [
                renamePage(member(), p.id, 'Changed', p.version),
                createPage(member(), { projectId: archived.id, title: 'New' }),
                deletePage(member(), p.id),
                restorePage(member(), gone.id),
                movePage(member(), loose.id, { projectId: archived.id, parentId: null }),
                movePage(member(), p.id, { projectId: null, parentId: null }),
            ]) {
                expect(await reason(write)).toBe('PROJECT_ARCHIVED');
            }
            // The title search leaves an archived project's pages out, as the work-item list leaves its items out.
            expect((await searchPageTitles(member(), 'wombat')).pages).toEqual([]);

            const doomed = await createProject(owner, { teamId, name: 'Doomed', keyPrefix: 'DOO' });
            const q = await createPage(member(), { projectId: doomed.id, title: 'Hidden with it' });
            await deleteProject(owner, doomed.id);
            expect(await reason(getPage(member(), q.id))).toBe('PAGE_NOT_FOUND');
            expect(await reason(listPageChildren(member(), { projectId: doomed.id }))).toBe('PROJECT_NOT_FOUND');
        });

        it('the title search reads what was typed: `%` and `_` match themselves, one character finds nothing, one tree when named', async () => {
            await createPage(member(), { projectId, title: 'Growth 100% plan' });
            await createPage(member(), { projectId: null, title: 'Growth 1000 plan' });
            const found = async (text: string, tree?: Parameters<typeof searchPageTitles>[2]) => (await searchPageTitles(member(), text, tree)).pages.map((x) => x.title);
            expect(await found('100%')).toEqual(['Growth 100% plan']);
            expect(await found('growth  1')).toEqual(['Growth 100% plan', 'Growth 1000 plan']);
            expect(await found('growth', { kind: 'workspace' })).toEqual(['Growth 1000 plan']);
            expect(await found('growth', { kind: 'project', projectId })).toEqual(['Growth 100% plan']);
            expect(await found('g')).toEqual([]);
        });
    });

    describe('delete, restore and the Deleted list', () => {
        it('deletes a subtree as one group; only its root restores it, under a live parent; a taken key is placed again', async () => {
            const parent = await createPage(member(), { projectId, title: 'Group parent' });
            const root = await createPage(member(), { projectId, parentId: parent.id, title: 'Group root' });
            const a = await createPage(member(), { projectId, parentId: root.id, title: 'Group a' });
            const b = await createPage(member(), { projectId, parentId: a.id, title: 'Group b' });
            expect((await deletePage(member(), root.id)).pages).toBe(3);
            const rows = await prisma.page.findMany({ where: { id: { in: [root.id, a.id, b.id] } }, select: { deletionId: true } });
            expect(new Set(rows.map((r) => r.deletionId)).size).toBe(1);
            expect(await reason(getPage(member(), a.id))).toBe('PAGE_NOT_FOUND');
            expect(await reason(restorePage(member(), a.id))).toBe('DELETED_WITH_PARENT');
            const deleted = (await listDeletedPages(member(), { kind: 'project', projectId })).pages;
            expect(deleted.find((d) => d.id === root.id)?.groupSize).toBe(3);
            expect(deleted.find((d) => d.id === a.id)).toBeUndefined();
            expect((await listDeletedPages(member(), { kind: 'workspace' })).pages.find((d) => d.id === root.id)).toBeUndefined();

            // A parent deleted after: the root waits for it.
            await deletePage(member(), parent.id);
            expect(await reason(restorePage(member(), root.id))).toBe('PARENT_DELETED');
            await restorePage(member(), parent.id);

            // A live sibling now holds the root's key: the root comes back right after it.
            const rootRow = await prisma.page.findUniqueOrThrow({ where: { id: root.id } });
            await prisma.page.create({ data: { tenantId: A, projectId, parentId: parent.id, sortKey: rootRow.sortKey, title: 'Twin', createdByUserId: users.owner } });
            expect((await restorePage(member(), root.id)).id).toBe(root.id);
            const restored = await prisma.page.findUniqueOrThrow({ where: { id: root.id } });
            expect(restored.sortKey > rootRow.sortKey).toBe(true);
            expect(await titles({ projectId, parentId: parent.id })).toEqual(['Twin', 'Group root']);
            expect((await getPage(member(), b.id)).ancestors.map((x) => x.id)).toEqual([parent.id, root.id, a.id]);
            expect(await prisma.auditLog.count({ where: { tenantId: A, action: 'PAGE_RESTORED', entityId: root.id } })).toBe(1);
            // A live page is nothing to restore.
            expect(await reason(restorePage(member(), root.id))).toBe('PAGE_NOT_FOUND');
        });
    });

    describe('the nightly jobs', () => {
        it('purges the groups past the window only, their content with them, with one entry that carries counts and no title', async () => {
            const old = await createPage(member(), { projectId: null, title: 'Old secret title' });
            const oldKid = await createPage(member(), { projectId: null, parentId: old.id, title: 'Old kid' });
            const fresh = await createPage(member(), { projectId: null, title: 'Fresh' });
            await deletePage(member(), old.id);
            await deletePage(member(), fresh.id);
            await prisma.page.updateMany({ where: { id: { in: [old.id, oldKid.id] } }, data: { deletedAt: new Date(Date.now() - (PAGE_PURGE_DAYS + 1) * DAY) } });
            expect(await purgeWorkspacePages(as('owner', 'OWNER'))).toEqual({ pages: 2, groups: 1 });
            expect(await prisma.page.count({ where: { id: { in: [old.id, oldKid.id] } } })).toBe(0);
            expect(await prisma.pageContent.count({ where: { pageId: { in: [old.id, oldKid.id] } } })).toBe(0);
            expect(await prisma.page.count({ where: { id: fresh.id } })).toBe(1);
            const entries = await prisma.auditLog.findMany({ where: { tenantId: A, action: 'PAGES_PURGED' } });
            expect(entries).toHaveLength(1);
            expect(JSON.stringify(entries[0])).not.toContain('secret');
            // Nothing left to purge: no second entry.
            expect(await purgeWorkspacePages(as('owner', 'OWNER'))).toEqual({ pages: 0, groups: 0 });
            expect(await prisma.auditLog.count({ where: { tenantId: A, action: 'PAGES_PURGED' } })).toBe(1);
        });

        it('rebalances a sibling group whose keys passed 64 characters, keeping its order', async () => {
            const parent = await createPage(member(), { projectId: null, title: 'Crowded' });
            const ids: string[] = [];
            for (const [i, sortKey] of ['a0', 'a0'.padEnd(70, 'V'), 'a0'.padEnd(71, 'W'), 'a1'].entries()) {
                ids.push((await prisma.page.create({ data: { tenantId: A, parentId: parent.id, sortKey, title: `Crowd ${i}`, createdByUserId: users.owner } })).id);
            }
            const versions = await prisma.page.findMany({ where: { parentId: parent.id }, select: { version: true } });
            expect(await rebalanceWorkspacePageSortKeys(as('owner', 'OWNER'))).toEqual({ groups: 1, pages: 4 });
            const rows = await prisma.page.findMany({ where: { parentId: parent.id }, orderBy: [{ sortKey: 'asc' }, { id: 'asc' }], select: { id: true, sortKey: true, version: true } });
            expect(rows.map((x) => x.id)).toEqual(ids);
            expect(rows.every((x) => x.sortKey.length <= 64)).toBe(true);
            expect(rows.map((x) => x.version)).toEqual(versions.map((x) => x.version));
        });
    });

    describe('tree writes at once', () => {
        it('thirty of every kind in one workspace all succeed, and the trees stay whole', async () => {
            expect(PAGE_TREE_WRITES_PER_WORKSPACE).toBe(1);
            const burst = await createProject(as('owner', 'OWNER'), { teamId, name: 'Burst', keyPrefix: 'BUR' });
            const parent = await createPage(member(), { projectId: burst.id, title: 'Parent' });
            const make = async (n: number, title: string) => {
                const out: string[] = [];
                for (let i = 0; i < n; i++) out.push((await createPage(member(), { projectId: burst.id, title: `${title} ${i}` })).id);
                return out;
            };
            const movers = await make(6, 'Mover');
            const doomed = await make(4, 'Doomed');
            const gone = await make(4, 'Gone');
            for (const id of gone) await deletePage(member(), id);
            const settled = await Promise.allSettled<unknown>([
                ...Array.from({ length: 13 }, (_, i) => createPage(member(), { projectId: burst.id, parentId: parent.id, title: `Child ${i}` })),
                ...movers.slice(0, 3).map((id) => movePage(member(), id, { projectId: burst.id, parentId: parent.id })),
                ...movers.slice(3).map((id) => movePage(member(), id, { projectId: null, parentId: null })),
                ...doomed.map((id) => deletePage(member(), id)),
                ...gone.map((id) => restorePage(member(), id)),
            ]);
            expect(settled.flatMap((s) => (s.status === 'rejected' ? [String(s.reason)] : []))).toEqual([]);
            const children = await prisma.page.findMany({ where: { parentId: parent.id, deletedAt: null }, select: { sortKey: true } });
            expect(children).toHaveLength(16);
            expect(new Set(children.map((c) => c.sortKey)).size).toBe(16);
            const strays = await prisma.$queryRaw<Array<{ n: bigint }>>`
                SELECT count(*) AS n FROM pm."Page" c JOIN pm."Page" p ON p."id" = c."parentId"
                 WHERE c."tenantId" = ${A} AND p."projectId" IS DISTINCT FROM c."projectId"`;
            expect(Number(strays[0]!.n)).toBe(0);
            expect(await prisma.page.count({ where: { id: { in: doomed }, deletedAt: null } })).toBe(0);
            expect(await prisma.page.count({ where: { id: { in: gone }, deletedAt: null } })).toBe(4);
        });

        it('two pages moved under each other: one move wins, no cycle', async () => {
            const a = await createPage(member(), { projectId: null, title: 'A' });
            const b = await createPage(member(), { projectId: null, title: 'B' });
            const reasons = await Promise.all([
                reason(movePage(member(), a.id, { projectId: null, parentId: b.id })),
                reason(movePage(member(), b.id, { projectId: null, parentId: a.id })),
            ]);
            expect(reasons.sort()).toEqual(['PAGE_WOULD_CYCLE', 'written']);
        });
    });

    describe("the browser's pages (A24b)", () => {
        it('a tree by its project key with the writes it offers, and the trees a page may move to', async () => {
            const live = await createProject(as('owner', 'OWNER'), { teamId, name: 'Shown', keyPrefix: 'SHW' });
            const old = await createProject(as('owner', 'OWNER'), { teamId, name: 'Archived', keyPrefix: 'OLD' });
            await createPage(member(), { projectId: live.id, title: 'Shown page' });
            await createPage(member(), { projectId: old.id, title: 'Old page' });
            await setProjectArchived(as('owner', 'OWNER'), old.id, true);

            mockCtx = member();
            const tree = await pageTreePageContext(A, 'shw', 'Workspace pages');
            expect(tree.scope).toMatchObject({ kind: 'project', projectId: live.id, keyPrefix: 'SHW', archived: false });
            expect(tree.children.pages.map((p) => p.title)).toEqual(['Shown page']);
            expect(tree.affordances).toEqual({ view: true, create: true, edit: true, delete: true });
            expect(tree.trees[0]).toEqual({ key: { kind: 'workspace' }, label: 'Workspace pages' });
            expect(tree.trees).toContainEqual({ key: { kind: 'project', projectId: live.id }, label: 'Shown (SHW)', project: { name: 'Shown', keyPrefix: 'SHW', isPrivate: false } });
            expect(tree.trees.map((t) => t.label)).not.toContain('Archived (OLD)');

            // An archived project's pages are read, with no write offered.
            const archived = await pageTreePageContext(A, 'OLD', 'Workspace pages');
            expect(archived.scope).toMatchObject({ kind: 'project', archived: true });
            expect(archived.children.pages.map((p) => p.title)).toEqual(['Old page']);
            expect(archived.affordances).toEqual({ view: true, create: false, edit: false, delete: false });

            expect((await pageTreePageContext(A, null, 'Workspace pages')).scope).toEqual({ kind: 'workspace' });
        });

        it('a page with its tree; a viewer is offered no write; unknown, deleted and refused are the 404 page', async () => {
            const page = await createPage(member(), { projectId, title: 'Opened' });
            mockCtx = viewer();
            const seen = await pagePageContext(A, page.id, 'Workspace pages');
            expect(seen.detail).toMatchObject({ page: { id: page.id, title: 'Opened' }, scope: { kind: 'project', projectId }, level: 1, subpageFits: true });
            expect(seen.detail.affordances).toEqual({ view: true, create: false, edit: false, delete: false });

            expect(await refusal(pageTreePageContext(A, 'NOPE', 'Workspace pages'))).toBe('NEXT_NOT_FOUND');
            await deletePage(member(), page.id);
            expect(await refusal(pagePageContext(A, page.id, 'Workspace pages'))).toBe('NEXT_NOT_FOUND');
            // A guest of the module reads no page: the same 404, never a 403.
            mockCtx = as('viewer', 'GUEST');
            expect(await refusal(pageTreePageContext(A, null, 'Workspace pages'))).toBe('NEXT_NOT_FOUND');
        });
    });
});
