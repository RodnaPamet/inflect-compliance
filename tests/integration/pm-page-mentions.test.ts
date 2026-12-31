/**
 * Mentions, embeds and links on PM pages (Islestone module A26a), against a
 * real database, with the collaboration server running in this process:
 *
 *   - a person mention typed by a member is recorded as their write: the
 *     `Mention` row, the mentioned person watching, the `PM_PAGE_MENTIONED`
 *     bell and the immediate email, `PAGE_MENTIONED` audited as the author with
 *     ids only; nobody outside the workspace, and nobody who does not read
 *     pages, is recorded; the node's removal removes the row;
 *   - the Inbox shows the bell only while the person may read the page;
 *   - an update under a client id another person claimed is refused and its
 *     connection closed;
 *   - work-item chips and embeds write `PageItemMention`; "Mentioned in pages"
 *     lists the readable pages; the refs read answers "No access" alike for a
 *     deleted, missing or other workspace's item;
 *   - a state that does not project, and a deleted page, leave what was
 *     recorded as it was;
 *   - the creator watches; watching and stopping; page links' chips; an
 *     item's page link, shown with the page's title, "No access" to a reader
 *     without pages, and refused for a page the caller cannot read;
 *   - `PageWatcher` and `PageItemMention` are isolated between two workspaces.
 *
 * Islestone's `tests/integration/page-mentions.test.ts` (sub-phase 4.1c, same
 * licensor; its owner decisions 129, 130, 353, 354 and 364).
 */
import type { PrismaClient, Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import * as Y from 'yjs';

import { InboxQuerySchema } from '@/app-layer/schemas/pm/notification.schemas';
import { listPmInbox } from '@/app-layer/usecases/pm/inbox';
import { createPage, deletePage } from '@/app-layer/usecases/pm/page';
import { mintCollaborationToken } from '@/app-layer/usecases/pm/page-collaboration';
import { storePageContent } from '@/app-layer/usecases/pm/page-content-store';
import { recordPageMentionsInTx } from '@/app-layer/usecases/pm/page-mention';
import { getPageMentions, getPageRefs, getPageWatch, unwatchPage, watchPage } from '@/app-layer/usecases/pm/page-links';
import { createProject } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem, deleteWorkItem } from '@/app-layer/usecases/pm/work-item';
import { addWorkItemLink, listWorkItemLinks } from '@/app-layer/usecases/pm/work-item-collab';
import { getWorkItemRefs, listPagesMentioningItem } from '@/app-layer/usecases/pm/work-item-refs';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { AppError } from '@/lib/errors/types';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { createCollabServer, type CollabServer } from '@/lib/pm/collab/server';
import { pageDocumentName } from '@/lib/pm/collab/token';
import { runInPmContext } from '@/lib/pm/db-context';
import { hashForLookup } from '@/lib/security/encryption';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { connectClient, waitFor, type CollabClient } from '../helpers/pm-collab-client';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-mn-a-${SUITE}`;
const B = `pm-mn-b-${SUITE}`;
const ORG = `pm-mn-org-${SUITE}`;
const ORIGIN = 'http://app.mentions.test';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

interface Person {
    userId: string;
    tenantId: string;
    role: Role;
    pmRole: string;
    session: { userSessionId: string; sessionVersion: number };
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

/** `name` without the pages key. */
function withoutPages(name: string) {
    const ctx = as(name);
    return { ...ctx, appPermissions: { ...ctx.appPermissions, pm_pages: { ...ctx.appPermissions.pm_pages, view: false } } };
}

async function person(name: string, tenantId: string, role: Role, pmRole: string): Promise<Person> {
    const email = `pm-mn-${name}-${SUITE}@example.com`;
    const user = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name } });
    await prisma.tenantMembership.create({ data: { tenantId, userId: user.id, role } });
    await prisma.tenantModuleRole.create({ data: { tenantId, userId: user.id, module: 'PM', role: pmRole } });
    const sessionId = randomUUID();
    await prisma.userSession.create({ data: { sessionId, userId: user.id, tenantId, expiresAt: new Date(Date.now() + 3_600_000) } });
    people[name] = { userId: user.id, tenantId, role, pmRole, session: { userSessionId: sessionId, sessionVersion: 0 } };
    return people[name]!;
}

const id = (name: string) => people[name]!.userId;

/** Append a paragraph holding reference nodes, as the editor's y-tiptap binding writes them. */
function writeRefs(doc: Y.Doc, refs: Array<{ node: 'personMention' | 'workItemMention' | 'pageLink'; id: string }>, embed?: string): void {
    const fragment = doc.getXmlFragment('default');
    const p = new Y.XmlElement('paragraph');
    const parts: Array<Y.XmlElement | Y.XmlText> = [];
    const t = new Y.XmlText();
    t.insert(0, 'see ');
    parts.push(t);
    for (const r of refs) {
        const el = new Y.XmlElement(r.node);
        el.setAttribute('id', r.id);
        parts.push(el);
    }
    p.insert(0, parts);
    const blocks: Y.XmlElement[] = [p];
    if (embed) {
        const e = new Y.XmlElement('workItemEmbed');
        e.setAttribute('id', embed);
        blocks.push(e);
    }
    fragment.insert(fragment.length, blocks);
}

describeFn('mentions, embeds and links on PM pages', () => {
    let collab: CollabServer;
    let url = '';
    let projectId = '';
    let typeId = '';
    const clients: CollabClient[] = [];

    function connect(name: string, pageId: string): CollabClient {
        const client = connectClient({
            url,
            documentName: pageDocumentName(people[name]!.tenantId, pageId),
            token: async () => (await mintCollaborationToken(as(name), pageId, people[name]!.session)).token,
            origin: ORIGIN,
        });
        clients.push(client);
        return client;
    }

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = `${A},${B}`;
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        for (const t of [A, B]) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        await person('olive', A, 'OWNER', 'OWNER');
        await person('max', A, 'EDITOR', 'MEMBER');
        await person('mia', A, 'EDITOR', 'MEMBER');
        await person('vic', A, 'READER', 'VIEWER');
        await person('gus', A, 'PROJECT_GUEST', 'GUEST');
        await person('otto', B, 'OWNER', 'OWNER');
        const teamId = (await createTeam(as('olive'), { name: 'Core' })).id;
        projectId = (await createProject(as('olive'), { teamId, name: 'Specs', keyPrefix: 'SPC' })).id;
        typeId = (await listWorkItemTypes(as('olive')))[0]!.id;
        collab = createCollabServer({ allowedOrigins: [ORIGIN], port: 0, debounceMs: 50, maxDebounceMs: 300, sweepMs: 100, upgradesPerIpPerMinute: 10_000 });
        await collab.server.listen();
        url = `ws://127.0.0.1:${collab.server.address.port}`;
    });

    afterEach(() => {
        for (const c of clients.splice(0)) c.destroy();
    });

    afterAll(async () => {
        await collab.stop();
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        const userIds = Object.values(people).map((p) => p.userId);
        await deleteAuditRowsForTenants(prisma, [A, B]);
        await prisma.tenant.updateMany({ where: { id: { in: [A, B] } }, data: { deletedAt: new Date() } });
        await prisma.notification.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.userSession.deleteMany({ where: { userId: { in: userIds } } });
        await prisma.tenantModuleRole.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.tenant.deleteMany({ where: { id: { in: [A, B] } } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, userIds);
        await prisma.user.deleteMany({ where: { id: { in: userIds } } });
        await prisma.$disconnect();
    });

    describe('what the migration declares', () => {
        const refused = (row: Record<string, unknown>) =>
            prisma.mention.create({ data: { tenantId: A, mentionedUserId: id('vic'), mentionedById: id('olive'), ...row } as never }).then(() => 'made', (e: Error) => /violates check constraint "?([\w]+)/.exec(e.message)?.[1] ?? e.message);

        it('a mention stands on one work item or one page, never both or neither', async () => {
            const page = await createPage(as('olive'), { projectId, title: 'Parents' });
            const item = await createWorkItem(as('olive'), { projectId, typeId, title: 'Parents' });
            expect([await refused({}), await refused({ pageId: page.id, workItemId: item.id })]).toEqual(['Mention_one_parent', 'Mention_one_parent']);
            expect(await refused({ pageId: page.id })).toBe('made');
        });

        it('the two tables are isolated by row-level security, with the module policy, and app_user updates neither', async () => {
            const tables = ['PageItemMention', 'PageWatcher'];
            const policies = await prisma.$queryRaw<Array<{ tablename: string; policyname: string; permissive: string }>>`
                SELECT tablename, policyname, permissive FROM pg_policies WHERE schemaname = 'pm' AND tablename = ANY(${tables}::text[]) ORDER BY tablename, policyname`;
            expect(policies.map((p) => `${p.tablename} ${p.policyname} ${p.permissive}`)).toEqual(
                tables.flatMap((t) => [`${t} module_visibility RESTRICTIVE`, `${t} superuser_bypass PERMISSIVE`, `${t} tenant_isolation PERMISSIVE`, `${t} tenant_isolation_insert PERMISSIVE`]),
            );
            const forced = await prisma.$queryRaw<Array<{ relname: string }>>`
                SELECT relname::text FROM pg_class WHERE relnamespace = 'pm'::regnamespace AND relname = ANY(${tables}::text[]) AND relrowsecurity AND relforcerowsecurity ORDER BY relname`;
            expect(forced.map((r) => r.relname)).toEqual(tables);
            const grants = await prisma.$queryRaw<Array<{ table_name: string; privilege_type: string }>>`
                SELECT table_name, privilege_type FROM information_schema.role_table_grants
                 WHERE table_schema = 'pm' AND grantee = 'app_user' AND table_name = ANY(${tables}::text[]) ORDER BY table_name, privilege_type`;
            expect(grants.map((g) => `${g.table_name} ${g.privilege_type}`)).toEqual(tables.flatMap((t) => [`${t} DELETE`, `${t} INSERT`, `${t} SELECT`]));
        });
    });

    it('records a mention as its author\'s write: the row, the watcher, the bell, the email and the audit, ids only', async () => {
        const page = await createPage(as('olive'), { projectId: null, title: 'Plans' });
        const a = connect('max', page.id);
        await waitFor(() => a.provider.isSynced, 'synced');
        writeRefs(a.doc, [
            { node: 'personMention', id: id('mia') },
            { node: 'personMention', id: id('vic') },
            { node: 'personMention', id: id('max') },
            { node: 'personMention', id: id('otto') },
            { node: 'personMention', id: id('gus') },
        ]);
        await waitFor(async () => (await prisma.mention.count({ where: { pageId: page.id } })) === 3, 'the rows');

        const rows = await prisma.mention.findMany({ where: { pageId: page.id }, orderBy: { mentionedUserId: 'asc' } });
        // Otto belongs to another workspace and Gus reads no pages: never recorded.
        expect(rows.map((r) => r.mentionedUserId).sort()).toEqual([id('max'), id('mia'), id('vic')].sort());
        for (const r of rows) expect(r).toMatchObject({ workItemId: null, commentId: null, mentionedById: id('max'), tenantId: A });

        // The mentioned (never the author) watch, and hear of it; the creator already watched.
        const watchers = await prisma.pageWatcher.findMany({ where: { pageId: page.id } });
        expect(watchers.map((w) => w.userId).sort()).toEqual([id('olive'), id('mia'), id('vic')].sort());
        await waitFor(async () => (await prisma.notification.count({ where: { tenantId: A, type: 'PM_PAGE_MENTIONED' } })) === 2, 'the bells');
        const bells = await prisma.notification.findMany({ where: { tenantId: A, type: 'PM_PAGE_MENTIONED' } });
        expect(bells.map((b) => b.userId).sort()).toEqual([id('mia'), id('vic')].sort());
        for (const b of bells) {
            expect(b).toMatchObject({ message: 'max mentioned you on "Plans".', linkUrl: `/t/${A}/pm/pages/${page.id}`, sourceModule: 'PM' });
        }
        expect(await prisma.notificationOutbox.count({ where: { tenantId: A, type: 'PM_PAGE_MENTIONED' } })).toBe(2);

        const audit = await prisma.auditLog.findMany({ where: { tenantId: A, entityId: page.id, action: 'PAGE_MENTIONED' } });
        expect(audit).toHaveLength(1);
        expect(audit[0]!.userId).toBe(id('max'));
        expect(JSON.stringify(audit[0])).not.toContain('see ');

        // The node's removal removes the row, by the next store; nobody is told.
        const fragment = a.doc.getXmlFragment('default');
        const para = fragment.get(fragment.length - 1) as Y.XmlElement;
        const miaNode = para.toArray().findIndex((n) => n instanceof Y.XmlElement && n.getAttribute('id') === id('mia'));
        para.delete(miaNode, 1);
        await waitFor(async () => (await prisma.mention.count({ where: { pageId: page.id } })) === 2, 'the removal');
        expect(await prisma.auditLog.count({ where: { tenantId: A, entityId: page.id, action: 'PAGE_MENTIONS_REMOVED' } })).toBe(1);
        // The chips' authority: the recorded people, read under the page's visibility (Otto, never recorded, is no chip).
        expect(await getPageMentions(as('vic'), page.id)).toEqual({ mentions: [id('max'), id('vic')].sort() });

        // The Inbox names the page while Mia may read it, and nothing about it once it is gone.
        const shown = async () => (await listPmInbox(as('mia'), InboxQuerySchema.parse({ view: 'all' }))).items.filter((n) => n.type === 'PM_PAGE_MENTIONED').length;
        expect(await shown()).toBe(1);
        await deletePage(as('olive'), page.id);
        expect(await shown()).toBe(0);
    });

    it('refuses an update under a client id another person claimed, and closes its connection', async () => {
        const page = await createPage(as('olive'), { projectId: null, title: 'Claims' });
        const a = connect('max', page.id);
        await waitFor(() => a.provider.isSynced, 'max synced');
        writeRefs(a.doc, [{ node: 'pageLink', id: page.id }]);
        await waitFor(async () => (await prisma.pageContent.findFirst({ where: { pageId: page.id } }))!.stateBytes > 0, 'the store');

        const b = connect('mia', page.id);
        await waitFor(() => b.provider.isSynced, 'mia synced');
        // Mia's client writes as Max's client id: new structs of a client Max claimed.
        b.doc.clientID = a.doc.clientID;
        writeRefs(b.doc, [{ node: 'personMention', id: id('vic') }]);
        await waitFor(() => b.closed()?.reason === 'forbidden', 'the close');
        await new Promise((r) => setTimeout(r, 400));
        expect(await prisma.mention.count({ where: { pageId: page.id } })).toBe(0);
    });

    it('chips and embeds name items: "Mentioned in pages", the refs read and its "No access"', async () => {
        const live = await createWorkItem(as('olive'), { projectId, typeId, title: 'Live item' });
        const gone = await createWorkItem(as('olive'), { projectId, typeId, title: 'Gone item' });
        const page = await createPage(as('olive'), { projectId, title: 'Spec' });
        const hidden = await createPage(as('olive'), { projectId: null, title: 'Deleted later' });
        for (const target of [page, hidden]) {
            const c = connect('max', target.id);
            await waitFor(() => c.provider.isSynced, 'synced');
            writeRefs(c.doc, [{ node: 'workItemMention', id: live.id }, { node: 'workItemMention', id: 'not-an-item' }], gone.id);
        }
        await waitFor(async () => (await prisma.pageItemMention.count({ where: { tenantId: A } })) >= 4, 'the item rows');
        const rows = await prisma.pageItemMention.findMany({ where: { pageId: page.id } });
        expect(rows.map((r) => r.workItemId).sort()).toEqual([gone.id, live.id].sort());

        await deletePage(as('olive'), hidden.id);
        const mentioning = await listPagesMentioningItem(as('vic'), live.id);
        expect(mentioning).toEqual({ readsPages: true, pages: [expect.objectContaining({ id: page.id, title: 'Spec', projectId })] });

        await deleteWorkItem(as('olive'), gone.id);
        const otherItem = await createProject(as('otto'), { teamId: (await createTeam(as('otto'), { name: 'Elsewhere' })).id, name: 'Other', keyPrefix: 'OTH' });
        const foreign = await createWorkItem(as('otto'), { projectId: otherItem.id, typeId: (await listWorkItemTypes(as('otto')))[0]!.id, title: 'Theirs' });
        const { refs } = await getWorkItemRefs(as('vic'), [live.id, gone.id, 'missing', foreign.id]);
        expect(refs[0]).toMatchObject({ id: live.id, access: 'read', key: expect.stringMatching(/^SPC-\d+$/), title: 'Live item', stateCategory: expect.any(String) });
        for (const r of refs.slice(1)) expect(Object.keys(r).sort()).toEqual(['access', 'id']);
        expect(refs.slice(1).map((r) => r.access)).toEqual(['none', 'none', 'none']);
        await expect(getWorkItemRefs(as('vic'), Array.from({ length: 101 }, (_, i) => `x${i}`))).rejects.toBeInstanceOf(AppError);
    });

    it('a state that does not project, and a page deleted meanwhile, leave what was recorded', async () => {
        const item = await createWorkItem(as('olive'), { projectId, typeId, title: 'Kept' });
        const page = await createPage(as('olive'), { projectId, title: 'Kept page' });
        const named = new Y.Doc();
        writeRefs(named, [{ node: 'workItemMention', id: item.id }, { node: 'personMention', id: id('vic') }]);
        const store = (state: Uint8Array, mentions: { named: string[]; added: Array<{ userId: string; authorUserId: string }> }) => storePageContent({ tenantId: A, pageId: page.id, state, auditFor: [], mentions });
        await store(Y.encodeStateAsUpdate(named), { named: [id('vic')], added: [{ userId: id('vic'), authorUserId: id('max') }] });
        const counts = async () => [await prisma.pageItemMention.count({ where: { pageId: page.id } }), await prisma.mention.count({ where: { pageId: page.id } })];
        expect(await counts()).toEqual([1, 1]);

        // A viewer's name on a new node records nothing: they do not edit pages.
        await store(Y.encodeStateAsUpdate(named), { named: [id('vic'), id('mia')], added: [{ userId: id('mia'), authorUserId: id('vic') }] });
        expect(await counts()).toEqual([1, 1]);

        const broken = new Y.Doc();
        broken.getXmlFragment('default').insert(0, [new Y.XmlElement('tableRow')]);
        expect(await store(Y.encodeStateAsUpdate(broken), { named: [], added: [] })).toMatchObject({ stored: true, projected: false });
        expect(await counts()).toEqual([1, 1]);

        await deletePage(as('olive'), page.id);
        await store(Y.encodeStateAsUpdate(new Y.Doc()), { named: [], added: [] });
        expect(await counts()).toEqual([1, 1]);
    });

    it('in one store, a person two people name is recorded once, and somebody no longer a member records nobody', async () => {
        const page = await createPage(as('olive'), { projectId, title: 'Two authors' });
        const sys = await buildTenantSystemJobContext({ tenantId: A, job: 'pm-collab-store', discriminator: page.id });
        const added = [
            { userId: id('vic'), authorUserId: id('max') },
            { userId: id('vic'), authorUserId: id('mia') },
            { userId: id('olive'), authorUserId: 'gone' },
        ];
        await runInPmContext(sys, (db) =>
            recordPageMentionsInTx(db, sys, { id: page.id, projectId, title: page.title }, { named: added.map((a) => a.userId), added }, new Map([[id('max'), as('max')], [id('mia'), as('mia')], ['gone', null]])),
        );
        const rows = await prisma.mention.findMany({ where: { pageId: page.id }, select: { mentionedUserId: true, mentionedById: true } });
        expect(rows).toEqual([{ mentionedUserId: id('vic'), mentionedById: [id('max'), id('mia')].sort()[0] }]);
    });

    it('watching: the creator watches; anyone who reads the page may watch or stop', async () => {
        const page = await createPage(as('max'), { projectId: null, title: 'Watched' });
        expect(await getPageWatch(as('max'), page.id)).toEqual({ watching: true, watchers: 1 });
        expect(await watchPage(as('vic'), page.id)).toEqual({ watching: true, watchers: 2 });
        expect(await watchPage(as('vic'), page.id)).toEqual({ watching: true, watchers: 2 });
        expect(await unwatchPage(as('max'), page.id)).toEqual({ watching: false, watchers: 1 });
        expect(await prisma.auditLog.count({ where: { tenantId: A, entityId: page.id, action: { in: ['PAGE_WATCHER_ADDED', 'PAGE_WATCHER_REMOVED'] } } })).toBe(2);
        await expect(watchPage(as('otto'), page.id)).rejects.toBeInstanceOf(AppError);
    });

    it("page links: chips by title or 'No access', and an item's page link", async () => {
        const page = await createPage(as('olive'), { projectId, title: 'Design notes' });
        const deleted = await createPage(as('olive'), { projectId: null, title: 'Old' });
        await deletePage(as('olive'), deleted.id);
        const theirs = await createPage(as('otto'), { projectId: null, title: 'Theirs' });
        const { refs } = await getPageRefs(as('vic'), [page.id, deleted.id, theirs.id]);
        expect(refs).toEqual([
            { id: page.id, access: 'read', title: 'Design notes', projectId },
            { id: deleted.id, access: 'none' },
            { id: theirs.id, access: 'none' },
        ]);

        const item = await createWorkItem(as('olive'), { projectId, typeId, title: 'Linked' });
        const link = await addWorkItemLink(as('max'), item.id, { type: 'PAGE', location: page.id });
        expect(link).toMatchObject({ type: 'PAGE', location: page.id, title: 'Design notes', access: 'read' });
        // Twice is one link.
        await addWorkItemLink(as('max'), item.id, { type: 'PAGE', location: page.id });
        await expect(addWorkItemLink(as('max'), item.id, { type: 'PAGE', location: theirs.id })).rejects.toMatchObject({ status: 404 });
        await expect(addWorkItemLink(as('max'), item.id, { type: 'PAGE', location: deleted.id })).rejects.toMatchObject({ status: 404 });
        const links = await listWorkItemLinks(as('vic'), item.id);
        expect(links).toEqual([expect.objectContaining({ type: 'PAGE', title: 'Design notes', access: 'read' })]);
        // Somebody who reads the item but no pages sees that there is a link, never its page's title.
        expect((await listWorkItemLinks(withoutPages('vic'), item.id))[0]).toMatchObject({ title: null, access: 'none' });
        expect(await listPagesMentioningItem(withoutPages('vic'), item.id)).toEqual({ readsPages: false, pages: [] });
        await expect(addWorkItemLink(withoutPages('max'), item.id, { type: 'PAGE', location: page.id })).rejects.toMatchObject({ status: 404 });
        await expect(addWorkItemLink(as('max'), item.id, { type: 'PAGE', location: 'https://example.com' })).rejects.toMatchObject({ status: 400 });
        // Renamed: the link shows the current title; deleted: "No access" with no title.
        await prisma.page.update({ where: { id: page.id }, data: { title: 'Design notes v2' } });
        expect((await listWorkItemLinks(as('vic'), item.id))[0]).toMatchObject({ title: 'Design notes v2', access: 'read' });
        await deletePage(as('olive'), page.id);
        expect((await listWorkItemLinks(as('vic'), item.id))[0]).toMatchObject({ title: null, access: 'none' });
    });

    it('PageWatcher and PageItemMention are isolated between two workspaces', async () => {
        const ours = await createPage(as('olive'), { projectId, title: 'Ours' });
        const item = await createWorkItem(as('olive'), { projectId, typeId, title: 'Named' });
        await prisma.pageItemMention.create({ data: { tenantId: A, pageId: ours.id, workItemId: item.id } });
        await runInPmContext(as('otto'), async (db) => {
            expect(await db.pageWatcher.findMany({ where: { pageId: ours.id } })).toEqual([]);
            expect(await db.pageItemMention.findMany({ where: { pageId: ours.id } })).toEqual([]);
            expect((await db.pageWatcher.deleteMany({ where: { pageId: ours.id } })).count).toBe(0);
            expect((await db.pageItemMention.deleteMany({ where: { workItemId: item.id } })).count).toBe(0);
            await expect(db.pageWatcher.create({ data: { tenantId: A, pageId: ours.id, userId: id('otto') } })).rejects.toThrow();
            await expect(db.pageItemMention.create({ data: { tenantId: A, pageId: ours.id, workItemId: item.id } })).rejects.toThrow();
        });
        await runInPmContext(as('olive'), async (db) => {
            expect(await db.pageWatcher.count({ where: { pageId: ours.id } })).toBe(1);
            expect(await db.pageItemMention.count({ where: { pageId: ours.id } })).toBe(1);
        });
        // "Mentioned in pages" from the other workspace: the item is absent there.
        await expect(listPagesMentioningItem(as('otto'), item.id)).rejects.toMatchObject({ status: 404 });
    });
});
