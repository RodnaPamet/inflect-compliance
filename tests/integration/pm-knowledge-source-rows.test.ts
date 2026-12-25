/**
 * WHAT THE INDEX HAS OF EACH TEXT, `pm."KnowledgeSource"` (Islestone module
 * 6.5b1), on real rows with RLS live:
 *
 *   - marking: one row per source however often it is marked, due two minutes
 *     after the change that made it due, not pushed back by a later one;
 *   - taking what is due, newest first, and settling it: a change made
 *     meanwhile keeps it due;
 *   - what the database refuses: a source of neither or of both, a comment on
 *     another record, a source neither due nor indexed;
 *   - the row goes with the item, the page and the comment;
 *   - another workspace, or a request without the module, sees and writes none.
 */
import type { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';

import { KnowledgeSourceRepository, type KnowledgeSourceRef } from '@/app-layer/repositories/pm/KnowledgeSourceRepository';
import type { RequestContext } from '@/app-layer/types';
import { createPage } from '@/app-layer/usecases/pm/page';
import { addPageComment } from '@/app-layer/usecases/pm/page-comment';
import { createProject } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem } from '@/app-layer/usecases/pm/work-item';
import { addComment } from '@/app-layer/usecases/pm/work-item-collab';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { KNOWLEDGE_DUE_AFTER_MS, KNOWLEDGE_REVISION } from '@/lib/pm/search/knowledge';
import { hashForLookup } from '@/lib/security/encryption';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-ks-a-${SUITE}`;
const B = `pm-ks-b-${SUITE}`;
const ORG = `pm-ks-org-${SUITE}`;
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;
let userId = '';

function owner(tenantId = A, heldModules: GrantedModuleId[] = ['PM']): RequestContext {
    const moduleRoles = { PM: 'OWNER' };
    return makeRequestContext('OWNER', {
        tenantId,
        tenantSlug: tenantId,
        userId,
        heldModules,
        moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole('OWNER'), moduleRoles as never),
    });
}
const within = <T>(fn: (db: PrismaTx) => Promise<T>, ctx = owner()) => runInTenantContext(ctx, fn);
const mark = (refs: readonly KnowledgeSourceRef[], now: Date, ctx = owner()) => within((db) => KnowledgeSourceRepository.markDue(db, ctx, { sources: refs }, { addNew: true, now }), ctx);
const due = (now: Date, take = 100, ctx = owner()) => within((db) => KnowledgeSourceRepository.listDue(db, ctx, { take, now }), ctx);
const settle = (read: ReadonlyArray<{ id: string; changes: number }>, now: Date) => within((db) => KnowledgeSourceRepository.settle(db, owner(), read, now));
const row = (where: { workItemId?: string; pageId?: string; commentId?: string | null }) => prisma.knowledgeSource.findFirstOrThrow({ where: { commentId: null, ...where } });

const NOON = new Date('2027-02-25T12:00:00.000Z');
const later = (ms: number) => new Date(NOON.getTime() + ms);
const MINUTE = 60_000;

describeFn('what the index has of each text', () => {
    let orgId = '';
    let projectId = '';
    let typeId = '';
    let item = '';
    let other = '';
    let comment = '';
    let page = '';
    let pageComment = '';

    const newItem = async (title: string) => (await createWorkItem(owner(), { projectId, typeId, title })).id;

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = `${A},${B}`;
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        for (const t of [A, B]) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        const email = `pm-ks-${SUITE}@example.com`;
        userId = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: 'Olive' } })).id;
        for (const tenantId of [A, B]) {
            await prisma.tenantMembership.create({ data: { tenantId, userId, role: 'OWNER' } });
            await prisma.tenantModuleRole.create({ data: { tenantId, userId, module: 'PM', role: 'OWNER' } });
        }
        const teamId = (await createTeam(owner(), { name: 'Core' })).id;
        projectId = (await createProject(owner(), { teamId, name: 'One', keyPrefix: 'ONE' })).id;
        typeId = (await listWorkItemTypes(owner()))[0]!.id;
        [item, other] = [await newItem('An item'), await newItem('Another item')];
        comment = (await addComment(owner(), item, { body: 'a comment on the item' })).id;
        page = (await createPage(owner(), { projectId, title: 'A page' })).id;
        pageComment = (await addPageComment(owner(), page, { body: 'a comment on the page' })).id;
    });

    beforeEach(async () => {
        await prisma.knowledgeSource.deleteMany({ where: { tenantId: { in: [A, B] } } });
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        await deleteAuditRowsForTenants(prisma, [A, B]);
        await prisma.tenant.updateMany({ where: { id: { in: [A, B] } }, data: { deletedAt: new Date() } });
        await prisma.notification.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.tenantModuleRole.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.tenant.deleteMany({ where: { id: { in: [A, B] } } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, [userId]);
        await prisma.user.deleteMany({ where: { id: userId } });
        await prisma.$disconnect();
    });

    describe('marking', () => {
        it('files each of the four kinds once, due two minutes after the change', async () => {
            const four: KnowledgeSourceRef[] = [
                { workItemId: item, commentId: null },
                { workItemId: item, commentId: comment },
                { pageId: page, commentId: null },
                { pageId: page, commentId: pageComment },
            ];
            await mark([...four, four[0]!], NOON);
            const rows = await prisma.knowledgeSource.findMany({ where: { tenantId: A }, select: { workItemId: true, pageId: true, commentId: true, changes: true, dueAt: true, indexedAt: true, revision: true } });
            expect(rows).toHaveLength(4);
            expect(rows).toEqual(
                expect.arrayContaining(four.map((r) => ({ workItemId: null, pageId: null, ...r, changes: 1, dueAt: later(KNOWLEDGE_DUE_AFTER_MS), indexedAt: null, revision: null }))),
            );
            expect(KNOWLEDGE_DUE_AFTER_MS).toBe(2 * MINUTE);
        });

        it('nothing to mark writes nothing', async () => {
            await mark([], NOON);
            expect(await prisma.knowledgeSource.count({ where: { tenantId: A } })).toBe(0);
        });

        it('a change while it waits counts, and does not push it back', async () => {
            const ref = { workItemId: item, commentId: null };
            await mark([ref], NOON);
            await mark([ref], later(MINUTE));
            expect(await row({ workItemId: item })).toMatchObject({ changes: 2, dueAt: later(2 * MINUTE) });
        });

        it('one already overdue is due from now, and so is taken before what waited longer', async () => {
            await mark([{ workItemId: item, commentId: null }, { workItemId: other, commentId: null }], NOON);
            await mark([{ workItemId: item, commentId: null }], later(10 * MINUTE));
            expect(await row({ workItemId: item })).toMatchObject({ dueAt: later(10 * MINUTE) });
            expect((await due(later(10 * MINUTE))).map((r) => r.workItemId)).toEqual([item, other]);
        });
    });

    describe('taking and settling', () => {
        it('only what is due now, at most as many as asked', async () => {
            await mark([{ workItemId: item, commentId: null }], NOON);
            await mark([{ workItemId: other, commentId: null }], later(MINUTE));
            expect(await due(later(2 * MINUTE - 1))).toEqual([]);
            expect((await due(later(2 * MINUTE))).map((r) => r.workItemId)).toEqual([item]);
            expect((await due(later(3 * MINUTE))).map((r) => r.workItemId)).toEqual([other, item]);
            expect(await due(later(3 * MINUTE), 1)).toHaveLength(1);
        });

        it('settling says the index has it, as this code builds it; a change after that makes it due again', async () => {
            await mark([{ pageId: page, commentId: null }], NOON);
            const read = await due(later(2 * MINUTE));
            expect(await settle(read, later(3 * MINUTE))).toBe(1);
            expect(await row({ pageId: page })).toMatchObject({ dueAt: null, indexedAt: later(3 * MINUTE), revision: KNOWLEDGE_REVISION, changes: 1 });
            await mark([{ pageId: page, commentId: null }], later(4 * MINUTE));
            expect(await row({ pageId: page })).toMatchObject({ dueAt: later(6 * MINUTE), indexedAt: later(3 * MINUTE), changes: 2 });
        });

        it('a change made while the run read the old text keeps it due', async () => {
            await mark([{ workItemId: item, commentId: null }, { workItemId: other, commentId: null }], NOON);
            const read = await due(later(2 * MINUTE));
            await mark([{ workItemId: item, commentId: null }], later(2 * MINUTE));
            expect(await settle(read, later(3 * MINUTE))).toBe(1);
            expect(await row({ workItemId: item })).toMatchObject({ dueAt: later(2 * MINUTE), indexedAt: null });
            expect(await row({ workItemId: other })).toMatchObject({ dueAt: null });
        });
    });

    describe('what the database refuses', () => {
        const insert = (over: Record<string, string | null>) => {
            const r = { workItemId: null, pageId: null, commentId: null, ...over };
            return prisma.$executeRaw`
                INSERT INTO pm."KnowledgeSource" ("id", "tenantId", "workItemId", "pageId", "commentId", "dueAt")
                VALUES (${randomUUID()}, ${A}, ${r.workItemId}, ${r.pageId}, ${r.commentId}, ${NOON})`;
        };
        it.each<[string, () => Record<string, string | null>, RegExp]>([
            ['a source of neither an item nor a page', () => ({}), /KnowledgeSource_item_or_page/],
            ['a source of both', () => ({ workItemId: item, pageId: page }), /KnowledgeSource_item_or_page/],
            ['a comment on another item', () => ({ workItemId: other, commentId: comment }), /KnowledgeSource_commentId_workItemId_tenantId_fkey/],
            ['an item’s comment as a page’s', () => ({ pageId: page, commentId: comment }), /KnowledgeSource_commentId_pageId_tenantId_fkey/],
        ])('%s', async (_label, over, refusal) => {
            await expect(insert(over())).rejects.toThrow(refusal);
        });

        it('a second row of the same source', async () => {
            await insert({ workItemId: item });
            await expect(insert({ workItemId: item })).rejects.toThrow(/23505|unique constraint/i);
        });

        it('a source that is neither due nor indexed, and one indexed without its revision', async () => {
            await insert({ workItemId: item });
            await expect(prisma.$executeRaw`UPDATE pm."KnowledgeSource" SET "dueAt" = NULL WHERE "workItemId" = ${item}`).rejects.toThrow(/KnowledgeSource_due_until_indexed/);
            await expect(prisma.$executeRaw`UPDATE pm."KnowledgeSource" SET "indexedAt" = now() WHERE "workItemId" = ${item}`).rejects.toThrow(/KnowledgeSource_indexed_with_revision/);
        });
    });

    it('a row goes with its item, its page and its comment', async () => {
        const i = await newItem('Purged');
        const c = (await addComment(owner(), i, { body: 'goes with the item' })).id;
        const alone = (await addComment(owner(), item, { body: 'goes by itself' })).id;
        const p = (await createPage(owner(), { projectId, title: 'Purged' })).id;
        const pc = (await addPageComment(owner(), p, { body: 'goes with the page' })).id;
        await mark(
            [{ workItemId: i, commentId: null }, { workItemId: i, commentId: c }, { workItemId: item, commentId: alone }, { pageId: p, commentId: null }, { pageId: p, commentId: pc }],
            NOON,
        );
        await prisma.workItem.delete({ where: { id: i } });
        await prisma.pmComment.delete({ where: { id: alone } });
        expect((await prisma.knowledgeSource.findMany({ where: { tenantId: A } })).every((r) => r.pageId === p)).toBe(true);
        await prisma.page.delete({ where: { id: p } });
        expect(await prisma.knowledgeSource.count({ where: { tenantId: A } })).toBe(0);
    });

    it('another workspace, and a request that does not hold the module, see and settle none and write none', async () => {
        await mark([{ workItemId: item, commentId: null }], NOON);
        const read = await due(later(5 * MINUTE));
        expect(read).toHaveLength(1);
        for (const ctx of [owner(B), owner(A, [])]) {
            expect(await due(later(5 * MINUTE), 100, ctx)).toEqual([]);
            expect(await within((db) => KnowledgeSourceRepository.settle(db, ctx, read, NOON), ctx)).toBe(0);
            expect(await within((db) => db.$queryRaw<unknown[]>`SELECT 1 FROM pm."KnowledgeSource"`, ctx)).toEqual([]);
        }
        await expect(mark([{ workItemId: item, commentId: null }], NOON, owner(B))).rejects.toThrow(/KnowledgeSource_workItemId_tenantId_fkey/);
        await expect(mark([{ workItemId: other, commentId: null }], NOON, owner(A, []))).rejects.toThrow(/row-level security/i);
    });
});
