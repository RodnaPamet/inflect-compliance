/**
 * The PM module's search vectors (Islestone module A11a), against a real
 * database, as `app_user`:
 *
 *   - the configuration `pm.pm_bg_en` stems as pinned (the check startup and
 *     readiness ask passes), maps Latin words to `english_stem` and other
 *     words to the Bulgarian dictionary, then `simple`; the title and vector
 *     indexes, the partial uniques, the CHECKs and the cascades exist;
 *   - the one seam, in the text's own transaction: a create with a
 *     description, its edit, a clear, a comment, its edit and its delete, a
 *     template's item; a write that fails leaves the vector as it was; a
 *     mention token is never a lexeme (every other writer is held to the seam
 *     by `tests/guards/pm-search-vector-write-seam.test.ts`);
 *   - a deleted item keeps its vectors, which no match returns, and a restore
 *     finds it again with nothing rebuilt; a rotation of the workspace's key
 *     leaves every vector as it was;
 *   - the 30-day purge and a workspace's purge take the vectors;
 *   - another workspace, and a context that does not hold the module, reads,
 *     changes and plants none of it;
 *   - the rebuild: missing rows written, times kept, a deleted comment's row
 *     removed, counts only in the trail, an admin's request run as them and
 *     refused once they may no longer ask.
 *
 * Islestone's `tests/integration/search-vectors.test.ts` (sub-phase 2.7f),
 * same licensor, on the module's tables. The search over them is A11b's
 * `tests/integration/pm-search.test.ts`.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';

// The DEK rotation enqueues its sweep; the test runs the sweep itself.
jest.mock('@/app-layer/jobs/queue', () => ({
    ...jest.requireActual('@/app-layer/jobs/queue'),
    enqueue: async () => ({ id: 'search-vectors-job' }),
    getQueue: () => ({ getJob: async () => null }),
}));

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { elapseDekHold } from '../helpers/dek-rotation';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';
import { runTenantDekRotation } from '@/app-layer/jobs/tenant-dek-rotation';
import { SearchVectorRepository } from '@/app-layer/repositories/pm/SearchVectorRepository';
import type { RequestContext } from '@/app-layer/types';
import { createProject } from '@/app-layer/usecases/pm/project';
import { rebuildSearchIndex } from '@/app-layer/usecases/pm/search-index';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem, deleteWorkItem, restoreWorkItem, updateWorkItem } from '@/app-layer/usecases/pm/work-item';
import { addComment, deleteComment, editComment } from '@/app-layer/usecases/pm/work-item-collab';
import { createWorkItemTemplate } from '@/app-layer/usecases/pm/work-item-template';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { purgeSoftDeletedTenants } from '@/app-layer/usecases/tenant-purge';
import { runInTenantContext } from '@/lib/db-context';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { runPmSearchIndexRebuild, runPmWorkItemPurge } from '@/lib/modules/pm/jobs';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { SEARCH_VECTOR_REVISION } from '@/lib/pm/search/configuration';
import { hashForLookup } from '@/lib/security/encryption';
import { readSearchConfiguration } from '@/lib/security/startup-pm-search-check';
import { createTenantWithDek, rotateTenantDek } from '@/lib/security/tenant-key-manager';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-svec-a-${SUITE}`;
const B = `pm-svec-b-${SUITE}`;
const C = `pm-svec-c-${SUITE}`;
const ORG = `pm-svec-org-${SUITE}`;
const users: Record<string, string> = {};
let orgId = '';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;
const DAY = 86_400_000;

function as(key: string, pmRole = 'MEMBER', inflectRole: Role = 'EDITOR', tenantId = A, heldModules: GrantedModuleId[] = ['PM']): RequestContext {
    const moduleRoles = { PM: pmRole };
    return makeRequestContext(inflectRole, {
        tenantId,
        tenantSlug: tenantId,
        userId: users[key],
        heldModules,
        moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole(inflectRole), moduleRoles as never),
    });
}
const owner = () => as('olive', 'OWNER', 'OWNER');
const max = () => as('max');
const bea = () => as('bea', 'OWNER', 'OWNER', B);

interface VectorRow {
    commentId: string | null;
    lexemes: string;
    configName: string;
    revision: number;
    updatedAt: Date;
}

/** One item's stored vectors, the description's first, read as the superuser. */
const vectors = (workItemId: string) =>
    prisma.$queryRaw<VectorRow[]>`
        SELECT "commentId", "lexemes"::text AS "lexemes", "configName", "revision", "updatedAt"
          FROM "pm"."SearchVector" WHERE "workItemId" = ${workItemId} ORDER BY "commentId" NULLS FIRST`;
const ofDescription = async (workItemId: string) => (await vectors(workItemId)).find((v) => v.commentId === null) ?? null;
const ofComment = async (workItemId: string, commentId: string) => (await vectors(workItemId)).find((v) => v.commentId === commentId) ?? null;
/** The words of `wanted` the vector does not hold as lexemes. */
const missing = (row: VectorRow | null, wanted: string[]) => wanted.filter((w) => !(row?.lexemes ?? '').includes(`'${w}'`));

/** The items the content match finds, as `app_user` in `ctx`'s workspace. */
const found = (ctx: RequestContext, query: string) =>
    runInTenantContext(ctx, (db) => SearchVectorRepository.matchItems(db, ctx, { kind: 'ALL' }, query, 100)).then((r) => r.matches.map((m) => m.workItemId));

describeFn('the search vectors', () => {
    let projectId = '';
    let typeId = '';
    let otherProjectId = '';
    let otherTypeId = '';

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = `${A},${B},${C}`;
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        for (const id of [A, B, C]) await createTenantWithDek({ id, name: id, slug: id, organization: { connect: { id: orgId } } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        const people: Array<[string, string, Role]> = [
            ['olive', A, 'OWNER'],
            ['max', A, 'EDITOR'],
            ['bea', B, 'OWNER'],
        ];
        for (const [key, tenantId, role] of people) {
            const email = `pm-svec-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } })).id;
            await prisma.tenantMembership.create({ data: { tenantId, userId: users[key]!, role } });
        }
        await prisma.tenantMembership.create({ data: { tenantId: C, userId: users.olive!, role: 'OWNER' } });
        const team = await createTeam(owner(), { name: 'Ядро' });
        projectId = (await createProject(owner(), { teamId: team.id, name: 'Поддръжка', keyPrefix: 'SVP' })).id;
        typeId = (await listWorkItemTypes(owner()))[0]!.id;
        const otherTeam = await createTeam(bea(), { name: 'Other' });
        otherProjectId = (await createProject(bea(), { teamId: otherTeam.id, name: 'Elsewhere', keyPrefix: 'SVX' })).id;
        otherTypeId = (await listWorkItemTypes(bea()))[0]!.id;
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        const all = [A, B, C];
        await deleteAuditRowsForTenants(prisma, all);
        await prisma.tenant.updateMany({ where: { id: { in: all } }, data: { deletedAt: new Date() } });
        await prisma.notification.deleteMany({ where: { tenantId: { in: all } } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: { in: all } } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: { in: all } } });
        await prisma.tenant.deleteMany({ where: { id: { in: all } } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        const uids = Object.values(users);
        await deleteAuditRowsForUsers(prisma, uids);
        await prisma.user.deleteMany({ where: { id: { in: uids } } });
        await prisma.$disconnect();
    });

    const make = (title: string, description?: string, ctx = owner()) => createWorkItem(ctx, { projectId, typeId, title, ...(description ? { description } : {}) });

    describe('the configuration and the catalogue', () => {
        it('stems as pinned: the check startup and readiness ask passes', async () => {
            await expect(readSearchConfiguration()).resolves.toEqual({ ok: true });
        });

        it('maps Latin words to english_stem and other words to the Bulgarian dictionary, then simple', async () => {
            const rows = await prisma.$queryRaw<Array<{ alias: string; dictionaries: string }>>`
                SELECT alias::text AS alias, array_to_string(dictionaries::regdictionary[]::text[], ',') AS dictionaries
                  FROM ts_debug('pm.pm_bg_en', 'Задачата running') WHERE alias IN ('word', 'asciiword')`;
            expect(rows).toEqual([
                { alias: 'word', dictionaries: 'pm.bulgarian_hunspell,simple' },
                { alias: 'asciiword', dictionaries: 'english_stem' },
            ]);
        });

        it('the full-text indexes name the configuration, and the vector\'s constraints are the migration\'s', async () => {
            const idx = await prisma.$queryRaw<Array<{ indexname: string; indexdef: string }>>`
                SELECT indexname::text AS indexname, indexdef FROM pg_indexes WHERE schemaname = 'pm'
                   AND indexname IN ('WorkItem_search_title_fts', 'Project_search_name_fts', 'SearchVector_search_lexemes', 'SearchVector_search_recent',
                                     'SearchVector_one_per_description', 'SearchVector_one_per_comment')`;
            const def = (name: string) => idx.find((i) => i.indexname === name)?.indexdef ?? '';
            expect(def('WorkItem_search_title_fts')).toContain("to_tsvector('pm.pm_bg_en'::regconfig, title)");
            expect(def('Project_search_name_fts')).toContain("to_tsvector('pm.pm_bg_en'::regconfig, name)");
            expect(def('SearchVector_search_lexemes')).toContain(`USING gin ("tenantId", lexemes) WHERE ("configName" = 'pm.pm_bg_en'::text)`);
            expect(def('SearchVector_search_recent')).toContain(`USING btree ("tenantId", "updatedAt", id) WHERE ("configName" = 'pm.pm_bg_en'::text)`);
            expect(def('SearchVector_one_per_description')).toContain('WHERE ("commentId" IS NULL)');
            expect(def('SearchVector_one_per_comment')).toContain('WHERE ("commentId" IS NOT NULL)');
            const fks = await prisma.$queryRaw<Array<{ conname: string; confdeltype: string }>>`
                SELECT conname::text AS conname, confdeltype::text AS confdeltype FROM pg_constraint
                 WHERE conrelid = '"pm"."SearchVector"'::regclass AND contype = 'f' ORDER BY conname`;
            // The workspace, the item and the comment each take their vectors with them.
            expect(fks.map((f) => [f.conname, f.confdeltype])).toEqual([
                ['SearchVector_commentId_workItemId_tenantId_fkey', 'c'],
                ['SearchVector_tenantId_fkey', 'c'],
                ['SearchVector_workItemId_tenantId_fkey', 'c'],
            ]);
        });
    });

    describe("the one seam, in the text's own transaction", () => {
        it('a create writes the description\'s vector, stemmed, with no mention token in it', async () => {
            const item = await make('Нещо се счупи', `Потребителите не виждат задачите си. <@${users.max}> please check the failing builds.`);
            const row = await ofDescription(item.id);
            expect(row).toMatchObject({ configName: 'pm.pm_bg_en', revision: SEARCH_VECTOR_REVISION });
            expect(missing(row, ['потребител', 'задача', 'fail', 'build'])).toEqual([]);
            expect(row!.lexemes).not.toContain(users.max!.toLowerCase());
        });

        it('an edit replaces it, one that leaves the text alone does not, and a write that fails leaves it as it was', async () => {
            const item = await make('Edited', 'Потребителите чакат.');
            const edited = await updateWorkItem(owner(), item.id, { description: 'Отговорът на въпросите е в документацията.' }, item.version);
            const row = await ofDescription(item.id);
            expect(missing(row, ['отговор'])).toEqual([]);
            expect(row!.lexemes).not.toContain("'потребител'");
            await updateWorkItem(owner(), item.id, { title: 'Only the title' }, edited.version);
            await expect(updateWorkItem(owner(), item.id, { description: 'stale words only' }, item.version)).rejects.toThrow();
            expect(await ofDescription(item.id)).toEqual(row);
        });

        it('a comment, its edit and its delete keep its vector in step', async () => {
            const item = await make('Commented');
            const c = await addComment(max(), item.id, { body: 'Проверих сроковете на проекта.' });
            expect(missing(await ofComment(item.id, c.id), ['срок'])).toEqual([]);
            await editComment(max(), item.id, c.id, { body: 'Running the migration again.' });
            const edited = await ofComment(item.id, c.id);
            expect(missing(edited, ['migrat'])).toEqual([]);
            expect(edited!.lexemes).not.toContain("'срок'");
            await deleteComment(max(), item.id, c.id);
            expect(await vectors(item.id)).toEqual([]);
        });

        it('a cleared description removes its vector; an item without one has none', async () => {
            const item = await make('Cleared', 'Думи');
            await updateWorkItem(owner(), item.id, { description: null }, item.version);
            expect(await vectors(item.id)).toEqual([]);
            expect(await vectors((await make('No words')).id)).toEqual([]);
        });

        it("a template's description is written through it when an item is made from it", async () => {
            const template = await createWorkItemTemplate(owner(), projectId, { name: `T ${SUITE}`, title: 'From a template', typeId, description: 'Шаблонът описва фактурите' });
            const item = await createWorkItem(owner(), { projectId, typeId, templateId: template.id, title: 'From a template' });
            expect(missing(await ofDescription(item.id), ['фактура'])).toEqual([]);
        });
    });

    describe('a delete, a restore, a key rotation and a purge', () => {
        it('a deleted item keeps its vectors, found by nobody, and a restore finds them in place', async () => {
            const item = await make('Restored', 'рибарник');
            await addComment(max(), item.id, { body: 'рибарник в коментар' });
            const before = await vectors(item.id);
            expect(before).toHaveLength(2);
            expect(await found(owner(), 'рибарник')).toEqual([item.id]);
            await deleteWorkItem(owner(), item.id);
            expect(await found(owner(), 'рибарник')).toEqual([]);
            expect(await vectors(item.id)).toEqual(before);
            await restoreWorkItem(owner(), item.id);
            expect(await found(owner(), 'рибарник')).toEqual([item.id]);
            expect(await vectors(item.id)).toEqual(before);
        });

        it("a rotation of the workspace's key rewrites the texts and leaves every vector as it was", async () => {
            const item = await make('Rotated', 'въртележка');
            const c = await addComment(max(), item.id, { body: 'въртележка в коментар' });
            const before = await vectors(item.id);
            const stored = () => prisma.$queryRaw<Array<{ description: string; body: string }>>`
                SELECT w."description", c."body" FROM "pm"."WorkItem" w JOIN "pm"."PmComment" c ON c."workItemId" = w."id" WHERE c."id" = ${c.id}`;
            const [was] = await stored();
            await rotateTenantDek({ tenantId: A, initiatedByUserId: users.olive! });
            await elapseDekHold(prisma, A);
            await expect(runTenantDekRotation({ tenantId: A, initiatedByUserId: users.olive! })).resolves.toMatchObject({ previousEncryptedDekCleared: true });
            const [is] = await stored();
            expect([is!.description === was!.description, is!.body === was!.body]).toEqual([false, false]);
            expect(await vectors(item.id)).toEqual(before);
            expect(await found(owner(), 'въртележка')).toEqual([item.id]);
        });

        it('the 30-day purge takes an item\'s vectors with it', async () => {
            const item = await make('To purge', 'purge canary');
            await addComment(max(), item.id, { body: 'purge canary comment' });
            await deleteWorkItem(owner(), item.id);
            await prisma.workItem.update({ where: { id: item.id }, data: { deletedAt: new Date(Date.now() - 31 * DAY) } });
            await runPmWorkItemPurge({ tenantId: A });
            expect(await prisma.workItem.count({ where: { id: item.id } })).toBe(0);
            expect(await vectors(item.id)).toEqual([]);
        });

        it("a workspace's purge takes every vector it holds", async () => {
            const inC = as('olive', 'OWNER', 'OWNER', C);
            const team = await createTeam(inC, { name: 'Gone' });
            const project = await createProject(inC, { teamId: team.id, name: 'Gone', keyPrefix: 'SVG' });
            const item = await createWorkItem(inC, { projectId: project.id, typeId: (await listWorkItemTypes(inC))[0]!.id, title: 'Gone', description: 'workspace canary' });
            await addComment(inC, item.id, { body: 'workspace canary comment' });
            const count = () => prisma.searchVector.count({ where: { tenantId: C } });
            expect(await count()).toBe(2);
            await prisma.tenant.update({ where: { id: C }, data: { deletedAt: new Date('2020-01-01') } });
            await prisma.notification.deleteMany({ where: { tenantId: C } });
            await purgeSoftDeletedTenants({ tenantId: C });
            expect(await count()).toBe(0);
        });
    });

    describe('isolation', () => {
        let mineId = '';
        let theirsId = '';

        beforeAll(async () => {
            mineId = (await make('Mine', 'isolation canary words')).id;
            theirsId = (await createWorkItem(bea(), { projectId: otherProjectId, typeId: otherTypeId, title: 'Theirs', description: 'isolation canary words' })).id;
        });

        it("as app_user in B, none of A's rows are read, changed, removed or created", async () => {
            const [seen, viaDelegate, updated, removed] = await runInTenantContext(bea(), async (db) => [
                (await db.$queryRaw<Array<{ workItemId: string }>>`SELECT "workItemId" FROM "pm"."SearchVector"`).map((r) => r.workItemId),
                (await db.searchVector.findMany({ take: 10, select: { workItemId: true } })).map((r) => r.workItemId),
                await db.$executeRaw`UPDATE "pm"."SearchVector" SET "revision" = 99 WHERE "workItemId" = ${mineId}`,
                await db.$executeRaw`DELETE FROM "pm"."SearchVector" WHERE "workItemId" = ${mineId}`,
            ]);
            expect([seen, viaDelegate, updated, removed]).toEqual([[theirsId], [theirsId], 0, 0]);
            await expect(
                runInTenantContext(bea(), (db) =>
                    db.$executeRaw`INSERT INTO "pm"."SearchVector" ("id", "tenantId", "workItemId", "commentId", "lexemes", "configName", "revision", "updatedAt")
                                   VALUES (${`forged-${SUITE}`}, ${A}, ${mineId}, NULL, to_tsvector('pm.pm_bg_en', 'x'), 'pm.pm_bg_en', 1, now())`,
                ),
            ).rejects.toThrow();
            expect(await ofDescription(mineId)).toMatchObject({ revision: SEARCH_VECTOR_REVISION });
        });

        it("the match never offers another workspace's item, and nothing to a context that does not hold the module", async () => {
            expect(await found(owner(), 'canary')).toEqual([mineId]);
            expect(await found(bea(), 'canary')).toEqual([theirsId]);
            const without = as('olive', 'OWNER', 'OWNER', A, []);
            expect(await found(without, 'canary')).toEqual([]);
            expect(await runInTenantContext(without, (db) => db.searchVector.count())).toBe(0);
        });

        it('a row built with another configuration, or below the first revision, is refused', async () => {
            await expect(prisma.$executeRaw`UPDATE "pm"."SearchVector" SET "configName" = 'simple' WHERE "workItemId" = ${mineId}`).rejects.toThrow();
            await expect(prisma.$executeRaw`UPDATE "pm"."SearchVector" SET "revision" = 0 WHERE "workItemId" = ${mineId}`).rejects.toThrow();
        });
    });

    describe('the rebuild', () => {
        it('writes the missing rows, removes a deleted comment\'s, keeps the times, and leaves counts only in the trail', async () => {
            const item = await make('Rebuild me', 'Проверка на индекса');
            const kept = await addComment(max(), item.id, { body: 'Още една проверка' });
            const gone = await addComment(max(), item.id, { body: 'Изтрита проверка' });
            // As before A11: the description has no row. And a deleted comment whose row outlived it.
            await prisma.$executeRaw`DELETE FROM "pm"."SearchVector" WHERE "workItemId" = ${item.id} AND "commentId" IS NULL`;
            await prisma.pmComment.update({ where: { id: gone.id }, data: { deletedAt: new Date() } });
            const before = await ofComment(item.id, kept.id);
            const result = await rebuildSearchIndex(owner());
            expect(result).toEqual({ descriptions: 1, comments: 0, pageBodies: 0, pageComments: 0, fileNames: 0, removed: 1, complete: true });
            expect(missing(await ofDescription(item.id), ['проверка'])).toEqual([]);
            expect((await vectors(item.id)).map((v) => v.commentId)).toEqual([null, kept.id]);
            const audit = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: A, action: 'SEARCH_INDEX_REBUILT' }, orderBy: { createdAt: 'desc' } });
            expect(JSON.stringify(audit)).not.toContain('роверка');
            // A second run finds nothing to do; a forced one rewrites every row and keeps each one's time.
            expect(await rebuildSearchIndex(owner())).toMatchObject({ descriptions: 0, comments: 0, removed: 0 });
            const forced = await rebuildSearchIndex(owner(), { force: true });
            expect(forced.comments).toBeGreaterThanOrEqual(1);
            expect(await ofComment(item.id, kept.id)).toEqual(before);
        });

        it("an admin's request runs as them, and is refused once they may no longer ask", async () => {
            const asked = await runPmSearchIndexRebuild({ tenantId: A, force: true, requestedByUserId: users.olive! });
            expect(asked).toMatchObject({ outcome: 'rebuilt' });
            await expect(runPmSearchIndexRebuild({ tenantId: A, force: true, requestedByUserId: users.max! })).resolves.toEqual({ outcome: 'refused' });
            await expect(runPmSearchIndexRebuild({ tenantId: A, force: true, requestedByUserId: users.bea! })).resolves.toEqual({ outcome: 'refused' });
        });

        it('the nightly run passes a workspace as its system user', async () => {
            await expect(runPmSearchIndexRebuild({ tenantId: B })).resolves.toMatchObject({ outcome: 'rebuilt', result: { complete: true } });
        });
    });
});
