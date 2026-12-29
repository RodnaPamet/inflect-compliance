/**
 * Search over PM pages (Islestone module A11d), against a real database:
 *
 *   - the store path writes a page body's vector in its own transaction,
 *     replaces it when the text changes and leaves it, time and all, when it
 *     does not; a page comment's add and edit write its vector, its delete (a
 *     root with its replies) removes theirs;
 *   - `searchPages` finds a page by its title, its body or a comment, says
 *     where, keeps a title hit above every text hit, carries snippets, and
 *     tells nothing of a deleted page, a deleted comment, an archived
 *     project's page or another workspace's: no hit, count, snippet or bound;
 *     a caller who may not read pages is refused, and so is a workspace
 *     without the module;
 *   - deleted pages keep their vectors, a restore finds the page again with no
 *     rebuild, and the page's purge takes them by cascade;
 *   - `PageSearchVector` is isolated between two workspaces, the search
 *     functions read the transaction's workspace whatever the context names,
 *     and answer nothing without a workspace or without the module held;
 *   - the rebuild writes missing vectors of bodies and page comments, keeps a
 *     vector's time, removes a deleted comment's, and changes nothing on a
 *     second run.
 *
 * Islestone's `tests/integration/page-search.test.ts` (sub-phase 4.1f, same
 * licensor; its owner decisions 245, 250 and 347). Its walk over 100,000
 * vectors is the plan checks' at 100k.
 */
import type { PrismaClient, Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import * as Y from 'yjs';

import type { ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import { PageContentRepository } from '@/app-layer/repositories/pm/PageContentRepository';
import { PageRepository } from '@/app-layer/repositories/pm/PageRepository';
import { PageSearchVectorRepository } from '@/app-layer/repositories/pm/PageSearchVectorRepository';
import type { RequestContext } from '@/app-layer/types';
import { createPage, deletePage, restorePage, searchPageTitles } from '@/app-layer/usecases/pm/page';
import { addPageComment, deletePageComment, editPageComment } from '@/app-layer/usecases/pm/page-comment';
import { storePageContent } from '@/app-layer/usecases/pm/page-content-store';
import { searchPages } from '@/app-layer/usecases/pm/page-search';
import { createProject, setProjectArchived } from '@/app-layer/usecases/pm/project';
import { rebuildSearchIndex } from '@/app-layer/usecases/pm/search-index';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { runInTenantContext } from '@/lib/db-context';
import { AppError } from '@/lib/errors/types';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { runInPmContext } from '@/lib/pm/db-context';
import { replaceDocContent } from '@/lib/pm/pages/projection';
import { hashForLookup } from '@/lib/security/encryption';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-ps-a-${SUITE}`;
const B = `pm-ps-b-${SUITE}`;
const ORG = `pm-ps-org-${SUITE}`;
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;
const ALL: ProjectVisibility = { kind: 'ALL' };

interface Person {
    userId: string;
    tenantId: string;
    role: Role;
    pmRole: string;
}

const people: Record<string, Person> = {};
let orgId = '';

/** The request context the route would build for `name`. */
function as(name: string, heldModules: RequestContext['heldModules'] = ['PM']): RequestContext {
    const p = people[name]!;
    const moduleRoles = { PM: p.pmRole };
    return makeRequestContext(p.role, {
        tenantId: p.tenantId,
        tenantSlug: p.tenantId,
        userId: p.userId,
        heldModules,
        moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole(p.role), moduleRoles as never),
    });
}

async function person(name: string, tenantId: string, role: Role, pmRole: string): Promise<void> {
    const email = `pm-ps-${name}-${SUITE}@example.com`;
    const user = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name } });
    await prisma.tenantMembership.create({ data: { tenantId, userId: user.id, role } });
    await prisma.tenantModuleRole.create({ data: { tenantId, userId: user.id, module: 'PM', role: pmRole } });
    people[name] = { userId: user.id, tenantId, role, pmRole };
}

const doc = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });

function stateOf(text: string): Uint8Array {
    const d = new Y.Doc();
    if (!replaceDocContent(d, doc(text))) throw new Error('the fixture does not project');
    return Y.encodeStateAsUpdate(d);
}

const store = (pageId: string, text: string, tenantId = A) => storePageContent({ tenantId, pageId, state: stateOf(text), auditFor: [] });

/** The vectors of one page, as the superuser, the body's first. */
const vectors = (pageId: string) =>
    prisma.$queryRaw<Array<{ commentId: string | null; lexemes: string; updatedAt: Date }>>`
        SELECT "commentId", "lexemes"::text AS "lexemes", "updatedAt" FROM "pm"."PageSearchVector" WHERE "pageId" = ${pageId} ORDER BY "commentId" NULLS FIRST`;

describeFn('search over PM pages', () => {
    let projectId = '';

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = `${A},${B}`;
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        for (const t of [A, B]) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        await person('olive', A, 'OWNER', 'OWNER');
        await person('max', A, 'EDITOR', 'MEMBER');
        await person('vic', A, 'READER', 'VIEWER');
        await person('gus', A, 'PROJECT_GUEST', 'GUEST');
        await person('otto', B, 'OWNER', 'OWNER');
        const teamId = (await createTeam(as('olive'), { name: 'Core' })).id;
        projectId = (await createProject(as('olive'), { teamId, name: 'Harbour', keyPrefix: 'HBR' })).id;
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        const userIds = Object.values(people).map((p) => p.userId);
        await deleteAuditRowsForTenants(prisma, [A, B]);
        await prisma.tenant.updateMany({ where: { id: { in: [A, B] } }, data: { deletedAt: new Date() } });
        await prisma.notification.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.tenantModuleRole.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.tenant.deleteMany({ where: { id: { in: [A, B] } } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, userIds);
        await prisma.user.deleteMany({ where: { id: { in: userIds } } });
        await prisma.$disconnect();
    });

    it("the store path writes the body's vector, replaces it when the text changes, and leaves it when it does not", async () => {
        const page = await createPage(as('olive'), { projectId: null, title: 'Lighthouse' });
        expect(await vectors(page.id)).toEqual([]);
        await store(page.id, 'The lighthouse inspection is due');
        const [first] = await vectors(page.id);
        expect(first!.commentId).toBeNull();
        expect(first!.lexemes).toContain("'inspect'");

        await store(page.id, 'The lighthouse inspection is due');
        const [same] = await vectors(page.id);
        expect(same!.updatedAt.getTime()).toBe(first!.updatedAt.getTime());

        await store(page.id, 'The harbour crane');
        const after = await vectors(page.id);
        expect(after).toHaveLength(1);
        expect(after[0]!.lexemes).toContain("'crane'");
        expect(after[0]!.lexemes).not.toContain("'inspect'");
    });

    it("a page comment's add and edit write its vector; deleting a root removes its replies' too", async () => {
        const page = await createPage(as('olive'), { projectId, title: 'Moorings' });
        const root = await addPageComment(as('max'), page.id, { body: 'Check the anemometer calibration' });
        const reply = await addPageComment(as('olive'), page.id, { body: 'The barometer too', parentCommentId: root.id });
        const lexemesOf = async (commentId: string) => (await vectors(page.id)).find((r) => r.commentId === commentId)?.lexemes;
        expect((await vectors(page.id)).map((r) => r.commentId).sort()).toEqual([root.id, reply.id].sort());
        expect(await lexemesOf(root.id)).toContain("'anemomet'");

        await editPageComment(as('max'), page.id, root.id, { body: 'Check the windsock' });
        expect(await lexemesOf(root.id)).toContain("'windsock'");
        expect(await lexemesOf(root.id)).not.toContain("'anemomet'");

        await deletePageComment(as('max'), page.id, root.id);
        expect(await vectors(page.id)).toEqual([]);
    });

    describe('searchPages', () => {
        const pages: Record<string, string> = {};

        beforeAll(async () => {
            pages.titled = (await createPage(as('olive'), { projectId, title: 'Quayside handbook' })).id;
            await store(pages.titled, 'Every quayside berth is numbered');
            pages.body = (await createPage(as('olive'), { projectId: null, title: 'Notes' })).id;
            await store(pages.body, 'Tidal quayside surveys run weekly');
            pages.commented = (await createPage(as('olive'), { projectId, title: 'Plans' })).id;
            await addPageComment(as('max'), pages.commented, { body: 'Ask about the quayside cranes' });
            pages.deleted = (await createPage(as('olive'), { projectId: null, title: 'Quayside gone' })).id;
            await store(pages.deleted, 'Old quayside text');
            await deletePage(as('olive'), pages.deleted);
            // The other workspace holds a page with the same word.
            pages.other = (await createPage(as('otto'), { projectId: null, title: 'Quayside elsewhere' })).id;
            await store(pages.other, 'quayside elsewhere', B);
        });

        it('finds a page by its title, its body or a comment, says where, and keeps a title hit first', async () => {
            const r = await searchPages(as('vic'), 'quayside', { perTypeLimit: 10 });
            const hit = (id: string) => r.hits.find((h) => h.id === id);
            expect(r.hits.map((h) => h.id).sort()).toEqual([pages.titled, pages.body, pages.commented].sort());
            expect(r.hits[0]).toMatchObject({ type: 'page', id: pages.titled, matchedIn: 'title', snippet: null, subtitle: null, href: `/t/${A}/pm/pages/${pages.titled}` });
            expect(hit(pages.body!)).toMatchObject({ matchedIn: 'body', snippet: 'Tidal quayside surveys run weekly' });
            expect(hit(pages.commented!)).toMatchObject({ matchedIn: 'comment', snippet: 'Ask about the quayside cranes' });
            expect(r.meta).toMatchObject({ perTypeCounts: { page: 3 }, contentMatchesBounded: false, truncated: false });
        });

        it('stems both languages', async () => {
            const page = await createPage(as('olive'), { projectId: null, title: 'Бележки' });
            await store(page.id, 'Фактурите за пристанището са платени');
            expect((await searchPages(as('vic'), 'фактура')).hits.map((h) => h.id)).toEqual([page.id]);
            expect((await searchPages(as('vic'), 'бележка')).hits.map((h) => h.id)).toEqual([page.id]);
            expect((await searchPages(as('vic'), 'survey')).hits.map((h) => h.id)).toEqual([pages.body]);
        });

        it("tells nothing of an archived project's page, and finds it again when the project is unarchived", async () => {
            await setProjectArchived(as('olive'), projectId, true);
            try {
                const r = await searchPages(as('olive'), 'quayside');
                expect(r.hits.map((h) => h.id)).toEqual([pages.body]);
                expect(r.meta).toMatchObject({ perTypeCounts: { page: 1 }, truncated: false });
            } finally {
                await setProjectArchived(as('olive'), projectId, false);
            }
            expect((await searchPages(as('olive'), 'quayside')).hits).toHaveLength(3);
        });

        it('a deleted page keeps its vector, unseen, and a restore needs no rebuild', async () => {
            const page = await createPage(as('olive'), { projectId: null, title: 'Tides' });
            await store(page.id, 'Neap tables for the estuary');
            await deletePage(as('olive'), page.id);
            expect((await vectors(page.id)).map((v) => v.commentId)).toEqual([null]);
            expect((await searchPages(as('olive'), 'estuary')).hits).toEqual([]);
            await restorePage(as('olive'), page.id);
            expect((await searchPages(as('olive'), 'estuary')).hits.map((h) => h.id)).toEqual([page.id]);
            // The purge deletes the row; its vectors go by cascade.
            await prisma.page.delete({ where: { id: page.id } });
            expect(await vectors(page.id)).toEqual([]);
        });

        it('an empty query reads nothing; a caller who may not read pages, or a workspace without the module, is refused', async () => {
            await expect(searchPages(as('olive'), ' ')).resolves.toMatchObject({ hits: [], meta: { perTypeCounts: { page: 0 } } });
            const refusal = (p: Promise<unknown>) => p.then(() => 'answered', (e: unknown) => (e instanceof AppError ? [e.status, (e.details as { reason?: string } | undefined)?.reason] : e));
            expect(await refusal(searchPages(as('gus'), 'quayside'))).toEqual([403, 'PM_PAGES_VIEW_REQUIRED']);
            process.env.MODULE_PREVIEW_PM_TENANTS = B;
            const grant = { where: { organizationId: orgId, module: 'PM' as const } };
            await prisma.organizationModuleGrant.deleteMany(grant);
            try {
                expect(await refusal(searchPages(as('olive'), 'quayside'))).toEqual([404, 'MODULE_NOT_GRANTED']);
            } finally {
                process.env.MODULE_PREVIEW_PM_TENANTS = `${A},${B}`;
                await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
            }
        });

        it("the move dialog's title search is the same match, in one tree when named", async () => {
            const titles = async (q: string, tree?: Parameters<typeof searchPageTitles>[2]) => (await searchPageTitles(as('max'), q, tree)).pages.map((p) => p.title);
            expect(await titles('handbooks')).toEqual(['Quayside handbook']);
            expect(await titles('quayside', { kind: 'workspace' })).toEqual([]);
            expect(await titles('quayside', { kind: 'project', projectId })).toEqual(['Quayside handbook']);
        });

        it('the vectors are isolated between workspaces, and the functions read the workspace of the transaction', async () => {
            const count = (ctx: RequestContext) =>
                runInPmContext(ctx, (db) => db.$queryRaw<Array<{ pageId: string }>>`SELECT DISTINCT "pageId" FROM "pm"."PageSearchVector"`).then((rows) => rows.map((r) => r.pageId));
            expect(await count(as('otto'))).toEqual([pages.other]);
            expect(await count(as('olive'))).not.toContain(pages.other);
            // A context naming workspace A inside B's transaction still reads B's.
            const forged = await runInPmContext(as('otto'), async (db) => ({
                contents: (await PageSearchVectorRepository.matchPages(db, as('olive'), ALL, 'quayside', 100)).matches.map((m) => m.pageId),
                titles: (await PageRepository.searchTitleIds(db, as('olive'), ALL, 'quayside', { limit: 100 })).map((t) => t.id),
            }));
            expect(forged).toEqual({ contents: [pages.other], titles: [pages.other] });
            // A write naming another workspace's page is refused by the composite key.
            await expect(
                runInPmContext(as('otto'), (db) => PageSearchVectorRepository.replaceForSource(db, as('otto'), { pageId: pages.body!, commentId: null }, 'stolen')),
            ).rejects.toThrow();
        });

        it('a project outside the visibility input never matches; without the module held nothing does', async () => {
            const read = (ctx: RequestContext, v: ProjectVisibility) =>
                runInTenantContext(ctx, async (db) => ({
                    contents: (await PageSearchVectorRepository.matchPages(db, ctx, v, 'quayside', 100)).matches.map((m) => m.pageId).sort(),
                    titles: (await PageRepository.searchTitleIds(db, ctx, v, 'quayside', { limit: 100 })).map((t) => t.id),
                }));
            expect(await read(as('olive'), ALL)).toEqual({ contents: [pages.titled, pages.body, pages.commented].sort(), titles: [pages.titled] });
            // The workspace's own tree is every reader's of pages; a project's follows its grant.
            expect(await read(as('olive'), { kind: 'GRANTED', projectIds: [] })).toEqual({ contents: [pages.body], titles: [] });
            expect(await read(as('olive', []), ALL)).toEqual({ contents: [], titles: [] });
            expect(await read(as('olive', ['CRM', 'ERP']), ALL)).toEqual({ contents: [], titles: [] });
        });

        it('with no workspace set the functions return nothing, as app_user', async () => {
            const counts = await prisma.$transaction(async (tx) => {
                await tx.$executeRawUnsafe('SET LOCAL ROLE app_user');
                await tx.$executeRawUnsafe(`SELECT set_config('app.held_modules', 'PM', true)`);
                const n = async (sql: string) => Number((await tx.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM "pm".${sql}`))[0]!.n);
                return [await n(`search_page_titles('quayside', '%quayside%', 'quayside%', true, '{}', 100)`), await n(`search_page_contents('quayside', true, '{}', 1000)`)];
            });
            expect(counts).toEqual([0, 0]);
        });
    });

    describe('the rebuild', () => {
        it("writes missing vectors of bodies and page comments, keeps their time, removes a deleted comment's, then changes nothing", async () => {
            const page = await createPage(as('olive'), { projectId: null, title: 'Rebuilt' });
            await store(page.id, 'Buoy maintenance schedule');
            const c1 = await addPageComment(as('max'), page.id, { body: 'Paint the buoys' });
            const c2 = await addPageComment(as('max'), page.id, { body: 'Replace the chains' });
            await prisma.$executeRaw`DELETE FROM "pm"."PageSearchVector" WHERE "pageId" = ${page.id} AND ("commentId" IS NULL OR "commentId" = ${c1.id})`;
            // A comment whose delete raced its vector: soft-deleted, its row left behind, and never found.
            await prisma.$executeRaw`UPDATE "pm"."PmComment" SET "deletedAt" = now() WHERE "id" = ${c2.id}`;
            expect((await searchPages(as('olive'), 'chains')).hits).toEqual([]);

            expect(await rebuildSearchIndex(as('olive'))).toMatchObject({ pageBodies: 1, pageComments: 1, removed: 1, complete: true });
            const rows = await vectors(page.id);
            expect(rows.map((r) => r.commentId)).toEqual([null, c1.id]);
            expect(rows[0]!.lexemes).toContain("'buoy'");
            const audit = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: A, action: 'SEARCH_INDEX_REBUILT' }, orderBy: { createdAt: 'desc' } });
            expect(JSON.stringify(audit)).not.toMatch(/buoy/i);

            await expect(rebuildSearchIndex(as('olive'))).resolves.toMatchObject({ pageBodies: 0, pageComments: 0, removed: 0 });

            // A forced run rewrites every vector and keeps its time.
            await prisma.$executeRaw`UPDATE "pm"."PageSearchVector" SET "updatedAt" = now() - interval '5 days' WHERE "pageId" = ${page.id}`;
            const before = await vectors(page.id);
            const forced = await rebuildSearchIndex(as('olive'), { force: true });
            expect(forced.pageBodies).toBeGreaterThanOrEqual(5);
            expect((await vectors(page.id)).map((r) => r.updatedAt.getTime())).toEqual(before.map((r) => r.updatedAt.getTime()));
        });

        it('walks every stored body in id order, page by page', async () => {
            const walk = async (size: number) => {
                const seen: string[] = [];
                let after: string | null = null;
                do {
                    const page: { ids: string[]; next: string | null } = await runInPmContext(as('olive'), (db) => PageContentRepository.storedBodyPage(db, as('olive'), after, size));
                    seen.push(...page.ids);
                    after = page.next;
                } while (after !== null);
                return seen;
            };
            const all = await walk(500);
            expect(all.length).toBeGreaterThan(4);
            expect(await walk(1)).toEqual(all);
            expect(new Set(all).size).toBe(all.length);
        });
    });
});
