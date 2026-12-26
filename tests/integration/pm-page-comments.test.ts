/**
 * Comments on PM pages (Islestone module A26b), against a real database:
 *
 *   - a comment is stored as its sanitised document and projection, both
 *     encrypted at rest; a document the item-text set does not know is a 400
 *     naming the path; an empty one is refused;
 *   - replies are one level deep (usecase and trigger), on the same page (key);
 *     an anchor only on a root, its shape CHECKed; anyone who may comment
 *     resolves and reopens a root, never a reply;
 *   - the author edits; the author, or one who administers the module (audited
 *     `COMMENT_MODERATED`), deletes, a root with its replies; anyone else is
 *     refused with an audited 403;
 *   - mentions are recorded for the people the text names who may read the
 *     page, an edit records the added and removes the dropped; the commenter
 *     and the mentioned watch; `PM_PAGE_COMMENTED` rings the other watchers who
 *     may read the page, never the author, never the text;
 *   - an archived project's pages take no comment (409); a deleted page's are
 *     a 404; the page's purge takes them; an item's comments are untouched;
 *   - a page comment is isolated between two workspaces.
 *
 * Islestone's `tests/integration/page-comments.test.ts` (sub-phase 4.1d, same
 * licensor; its owner decisions 53, 129, 130, 355, 356 and 364).
 */
import type { PrismaClient, Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import { addPageComment, deletePageComment, editPageComment, listPageComments, resolvePageComment } from '@/app-layer/usecases/pm/page-comment';
import { InboxQuerySchema } from '@/app-layer/schemas/pm/notification.schemas';
import { CreatePageCommentSchema } from '@/app-layer/schemas/pm/page.schemas';
import { listPmInbox } from '@/app-layer/usecases/pm/inbox';
import { createPage, deletePage } from '@/app-layer/usecases/pm/page';
import { unwatchPage } from '@/app-layer/usecases/pm/page-links';
import { createProject, setProjectArchived } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem } from '@/app-layer/usecases/pm/work-item';
import { addComment, listComments } from '@/app-layer/usecases/pm/work-item-collab';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { AppError } from '@/lib/errors/types';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { runInPmContext } from '@/lib/pm/db-context';
import type { ItemTextNode } from '@/lib/pm/item-text';
import { hashForLookup } from '@/lib/security/encryption';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { waitFor } from '../helpers/pm-collab-client';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-pc-a-${SUITE}`;
const B = `pm-pc-b-${SUITE}`;
const ORG = `pm-pc-org-${SUITE}`;
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

interface Person {
    userId: string;
    tenantId: string;
    role: Role;
    pmRole: string;
}

const people: Record<string, Person> = {};
let orgId = '';

/** The request context the route would build for `name`. */
function as(name: string) {
    const p = people[name]!;
    const moduleRoles = { PM: p.pmRole };
    return makeRequestContext(p.role, {
        tenantId: p.tenantId,
        tenantSlug: p.tenantId,
        userId: p.userId,
        heldModules: ['PM'],
        moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole(p.role), moduleRoles as never),
    });
}

async function person(name: string, tenantId: string, role: Role, pmRole: string): Promise<Person> {
    const email = `pm-pc-${name}-${SUITE}@example.com`;
    const user = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name } });
    await prisma.tenantMembership.create({ data: { tenantId, userId: user.id, role } });
    await prisma.tenantModuleRole.create({ data: { tenantId, userId: user.id, module: 'PM', role: pmRole } });
    people[name] = { userId: user.id, tenantId, role, pmRole };
    return people[name]!;
}

const id = (name: string) => people[name]!.userId;

const ANCHOR = { from: 'AQIDBA==', to: 'BQYHCA==' };

function doc(...inline: ItemTextNode[]) {
    return { type: 'doc', content: [{ type: 'paragraph', content: inline }] };
}
const text = (t: string): ItemTextNode => ({ type: 'text', text: t });
const mention = (name: string): ItemTextNode => ({ type: 'personMention', attrs: { id: id(name) } });

async function refusal(p: Promise<unknown>): Promise<{ status: number; reason?: string; path?: string }> {
    try {
        await p;
    } catch (err) {
        if (err instanceof AppError) {
            const details = (err.details ?? {}) as { reason?: string; path?: string };
            return { status: err.status, reason: details.reason, path: details.path };
        }
        throw err;
    }
    throw new Error('expected a refusal');
}

describeFn('comments on PM pages', () => {
    let projectId = '';
    let typeId = '';

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = `${A},${B}`;
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        for (const t of [A, B]) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        await person('olive', A, 'OWNER', 'OWNER');
        await person('ada', A, 'EDITOR', 'ADMIN');
        await person('max', A, 'EDITOR', 'MEMBER');
        await person('mia', A, 'EDITOR', 'MEMBER');
        await person('vic', A, 'READER', 'VIEWER');
        await person('gus', A, 'PROJECT_GUEST', 'GUEST');
        await person('otto', B, 'OWNER', 'OWNER');
        const teamId = (await createTeam(as('olive'), { name: 'Core' })).id;
        projectId = (await createProject(as('olive'), { teamId, name: 'Specs', keyPrefix: 'SPC' })).id;
        typeId = (await listWorkItemTypes(as('olive')))[0]!.id;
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

    const bellsOf = (type: 'PM_PAGE_MENTIONED' | 'PM_PAGE_COMMENTED', commentId: string) =>
        prisma.notification.findMany({ where: { tenantId: A, type, dedupeKey: { contains: commentId } }, orderBy: { userId: 'asc' } });
    const told = async (type: 'PM_PAGE_MENTIONED' | 'PM_PAGE_COMMENTED', commentId: string, n: number) => {
        await waitFor(async () => (await bellsOf(type, commentId)).length === n, `${n} ${type}`);
        return bellsOf(type, commentId);
    };
    const audits = (entityId: string, action: string) => prisma.auditLog.count({ where: { tenantId: A, entityId, action } });

    describe('what the migration declares', () => {
        /** The CHECK, trigger or key that refuses the row, or 'made'. */
        const refused = (row: Record<string, unknown>) =>
            prisma.pmComment.create({ data: { tenantId: A, authorUserId: id('max'), body: 'x', bodyJson: '{}', ...row } as never }).then(
                () => 'made',
                (e: Error) => /violates check constraint "?([\w]+)|(COMMENT_REPLY_TO_REPLY)|(Foreign key constraint)/.exec(e.message)?.slice(1).find(Boolean) ?? e.message,
            );

        it('a comment stands on one item or one page; anchors, replies and resolutions belong to a page', async () => {
            const page = await createPage(as('olive'), { projectId, title: 'Constraints' });
            const elsewhere = await createPage(as('olive'), { projectId, title: 'Elsewhere' });
            const item = await createWorkItem(as('olive'), { projectId, typeId, title: 'Constraints' });
            const root = await addPageComment(as('max'), page.id, { body: 'root' });
            const reply = await addPageComment(as('mia'), page.id, { body: 'reply', parentCommentId: root.id });
            const onPage = { pageId: page.id };
            const onItem = { workItemId: item.id };
            const resolved = { resolvedAt: new Date(), resolvedByUserId: id('max') };
            expect({
                neither: await refused({}),
                both: await refused({ ...onPage, ...onItem }),
                halfAnchor: await refused({ ...onPage, anchorFrom: 'AQ==' }),
                notBase64: await refused({ ...onPage, anchorFrom: 'the words', anchorTo: 'AQ==' }),
                tooLong: await refused({ ...onPage, anchorFrom: 'A'.repeat(513), anchorTo: 'AQ==' }),
                anchoredItem: await refused({ ...onItem, anchorFrom: 'AQ==', anchorTo: 'AQ==' }),
                anchoredReply: await refused({ ...onPage, parentCommentId: root.id, anchorFrom: 'AQ==', anchorTo: 'AQ==' }),
                halfResolved: await refused({ ...onPage, resolvedAt: new Date() }),
                resolvedItem: await refused({ ...onItem, ...resolved }),
                resolvedReply: await refused({ ...onPage, parentCommentId: root.id, ...resolved }),
                replyToReply: await refused({ ...onPage, parentCommentId: reply.id }),
                replyElsewhere: await refused({ pageId: elsewhere.id, parentCommentId: root.id }),
            }).toEqual({
                neither: 'PmComment_one_parent',
                both: 'PmComment_one_parent',
                halfAnchor: 'PmComment_anchor_pair',
                notBase64: 'PmComment_anchor_shape',
                tooLong: 'PmComment_anchor_shape',
                anchoredItem: 'PmComment_anchor_page_root',
                anchoredReply: 'PmComment_anchor_page_root',
                halfResolved: 'PmComment_resolved_pair',
                resolvedItem: 'PmComment_resolved_page_root',
                resolvedReply: 'PmComment_resolved_page_root',
                replyToReply: 'COMMENT_REPLY_TO_REPLY',
                replyElsewhere: 'Foreign key constraint',
            });
            // An item's comment never answers another, and a comment never moves between conversations.
            const other = await addPageComment(as('max'), page.id, { body: 'another root' });
            await expect(prisma.pmComment.update({ where: { id: reply.id }, data: { parentCommentId: other.id } })).rejects.toThrow('COMMENT_REPLY_TO_REPLY');
            // A mention in a page's comment names that page.
            const mentionOn = (pageId: string) => prisma.mention.create({ data: { tenantId: A, pageId, commentId: root.id, mentionedUserId: id('vic'), mentionedById: id('max') } });
            await expect(mentionOn(elsewhere.id)).rejects.toThrow('Foreign key constraint');
            await expect(mentionOn(page.id)).resolves.toMatchObject({ pageId: page.id });
        });

        it('a page purged for good takes its comments, replies and their mentions', async () => {
            const page = await createPage(as('olive'), { projectId, title: 'Purged' });
            const root = await addPageComment(as('max'), page.id, { body: doc(text('hello '), mention('mia')) });
            await addPageComment(as('mia'), page.id, { body: 'reply', parentCommentId: root.id });
            await prisma.page.delete({ where: { id: page.id } });
            expect(await prisma.pmComment.count({ where: { pageId: page.id } })).toBe(0);
            expect(await prisma.mention.count({ where: { commentId: root.id } })).toBe(0);
        });
    });

    it('stores the sanitised document and its projection, encrypted, and reads them back', async () => {
        const page = await createPage(as('olive'), { projectId: null, title: 'Plans' });
        const c = await addPageComment(as('max'), page.id, {
            body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Ship <b>it</b>', marks: [{ type: 'italic' }, { type: 'bold' }] }] }] },
        });
        // Marks stored in the schema's rank order; the tag stripped from the text.
        expect(c.body).toEqual({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Ship it', marks: [{ type: 'bold' }, { type: 'italic' }] }] }] });
        const [raw] = await prisma.$queryRaw<Array<{ workItemId: string | null; pageId: string; body: string; bodyJson: string }>>`
            SELECT "workItemId", "pageId", "body", "bodyJson" FROM "pm"."PmComment" WHERE "id" = ${c.id}`;
        expect(raw).toMatchObject({ workItemId: null, pageId: page.id });
        expect(raw!.body).toMatch(/^v[12]:/);
        expect(raw!.bodyJson).toMatch(/^v[12]:/);
        const list = await listPageComments(as('vic'), page.id);
        expect(list).toMatchObject({ truncated: false, mayComment: false });
        expect(list.comments).toEqual([{ ...c, affordances: { edit: false, deleteBasis: null } }]);
        const stored = await runInPmContext(as('olive'), (db) => db.pmComment.findUniqueOrThrow({ where: { id: c.id }, select: { body: true } }));
        expect(stored.body).toBe('Ship it');
        expect(await audits(c.id, 'PAGE_COMMENT_ADDED')).toBe(1);
    });

    it('refuses a document the item-text set does not know, naming the path, and an empty one', async () => {
        const page = await createPage(as('olive'), { projectId: null, title: 'Refusals' });
        const add = (body: string | Record<string, unknown>) => refusal(addPageComment(as('max'), page.id, { body }));
        expect(await add({ type: 'doc', content: [{ type: 'table', content: [] }] })).toEqual({ status: 400, reason: 'RICH_TEXT_INVALID', path: 'content[0]' });
        expect(await add(doc({ type: 'text', text: 'x', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] }))).toMatchObject({ status: 400, reason: 'RICH_TEXT_INVALID' });
        expect(await add(doc(text('   ')))).toMatchObject({ status: 400, reason: 'COMMENT_EMPTY' });
        expect(await add('  \n ')).toMatchObject({ status: 400, reason: 'COMMENT_EMPTY' });
        const plain = await addPageComment(as('max'), page.id, { body: 'Plain\n\nstring' });
        expect(plain.body).toEqual({ type: 'doc', content: [{ type: 'paragraph', content: [text('Plain')] }, { type: 'paragraph', content: [text('string')] }] });
        // Every refused document left nothing.
        expect(await prisma.pmComment.count({ where: { pageId: page.id } })).toBe(1);
        // The route's schema: an anchor is two positions, and a reply takes none.
        const parses = (b: unknown) => CreatePageCommentSchema.safeParse(b).success;
        expect([
            parses({ body: 'x', anchor: ANCHOR }),
            parses({ body: 'x', anchor: { from: 'the words', to: 'AQ==' } }),
            parses({ body: 'x', anchor: { from: 'AQ==' } }),
            parses({ body: 'x', parentCommentId: 'c1' }),
            parses({ body: 'x', parentCommentId: 'c1', anchor: ANCHOR }),
        ]).toEqual([true, false, false, true, false]);
    });

    it('takes replies one level deep, an anchor on a root only, and resolves roots', async () => {
        const page = await createPage(as('olive'), { projectId: null, title: 'Threads' });
        const root = await addPageComment(as('max'), page.id, { body: 'root', anchor: ANCHOR });
        expect(root.anchor).toEqual(ANCHOR);
        const reply = await addPageComment(as('mia'), page.id, { body: 'reply', parentCommentId: root.id, anchor: ANCHOR });
        expect(reply).toMatchObject({ parentCommentId: root.id, anchor: null });
        expect(await refusal(addPageComment(as('mia'), page.id, { body: 'deeper', parentCommentId: reply.id }))).toMatchObject({ status: 400, reason: 'REPLY_TO_REPLY' });
        const elsewhere = await createPage(as('olive'), { projectId: null, title: 'Other threads' });
        expect(await refusal(addPageComment(as('mia'), elsewhere.id, { body: 'lost', parentCommentId: root.id }))).toMatchObject({ status: 404, reason: 'COMMENT_NOT_FOUND' });

        // Anyone who may comment resolves and reopens a root; a repeat changes nothing.
        const resolved = await resolvePageComment(as('mia'), page.id, root.id, true);
        expect(resolved).toMatchObject({ resolvedByUserId: id('mia'), resolvedAt: expect.any(String) });
        expect(await resolvePageComment(as('max'), page.id, root.id, true)).toEqual({ ...resolved, affordances: { edit: true, deleteBasis: 'author' } });
        expect(await refusal(resolvePageComment(as('mia'), page.id, reply.id, true))).toMatchObject({ status: 400, reason: 'RESOLVE_REPLY' });
        expect(await resolvePageComment(as('max'), page.id, root.id, false)).toMatchObject({ resolvedAt: null, resolvedByUserId: null });
        expect([await audits(root.id, 'PAGE_COMMENT_RESOLVED'), await audits(root.id, 'PAGE_COMMENT_REOPENED')]).toEqual([1, 1]);
        // A Viewer reads and does not comment; a Guest reads no pages.
        expect(await refusal(addPageComment(as('vic'), page.id, { body: 'no' }))).toMatchObject({ status: 403 });
        expect(await refusal(resolvePageComment(as('vic'), page.id, root.id, true))).toMatchObject({ status: 403 });
        expect(await refusal(listPageComments(as('gus'), page.id))).toMatchObject({ status: 403 });
    });

    it("lets the author edit, the author or an administrator delete (a root with its replies), and audits anyone else's refusal", async () => {
        const page = await createPage(as('olive'), { projectId: null, title: 'Edits' });
        const root = await addPageComment(as('max'), page.id, { body: 'first' });
        const reply = await addPageComment(as('mia'), page.id, { body: 'second', parentCommentId: root.id });
        const offered = async (name: string) => (await listPageComments(as(name), page.id)).comments.map((c) => c.affordances);
        expect(await offered('max')).toEqual([{ edit: true, deleteBasis: 'author' }, { edit: false, deleteBasis: null }]);
        expect(await offered('ada')).toEqual([{ edit: false, deleteBasis: 'moderation' }, { edit: false, deleteBasis: 'moderation' }]);

        expect(await refusal(editPageComment(as('ada'), page.id, root.id, { body: 'not mine' }))).toMatchObject({ status: 403 });
        expect(await audits(root.id, 'AUTHZ_DENIED')).toBe(1);
        const edited = await editPageComment(as('max'), page.id, root.id, { body: 'first, edited' });
        expect(edited).toMatchObject({ editedAt: expect.any(String), body: doc(text('first, edited')) });

        expect(await refusal(deletePageComment(as('mia'), page.id, root.id))).toMatchObject({ status: 403 });
        // An administrator moderates; the root takes its reply with it.
        expect(await deletePageComment(as('ada'), page.id, root.id)).toEqual({ deleted: true, basis: 'moderation', replies: 1 });
        expect(await prisma.pmComment.count({ where: { id: { in: [root.id, reply.id] }, deletedAt: { not: null } } })).toBe(2);
        expect(await audits(root.id, 'COMMENT_MODERATED')).toBe(1);
        expect((await listPageComments(as('max'), page.id)).comments).toEqual([]);
        expect(await refusal(editPageComment(as('max'), page.id, root.id, { body: 'gone' }))).toMatchObject({ status: 404 });
        expect(await refusal(addPageComment(as('mia'), page.id, { body: 'late', parentCommentId: root.id }))).toMatchObject({ status: 404 });

        // The author deletes a reply alone.
        const root2 = await addPageComment(as('max'), page.id, { body: 'again' });
        const reply2 = await addPageComment(as('mia'), page.id, { body: 'mine', parentCommentId: root2.id });
        expect(await deletePageComment(as('mia'), page.id, reply2.id)).toEqual({ deleted: true, basis: 'author', replies: 0 });
        expect((await listPageComments(as('max'), page.id)).comments.map((c) => c.id)).toEqual([root2.id]);
    });

    it('records mentions, makes the commenter and the mentioned watchers, and rings the other watchers without the text', async () => {
        const page = await createPage(as('olive'), { projectId, title: 'Rollout' });
        // Olive made the page and watches it. Max names Mia, Vic, Gus (who reads no pages) and Otto (another workspace).
        const c = await addPageComment(as('max'), page.id, { body: doc(text('please read, '), mention('mia'), mention('vic'), mention('gus'), mention('otto')) });
        expect(c.mentions).toEqual([id('mia'), id('vic')].sort());
        const rows = await prisma.mention.findMany({ where: { commentId: c.id } });
        expect(rows.map((r) => [r.pageId, r.workItemId, r.mentionedById])).toEqual([[page.id, null, id('max')], [page.id, null, id('max')]]);
        const watchers = (await prisma.pageWatcher.findMany({ where: { pageId: page.id } })).map((w) => w.userId).sort();
        expect(watchers).toEqual([id('olive'), id('max'), id('mia'), id('vic')].sort());

        // The mentioned hear of it as a mention, by email too; Olive, a watcher, as a comment; Max, the author, hears nothing.
        const link = `/t/${A}/pm/pages/${page.id}?comment=${c.id}`;
        const mentioned = await told('PM_PAGE_MENTIONED', c.id, 2);
        expect(mentioned.map((b) => b.userId)).toEqual([id('mia'), id('vic')].sort());
        expect(mentioned[0]).toMatchObject({ message: 'max mentioned you on "Rollout".', linkUrl: link });
        const commented = await told('PM_PAGE_COMMENTED', c.id, 1);
        expect(commented[0]).toMatchObject({ userId: id('olive'), title: 'New comment on a page', message: 'max commented on "Rollout".', linkUrl: link });
        const emails = await prisma.notificationOutbox.findMany({ where: { tenantId: A }, select: { type: true } });
        expect(emails.map((e) => e.type)).not.toContain('PM_PAGE_COMMENTED');

        // A reply by Mia rings the other watchers still following, never Mia, never its text.
        await unwatchPage(as('vic'), page.id);
        const r = await addPageComment(as('mia'), page.id, { body: 'secret words', parentCommentId: c.id });
        const replied = await told('PM_PAGE_COMMENTED', r.id, 2);
        expect(replied.map((b) => [b.userId, b.message])).toEqual([id('olive'), id('max')].sort().map((u) => [u, 'mia replied to a comment on "Rollout".']));

        // An edit records the added and removes the dropped; only the added hear of it, and no watcher.
        await editPageComment(as('max'), page.id, c.id, { body: doc(text('please read, '), mention('mia'), mention('ada')) });
        expect((await prisma.mention.findMany({ where: { commentId: c.id } })).map((m) => m.mentionedUserId).sort()).toEqual([id('ada'), id('mia')].sort());
        expect((await told('PM_PAGE_MENTIONED', c.id, 3)).map((b) => b.userId)).toEqual([id('ada'), id('mia'), id('vic')].sort());
        expect(await bellsOf('PM_PAGE_COMMENTED', c.id)).toHaveLength(1);

        const written = JSON.stringify([
            await prisma.notification.findMany({ where: { tenantId: A, linkUrl: { contains: page.id } } }),
            await prisma.auditLog.findMany({ where: { tenantId: A, entityId: { in: [page.id, c.id, r.id] } } }),
        ]);
        expect(written).not.toContain('secret words');
        expect(written).not.toContain('please read');

        // The Inbox drops a page's bells once the page is gone; a deleted comment mentions nobody.
        const shown = async () => (await listPmInbox(as('olive'), InboxQuerySchema.parse({ view: 'all' }))).items.filter((n) => n.linkUrl?.includes(page.id)).length;
        expect(await shown()).toBe(2);
        await deletePageComment(as('max'), page.id, c.id);
        expect(await prisma.mention.count({ where: { commentId: { in: [c.id, r.id] } } })).toBe(0);
        await deletePage(as('olive'), page.id);
        expect(await shown()).toBe(0);
    });

    it("refuses comments on an archived project's pages, reads a deleted page's as absent, and leaves an item's comments alone", async () => {
        const page = await createPage(as('olive'), { projectId, title: 'Frozen' });
        const item = await createWorkItem(as('olive'), { projectId, typeId, title: 'Its own comments' });
        const onItem = await addComment(as('max'), item.id, { body: 'on the item' });
        const c = await addPageComment(as('max'), page.id, { body: 'before' });
        // The two never read or write each other's.
        expect((await listComments(as('max'), item.id)).items.map((x) => x.id)).toEqual([onItem.id]);
        expect(await refusal(editPageComment(as('max'), page.id, onItem.id, { body: 'x' }))).toMatchObject({ status: 404 });
        await setProjectArchived(as('olive'), projectId, true);
        try {
            const frozen = { status: 409, reason: 'PROJECT_ARCHIVED' };
            expect(await refusal(addPageComment(as('max'), page.id, { body: 'after' }))).toMatchObject(frozen);
            expect(await refusal(resolvePageComment(as('max'), page.id, c.id, true))).toMatchObject(frozen);
            expect(await refusal(deletePageComment(as('max'), page.id, c.id))).toMatchObject(frozen);
            const read = await listPageComments(as('max'), page.id);
            expect([read.mayComment, read.comments.map((x) => x.id)]).toEqual([false, [c.id]]);
        } finally {
            await setProjectArchived(as('olive'), projectId, false);
        }
        const gone = await createPage(as('olive'), { projectId: null, title: 'Gone' });
        await addPageComment(as('max'), gone.id, { body: 'x' });
        await deletePage(as('olive'), gone.id);
        expect(await refusal(listPageComments(as('max'), gone.id))).toMatchObject({ status: 404 });
        expect(await refusal(addPageComment(as('max'), gone.id, { body: 'y' }))).toMatchObject({ status: 404 });
    });

    it('isolates a page comment between two workspaces', async () => {
        const page = await createPage(as('olive'), { projectId: null, title: 'Ours' });
        const c = await addPageComment(as('max'), page.id, { body: 'ours' });
        expect(await refusal(listPageComments(as('otto'), page.id))).toMatchObject({ status: 404 });
        expect(await refusal(addPageComment(as('otto'), page.id, { body: 'theirs' }))).toMatchObject({ status: 404 });
        expect(await runInPmContext(as('otto'), (db) => db.pmComment.count({ where: { OR: [{ id: c.id }, { pageId: page.id }] } }))).toBe(0);
        // A write under the other workspace's context cannot name our page.
        const theirs = runInPmContext(as('otto'), (db) => db.pmComment.create({ data: { tenantId: B, pageId: page.id, authorUserId: id('otto'), body: 'x', bodyJson: '{}' } }));
        await expect(theirs).rejects.toThrow('Foreign key constraint');
    });
});
