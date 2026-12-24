/**
 * The PM collaboration server against a real Postgres (Islestone module A25b;
 * Islestone's `collaboration.test.ts`, `collab-caps.test.ts` and
 * `collab-upgrade-rate.test.ts`, sub-phase 4.1b and its H4, same licensor;
 * its owner decisions 357 to 363 and 438). The server runs in this process on
 * a free port; clients are Hocuspocus's own provider over `ws`, sending an
 * `Origin` as a browser does.
 *
 *   - tokens: refused when expired, tampered, re-spelled, naming another page
 *     or workspace, or after the session was revoked; the upgrade refused
 *     from another origin, and past 30 a minute from one address;
 *   - two clients converge, and the store writes the state and its
 *     projections encrypted, stamps `contentUpdatedAt`, and writes one
 *     `PAGE_EDITED` per person per window, never the text;
 *   - a read-only connection's updates are never applied;
 *   - losing access closes or downgrades an open connection at once by notice
 *     (a deleted page, a removed member, a narrowed role, an archived
 *     project, a revoked session, a workspace without PM) and, with no
 *     notice, when the token lapses;
 *   - a forged update's `javascript:` link and unknown element never reach a
 *     projection; awareness names the person as the server read them;
 *   - every cap through its server path: an oversized message, a message and
 *     a byte flood, an awareness state, a page past its size, the connection
 *     caps per person and per workspace, another workspace untouched;
 *   - the server-side write path: a signed apply replaces the content as the
 *     acting person, a live editor sees it and it survives the next store; an
 *     unsigned, stale or unauthorised one changes nothing;
 *   - no log line carries what was written, a name or a token.
 *
 * The byte, state and connection caps are lowered for a test by writing the
 * server's own `COLLAB_LIMITS` object (restored after each); the values
 * themselves are pinned by the unit suite.
 */
const mockRefusals: string[] = [];
jest.mock('@/lib/pm/collab/metrics', () => {
    const actual = jest.requireActual('@/lib/pm/collab/metrics');
    return {
        ...actual,
        recordCollabRefusal: (reason: string) => {
            mockRefusals.push(reason);
            actual.recordCollabRefusal(reason);
        },
    };
});

import type { PrismaClient, Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import { inspect } from 'util';
import WS from 'ws';
import * as Y from 'yjs';

import { createPage, deletePage } from '@/app-layer/usecases/pm/page';
import { mintCollaborationToken } from '@/app-layer/usecases/pm/page-collaboration';
import { createProject, setProjectArchived } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { logger } from '@/lib/observability/logger';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { signInternalRequest } from '@/lib/pm/collab/internal';
import { createInternalServer } from '@/lib/pm/collab/internal-server';
import { COLLAB_LIMITS } from '@/lib/pm/collab/limits';
import { createCollabServer, type CollabServer } from '@/lib/pm/collab/server';
import { issueCollabToken, pageDocumentName } from '@/lib/pm/collab/token';
import { runInPmReadContext } from '@/lib/pm/db-context';
import { PAGE_SCHEMA_REVISION } from '@/lib/pm/pages/schema';
import { statedPageRevision, statePageRevision } from '@/lib/pm/pages/schema-revision';
import { hashForLookup } from '@/lib/security/encryption';
import * as sessionLiveness from '@/lib/security/session-liveness';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { connectClient, paragraphs, typeParagraph, waitFor, type CollabClient } from '../helpers/pm-collab-client';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-cs-a-${SUITE}`;
const B = `pm-cs-b-${SUITE}`;
const ORG = `pm-cs-org-${SUITE}`;
const ORIGIN = 'http://app.collab.test';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

type Limits = { -readonly [K in keyof typeof COLLAB_LIMITS]: number };
const LIMITS = COLLAB_LIMITS as unknown as Limits;
const ORIGINAL: Limits = { ...LIMITS };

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
    const email = `pm-co-${name}-${SUITE}@example.com`;
    const user = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name } });
    await prisma.tenantMembership.create({ data: { tenantId, userId: user.id, role } });
    await prisma.tenantModuleRole.create({ data: { tenantId, userId: user.id, module: 'PM', role: pmRole } });
    const sessionId = randomUUID();
    await prisma.userSession.create({ data: { sessionId, userId: user.id, tenantId, expiresAt: new Date(Date.now() + 3_600_000) } });
    people[name] = { userId: user.id, tenantId, role, pmRole, session: { userSessionId: sessionId, sessionVersion: 0 } };
    return people[name]!;
}

const mint = (name: string, pageId: string) => mintCollaborationToken(as(name), pageId, people[name]!.session);
const count = (reason: string) => mockRefusals.filter((r) => r === reason).length;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

describeFn('the PM collaboration server', () => {
    let collab: CollabServer;
    let internal: ReturnType<typeof createInternalServer>;
    let url = '';
    let internalUrl = '';
    let projectId = '';
    const clients: CollabClient[] = [];
    const logged: unknown[] = [];

    function connect(name: string, pageId: string, token?: string | (() => Promise<string>)): CollabClient {
        const client = connectClient({
            url,
            documentName: pageDocumentName(people[name]!.tenantId, pageId),
            token: token ?? (async () => (await mint(name, pageId)).token),
            origin: ORIGIN,
        });
        clients.push(client);
        return client;
    }

    /** The content row through the app's decrypting client, in its workspace's context. */
    const content = (pageId: string) =>
        runInPmReadContext(as('olive'), async (db) => {
            const row = await db.pageContent.findFirst({ where: { pageId } });
            if (!row) throw new Error('no content row');
            return row;
        });
    const page = (title: string, inProject: string | null = null) => createPage(as('olive'), { projectId: inProject, title });
    const text = async (pageId: string) => (await content(pageId)).plainText ?? '';
    const unloaded = (pageId: string) => waitFor(() => !collab.hocuspocus.documents.has(pageDocumentName(A, pageId)), 'the unload');

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = `${A},${B}`;
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        for (const t of [A, B]) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        await person('olive', A, 'OWNER', 'OWNER');
        await person('max', A, 'EDITOR', 'MEMBER');
        await person('mia', A, 'EDITOR', 'MEMBER');
        await person('vic', A, 'READER', 'VIEWER');
        await person('otto', B, 'OWNER', 'OWNER');
        const teamId = (await createTeam(as('olive'), { name: 'Core' })).id;
        projectId = (await createProject(as('olive'), { teamId, name: 'Specs', keyPrefix: 'SPC' })).id;
        for (const level of ['info', 'warn', 'error'] as const) {
            jest.spyOn(logger, level).mockImplementation((...args: unknown[]) => void logged.push(args));
        }
        // Hocuspocus writes its own refusals and errors to the console.
        for (const level of ['log', 'info', 'warn', 'error'] as const) {
            jest.spyOn(console, level).mockImplementation((...args: unknown[]) => void logged.push(args));
        }

        // Every client here shares one address, so its upgrades are not limited; the limit has its own server below.
        collab = createCollabServer({ allowedOrigins: [ORIGIN], port: 0, debounceMs: 50, maxDebounceMs: 300, sweepMs: 100, upgradesPerIpPerMinute: 10_000 });
        await collab.server.listen();
        url = `ws://127.0.0.1:${collab.server.address.port}`;
        internal = createInternalServer(collab);
        await new Promise<void>((r) => internal.listen(0, '127.0.0.1', r));
        const addr = internal.address();
        internalUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
    });

    afterEach(() => {
        for (const c of clients.splice(0)) c.destroy();
        Object.assign(LIMITS, ORIGINAL);
    });

    afterAll(async () => {
        await collab.stop();
        await new Promise<void>((r) => internal.close(() => r()));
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

    describe('tokens and the upgrade', () => {
        it('refuses an upgrade from another origin before the socket opens', async () => {
            const answer = (origin: string) =>
                new Promise<string>((resolve) => {
                    const ws = new WS(url, { headers: { origin } });
                    ws.on('open', () => {
                        ws.terminate();
                        resolve('open');
                    });
                    ws.on('unexpected-response', (_req, res) => resolve(String(res.statusCode)));
                    ws.on('error', () => resolve('error'));
                });
            expect(await answer('https://evil.test')).toBe('403');
            expect(await answer(ORIGIN)).toBe('open');
        });

        it('refuses an expired, tampered, re-spelled or misdirected token, and one whose session was revoked', async () => {
            const p = await page('Refusals');
            const other = await page('Another page');
            const base = { tenantId: A, pageId: p.id, userId: people.max!.userId, ...people.max!.session, access: 'write' as const };
            const expired = issueCollabToken(base, Date.now() - 61_000);
            const good = issueCollabToken(base);
            const tampered = good.slice(0, -2) + (good.endsWith('AA') ? 'Ag' : 'AA');
            const respelled = `${good}x`;
            const misdirected = issueCollabToken({ ...base, pageId: other.id });
            // Only a lapsed token can be replaced: the client is told which it was.
            for (const [token, reason] of [
                [expired, 'token-expired'],
                [tampered, 'permission-denied'],
                [respelled, 'permission-denied'],
                [misdirected, 'permission-denied'],
            ] as const) {
                const c = connect('max', p.id, token);
                await waitFor(() => c.failed() !== null, 'the refusal');
                expect(c.failed()).toBe(reason);
            }
            // Another workspace's document named by a token for ours.
            const crossName = connectClient({ url, documentName: pageDocumentName(B, p.id), token: good, origin: ORIGIN });
            clients.push(crossName);
            await waitFor(() => crossName.failed() !== null, 'the cross-workspace refusal');

            const revoked = await person('rex', A, 'EDITOR', 'MEMBER');
            const token = (await mint('rex', p.id)).token;
            await prisma.userSession.update({ where: { sessionId: revoked.session.userSessionId }, data: { revokedAt: new Date() } });
            const c = connect('rex', p.id, token);
            await waitFor(() => c.failed() !== null, 'the revoked session');
        });
    });

    describe('editing, the store and the audit window', () => {
        it('two clients converge; the store encrypts the state and projections; one PAGE_EDITED per person', async () => {
            const p = await page('Converge');
            const a = connect('max', p.id);
            const b = connect('mia', p.id);
            await waitFor(() => a.provider.isSynced && b.provider.isSynced, 'both synced');
            typeParagraph(a, 'from max');
            typeParagraph(b, 'from mia');
            await waitFor(() => paragraphs(a).length === 2 && paragraphs(b).length === 2, 'convergence');
            expect(paragraphs(a)).toEqual(paragraphs(b));
            await waitFor(async () => (await content(p.id)).schemaRevision === PAGE_SCHEMA_REVISION && (await content(p.id)).stateBytes > 0, 'the store');

            // Encrypted at rest: the raw row holds ciphertext, not the words.
            const [raw] = await prisma.$queryRaw<Array<{ yjsState: string; contentJson: string; plainText: string }>>`
                SELECT "yjsState", "contentJson", "plainText" FROM "pm"."PageContent" WHERE "pageId" = ${p.id}`;
            expect([raw!.yjsState, raw!.contentJson, raw!.plainText].filter((value) => !/^v[12]:/.test(value) || value.includes('from max'))).toEqual([]);
            // Through the decrypting client: the projections.
            await waitFor(async () => (await text(p.id)).includes('from max') && (await text(p.id)).includes('from mia'), 'both words stored');
            const row = await content(p.id);
            expect(JSON.parse(row.contentJson!).type).toBe('doc');
            expect((await prisma.page.findUniqueOrThrow({ where: { id: p.id } })).contentUpdatedAt).not.toBeNull();

            // More edits in the window: still one entry each.
            typeParagraph(a, 'again');
            await waitFor(async () => (await text(p.id)).includes('again'), 'the second store');
            const entries = await prisma.auditLog.findMany({ where: { tenantId: A, action: 'PAGE_EDITED', entityId: p.id } });
            expect(entries.map((e) => e.userId).sort()).toEqual([people.max!.userId, people.mia!.userId].sort());
            for (const e of entries) expect(JSON.stringify(e)).not.toMatch(/from max|from mia|again/);
        });

        it('a reloaded page holds what was stored', async () => {
            const p = await page('Reload');
            const a = connect('max', p.id);
            await waitFor(() => a.provider.isSynced, 'synced');
            typeParagraph(a, 'kept across loads');
            await waitFor(async () => (await text(p.id)).includes('kept across loads'), 'the store');
            a.destroy();
            await waitFor(() => !collab.hocuspocus.documents.has(pageDocumentName(A, p.id)), 'the unload');
            const b = connect('mia', p.id);
            await waitFor(() => b.provider.isSynced && paragraphs(b).includes('kept across loads'), 'the reload');
        });

        it("states the page's schema with its content, and keeps the projections of a page a later release saved", async () => {
            const p = await page('Revisions');
            const a = connect('max', p.id);
            await waitFor(() => a.provider.isSynced, 'synced');
            expect(statedPageRevision(a.doc)).toBe(PAGE_SCHEMA_REVISION);
            typeParagraph(a, 'this release');
            await waitFor(async () => (await text(p.id)).includes('this release'), 'the store');
            const before = await content(p.id);
            // A tab of the next release, still open after that release was taken back.
            statePageRevision(a.doc, PAGE_SCHEMA_REVISION + 1);
            typeParagraph(a, 'the next release');
            await waitFor(async () => (await content(p.id)).stateBytes > before.stateBytes, 'the second store');
            // Stored whole, and never projected without what this server does not know.
            expect(await content(p.id)).toMatchObject({ contentJson: before.contentJson, plainText: before.plainText });
            a.destroy();
            await unloaded(p.id);
            const b = connect('mia', p.id);
            await waitFor(() => b.provider.isSynced && paragraphs(b).includes('the next release'), 'the reload');
            expect(statedPageRevision(b.doc)).toBe(PAGE_SCHEMA_REVISION + 1);
        });

        it("a read-only connection's updates are never applied", async () => {
            const p = await page('Read only');
            const v = connect('vic', p.id);
            const m = connect('max', p.id);
            await waitFor(() => v.provider.isSynced && m.provider.isSynced && v.scope() === 'readonly', 'synced, read-only');
            typeParagraph(v, 'viewer wrote this');
            await pause(400);
            expect(paragraphs(m)).not.toContain('viewer wrote this');
            expect(await text(p.id)).not.toContain('viewer wrote this');
        });

        it("a forged update's javascript: link and unknown element never reach a projection", async () => {
            const p = await page('Forged');
            const a = connect('max', p.id);
            await waitFor(() => a.provider.isSynced, 'synced');
            const fragment = a.doc.getXmlFragment('default');
            const paragraph = new Y.XmlElement('paragraph');
            const t = new Y.XmlText();
            t.insert(0, 'click me', { link: { href: 'javascript:alert(1)' } });
            paragraph.insert(0, [t]);
            const script = new Y.XmlElement('script');
            const st = new Y.XmlText();
            st.insert(0, 'evil body');
            script.insert(0, [st]);
            const h = new Y.XmlElement('heading');
            h.setAttribute('level', '1');
            h.setAttribute('onclick', 'steal()');
            fragment.insert(0, [paragraph, script, h]);
            await waitFor(async () => (await text(p.id)).includes('click me'), 'the store');
            const json = (await content(p.id)).contentJson!;
            expect(json).not.toMatch(/javascript|evil body|script|onclick|steal/);
        });

        it('awareness names the person as the server read them, whatever the client sent', async () => {
            const p = await page('Awareness');
            const a = connect('max', p.id);
            const b = connect('mia', p.id);
            await waitFor(() => a.provider.isSynced && b.provider.isSynced, 'synced');
            a.provider.awareness!.setLocalStateField('user', { id: people.olive!.userId, name: 'Olive (forged)' });
            await waitFor(() => [...b.provider.awareness!.getStates().values()].some((s) => s.user?.name === 'max'), 'the rewritten state');
            const users = [...b.provider.awareness!.getStates().values()].map((s) => s.user).filter(Boolean);
            expect(users.some((u) => u.name === 'Olive (forged)' || u.id === people.olive!.userId)).toBe(false);
        });

        it('a message past 1 MB closes its connection', async () => {
            const p = await page('Too big');
            const a = connect('max', p.id);
            await waitFor(() => a.provider.isSynced, 'synced');
            typeParagraph(a, 'x'.repeat(1_100_000));
            await waitFor(() => a.socket.status !== 'connected' || a.closed() !== null, 'the close');
        });
    });

    describe('losing access (H4)', () => {
        it('a deleted page closes its connections at once by notice', async () => {
            const p = await page('Deleted while open');
            const a = connect('max', p.id);
            await waitFor(() => a.provider.isSynced, 'synced');
            await deletePage(as('olive'), p.id);
            await collab.handleNotice(A, { kind: 'page', op: 'delete', pageId: p.id });
            await waitFor(() => a.closed()?.reason === 'forbidden', 'the close');
        });

        it('a narrowed role downgrades to read-only; a removed member is closed', async () => {
            const p = await page('Roles');
            const narrowed = await person('nina', A, 'EDITOR', 'MEMBER');
            const a = connect('nina', p.id);
            await waitFor(() => a.provider.isSynced && a.scope() === 'read-write', 'synced');
            await prisma.tenantModuleRole.updateMany({ where: { tenantId: A, userId: narrowed.userId, module: 'PM' }, data: { role: 'VIEWER' } });
            await collab.handleNotice(A, { kind: 'access', userId: narrowed.userId });
            await waitFor(() => a.stateless.some((s) => s.includes('"read"')), 'the downgrade');
            const writer = connect('max', p.id);
            await waitFor(() => writer.provider.isSynced, 'the writer synced');
            typeParagraph(a, 'after the downgrade');
            await pause(300);
            expect(paragraphs(writer)).not.toContain('after the downgrade');

            await prisma.tenantModuleRole.deleteMany({ where: { tenantId: A, userId: narrowed.userId } });
            await prisma.tenantMembership.delete({ where: { tenantId_userId: { tenantId: A, userId: narrowed.userId } } });
            await collab.handleNotice(A, { kind: 'access', userId: narrowed.userId });
            await waitFor(() => a.closed()?.reason === 'forbidden', 'the close');
        });

        it('an archived project downgrades its pages to read-only', async () => {
            const p = await page('Archived while open', projectId);
            const a = connect('max', p.id);
            await waitFor(() => a.provider.isSynced && a.scope() === 'read-write', 'synced');
            await setProjectArchived(as('olive'), projectId, true);
            try {
                await collab.handleNotice(A, { kind: 'page', op: 'scope', pageId: p.id });
                await waitFor(() => a.stateless.some((s) => s.includes('"read"')), 'the downgrade');
            } finally {
                await setProjectArchived(as('olive'), projectId, false);
            }
        });

        it("a page's comments notice re-checks nobody (Islestone's decision 487); a scope notice still does", async () => {
            const p = await page('Comments while open', projectId);
            const a = connect('max', p.id);
            await waitFor(() => a.provider.isSynced && a.scope() === 'read-write', 'synced');
            await setProjectArchived(as('olive'), projectId, true);
            try {
                await collab.handleNotice(A, { kind: 'page', op: 'comments', pageId: p.id });
                await pause(300);
                expect(a.stateless.some((s) => s.includes('"read"'))).toBe(false);
                await collab.handleNotice(A, { kind: 'page', op: 'scope', pageId: p.id });
                await waitFor(() => a.stateless.some((s) => s.includes('"read"')), 'the downgrade');
            } finally {
                await setProjectArchived(as('olive'), projectId, false);
            }
        });

        it('a revoked session closes the connection by notice', async () => {
            const p = await page('Revoked while open');
            const s = await person('sam', A, 'EDITOR', 'MEMBER');
            const a = connect('sam', p.id);
            await waitFor(() => a.provider.isSynced, 'synced');
            await prisma.user.update({ where: { id: s.userId }, data: { sessionVersion: { increment: 1 } } });
            await collab.handleNotice(A, { kind: 'access', userId: s.userId });
            await waitFor(() => a.closed()?.reason === 'forbidden', 'the close');
        });

        it('a workspace that gives PM up closes its connections at their next check, and stores nothing after', async () => {
            const p = await page('Withdrawn while open');
            const a = connect('max', p.id);
            await waitFor(() => a.provider.isSynced, 'synced');
            typeParagraph(a, 'before the withdrawal');
            await waitFor(async () => (await text(p.id)).includes('before the withdrawal'), 'the store');
            process.env.MODULE_PREVIEW_PM_TENANTS = B;
            await prisma.organizationModuleGrant.deleteMany({ where: { organizationId: orgId, module: 'PM' } });
            try {
                typeParagraph(a, 'after the withdrawal');
                await collab.handleNotice(A, { kind: 'access', userId: people.max!.userId });
                await waitFor(() => a.closed()?.reason === 'forbidden', 'the close');
                await pause(400);
            } finally {
                process.env.MODULE_PREVIEW_PM_TENANTS = `${A},${B}`;
                await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
            }
            expect(await text(p.id)).toBe('before the withdrawal');
        });

        it('with no notice, a token not refreshed within its minute closes the connection', async () => {
            const p = await page('Lapsed');
            const minted = await mint('max', p.id);
            // A token minted 55 seconds ago: valid now, lapsed in five.
            const old = issueCollabToken({ tenantId: A, pageId: p.id, userId: people.max!.userId, ...people.max!.session, access: 'write' }, Date.now() - 55_000);
            expect(minted.refreshInMs).toBe(45_000);
            const a = connect('max', p.id, old);
            await waitFor(() => a.provider.isSynced, 'synced');
            await waitFor(() => a.closed()?.reason === 'token-expired', 'the lapse', 10_000);
        });

        it('a lapsed refresh, and a database that did not answer, are said as such; a fresh token opens the document again with what was typed', async () => {
            const p = await page('Opened again');
            let next: string | null = null;
            const a = connect('max', p.id, async () => next ?? (await mint('max', p.id)).token);
            const b = connect('mia', p.id);
            await waitFor(() => a.provider.isSynced && b.provider.isSynced, 'both synced');

            next = issueCollabToken({ tenantId: A, pageId: p.id, userId: people.max!.userId, ...people.max!.session, access: 'write' }, Date.now() - 61_000);
            await a.provider.sendToken();
            await waitFor(() => a.closed()?.reason === 'token-expired', 'the lapsed refresh');
            typeParagraph(a, 'typed while closed');
            next = null;
            await a.provider.sendToken();
            a.provider.startSync();
            await waitFor(() => paragraphs(b).includes('typed while closed'), 'the text typed while closed');

            const asked = jest.spyOn(sessionLiveness, 'sessionIsLive').mockRejectedValue(new Error('the database is away'));
            try {
                await a.provider.sendToken();
                await waitFor(() => a.closed()?.reason === 'try-again', 'the failed check');
                const c = connect('mia', p.id);
                await waitFor(() => c.failed() === 'try-again', 'the failed check at the connection');
            } finally {
                asked.mockRestore();
            }
            typeParagraph(a, 'and after it');
            await a.provider.sendToken();
            a.provider.startSync();
            await waitFor(() => paragraphs(b).includes('and after it'), 'the text typed after it');
        });

        it("another workspace's notice touches nothing here", async () => {
            const p = await page('Other notice');
            const a = connect('max', p.id);
            await waitFor(() => a.provider.isSynced, 'synced');
            await collab.handleNotice(B, { kind: 'page', op: 'delete', pageId: p.id });
            await collab.handleNotice(B, { kind: 'access', userId: people.max!.userId });
            await pause(200);
            expect(a.closed()).toBeNull();
        });
    });

    describe('server-side writes (decision 361)', () => {
        const post = async (pageId: string, body: unknown, headers?: Record<string, string>) => {
            const sent = JSON.stringify(body);
            return fetch(`${internalUrl}/internal/pages/${pageId}/apply`, {
                method: 'POST',
                headers: { 'content-type': 'application/json', ...(headers ?? signInternalRequest(sent)) },
                body: sent,
            });
        };
        const replacement = { type: 'doc', content: [{ type: 'callout', attrs: { tone: 'warning' }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'restored text' }] }] }] };

        it('a signed apply replaces the content as the person; a live editor sees it; it survives the next store', async () => {
            const p = await page('Applied');
            const a = connect('mia', p.id);
            await waitFor(() => a.provider.isSynced, 'synced');
            typeParagraph(a, 'before the restore');
            await waitFor(async () => (await text(p.id)).includes('before the restore'), 'the first store');
            const res = await post(p.id, { tenantId: A, pageId: p.id, actorUserId: people.max!.userId, change: { kind: 'replace', contentJson: replacement } });
            expect(res.status).toBe(200);
            await waitFor(() => a.doc.getXmlFragment('default').toString().includes('restored text'), 'the live editor');
            expect((await content(p.id)).plainText).toBe('restored text');
            typeParagraph(a, 'after the restore');
            await waitFor(async () => (await text(p.id)).includes('after the restore'), 'the next store');
            expect((await content(p.id)).plainText).toContain('restored text');
        });

        it('an unsigned, stale, malformed or unauthorised apply changes nothing', async () => {
            const p = await page('Refused apply');
            const body = { tenantId: A, pageId: p.id, actorUserId: people.max!.userId, change: { kind: 'replace', contentJson: replacement } };
            expect((await post(p.id, body, { 'x-inflect-pm-collab-timestamp': String(Date.now()), 'x-inflect-pm-collab-signature': 'A'.repeat(43) })).status).toBe(401);
            expect((await post(p.id, body, signInternalRequest(JSON.stringify(body), Date.now() - 60_000))).status).toBe(401);
            expect((await post(p.id, { ...body, extra: 1 })).status).toBe(400);
            expect((await post(p.id, { ...body, actorUserId: people.vic!.userId })).status).toBe(403);
            expect((await post(p.id, { ...body, actorUserId: people.otto!.userId })).status).toBe(403);
            expect((await content(p.id)).plainText).toBeNull();
        });

        it('answers its healthcheck', async () => {
            const res = await fetch(`${internalUrl}/healthz`);
            expect(res.status).toBe(200);
            expect(await res.json()).toMatchObject({ ok: true });
        });
    });

    describe('caps and rates', () => {
        let seq = 0;
        /** A new editor of the workspace, by name. */
        const someone = async () => {
            const name = `p${(seq += 1)}`;
            await person(name, A, 'EDITOR', 'MEMBER');
            return name;
        };
        const newPage = async (title: string) => (await page(title)).id;

        it('a flood past 120 messages closes the connection rate-limited; a colleague on the page is untouched', async () => {
            const p = await someone();
            const q = await someone();
            const id = await newPage('Flooded');
            const [a, b] = [connect(p, id), connect(q, id)];
            await waitFor(() => a.provider.isSynced && b.provider.isSynced, 'synced');
            const before = count('message_rate');
            // One update a paragraph, sent at once: 200 messages in a burst.
            for (let i = 0; i < 200; i += 1) typeParagraph(a, `line ${i}`);
            await waitFor(() => a.closed()?.reason === 'rate-limited', 'the flood closed');
            expect(count('message_rate')).toBeGreaterThan(before);
            expect(b.closed()).toBeNull();
            typeParagraph(b, 'the colleague writes on');
            await waitFor(async () => (await text(id)).includes('the colleague writes on'), "the colleague's edit stored");
        });

        it("a byte flood past the minute's budget closes the connection rate-limited", async () => {
            LIMITS.updateBytesPerMinute = 64 * 1024;
            const p = await someone();
            const id = await newPage('Byte flood');
            const a = connect(p, id);
            await waitFor(() => a.provider.isSynced, 'synced');
            const before = count('byte_rate');
            for (let i = 0; i < 5; i += 1) typeParagraph(a, `${i}`.repeat(20_000));
            await waitFor(() => a.closed()?.reason === 'rate-limited', 'the byte flood closed');
            expect(count('byte_rate')).toBeGreaterThan(before);
        });

        it('an awareness state past 2 KB is dropped and never shown; the connection stays', async () => {
            const p = await someone();
            const q = await someone();
            const id = await newPage('Awareness size');
            const [a, b] = [connect(p, id), connect(q, id)];
            await waitFor(() => a.provider.isSynced && b.provider.isSynced, 'synced');
            const before = count('awareness_state');
            a.provider.awareness!.setLocalStateField('cursor', { pad: 'x'.repeat(COLLAB_LIMITS.awarenessBytes) });
            await waitFor(() => count('awareness_state') > before, 'the state refused');
            await pause(300);
            const shown = [...b.provider.awareness!.getStates().values()];
            expect(JSON.stringify(shown)).not.toContain('x'.repeat(100));
            expect(a.closed()).toBeNull();
            // A state within the bound passes.
            a.provider.awareness!.setLocalStateField('cursor', { anchor: 1, head: 2 });
            await waitFor(() => [...b.provider.awareness!.getStates().values()].some((s) => s.cursor?.anchor === 1), 'the small state shown');
        });

        it('a page past the cap is not stored, its editors are closed page-too-large; a stored state past the cap is not loaded', async () => {
            LIMITS.stateBytes = 48 * 1024;
            const p = await someone();
            const q = await someone();
            const id = await newPage('Too large');
            const [a, b] = [connect(p, id), connect(q, id)];
            await waitFor(() => a.provider.isSynced && b.provider.isSynced, 'synced');
            typeParagraph(a, `kept ${'k'.repeat(20_000)}`);
            await waitFor(async () => (await text(id)).startsWith('kept'), 'the first store');
            const before = count('state_too_large');
            for (let i = 0; i < 4; i += 1) typeParagraph(a, `past ${'p'.repeat(10_000)}`);
            await waitFor(() => a.closed()?.reason === 'page-too-large' && b.closed()?.reason === 'page-too-large', 'both editors closed');
            expect(count('state_too_large')).toBeGreaterThan(before);
            const row = await content(id);
            expect(row.plainText ?? '').not.toContain('past ');
            expect(row.stateBytes).toBeLessThanOrEqual(LIMITS.stateBytes);

            // The stored page (about 20 KB) under a cap below it: refused on load, never synced.
            for (const c of clients.splice(0)) c.destroy();
            await unloaded(id);
            LIMITS.stateBytes = 8 * 1024;
            const loads = count('state_too_large');
            const c = connect(q, id);
            await waitFor(() => count('state_too_large') > loads, 'the load refused');
            await pause(300);
            expect(c.provider.isSynced).toBe(false);
            expect(paragraphs(c)).toEqual([]);
        });

        it("refuses a person's page past their cap and a workspace's past its own; another workspace is not capped; a close frees a place", async () => {
            LIMITS.connectionsPerPerson = 2;
            LIMITS.connectionsPerWorkspace = 3;
            const p = await someone();
            const q = await someone();
            const r = await someone();
            const ids = [await newPage('Cap 1'), await newPage('Cap 2'), await newPage('Cap 3')];
            const [p1, p2] = [connect(p, ids[0]!), connect(p, ids[1]!)];
            await waitFor(() => p1.provider.isSynced && p2.provider.isSynced, "the person's two pages");
            const personBefore = count('person_connections');
            const p3 = connect(p, ids[2]!);
            await waitFor(() => p3.failed() !== null, "the person's third refused");
            expect(count('person_connections')).toBeGreaterThan(personBefore);

            const q1 = connect(q, ids[2]!);
            await waitFor(() => q1.provider.isSynced, "a colleague's page: the workspace's third");
            const workspaceBefore = count('workspace_connections');
            const r1 = connect(r, ids[2]!);
            await waitFor(() => r1.failed() !== null, "the workspace's fourth refused");
            expect(count('workspace_connections')).toBeGreaterThan(workspaceBefore);

            // Another workspace's connections are counted on their own.
            const other = (await createPage(as('otto'), { projectId: null, title: 'Elsewhere' })).id;
            const o1 = connect('otto', other);
            await waitFor(() => o1.provider.isSynced, 'the other workspace connected');

            // A closed connection gives its place back.
            p1.destroy();
            await waitFor(() => collab.hocuspocus.getConnectionsCount() <= 3, 'the close counted');
            const r2 = connect(r, ids[0]!);
            await waitFor(() => r2.provider.isSynced, 'the freed place taken');
            expect([p2.closed(), q1.closed(), o1.closed()]).toEqual([null, null, null]);
        });
    });

    describe('the upgrade limit, on a server that keeps it', () => {
        it('refuses the upgrade past 30 a minute from one address with 429, leaves an open connection editing and another address its own budget, and opens again after the minute', async () => {
            let offset = 0;
            const limited = createCollabServer({ allowedOrigins: [ORIGIN], port: 0, debounceMs: 50, maxDebounceMs: 300, now: () => Date.now() + offset });
            await limited.server.listen();
            const at = `ws://127.0.0.1:${limited.server.address.port}`;
            const upgrade = (address?: string) =>
                new Promise<string>((resolve) => {
                    const ws = new WS(at, { headers: { origin: ORIGIN, ...(address ? { 'x-forwarded-for': address } : {}) } });
                    ws.on('open', () => {
                        ws.terminate();
                        resolve('open');
                    });
                    ws.on('unexpected-response', (_req, res) => resolve(String(res.statusCode)));
                    ws.on('error', () => resolve('error'));
                });
            try {
                const p = await page('Before the limit');
                const editor = connectClient({ url: at, documentName: pageDocumentName(A, p.id), token: async () => (await mint('max', p.id)).token, origin: ORIGIN });
                clients.push(editor);
                await waitFor(() => editor.provider.isSynced, 'the editor synced');
                // The editor's own upgrade was the first of the minute: 29 more open.
                const before = count('upgrade_rate');
                const answers: string[] = [];
                for (let i = 0; i < COLLAB_LIMITS.upgradesPerIpPerMinute - 1; i += 1) answers.push(await upgrade());
                expect(new Set(answers)).toEqual(new Set(['open']));
                expect(await upgrade()).toBe('429');
                expect(count('upgrade_rate')).toBe(before + 1);
                expect(await upgrade('203.0.113.7')).toBe('open');

                expect(editor.closed()).toBeNull();
                typeParagraph(editor, 'still editing past the limit');
                await waitFor(async () => (await text(p.id)).includes('still editing past the limit'), 'the edit stored');
                offset = 60_000;
                expect(await upgrade()).toBe('open');
                editor.destroy();
            } finally {
                await limited.stop();
            }
        });
    });

    it('no log line carries what was written, a name or a token', () => {
        // `inspect`, which spells an error out where JSON would write `{}`.
        const lines = inspect(logged, { depth: 10, maxArrayLength: null, maxStringLength: null });
        expect(lines).toContain('permission-denied');
        expect(logged.length).toBeGreaterThan(0);
        expect(lines).not.toMatch(/from max|kept across loads|restored text|evil body|click me|kkkkk|ppppp|xxxxx/);
        expect(lines).not.toMatch(/v1\.pm-cs-/);
        for (const name of ['olive', 'nina', 'forged']) expect(lines).not.toContain(name);
    });

    it('holds the server to the stored values again (a test lowered them only for itself)', () => {
        expect({ ...LIMITS }).toEqual(ORIGINAL);
    });
});
