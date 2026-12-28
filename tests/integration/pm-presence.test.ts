/**
 * Presence on the PM collaboration server against a real Postgres (Islestone
 * module A28c; Islestone's `tests/integration/presence.test.ts`, sub-phase 4.3c,
 * same licensor; its ADR 0005 §5, owner decisions 433 to 436 and 438). The server
 * runs in this process on a free port; clients are Hocuspocus's own provider over
 * `ws`.
 *
 *   - the presence token: minted for a person who may read the item, 404 for one
 *     who may not, 401 without a session, refused to a Guest and to an API key;
 *     always read; never accepted for a page, nor a page token for a room;
 *   - an item's room: read-only, never loaded or stored (nothing is written,
 *     whatever happens in it), content sent to it closes it (`presence-only`);
 *     each state keeps only the user the server sets and `doing` and `idle`;
 *   - losing access: a deleted item, its deleted project, a removed member, a
 *     revoked session or a workspace without PM closes the room; another person's
 *     notice touches nothing;
 *   - one socket carries a page and a room, each its own connection with its own
 *     rates; an awareness flood drops updates and closes nothing, so fast typing
 *     with a caret loses no text; the caps count every document of a person, 30,
 *     across sockets and kinds.
 */
import type { PrismaClient, Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import * as Y from 'yjs';

import { createPage } from '@/app-layer/usecases/pm/page';
import { mintCollaborationToken } from '@/app-layer/usecases/pm/page-collaboration';
import { createProject, deleteProject } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem, deleteWorkItem } from '@/app-layer/usecases/pm/work-item';
import { mintPresenceToken } from '@/app-layer/usecases/pm/work-item-presence';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { logger } from '@/lib/observability/logger';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { createCollabServer, type CollabServer } from '@/lib/pm/collab/server';
import { issueCollabToken, issuePresenceToken, itemDocumentName, pageDocumentName } from '@/lib/pm/collab/token';
import { runInPmReadContext } from '@/lib/pm/db-context';
import { hashForLookup } from '@/lib/security/encryption';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { connectClient, openSocket, paragraphs, typeParagraph, waitFor, type CollabClient } from '../helpers/pm-collab-client';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-prs-a-${SUITE}`;
const B = `pm-prs-b-${SUITE}`;
const ORG = `pm-prs-org-${SUITE}`;
const ORIGIN = 'http://app.presence.test';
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

async function person(name: string, tenantId: string, role: Role, pmRole: string): Promise<Person> {
    const email = `pm-prs-${name}-${SUITE}@example.com`;
    const user = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name } });
    await prisma.tenantMembership.create({ data: { tenantId, userId: user.id, role } });
    await prisma.tenantModuleRole.create({ data: { tenantId, userId: user.id, module: 'PM', role: pmRole } });
    const sessionId = randomUUID();
    await prisma.userSession.create({ data: { sessionId, userId: user.id, tenantId, expiresAt: new Date(Date.now() + 3_600_000) } });
    people[name] = { userId: user.id, tenantId, role, pmRole, session: { userSessionId: sessionId, sessionVersion: 0 } };
    return people[name]!;
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

describeFn('presence on the PM collaboration server', () => {
    let collab: CollabServer;
    let url = '';
    let teamId = '';
    let typeId = '';
    let projectId = '';
    const clients: CollabClient[] = [];
    const sockets: ReturnType<typeof openSocket>[] = [];

    const mint = (name: string, itemId: string) => mintPresenceToken(as(name), itemId, people[name]!.session);
    const item = async (title: string, project = projectId) => (await createWorkItem(as('olive'), { projectId: project, typeId, title })).id;

    function join(name: string, itemId: string, options: { token?: string | (() => Promise<string>); socket?: ReturnType<typeof openSocket> } = {}): CollabClient {
        const p = people[name]!;
        const client = connectClient({
            url,
            documentName: itemDocumentName(p.tenantId, itemId),
            token: options.token ?? (async () => (await mint(name, itemId)).token),
            origin: ORIGIN,
            ...(options.socket ? { socket: options.socket } : {}),
        });
        clients.push(client);
        return client;
    }

    function socket() {
        const s = openSocket(url, ORIGIN);
        sockets.push(s);
        return s;
    }

    /** The states another client sees in a room, by user name. */
    const seen = (client: CollabClient) =>
        [...client.provider.awareness!.getStates().values()].filter((s) => s.user?.id) as { user: { id: string; name: string }; [k: string]: unknown }[];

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
        for (const level of ['info', 'warn', 'error'] as const) jest.spyOn(logger, level).mockImplementation(() => undefined);
        // Hocuspocus writes its own refusals and errors to the console.
        for (const level of ['log', 'info', 'warn', 'error'] as const) jest.spyOn(console, level).mockImplementation(() => undefined);
        teamId = (await createTeam(as('olive'), { name: 'Core' })).id;
        typeId = (await listWorkItemTypes(as('olive')))[0]!.id;
        projectId = (await createProject(as('olive'), { teamId, name: 'Rooms', keyPrefix: 'ROM' })).id;
        // Every client here shares one address, so its upgrades are not limited.
        collab = createCollabServer({ allowedOrigins: [ORIGIN], port: 0, debounceMs: 50, maxDebounceMs: 300, sweepMs: 100, upgradesPerIpPerMinute: 10_000 });
        await collab.server.listen();
        url = `ws://127.0.0.1:${collab.server.address.port}`;
    });

    afterEach(() => {
        for (const c of clients.splice(0)) c.destroy();
        for (const s of sockets.splice(0)) s.destroy();
    });

    afterAll(async () => {
        await collab.stop();
        jest.restoreAllMocks();
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        const userIds = Object.values(people).map((p) => p.userId);
        await deleteAuditRowsForTenants(prisma, [A, B]);
        await prisma.tenant.updateMany({ where: { id: { in: [A, B] } }, data: { deletedAt: new Date() } });
        await prisma.notification.deleteMany({ where: { tenantId: { in: [A, B] } } });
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

    describe('the presence token', () => {
        it('is minted, always read, for a person who may read the item; 404 otherwise; 401 without a session; never for a Guest', async () => {
            const id = await item('Token');
            const minted = await mint('vic', id);
            expect(minted).toMatchObject({ documentName: `${A}/item/${id}`, expiresInMs: 60_000, refreshInMs: 45_000 });
            expect(minted.token.startsWith('i1.')).toBe(true);
            expect((await mint('max', id)).token).toMatch(/\.read\./);
            await expect(mint('otto', id)).rejects.toMatchObject({ status: 404 });
            await expect(mint('max', 'no-such-item')).rejects.toMatchObject({ status: 404 });
            await expect(mintPresenceToken(as('max'), id, null)).rejects.toMatchObject({ status: 401 });
            await expect(mint('gus', id)).rejects.toMatchObject({ status: 403 });
            // A machine is nobody "here", whatever session it might name.
            await expect(mintPresenceToken({ ...as('max'), apiKeyId: 'key1' }, id, people.max!.session)).rejects.toMatchObject({ status: 403 });
            await deleteWorkItem(as('olive'), id);
            await expect(mint('max', id)).rejects.toMatchObject({ status: 404 });
        });

        it('opens only its own room: a page token is refused for a room, a presence token for a page, and a misdirected one for either', async () => {
            const id = await item('Misdirected');
            const other = await item('Another');
            const page = await createPage(as('olive'), { projectId: null, title: 'A page' });
            const claims = { tenantId: A, workItemId: id, userId: people.max!.userId, ...people.max!.session };
            const pageToken = (await mintCollaborationToken(as('max'), page.id, people.max!.session)).token;
            for (const token of [pageToken, issuePresenceToken({ ...claims, workItemId: other }), issuePresenceToken(claims, Date.now() - 61_000)]) {
                const c = join('max', id, { token });
                await waitFor(() => c.failed() !== null, 'the refusal');
            }
            const onPage = connectClient({ url, documentName: pageDocumentName(A, page.id), token: issuePresenceToken(claims), origin: ORIGIN });
            clients.push(onPage);
            await waitFor(() => onPage.failed() !== null, 'the page refusal');
            // A page token naming the item's id as a page is still a page token.
            const asPage = issueCollabToken({ tenantId: A, pageId: id, userId: people.max!.userId, ...people.max!.session, access: 'read' });
            const c = join('max', id, { token: asPage });
            await waitFor(() => c.failed() !== null, 'the page token refusal');
        });
    });

    describe("an item's room", () => {
        it('is read-only and shows each person as the server names them, with only what they are doing and whether they are idle', async () => {
            const id = await item('Two people');
            const a = join('max', id);
            const b = join('vic', id);
            await waitFor(() => a.provider.isSynced && b.provider.isSynced, 'synced');
            expect([a.scope(), b.scope()]).toEqual(['readonly', 'readonly']);
            a.provider.awareness!.setLocalState({
                user: { id: people.olive!.userId, name: 'Olive (forged)' },
                doing: 'writingComment',
                idle: false,
                draft: 'my unsent comment',
                cursor: { anchor: 3 },
            });
            await waitFor(() => seen(b).some((s) => s.user.name === 'max'), 'the rewritten state');
            const state = seen(b).find((s) => s.user.name === 'max')!;
            expect(state.user.id).toBe(people.max!.userId);
            expect(Object.keys(state).sort()).toEqual(['doing', 'idle', 'user']);
            expect(state).toMatchObject({ doing: 'writingComment', idle: false });
            expect(seen(b).some((s) => s.user.name === 'Olive (forged)' || s.user.id === people.olive!.userId)).toBe(false);
            a.provider.awareness!.setLocalState({ doing: 'deleting everything', idle: 'yes' });
            await waitFor(() => seen(b).some((s) => s.user.name === 'max' && s.doing === 'viewing'), 'the unknown doing read as viewing');
            expect(seen(b).find((s) => s.user.name === 'max')).toMatchObject({ idle: false });
        });

        it('is never loaded or stored, and content sent to it closes the connection', async () => {
            const id = await item('Content');
            const auditBefore = await prisma.auditLog.count({ where: { tenantId: A } });
            const pagesBefore = await prisma.pageContent.count();
            const a = join('max', id);
            await waitFor(() => a.provider.isSynced, 'synced');
            expect(a.doc.getXmlFragment('default').length).toBe(0);
            typeParagraph(a, 'not presence');
            await waitFor(() => a.closed()?.reason === 'presence-only', 'the close');
            const b = join('mia', id);
            await waitFor(() => b.provider.isSynced, 'a second person synced');
            expect(paragraphs(b)).toEqual([]);
            await pause(400);
            expect(await prisma.auditLog.count({ where: { tenantId: A } })).toBe(auditBefore);
            expect(await prisma.pageContent.count()).toBe(pagesBefore);
        });
    });

    describe('losing access', () => {
        it("a deleted item closes its room by notice; another item's notice touches it not", async () => {
            const id = await item('Deleted while open');
            const other = await item('Untouched');
            const a = join('max', id);
            const b = join('max', other);
            await waitFor(() => a.provider.isSynced && b.provider.isSynced, 'synced');
            await deleteWorkItem(as('olive'), id);
            await collab.handleNotice(A, { kind: 'workItem', op: 'delete', id, projectId, version: 1 });
            await waitFor(() => a.closed()?.reason === 'forbidden', 'the close');
            expect(b.closed()).toBeNull();
        });

        it("its project's deletion closes its rooms by notice", async () => {
            const doomed = (await createProject(as('olive'), { teamId, name: 'Doomed', keyPrefix: 'DOM' })).id;
            const id = await item('In a doomed project', doomed);
            const a = join('max', id);
            await waitFor(() => a.provider.isSynced, 'synced');
            await deleteProject(as('olive'), doomed);
            await collab.handleNotice(A, { kind: 'project', op: 'delete', id: doomed, version: 1 });
            await waitFor(() => a.closed()?.reason === 'forbidden', 'the close');
        });

        it('a removed member and a revoked session lose presence by the access notice; nobody else does', async () => {
            const id = await item('Access');
            const removed = await person('remy', A, 'EDITOR', 'MEMBER');
            const revoked = await person('rita', A, 'EDITOR', 'MEMBER');
            const a = join('remy', id);
            const b = join('rita', id);
            const c = join('mia', id);
            await waitFor(() => a.provider.isSynced && b.provider.isSynced && c.provider.isSynced, 'synced');
            await prisma.tenantMembership.delete({ where: { tenantId_userId: { tenantId: A, userId: removed.userId } } });
            await collab.handleNotice(A, { kind: 'access', userId: removed.userId });
            await waitFor(() => a.closed()?.reason === 'forbidden', 'the removed member closed');
            await prisma.user.update({ where: { id: revoked.userId }, data: { sessionVersion: { increment: 1 } } });
            await collab.handleNotice(A, { kind: 'access', userId: revoked.userId });
            await waitFor(() => b.closed()?.reason === 'forbidden', 'the revoked session closed');
            await collab.handleNotice(B, { kind: 'access', userId: people.mia!.userId });
            await pause(200);
            expect(c.closed()).toBeNull();
            await waitFor(() => !seen(c).some((s) => s.user.id === removed.userId), "the removed member's state gone");
        });

        it('a workspace that gave PM up closes its rooms at the next check', async () => {
            const id = await item('Module given up');
            const a = join('max', id);
            await waitFor(() => a.provider.isSynced, 'synced');
            await prisma.organizationModuleGrant.deleteMany({ where: { organizationId: orgId, module: 'PM' } });
            try {
                await collab.handleNotice(A, { kind: 'access', userId: people.max!.userId });
                await waitFor(() => a.closed()?.reason === 'forbidden', 'the close');
                const token = issuePresenceToken({ tenantId: A, workItemId: id, userId: people.max!.userId, ...people.max!.session });
                const back = join('max', id, { token });
                await waitFor(() => back.failed() !== null, 'the refusal');
                expect(back.failed()).toBe('permission-denied');
            } finally {
                await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
            }
        });

        it('with no notice, a token not refreshed within its minute closes the room', async () => {
            const id = await item('Lapsed');
            const old = issuePresenceToken({ tenantId: A, workItemId: id, userId: people.max!.userId, ...people.max!.session }, Date.now() - 55_000);
            const a = join('max', id, { token: old });
            await waitFor(() => a.provider.isSynced, 'synced');
            await waitFor(() => a.closed()?.reason === 'token-expired', 'the lapse', 10_000);
        });
    });

    describe('one socket per tab (decision 434) and the caps (decision 438)', () => {
        it('carries a page and a room on one socket, each authenticated and rated on its own', async () => {
            const id = await item('Beside a page');
            const page = await createPage(as('olive'), { projectId: null, title: 'Beside a room' });
            const tab = socket();
            const editor = connectClient({
                url,
                documentName: pageDocumentName(A, page.id),
                token: async () => (await mintCollaborationToken(as('max'), page.id, people.max!.session)).token,
                origin: ORIGIN,
                socket: tab,
            });
            clients.push(editor);
            const room = join('max', id, { socket: tab });
            const other = join('mia', id);
            await waitFor(() => editor.provider.isSynced && room.provider.isSynced && other.provider.isSynced, 'synced');
            expect([editor.scope(), room.scope()]).toEqual(['read-write', 'readonly']);
            // A flood of awareness on the room: past 20 a second its updates are dropped, nothing is closed.
            for (let i = 0; i < 60; i += 1) room.provider.awareness!.setLocalState({ doing: i % 2 ? 'viewing' : 'writingComment', idle: false });
            typeParagraph(editor, 'the page still saves');
            await pause(300);
            expect(room.closed()).toBeNull();
            expect(editor.closed()).toBeNull();
            await waitFor(
                async () => (await runInPmReadContext(as('olive'), async (db) => (await db.pageContent.findFirst({ where: { pageId: page.id } }))?.plainText ?? '')).includes('the page still saves'),
                'the page stored',
            );
            // After the burst, the next update passes.
            await pause(1_100);
            room.provider.awareness!.setLocalState({ doing: 'editingDescription', idle: true });
            await waitFor(() => seen(other).some((s) => s.user.name === 'max' && s.doing === 'editingDescription' && s.idle === true), 'the next update');
        });

        /** Type `text` into a new paragraph at `perSecond` characters a second, moving the caret twice a key as an editor does. */
        async function typeWithCaret(typist: CollabClient, text: string, perSecond: number) {
            const paragraph = new Y.XmlElement('paragraph');
            const body = new Y.XmlText();
            paragraph.insert(0, [body]);
            typist.doc.getXmlFragment('default').insert(0, [paragraph]);
            for (let i = 0; i < text.length; i += 1) {
                body.insert(i, text[i]!);
                typist.provider.awareness!.setLocalStateField('cursor', { anchor: i, head: i });
                typist.provider.awareness!.setLocalStateField('cursor', { anchor: i + 1, head: i + 1 });
                await pause(1000 / perSecond);
            }
        }

        const storedText = (pageId: string) =>
            runInPmReadContext(as('olive'), async (db) => (await db.pageContent.findFirst({ where: { pageId } }))?.plainText ?? '');

        const typistOn = (pageId: string, flushDelay?: number) => {
            const typist = connectClient({
                url,
                documentName: pageDocumentName(A, pageId),
                token: async () => (await mintCollaborationToken(as('max'), pageId, people.max!.session)).token,
                origin: ORIGIN,
                ...(flushDelay ? { flushDelay } : {}),
            });
            clients.push(typist);
            return typist;
        };

        it('a caret moving past 20 updates a second drops awareness, never the connection, so typing loses no text (#148)', async () => {
            const page = await createPage(as('olive'), { projectId: null, title: 'Caret flood' });
            const typist = typistOn(page.id);
            await waitFor(() => typist.provider.isSynced, 'synced');
            // 15 keys a second and 30 caret moves: 45 messages a second, inside the message rate, past awareness's 20.
            const text = 'The quick brown fox jumps over the lazy dog, twice over.';
            await typeWithCaret(typist, text, 15);
            await waitFor(async () => (await storedText(page.id)).includes(text), 'every character stored', 10_000);
            expect(typist.closed()).toBeNull();
        });

        it("the editor's batching keeps fast typing inside every rate (#148)", async () => {
            const page = await createPage(as('olive'), { projectId: null, title: 'Fast typing' });
            const typist = typistOn(page.id, 100);
            await waitFor(() => typist.provider.isSynced, 'synced');
            // 60 keys a second, 120 caret moves: unbatched, past the message rate as well.
            const text = 'The quick brown fox jumps over the lazy dog. '.repeat(4).trim();
            await typeWithCaret(typist, text, 60);
            await waitFor(async () => (await storedText(page.id)).includes(text), 'every character stored', 10_000);
            expect(typist.closed()).toBeNull();
        });

        it("counts a person's documents across sockets and kinds against 30", async () => {
            const tab = socket();
            const ids: string[] = [];
            for (let i = 0; i < 31; i += 1) ids.push(await item(`Cap ${i}`));
            const page = await createPage(as('olive'), { projectId: null, title: 'Capped page' });
            const editor = connectClient({
                url,
                documentName: pageDocumentName(A, page.id),
                token: async () => (await mintCollaborationToken(as('mia'), page.id, people.mia!.session)).token,
                origin: ORIGIN,
            });
            clients.push(editor);
            await waitFor(() => editor.provider.isSynced, 'the page synced');
            const rooms = ids.slice(0, 29).map((id) => join('mia', id, { socket: tab }));
            await waitFor(() => rooms.every((r) => r.provider.isSynced), 'the rooms synced', 20_000);
            const over = join('mia', ids[30]!, { socket: tab });
            await waitFor(() => over.failed() !== null, 'the 31st refused');
            // Another person is not capped by her documents.
            const someoneElse = join('max', ids[30]!);
            await waitFor(() => someoneElse.provider.isSynced, 'another person synced');
        });
    });
});
