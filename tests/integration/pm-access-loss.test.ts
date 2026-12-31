/**
 * WHO LOSES ACCESS IS CUT OFF from what they have open in the PM module: a
 * page, a canvas, an item's "Here now" room and the live connection, through
 * the real acts (Islestone module HE; Islestone's Hardening H4, line 1,
 * `tests/integration/collab-access-loss.test.ts`, same licensor; its owner
 * decisions 360 and 438).
 *
 * `pm-collab-server` and `pm-presence` hand the server a notice they wrote
 * themselves, and `pm-access-changes` reads what an act publishes. This suite
 * joins the two and writes no notice: each act is the usecase a person's click
 * reaches, its notice goes out on Redis after its commit, and both listeners a
 * deployment runs hear it (the collaboration process's `subscribeToChangeNotices`
 * and the app's change-notice hub). So it fails when an act stops saying it,
 * says it of somebody else, or a listener stops acting on it.
 *
 * What is open closes, or goes read-only, within `BY_NOTICE_MS`: well inside
 * the minute after which a collaboration token and the hub's re-check would
 * have caught it with no notice at all, so it is the notice that acted.
 *
 * Redis is `ioredis-mock`, whose clients share one pub/sub in the process, so
 * the suite runs wherever Postgres does.
 */
jest.mock('ioredis', () => require('ioredis-mock'));
jest.mock('@/app-layer/jobs/queue', () => ({ ...jest.requireActual('@/app-layer/jobs/queue'), enqueue: async () => ({ id: 'job' }) }));

import type { PrismaClient, Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import type { RequestContext } from '@/app-layer/types';
import { setMembershipModuleRole } from '@/app-layer/usecases/module-roles';
import { _resetChangeNoticeHubForTesting, attachChangeNoticeStream } from '@/app-layer/usecases/pm/change-notice-hub';
import { openChangeNoticeStream } from '@/app-layer/usecases/pm/change-notice-stream';
import { createPage, deletePage, movePage } from '@/app-layer/usecases/pm/page';
import { mintCollaborationToken } from '@/app-layer/usecases/pm/page-collaboration';
import { createProject, deleteProject, setProjectArchived } from '@/app-layer/usecases/pm/project';
import { makeProjectPrivate, takeOutOfProject } from '@/app-layer/usecases/pm/project-access';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem, deleteWorkItem } from '@/app-layer/usecases/pm/work-item';
import { moveWorkItemToProject } from '@/app-layer/usecases/pm/work-item-moves';
import { mintPresenceToken } from '@/app-layer/usecases/pm/work-item-presence';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { revokeAllTenantSessions, revokeUserSessions } from '@/app-layer/usecases/session-security';
import { deactivateTenantMember, removeTenantMember, updateTenantMemberRole } from '@/app-layer/usecases/tenant-admin';
import { defaultPmRole } from '@/lib/modules/pm/contract/roles';
import { logger } from '@/lib/observability/logger';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { createCollabServer, type CollabServer } from '@/lib/pm/collab/server';
import { itemDocumentName, pageDocumentName } from '@/lib/pm/collab/token';
import { subscribeToChangeNotices, type NoticeSubscription } from '@/lib/pm/live/notice-subscriber';
import { hashForLookup } from '@/lib/security/encryption';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { connectClient, paragraphs, typeParagraph, waitFor, type CollabClient } from '../helpers/pm-collab-client';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-al-a-${SUITE}`;
const ORG = `pm-al-org-${SUITE}`;
const ORIGIN = 'http://app.access-loss.test';
const REDIS_URL = 'redis://127.0.0.1:6379';
/** Well inside a collaboration token's minute and the hub's: only the notice can act this fast. */
const BY_NOTICE_MS = 8_000;
const saved = { MODULE_PREVIEW_PM_TENANTS: process.env.MODULE_PREVIEW_PM_TENANTS, REDIS_URL: process.env.REDIS_URL };

interface Person {
    readonly ctx: RequestContext;
    readonly membershipId: string;
    readonly session: { userSessionId: string; sessionVersion: number };
}
/** What a live connection was told last, and whether it still stands. */
interface Live {
    ready: boolean;
    ended: string | null;
}

describeFn('losing access closes what a person has open in the PM module', () => {
    let collab: CollabServer;
    let notices: NoticeSubscription;
    let url = '';
    let orgId = '';
    let teamId = '';
    let typeId = '';
    let projectId = '';
    let olive: Person;
    let seq = 0;
    const userIds: string[] = [];
    const clients: CollabClient[] = [];
    const hangUps: Array<() => void> = [];

    function ctxOf(userId: string, role: Role): RequestContext {
        const moduleRoles = { PM: defaultPmRole(role)! };
        return makeRequestContext(role, { tenantId: A, tenantSlug: A, userId, heldModules: ['PM'], moduleRoles, appPermissions: withModuleRoles(getPermissionsForRole(role), moduleRoles as never) });
    }

    async function person(role: Role = 'EDITOR'): Promise<Person> {
        const name = `p${(seq += 1)}`;
        const email = `pm-al-${name}-${SUITE}@example.com`;
        const user = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name } });
        userIds.push(user.id);
        const membership = await prisma.tenantMembership.create({ data: { tenantId: A, userId: user.id, role } });
        const sessionId = randomUUID();
        await prisma.userSession.create({ data: { sessionId, userId: user.id, tenantId: A, expiresAt: new Date(Date.now() + 3_600_000) } });
        return { ctx: ctxOf(user.id, role), membershipId: membership.id, session: { userSessionId: sessionId, sessionVersion: 0 } };
    }

    function connect(documentName: string, token: () => Promise<string>): CollabClient {
        const client = connectClient({ url, documentName, token, origin: ORIGIN });
        clients.push(client);
        return client;
    }
    const open = (p: Person, pageId: string) => connect(pageDocumentName(A, pageId), async () => (await mintCollaborationToken(p.ctx, pageId, p.session)).token);
    const room = (p: Person, itemId: string) => connect(itemDocumentName(A, itemId), async () => (await mintPresenceToken(p.ctx, itemId, p.session)).token);
    async function listen(p: Person): Promise<Live> {
        const live: Live = { ready: false, ended: null };
        let hangUp: () => void = () => undefined;
        hangUp = attachChangeNoticeStream(A, await openChangeNoticeStream(p.ctx, p.session.userSessionId), {
            send: (event) => {
                if (event === 'ready') live.ready = true;
            },
            close: (last) => {
                live.ended = last ? (JSON.parse(last.data) as { reason: string }).reason : 'closed';
                hangUp();
            },
            get closed() {
                return live.ended !== null;
            },
        });
        hangUps.push(hangUp);
        return live;
    }

    const page = async (title: string, input: { projectId?: string; parentId?: string; kind?: 'TEXT' | 'CANVAS' } = {}) => (await createPage(olive.ctx, { projectId: null, title, ...input })).id;
    const item = async (title: string, project = projectId) => (await createWorkItem(olive.ctx, { projectId: project, typeId, title })).id;

    const synced = (...cs: CollabClient[]) => waitFor(() => cs.every((c) => c.provider.isSynced), 'synced');
    const closed = (what: string, ...cs: CollabClient[]) => waitFor(() => cs.every((c) => c.closed()?.reason === 'forbidden'), `${what} closed`, BY_NOTICE_MS);
    const ended = (live: Live) => waitFor(() => live.ended !== null, 'the live connection ended', BY_NOTICE_MS);
    const readOnly = (c: CollabClient) => waitFor(() => c.stateless.some((s) => s.includes('"read"')), 'the page went read-only', BY_NOTICE_MS);
    /** Long enough for a notice that was going to act to have acted: same process, same Redis. */
    const settle = () => new Promise((r) => setTimeout(r, 400));

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = A;
        process.env.REDIS_URL = REDIS_URL;
        for (const level of ['info', 'warn', 'error'] as const) jest.spyOn(logger, level).mockImplementation(() => undefined);
        // Hocuspocus writes its own refusals and errors to the console.
        for (const level of ['log', 'info', 'warn', 'error'] as const) jest.spyOn(console, level).mockImplementation(() => undefined);
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        await prisma.tenant.create({ data: { id: A, name: A, slug: A, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        olive = await person('OWNER');
        teamId = (await createTeam(olive.ctx, { name: 'Core' })).id;
        typeId = (await listWorkItemTypes(olive.ctx))[0]!.id;
        projectId = (await createProject(olive.ctx, { teamId, name: 'Specs', keyPrefix: 'SPC' })).id;
        // Every client here shares one address, so its upgrades are not limited.
        collab = createCollabServer({ allowedOrigins: [ORIGIN], port: 0, debounceMs: 50, maxDebounceMs: 300, sweepMs: 100, upgradesPerIpPerMinute: 10_000 });
        await collab.server.listen();
        url = `ws://127.0.0.1:${collab.server.address.port}`;
        notices = subscribeToChangeNotices(REDIS_URL, (tenantId, notice) => void collab.handleNotice(tenantId, notice), { connectionName: 'pm-access-loss', component: 'pm-collab' });
        await notices.ready;
    });

    afterEach(() => {
        for (const c of clients.splice(0)) c.destroy();
        for (const hangUp of hangUps.splice(0)) hangUp();
    });

    afterAll(async () => {
        await notices.close();
        await collab.stop();
        _resetChangeNoticeHubForTesting();
        jest.restoreAllMocks();
        for (const [k, was] of Object.entries(saved)) {
            if (was === undefined) delete process.env[k];
            else process.env[k] = was;
        }
        await deleteAuditRowsForTenants(prisma, [A]);
        await prisma.tenant.updateMany({ where: { id: A }, data: { deletedAt: new Date() } });
        await prisma.notification.deleteMany({ where: { tenantId: A } });
        await prisma.userSession.deleteMany({ where: { userId: { in: userIds } } });
        await prisma.tenantModuleRole.deleteMany({ where: { tenantId: A } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: A } });
        await prisma.tenant.deleteMany({ where: { id: A } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, userIds);
        await prisma.user.deleteMany({ where: { id: { in: userIds } } });
        await prisma.$disconnect();
    });

    it('a removed member: their page, canvas, room and live connection end; a colleague beside them keeps all of theirs', async () => {
        const [text, canvas, id] = [await page('Text'), await page('Canvas', { kind: 'CANVAS' }), await item('Item')];
        const [leaver, stayer] = [await person(), await person()];
        const theirs = [open(leaver, text), open(leaver, canvas), room(leaver, id)];
        const others = [open(stayer, text), open(stayer, canvas), room(stayer, id)];
        const [theirLive, otherLive] = [await listen(leaver), await listen(stayer)];
        await synced(...theirs, ...others);
        expect([theirLive, otherLive]).toEqual([{ ready: true, ended: null }, { ready: true, ended: null }]);

        await removeTenantMember(olive.ctx, { membershipId: leaver.membershipId });
        await closed('the page, the canvas and the room', ...theirs);
        await ended(theirLive);
        await settle();
        expect(theirLive.ended).toBe('access');
        expect(others.map((c) => c.closed())).toEqual([null, null, null]);
        expect(otherLive.ended).toBeNull();
    });

    it('a deactivated member: the same', async () => {
        const [text, id] = [await page('Deactivation'), await item('Deactivation')];
        const p = await person();
        const [a, b, live] = [open(p, text), room(p, id), await listen(p)];
        await synced(a, b);
        await deactivateTenantMember(olive.ctx, { membershipId: p.membershipId });
        await closed('the page and the room', a, b);
        await ended(live);
    });

    it('a role narrowed to one that reads: the page takes no more of their words, the room stays; narrowed to none, both close', async () => {
        const [text, id] = [await page('Narrowed'), await item('Narrowed')];
        const [p, writer] = [await person(), await person()];
        const [a, b, w, live] = [open(p, text), room(p, id), open(writer, text), await listen(p)];
        await synced(a, b, w);
        expect(a.scope()).toBe('read-write');

        await updateTenantMemberRole(olive.ctx, { membershipId: p.membershipId, role: 'READER' });
        await readOnly(a);
        await ended(live);
        typeParagraph(a, 'after the narrowing');
        await settle();
        expect(paragraphs(w)).not.toContain('after the narrowing');
        expect([a.closed(), b.closed()]).toEqual([null, null]);

        // AI_ADMIN runs the agent register and holds nothing of the module.
        await updateTenantMemberRole(olive.ctx, { membershipId: p.membershipId, role: 'AI_ADMIN' });
        await closed('the page and the room', a, b);
    });

    it("the module's own role narrowed: the page goes read-only", async () => {
        const text = await page('Module role');
        const p = await person();
        const [a, live] = [open(p, text), await listen(p)];
        await synced(a);
        await setMembershipModuleRole(olive.ctx, p.membershipId, { module: 'PM', role: 'VIEWER', version: null });
        await readOnly(a);
        await ended(live);
        expect(a.closed()).toBeNull();
    });

    it("a person's sessions revoked: theirs end and a colleague's do not; then everybody's", async () => {
        const [text, id] = [await page('Sessions'), await item('Sessions')];
        const [p, q] = [await person(), await person()];
        const [a, b, c, pLive, qLive] = [open(p, text), room(p, id), open(q, text), await listen(p), await listen(q)];
        await synced(a, b, c);

        await revokeUserSessions(olive.ctx, p.ctx.userId);
        await closed('the page and the room', a, b);
        await ended(pLive);
        await settle();
        expect([c.closed(), qLive.ended]).toEqual([null, null]);

        await revokeAllTenantSessions(olive.ctx, olive.session.userSessionId);
        await closed("the colleague's page", c);
        await ended(qLive);
    });

    it('a deleted page closes itself and what is under it, and no other', async () => {
        const parent = await page('Parent');
        const [child, sibling] = [await page('Child', { parentId: parent, kind: 'CANVAS' }), await page('Sibling')];
        const p = await person();
        const [a, b, s] = [open(p, parent), open(p, child), open(p, sibling)];
        await synced(a, b, s);
        await deletePage(olive.ctx, parent);
        await closed('the page and its child', a, b);
        await settle();
        expect(s.closed()).toBeNull();
    });

    it("an archived project's page goes read-only; the project deleted, its page and its item's room close", async () => {
        const doomed = (await createProject(olive.ctx, { teamId, name: 'Doomed', keyPrefix: 'DOM' })).id;
        const [text, id] = [await page('Doomed', { projectId: doomed }), await item('Doomed', doomed)];
        const p = await person();
        const [a, b] = [open(p, text), room(p, id)];
        await synced(a, b);
        await setProjectArchived(olive.ctx, doomed, true);
        await readOnly(a);
        expect(a.closed()).toBeNull();
        await setProjectArchived(olive.ctx, doomed, false);
        await deleteProject(olive.ctx, doomed);
        await closed('the page and the room', a, b);
    });

    it('a project made private, and then one of its people taken out: each time whoever loses it, and nobody else (8.4d)', async () => {
        const closing = (await createProject(olive.ctx, { teamId, name: 'Closing', keyPrefix: 'CLO' })).id;
        const [text, id] = [await page('Closing', { projectId: closing }), await item('Closing', closing)];
        const [outside, inside] = [await person(), await person()];
        const all = async (p: Person) => ({ page: open(p, text), room: room(p, id), live: await listen(p) });
        const [theirs, mine] = [await all(outside), await all(inside)];
        await synced(theirs.page, theirs.room, mine.page, mine.room);

        await makeProjectPrivate(olive.ctx, closing, { userIds: [inside.ctx.userId] });
        await closed('the page and the room', theirs.page, theirs.room);
        await ended(theirs.live);
        await settle();
        // Whoever stays in goes on writing.
        expect([mine.page.closed(), mine.room.closed(), mine.page.scope()]).toEqual([null, null, 'read-write']);

        await takeOutOfProject(olive.ctx, closing, inside.ctx.userId);
        await closed('the page and the room', mine.page, mine.room);
        await waitFor(() => mine.live.ended !== null, 'the live connection ended', BY_NOTICE_MS);
    });

    it('an item and a page moved into a private project close for whoever cannot follow them there (8.4d)', async () => {
        const shut = (await createProject(olive.ctx, { teamId, name: 'Shut', keyPrefix: 'SHU', isPrivate: true })).id;
        const [text, id] = [await page('Moves in'), await item('Moves in')];
        const p = await person();
        const [a, b] = [open(p, text), room(p, id)];
        await synced(a, b);
        await moveWorkItemToProject(olive.ctx, id, { projectId: shut, confirmWhoSees: true });
        await movePage(olive.ctx, text, { projectId: shut, parentId: null, confirmWhoSees: true });
        await closed('the page and the room', a, b);
    });

    it("a deleted item closes its room; another item's stays", async () => {
        const [gone, kept] = [await item('Gone'), await item('Kept')];
        const p = await person();
        const [a, b] = [room(p, gone), room(p, kept)];
        await synced(a, b);
        await deleteWorkItem(olive.ctx, gone);
        await closed('the room', a);
        await settle();
        expect(b.closed()).toBeNull();
    });

    it('a moved page is asked about again and stays open for writing', async () => {
        const text = await page('Moved');
        const p = await person();
        const a = open(p, text);
        await synced(a);
        await movePage(olive.ctx, text, { projectId, parentId: null });
        await settle();
        expect(a.closed()).toBeNull();
        typeParagraph(a, 'still writing');
        const w = open(olive, text);
        await waitFor(() => w.provider.isSynced && paragraphs(w).includes('still writing'), 'the words written after the move');
    });
});
