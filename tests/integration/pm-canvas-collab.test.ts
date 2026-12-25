/**
 * A canvas against a real collaboration server and a real Postgres (Islestone
 * module A29a; Islestone's `canvas-kind.test.ts` and `canvas-collab.test.ts`,
 * sub-phases 4.2a and 4.2b, same licensor; its owner decisions 376, 387 to 390
 * and 397). The server runs in this process; each client is Hocuspocus's own
 * provider over `ws` with the canvas binding over a headless tldraw store,
 * driven as the editor's store drives it.
 *
 *   - the kind: TEXT by default, CANVAS through the page's own create, audited,
 *     never changed after; a canvas takes no text anchor, and is read, exported
 *     and printed as its shapes' texts;
 *   - two clients converge after interleaved edits, and after one of them was
 *     offline;
 *   - the store writes the state and the projections encrypted, one
 *     `PAGE_EDITED` per person, never the text; a forged record never reaches a
 *     projection or another editor, nor does a list nested past three;
 *   - a server-side write reaches a live editor and survives the next store; a
 *     refused operation set changes nothing; a canvas takes no text change and
 *     a text page no canvas change;
 *   - a client on a different tldraw schema cannot write;
 *   - a canvas past its shapes cap is not stored: its editors are told and
 *     closed, and the next load is what was stored;
 *   - a work item's shape: what it holds is stored for "Mentioned in pages and
 *     canvases" and the search, read by each reader as they may see the item, and
 *     capped on its own; a canvas a revision behind is carried over on load
 *     (A30a; Islestone's 4.2c, decisions 387, 389, 392 and 396);
 *   - a canvas's awareness carries the person, idle, and a sanitised pointer and
 *     selection only.
 */
import type { PrismaClient, Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import * as Y from 'yjs';

import { storeCanvasContent } from '@/app-layer/usecases/pm/canvas-content-store';
import { setElectricalDesignSettings } from '@/app-layer/usecases/pm/electrical-design-settings';
import { createPage, getPage } from '@/app-layer/usecases/pm/page';
import { authorizeServerWrite, getStoredPageContent, loadPageContentState, mintCollaborationToken } from '@/app-layer/usecases/pm/page-collaboration';
import { addPageComment } from '@/app-layer/usecases/pm/page-comment';
import { storePageContent } from '@/app-layer/usecases/pm/page-content-store';
import { exportPageMarkdown, printPage } from '@/app-layer/usecases/pm/page-export';
import { getPageVersionContent, listPageVersions } from '@/app-layer/usecases/pm/page-version';
import { createProject } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem } from '@/app-layer/usecases/pm/work-item';
import { listPagesMentioningItem } from '@/app-layer/usecases/pm/work-item-refs';
import { createWorkItemType } from '@/app-layer/usecases/pm/work-item-type';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import type { CanvasKind } from '@/lib/pm/canvas/kind';
import { CANVAS_LIMITS, CANVAS_META_MAP, CANVAS_META_REVISION, CANVAS_META_TLDRAW_SCHEMA, CANVAS_RECORDS_MAP, CANVAS_SCHEMA_REVISION } from '@/lib/pm/canvas/schema';
import { bindCanvas, type CanvasBinding, type CanvasBindingStatus, type CanvasRecordLike, type CanvasStoreLike } from '@/lib/pm/canvas/yjs-binding';
import { signInternalRequest } from '@/lib/pm/collab/internal';
import { createInternalServer } from '@/lib/pm/collab/internal-server';
import { createCollabServer, type CollabServer } from '@/lib/pm/collab/server';
import { pageDocumentName } from '@/lib/pm/collab/token';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { electricalTablesOf } from '@/lib/pm/electrical/tables';
import { hashForLookup } from '@/lib/security/encryption';

import { ARROW, BINDING_END, BINDING_START, CONDUCTOR, DOCUMENT, FRAME, GEO, INVERTER, LISTS_NOTE, LISTS_PLAIN_TEXT, NOTE, PAGE, PV_STRING, richText, TERMINAL_END, TERMINAL_START, TEXT, WORK_ITEM } from '../fixtures/pm-canvas/records';
import { HOSTILE_PAGE_DOCUMENT } from '../fixtures/pm-hostile-document';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { headlessCanvasStore, type HeadlessCanvasStore } from '../helpers/pm-canvas-store';
import { connectClient, waitFor, type CollabClient } from '../helpers/pm-collab-client';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-cv-a-${SUITE}`;
const ORG = `pm-cv-org-${SUITE}`;
const ORIGIN = 'http://app.canvas.test';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

interface CanvasClient extends CollabClient {
    store: HeadlessCanvasStore;
    binding: CanvasBinding;
    status: () => CanvasBindingStatus | null;
}

const put = (c: CanvasClient, ...records: ReadonlyArray<Record<string, unknown>>) => c.store.put(records as unknown as CanvasRecordLike[]);

/** A store whose tldraw schema says another version (a sequence moved on), as a client on another release would. */
function otherVersionStore(): HeadlessCanvasStore {
    const store = headlessCanvasStore();
    const real = store.schema;
    const schema = {
        serialize: () => {
            const s = real.serialize() as { schemaVersion: number; sequences: Record<string, number> };
            return { ...s, sequences: { ...s.sequences, 'com.tldraw.shape.note': (s.sequences['com.tldraw.shape.note'] ?? 0) + 1 } };
        },
        validateRecord: real.validateRecord.bind(real),
    };
    return new Proxy(store, {
        get(target, prop) {
            if (prop === 'schema') return schema;
            const value = Reflect.get(target, prop, target) as unknown;
            return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
        },
    });
}

interface Person {
    userId: string;
    role: Role;
    pmRole: string;
    session: { userSessionId: string; sessionVersion: number };
}

const people: Record<string, Person> = {};

/** The request context the route would build for `name`. */
function as(name: string) {
    const p = people[name]!;
    const moduleRoles = { PM: p.pmRole };
    return makeRequestContext(p.role, {
        tenantId: A,
        tenantSlug: A,
        userId: p.userId,
        heldModules: ['PM'],
        moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole(p.role), moduleRoles as never),
    });
}

async function person(name: string, role: Role, pmRole: string): Promise<void> {
    const email = `pm-cv-${name}-${SUITE}@example.com`;
    const user = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name } });
    await prisma.tenantMembership.create({ data: { tenantId: A, userId: user.id, role } });
    await prisma.tenantModuleRole.create({ data: { tenantId: A, userId: user.id, module: 'PM', role: pmRole } });
    const sessionId = randomUUID();
    await prisma.userSession.create({ data: { sessionId, userId: user.id, tenantId: A, expiresAt: new Date(Date.now() + 3_600_000) } });
    people[name] = { userId: user.id, role, pmRole, session: { userSessionId: sessionId, sessionVersion: 0 } };
}

const mint = (name: string, pageId: string) => mintCollaborationToken(as(name), pageId, people[name]!.session);
const canvas = (title: string) => createPage(as('olive'), { projectId: null, title, kind: 'CANVAS' });
const refusal = (p: Promise<unknown>) => p.then(() => 'done', (e: { status?: number; details?: { reason?: string } }) => `${e.status} ${e.details?.reason}`);

describeFn('a PM canvas', () => {
    let collab: CollabServer;
    let internal: ReturnType<typeof createInternalServer>;
    let url = '';
    let internalUrl = '';
    let orgId = '';
    const clients: CollabClient[] = [];
    const bindings: CanvasBinding[] = [];

    /** A provider with no binding: writes straight into the document, as a forged client would. */
    function raw(name: string, pageId: string): CollabClient {
        const client = connectClient({ url, documentName: pageDocumentName(A, pageId), token: async () => (await mint(name, pageId)).token, origin: ORIGIN });
        clients.push(client);
        return client;
    }

    /** A provider with the binding over a headless tldraw store, once synced (the editor mounts after the first sync). */
    async function canvasClient(name: string, pageId: string, store: HeadlessCanvasStore = headlessCanvasStore(), kind?: CanvasKind): Promise<CanvasClient> {
        const client = raw(name, pageId);
        await waitFor(() => client.provider.isSynced, `${name} synced`);
        let status: CanvasBindingStatus | null = null;
        const binding = bindCanvas({ doc: client.doc, store: store as CanvasStoreLike, editable: true, kind, onStatus: (s) => (status = s) });
        bindings.push(binding);
        return { ...client, store, binding, status: () => status };
    }

    /** The content row through the app's decrypting client, in its workspace's context. */
    const content = (pageId: string) =>
        runInPmReadContext(as('olive'), async (db) => {
            const row = await db.pageContent.findFirst({ where: { pageId } });
            if (!row) throw new Error('no content row');
            return row;
        });
    const storedIds = async (pageId: string): Promise<string[]> => {
        const json = (await content(pageId)).contentJson;
        return json ? (JSON.parse(json) as { records: Array<{ id: string }> }).records.map((r) => r.id) : [];
    };
    const editedBy = async (pageId: string) =>
        (await prisma.auditLog.findMany({ where: { tenantId: A, action: 'PAGE_EDITED', entityId: pageId }, orderBy: { createdAt: 'asc' } })).map((e) => e.userId);

    const post = async (pageId: string, body: unknown) => {
        const text = JSON.stringify(body);
        return fetch(`${internalUrl}/internal/pages/${pageId}/apply`, { method: 'POST', headers: { 'content-type': 'application/json', ...signInternalRequest(text) }, body: text });
    };

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = A;
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        await prisma.tenant.create({ data: { id: A, name: A, slug: A, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        await person('olive', 'OWNER', 'OWNER');
        await person('max', 'EDITOR', 'MEMBER');
        await person('mia', 'EDITOR', 'MEMBER');
        await person('vic', 'READER', 'VIEWER');
        collab = createCollabServer({ allowedOrigins: [ORIGIN], port: 0, debounceMs: 50, maxDebounceMs: 300, sweepMs: 100, upgradesPerIpPerMinute: 10_000 });
        await collab.server.listen();
        url = `ws://127.0.0.1:${collab.server.address.port}`;
        internal = createInternalServer(collab);
        await new Promise<void>((r) => internal.listen(0, '127.0.0.1', r));
        const addr = internal.address();
        internalUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
    });

    afterEach(() => {
        for (const b of bindings.splice(0)) b.destroy();
        for (const c of clients.splice(0)) c.destroy();
    });

    afterAll(async () => {
        await collab.stop();
        await new Promise<void>((r) => internal.close(() => r()));
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        const userIds = Object.values(people).map((p) => p.userId);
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

    // ── The kind (Islestone's 4.2a) ──

    it('a page is a text page unless it is made a canvas, in the same tree, audited with its kind', async () => {
        const column = await prisma.$queryRaw<Array<{ d: string; n: string }>>`
            SELECT column_default AS d, is_nullable AS n FROM information_schema.columns WHERE table_schema = 'pm' AND table_name = 'Page' AND column_name = 'kind'`;
        expect(column).toEqual([{ d: `'TEXT'::pm."PageKind"`, n: 'NO' }]);
        const text = await createPage(as('olive'), { projectId: null, title: 'Notes' });
        const board = await createPage(as('olive'), { projectId: null, parentId: text.id, title: 'Board', kind: 'CANVAS' });
        const under = await createPage(as('olive'), { projectId: null, parentId: board.id, title: 'Under the board' });
        expect([text.kind, board.kind, under.kind]).toEqual(['TEXT', 'CANVAS', 'TEXT']);
        expect((await getPage(as('vic'), under.id)).ancestors.map((a) => a.title)).toEqual(['Notes', 'Board']);
        const entry = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: A, action: 'PAGE_CREATED', entityId: board.id } });
        expect([entry.details?.split('\n')[0], (entry.metadataJson as { kind?: string }).kind]).toEqual(['Created canvas Board', 'CANVAS']);
    });

    it('the kind never changes, for any writer; the other columns do', async () => {
        const p = await canvas('Fixed');
        await expect(prisma.page.update({ where: { id: p.id }, data: { kind: 'TEXT' } })).rejects.toThrow(/PAGE_KIND_IMMUTABLE/);
        await expect(prisma.$executeRaw`UPDATE "pm"."Page" SET "kind" = 'TEXT' WHERE "id" = ${p.id}`).rejects.toThrow(/PAGE_KIND_IMMUTABLE/);
        expect(await prisma.page.update({ where: { id: p.id }, data: { title: 'Fixed still' }, select: { title: true, kind: true } })).toEqual({ title: 'Fixed still', kind: 'CANVAS' });
    });

    it('has no version before its first, takes no comment on a piece of text, and neither store path writes the other kind', async () => {
        const p = await canvas('Limits of a canvas');
        const text = await createPage(as('olive'), { projectId: null, title: 'A text page' });
        expect(await listPageVersions(as('max'), p.id)).toMatchObject({ versions: [], affordances: { save: true, restore: true } });
        expect(await refusal(addPageComment(as('max'), p.id, { body: 'Here', anchor: { from: 'AAAA', to: 'AAAA' } }))).toBe('400 ANCHOR_NOT_TEXT');
        expect((await addPageComment(as('max'), p.id, { body: 'On the whole canvas' })).anchor).toBeNull();
        expect(await authorizeServerWrite({ tenantId: A, userId: people.max!.userId, pageId: p.id })).toMatchObject({ kind: 'CANVAS' });
        expect((await loadPageContentState(A, p.id)).kind).toBe('CANVAS');
        const empty = new Uint8Array([0, 0]);
        expect((await storePageContent({ tenantId: A, pageId: p.id, state: empty, auditFor: [] })).stored).toBe(false);
        expect((await storeCanvasContent({ tenantId: A, pageId: text.id, state: empty, auditFor: [] })).stored).toBe(false);
        expect((await content(p.id)).yjsState).toBeNull();
        expect((await content(text.id)).yjsState).toBeNull();
    });

    it("is read as its shapes' texts in order: the stored content, the Markdown and the print", async () => {
        const p = await canvas('Plan *b*');
        const a = await canvasClient('max', p.id);
        put(a, NOTE, TEXT, GEO);
        await waitFor(async () => (await storedIds(p.id)).includes(GEO.id), 'the store');
        const list = (await getStoredPageContent(as('vic'), p.id)).content;
        expect(JSON.stringify(list).match(/"text":"[^"]*"/g)).toEqual(['"text":"Hello"', '"text":"A sticky"', '"text":"Box"']);
        expect((await printPage(as('vic'), p.id)).content).toEqual(list);
        expect((await getPageVersionContent(as('vic'), p.id, 'current', 'en')).content).toEqual(list);
        const file = await exportPageMarkdown(as('vic'), p.id, 'en');
        expect(file.body).toBe('# Plan \\*b\\*\n\n- Hello\n- A sticky\n- Box\n');
    });

    // ── Editing together (Islestone's 4.2b) ──

    it('mints write for an editor and read for a viewer, naming the page a canvas', async () => {
        const page = await canvas('Tokens');
        expect((await mint('max', page.id)).access).toBe('write');
        expect((await mint('vic', page.id)).access).toBe('read');
    });

    it('two clients converge after interleaved edits; the store writes the projections encrypted, one PAGE_EDITED each, never the text', async () => {
        const page = await canvas('Converge');
        const a = await canvasClient('max', page.id);
        const b = await canvasClient('mia', page.id);
        // Each adds its own shapes at once; then each moves a shape the other added.
        put(a, NOTE, GEO);
        put(b, TEXT, ARROW, FRAME);
        await waitFor(() => a.store.has(ARROW.id) && b.store.has(NOTE.id), 'both adds');
        put(a, BINDING_START, BINDING_END);
        put(b, { ...NOTE, x: 640, y: 320 });
        put(a, { ...GEO, x: 12 });
        await waitFor(() => JSON.stringify(a.store.drawing()) === JSON.stringify(b.store.drawing()) && a.store.drawing().length === 7, 'convergence');
        expect((a.store.get(NOTE.id) as unknown as { x: number }).x).toBe(640);
        expect((b.store.get(GEO.id) as unknown as { x: number }).x).toBe(12);

        const expected = ['binding:b1', 'binding:b2', 'document:document', 'page:page', 'shape:arrow1', 'shape:frame1', 'shape:geo1', 'shape:note1', 'shape:text1'];
        await waitFor(async () => JSON.stringify(await storedIds(page.id)) === JSON.stringify(expected), 'the store');
        const row = await content(page.id);
        expect(row.schemaRevision).toBe(CANVAS_SCHEMA_REVISION);
        expect(row.stateBytes).toBeGreaterThan(0);
        const json = JSON.parse(row.contentJson!) as { revision: number; schema: unknown; records: Array<{ id: string; x?: number }> };
        expect(json.revision).toBe(CANVAS_SCHEMA_REVISION);
        expect(json.schema).not.toBeNull();
        expect(json.records.find((r) => r.id === NOTE.id)?.x).toBe(640);
        // The shapes' texts in reading order: top to bottom, then left to right, a frame before what follows it, the connectors' labels last.
        expect(row.plainText).toBe(['Hello', 'Box', 'Plan', 'A sticky', 'next'].join('\n'));

        // Encrypted at rest.
        const [rawRow] = await prisma.$queryRaw<Array<{ state: string; contentJson: string; plainText: string }>>`
            SELECT "yjsState" AS "state", "contentJson", "plainText" FROM "pm"."PageContent" WHERE "pageId" = ${page.id}`;
        expect([rawRow!.state, rawRow!.contentJson, rawRow!.plainText].filter((value) => !/^v[12]:/.test(value))).toEqual([]);
        expect((await prisma.page.findUniqueOrThrow({ where: { id: page.id } })).contentUpdatedAt).not.toBeNull();

        await waitFor(async () => (await prisma.auditLog.count({ where: { tenantId: A, action: 'PAGE_EDITED', entityId: page.id } })) === 2, 'the edit entries');
        const entries = await prisma.auditLog.findMany({ where: { tenantId: A, action: 'PAGE_EDITED', entityId: page.id } });
        expect(entries.map((e) => e.userId).sort()).toEqual([people.max!.userId, people.mia!.userId].sort());
        expect(entries.map((e) => e.details?.split('\n')[0])).toEqual(['Edited the canvas', 'Edited the canvas']);
        expect(JSON.stringify(entries)).not.toMatch(/sticky|Plan|Hello/);
        // A canvas takes no version yet.
        expect(await prisma.pageVersion.count({ where: { pageId: page.id } })).toBe(0);
    });

    it('a client offline while both edit rejoins and converges', async () => {
        const page = await canvas('Offline');
        const a = await canvasClient('max', page.id);
        const b = await canvasClient('mia', page.id);
        put(a, NOTE, GEO, FRAME);
        await waitFor(() => b.store.drawing().length === 3, 'the first shapes');

        b.socket.disconnect();
        await waitFor(() => b.socket.status !== 'connected', 'b offline');
        // Each changes records the other does not (a record is one value: two
        // writes to one record keep one of them, the same on every client).
        put(a, { ...NOTE, x: 1, y: 2 }, TEXT);
        a.store.remove([FRAME.id]);
        put(b, { ...GEO, props: { ...GEO.props, richText: richText('Changed offline') } });
        put(b, ARROW, BINDING_START);
        await new Promise((r) => setTimeout(r, 300));
        expect(a.store.has(ARROW.id)).toBe(false);

        b.socket.connect();
        await waitFor(() => JSON.stringify(a.store.drawing()) === JSON.stringify(b.store.drawing()) && a.store.has(ARROW.id) && b.store.has(TEXT.id), 'the rejoin');
        const note = a.store.get(NOTE.id) as unknown as { x: number; y: number };
        expect([note.x, note.y]).toEqual([1, 2]);
        expect(a.store.has(FRAME.id)).toBe(false);
        await waitFor(async () => (await storedIds(page.id)).includes(ARROW.id) && (await content(page.id)).plainText?.includes('Changed offline') === true, 'the store after the rejoin');
    });

    it('a server-side write reaches a live editor as the person and survives the next store', async () => {
        const page = await canvas('Server write');
        const a = await canvasClient('mia', page.id);
        put(a, NOTE);
        await waitFor(async () => (await storedIds(page.id)).includes(NOTE.id), 'the first store');

        const res = await post(page.id, {
            tenantId: A,
            pageId: page.id,
            actorUserId: people.max!.userId,
            change: { kind: 'canvas', operations: [{ op: 'add', records: [GEO] }, { op: 'setProps', id: NOTE.id, props: { color: 'blue' } }] },
        });
        expect(res.status).toBe(200);
        expect(await res.json()).toMatchObject({ applied: true });
        await waitFor(() => a.store.has(GEO.id) && (a.store.get(NOTE.id) as unknown as { props: { color: string } }).props.color === 'blue', 'the live editor');
        await waitFor(async () => (await storedIds(page.id)).includes(GEO.id), 'the stored write');

        put(a, TEXT);
        await waitFor(async () => (await storedIds(page.id)).includes(TEXT.id), 'the next store');
        expect(await storedIds(page.id)).toEqual(expect.arrayContaining([GEO.id, NOTE.id, TEXT.id]));
        expect(await editedBy(page.id)).toContain(people.max!.userId);
    });

    it('a refused operation set changes nothing; a canvas takes no text change, a text page no canvas change, a viewer nothing', async () => {
        const page = await canvas('Refused');
        const a = await canvasClient('mia', page.id);
        put(a, NOTE);
        await waitFor(async () => (await storedIds(page.id)).includes(NOTE.id), 'the first store');
        const base = { tenantId: A, pageId: page.id, actorUserId: people.max!.userId };

        // One bad operation refuses the whole set, before anything is written.
        const missing = await post(page.id, { ...base, change: { kind: 'canvas', operations: [{ op: 'add', records: [GEO] }, { op: 'remove', ids: ['shape:nope'] }] } });
        expect(missing.status).toBe(422);
        expect(await missing.json()).toMatchObject({ error: 'canvas', reason: 'NOT_FOUND' });
        const forged = await post(page.id, { ...base, change: { kind: 'canvas', operations: [{ op: 'add', records: [{ ...GEO, id: 'shape:geo9', props: { ...GEO.props, url: 'javascript:alert(1)' } }] }] } });
        expect(forged.status).toBe(422);
        expect(await forged.json()).toMatchObject({ reason: 'INVALID_RECORD' });
        await new Promise((r) => setTimeout(r, 200));
        expect(a.store.has(GEO.id)).toBe(false);

        expect((await post(page.id, { ...base, change: { kind: 'replace', contentJson: { type: 'doc', content: [] } } })).status).toBe(400);
        const text = await createPage(as('olive'), { projectId: null, title: 'A text page' });
        expect((await post(text.id, { ...base, pageId: text.id, change: { kind: 'canvas', operations: [{ op: 'add', records: [GEO] }] } })).status).toBe(400);
        expect((await post(page.id, { ...base, actorUserId: people.vic!.userId, change: { kind: 'canvas', operations: [{ op: 'add', records: [GEO] }] } })).status).toBe(403);
        expect(await storedIds(page.id)).not.toContain(GEO.id);
    });

    it('a forged record never reaches the projections, nor another editor', async () => {
        const page = await canvas('Forged');
        const a = await canvasClient('mia', page.id);
        put(a, NOTE);
        const f = raw('max', page.id);
        await waitFor(() => f.provider.isSynced && f.doc.getMap(CANVAS_RECORDS_MAP).has(NOTE.id), 'the forger synced');
        f.doc.transact(() => {
            const map = f.doc.getMap(CANVAS_RECORDS_MAP);
            map.set('shape:evil', { ...GEO, id: 'shape:evil', props: { ...GEO.props, url: 'javascript:alert(1)' } });
            map.set('shape:script', { ...NOTE, id: 'shape:script', type: 'html', props: { html: '<script>alert(1)</script>' } });
            map.set('shape:mismatch', { ...TEXT });
            map.set(TEXT.id, { ...TEXT, props: { ...TEXT.props, richText: richText('A good one') } });
        });
        await waitFor(async () => (await storedIds(page.id)).includes(TEXT.id), 'the store');
        const ids = await storedIds(page.id);
        expect(ids).not.toEqual(expect.arrayContaining(['shape:evil']));
        expect(ids).not.toContain('shape:script');
        expect(ids).not.toContain('shape:mismatch');
        expect((await content(page.id)).contentJson).not.toMatch(/javascript:|<\s*script\b/i);
        await waitFor(() => a.store.has(TEXT.id), 'the good record');
        expect(a.store.has('shape:evil' as never)).toBe(false);
        expect(a.store.has('shape:script' as never)).toBe(false);
    });

    it("a sticky's lists cross between editors and are stored with their text; a list nested past three is refused everywhere (its decision 505)", async () => {
        const page = await canvas('Lists');
        const a = await canvasClient('mia', page.id);
        const b = await canvasClient('max', page.id);
        put(a, LISTS_NOTE);
        await waitFor(() => b.store.has(LISTS_NOTE.id), 'the lists at the other editor');
        expect(b.store.get(LISTS_NOTE.id)).toEqual(a.store.get(LISTS_NOTE.id));
        await waitFor(async () => (await storedIds(page.id)).includes(LISTS_NOTE.id), 'the store');
        expect((await content(page.id)).plainText).toBe(LISTS_PLAIN_TEXT);

        // Four lists deep: the server refuses the operation, and a forged client's record is dropped.
        const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
        const nest = (levels: number): Record<string, unknown> =>
            ({ type: 'bulletList', content: [{ type: 'listItem', content: levels > 1 ? [p(`level ${levels}`), nest(levels - 1)] : [p('leaf')] }] });
        const tooDeep = { ...NOTE, id: 'shape:toodeep', props: { ...NOTE.props, richText: { type: 'doc', content: [nest(4)] } } };
        const res = await post(page.id, {
            tenantId: A, pageId: page.id, actorUserId: people.max!.userId,
            change: { kind: 'canvas', operations: [{ op: 'add', records: [tooDeep] }] },
        });
        expect(res.status).toBe(422);
        expect(await res.json()).toMatchObject({ reason: 'INVALID_RECORD' });
        const f = raw('max', page.id);
        await waitFor(() => f.provider.isSynced && f.doc.getMap(CANVAS_RECORDS_MAP).has(LISTS_NOTE.id), 'the forger synced');
        f.doc.transact(() => {
            const map = f.doc.getMap(CANVAS_RECORDS_MAP);
            map.set(tooDeep.id, tooDeep);
            map.set(TEXT.id, TEXT);
        });
        await waitFor(async () => (await storedIds(page.id)).includes(TEXT.id), 'the next store');
        expect(await storedIds(page.id)).not.toContain(tooDeep.id);
        await waitFor(() => a.store.has(TEXT.id), 'the good record');
        expect(a.store.has(tooDeep.id as never)).toBe(false);
    });

    it('a client on a different tldraw schema cannot write, and says so', async () => {
        const page = await canvas('Other version');
        const a = await canvasClient('max', page.id);
        put(a, NOTE);
        await waitFor(async () => (await storedIds(page.id)).includes(NOTE.id), 'the first store');
        const b = await canvasClient('mia', page.id, otherVersionStore());
        await waitFor(() => b.status()?.mode === 'otherVersion', 'read only on another version');
        put(b, GEO);
        await new Promise((r) => setTimeout(r, 300));
        expect(a.store.has(GEO.id)).toBe(false);
        expect(b.doc.getMap(CANVAS_RECORDS_MAP).has(GEO.id)).toBe(false);
        expect(b.doc.getMap(CANVAS_META_MAP).toJSON()).toEqual(a.doc.getMap(CANVAS_META_MAP).toJSON());
    });

    it('a canvas past its shapes cap is not stored; its editors are told the cap and closed', async () => {
        const page = await canvas('Full');
        const a = await canvasClient('mia', page.id);
        put(a, NOTE);
        await waitFor(async () => (await storedIds(page.id)).includes(NOTE.id), 'the first store');
        const before = (await content(page.id)).contentJson;
        // A forged client adds raw records past the cap, in batches each message can carry.
        const f = raw('max', page.id);
        await waitFor(() => f.provider.isSynced, 'the forger synced');
        const over = CANVAS_LIMITS.shapes + 1;
        for (let start = 0; start < over; start += 500) {
            f.doc.transact(() => {
                const map = f.doc.getMap(CANVAS_RECORDS_MAP);
                for (let i = start; i < Math.min(over, start + 500); i++) map.set(`shape:x${i}`, { typeName: 'shape', id: `shape:x${i}` });
            });
        }
        await waitFor(() => a.stateless.some((s) => s.includes('canvas-full')), 'the notice');
        const notice = JSON.parse(a.stateless.find((s) => s.includes('canvas-full'))!) as Record<string, unknown>;
        expect(notice).toEqual({ type: 'canvas-full', cap: 'shapes', count: over + 1, limit: CANVAS_LIMITS.shapes });
        await waitFor(() => a.closed()?.reason === 'page-too-large', 'the close');
        expect((await content(page.id)).contentJson).toBe(before);
        // Once its editors are gone the document unloads; the next load is what was stored, without the forged records.
        await waitFor(() => !collab.hocuspocus.documents.has(pageDocumentName(A, page.id)), 'the unload');
        const again = await canvasClient('mia', page.id);
        await waitFor(() => again.store.has(NOTE.id), 'the reload');
        expect(again.doc.getMap(CANVAS_RECORDS_MAP).has('shape:x0')).toBe(false);
        expect(again.status()?.mode).toBe('editing');
    });

    it("keeps the items its shapes hold, for the item, the search and each reader's text, and lets go of one removed (A30a)", async () => {
        const team = await createTeam(as('olive'), { name: 'Canvas items' });
        const project = await createProject(as('olive'), { teamId: team.id, name: 'Canvas items', keyPrefix: 'CVI' });
        const type = await createWorkItemType(as('olive'), { name: 'Task of the canvas' });
        const item = await createWorkItem(as('olive'), { projectId: project.id, typeId: type.id, title: 'Write the brief' });
        const page = await canvas('Items');
        const a = await canvasClient('max', page.id);
        const gone = { ...WORK_ITEM, id: 'shape:gone', y: 200, props: { ...WORK_ITEM.props, workItemId: 'cmnosuchitem' } };
        put(a, { ...WORK_ITEM, props: { ...WORK_ITEM.props, workItemId: item.id } }, gone, NOTE);
        const named = () => prisma.pageItemMention.findMany({ where: { tenantId: A, pageId: page.id } });
        await waitFor(async () => (await named()).length > 0, 'the mentions');
        expect((await named()).map((m) => m.workItemId)).toEqual([item.id]);
        expect((await listPagesMentioningItem(as('vic'), item.id)).pages.map((p) => [p.id, p.kind])).toEqual([[page.id, 'CANVAS']]);
        expect(await prisma.pageSearchVector.count({ where: { tenantId: A, pageId: page.id } })).toBeGreaterThan(0);
        expect((await exportPageMarkdown(as('vic'), page.id, 'en')).body).toMatch(/- A sticky\n- .*CVI-1.*\n- No access\n$/);
        await a.store.remove([WORK_ITEM.id] as never);
        await waitFor(async () => (await named()).length === 0, 'the mention gone');
    });

    it('a canvas past its work item shapes cap is not stored, and says which (A30a, decision 389)', async () => {
        const page = await canvas('Full of items');
        const a = await canvasClient('mia', page.id);
        const f = raw('max', page.id);
        await waitFor(() => f.provider.isSynced, 'the forger synced');
        const over = CANVAS_LIMITS.workItemShapes + 1;
        f.doc.transact(() => {
            for (let i = 0; i < over; i++) f.doc.getMap(CANVAS_RECORDS_MAP).set(`shape:w${i}`, { ...WORK_ITEM, id: `shape:w${i}` });
        });
        await waitFor(() => a.stateless.some((s) => s.includes('canvas-full')), 'the notice');
        expect(JSON.parse(a.stateless.find((s) => s.includes('canvas-full'))!)).toEqual({ type: 'canvas-full', cap: 'workItemShapes', count: over, limit: CANVAS_LIMITS.workItemShapes });
        expect((await storedIds(page.id)).filter((id) => id.startsWith('shape:'))).toEqual([]);
    });

    it('a canvas stored a revision behind is carried over when it is next opened, and written on (A30a, decision 387)', async () => {
        const page = await canvas('From before work items');
        const old = new Y.Doc();
        old.transact(() => {
            for (const record of [DOCUMENT, PAGE, NOTE]) old.getMap(CANVAS_RECORDS_MAP).set(record.id, record);
            old.getMap(CANVAS_META_MAP).set(CANVAS_META_REVISION, 1);
            old.getMap(CANVAS_META_MAP).set(CANVAS_META_TLDRAW_SCHEMA, { schemaVersion: 2, sequences: { 'com.tldraw.shape.note': 9 } });
        });
        expect((await storeCanvasContent({ tenantId: A, pageId: page.id, state: Y.encodeStateAsUpdate(old), auditFor: [] })).stored).toBe(true);
        const a = await canvasClient('max', page.id);
        expect(a.status()?.mode).toBe('editing');
        put(a, WORK_ITEM);
        await waitFor(async () => (await storedIds(page.id)).includes(WORK_ITEM.id), 'the store');
        expect(await storedIds(page.id)).toContain(NOTE.id);
        expect(a.doc.getMap(CANVAS_META_MAP).get(CANVAS_META_REVISION)).toBe(CANVAS_SCHEMA_REVISION);
    });

    it("a canvas's awareness carries the person, idle and a sanitised pointer and selection, nothing else", async () => {
        const page = await canvas('Presence');
        const a = raw('max', page.id);
        const b = raw('mia', page.id);
        await waitFor(() => a.provider.isSynced && b.provider.isSynced, 'both synced');
        a.provider.setAwarenessField('user', { id: people.olive!.userId, name: 'Not max' });
        a.provider.setAwarenessField('canvas', { cursor: { x: 10, y: 20 }, selected: ['shape:note1', 'shape:note1', 'not a shape', 'shape:geo1'], extra: 1 });
        a.provider.setAwarenessField('doing', 'editing');
        a.provider.setAwarenessField('secret', 'leak');
        await waitFor(
            () => [...b.provider.awareness!.getStates().entries()].some(([id, s]) => id === a.doc.clientID && (s as { canvas?: unknown }).canvas !== undefined),
            'the awareness relayed',
        );
        const state = b.provider.awareness!.getStates().get(a.doc.clientID) as Record<string, unknown>;
        expect(Object.keys(state).sort()).toEqual(['canvas', 'idle', 'user']);
        expect((state.user as { id: string }).id).toBe(people.max!.userId);
        expect(state.canvas).toEqual({ cursor: { x: 10, y: 20 }, selected: ['shape:note1', 'shape:geo1'] });
    });

    // ── The hardening gate (Islestone's Hardening H4; module HJ) ──

    describe('two people who change the same thing in the same moment', () => {
        type Stored = CanvasRecordLike & { typeName: string; fromId?: string; toId?: string; x?: number; props?: Record<string, unknown> };
        /**
         * What an editor shows: its shapes, and the bindings whose two shapes it holds. tldraw's editor removes a
         * binding whose shape is gone; the headless store has no editor, so one drawn against a shape removed at the
         * same moment stays in it, naming nothing. The store path drops it.
         */
        const shown = (c: CanvasClient): Stored[] => {
            const records = c.store.drawing() as unknown as Stored[];
            const shapes = new Set(records.filter((r) => r.typeName === 'shape').map((r) => r.id as string));
            return records.filter((r) => r.typeName === 'shape' || (shapes.has(r.fromId!) && shapes.has(r.toId!)));
        };
        const storedDrawing = async (pageId: string): Promise<Stored[]> => {
            const json = (await content(pageId)).contentJson;
            const { records } = json ? (JSON.parse(json) as { records: Stored[] }) : { records: [] };
            return records.filter((r) => r.typeName === 'shape' || r.typeName === 'binding');
        };
        /** Both editors show one drawing, and the store holds it, record for record. */
        async function agree(a: CanvasClient, b: CanvasClient, pageId: string): Promise<Stored[]> {
            await waitFor(() => JSON.stringify(shown(a)) === JSON.stringify(shown(b)), 'the editors agree');
            const ids = JSON.stringify(shown(a).map((r) => r.id));
            await waitFor(async () => JSON.stringify((await storedDrawing(pageId)).map((r) => r.id)) === ids, 'the store agrees');
            return storedDrawing(pageId);
        }

        it('both write one shape: one of the two writes stands, whole, for both and in the store', async () => {
            const page = await canvas('Same shape');
            const [a, b] = [await canvasClient('max', page.id), await canvasClient('mia', page.id)];
            put(a, NOTE);
            await waitFor(() => b.store.has(NOTE.id), 'the shape reached both');
            // In one tick: neither has heard the other.
            put(a, { ...NOTE, x: 111, props: { ...NOTE.props, color: 'blue' } });
            put(b, { ...NOTE, x: 222, props: { ...NOTE.props, color: 'red' } });
            await agree(a, b, page.id);
            const written = (r: unknown) => [(r as Stored).x, (r as Stored).props?.color];
            const winner = written(a.store.get(NOTE.id));
            expect([[111, 'blue'], [222, 'red']]).toContainEqual(winner);
            await waitFor(async () => JSON.stringify(written((await storedDrawing(page.id))[0])) === JSON.stringify(winner), 'the store holds the one that stands');
        });

        it('one removes a shape while the other moves it: they agree', async () => {
            const page = await canvas('Remove and move');
            const [a, b] = [await canvasClient('max', page.id), await canvasClient('mia', page.id)];
            put(a, NOTE, GEO);
            await waitFor(() => b.store.has(GEO.id), 'the shapes reached both');
            a.store.remove([GEO.id as never]);
            put(b, { ...GEO, x: 500, y: 500 });
            expect((await agree(a, b, page.id)).map((r) => r.id)).toContain(NOTE.id);
        });

        it('one removes a shape while the other draws a connector to it: they agree, and nothing stored names a shape that is gone', async () => {
            const page = await canvas('Remove and bind');
            const [a, b] = [await canvasClient('max', page.id), await canvasClient('mia', page.id)];
            put(a, NOTE, GEO, TEXT);
            await waitFor(() => b.store.has(TEXT.id), 'the shapes reached both');
            a.store.remove([NOTE.id as never]);
            put(b, ARROW, BINDING_START, BINDING_END);
            const stored = await agree(a, b, page.id);
            const shapes = new Set(stored.filter((r) => r.typeName === 'shape').map((r) => r.id as string));
            expect(shapes.has(ARROW.id)).toBe(true);
            expect(stored.filter((r) => r.typeName === 'binding' && !(shapes.has(r.fromId!) && shapes.has(r.toId!)))).toEqual([]);
        });

        it("on an electrical design, both change one inverter and one removes the string the other wires: they agree, and the print's tables are the drawing's", async () => {
            await setElectricalDesignSettings(as('olive'), { enabled: true });
            const page = await createPage(as('olive'), { projectId: null, title: 'Electrical conflict', kind: 'CANVAS', canvasKind: 'ELECTRICAL_DESIGN' });
            const [a, b] = [await canvasClient('max', page.id, headlessCanvasStore(), 'electricalDesign'), await canvasClient('mia', page.id, headlessCanvasStore(), 'electricalDesign')];
            put(a, PV_STRING, INVERTER);
            await waitFor(() => b.store.has(INVERTER.id) && b.store.has(PV_STRING.id), 'the symbols reached both');
            put(a, { ...INVERTER, props: { ...INVERTER.props, ratedAcPowerKw: 6 } });
            put(b, { ...INVERTER, props: { ...INVERTER.props, ratedAcPowerKw: 8 } });
            a.store.remove([PV_STRING.id as never]);
            put(b, CONDUCTOR, TERMINAL_START, TERMINAL_END);
            const stored = await agree(a, b, page.id);
            const shapes = new Set(stored.filter((r) => r.typeName === 'shape').map((r) => r.id as string));
            expect(stored.filter((r) => r.typeName === 'binding' && !(shapes.has(r.fromId!) && shapes.has(r.toId!)))).toEqual([]);
            const tables = electricalTablesOf([DOCUMENT, PAGE, ...shown(a)] as unknown as Parameters<typeof electricalTablesOf>[0]);
            await waitFor(async () => {
                const { electrical } = await printPage(as('mia'), page.id);
                return JSON.stringify(electricalTablesOf(electrical!.records)) === JSON.stringify(tables);
            }, "the print's tables");
            expect([6, 8]).toContain((a.store.get(INVERTER.id) as unknown as { props: { ratedAcPowerKw: number } }).props.ratedAcPowerKw);
        });
    });

    describe('stored content no store path wrote (an older release, a backup, a planted row)', () => {
        const plant = (pageId: string, contentJson: string, plainText: string) =>
            runInPmContext(as('olive'), (db) => db.pageContent.updateMany({ where: { pageId }, data: { contentJson, plainText, stateBytes: 1 } }));
        /** Live syntax in exported Markdown: a link to a script or data address, or a raw tag, that nothing escapes. */
        const live = (markdown: string) => markdown.match(/(?<!\\)(\]\(|<)\s*(javascript|data|vbscript):|(?<!\\)<\s*\/?\s*(script|img|iframe)/gi) ?? [];

        // The print and a version on screen are drawn from the stored document: tests/rendered/pm-page-print.test.tsx.
        it("a text page's download and a version's Markdown carry its words and nothing that runs", async () => {
            const page = await createPage(as('olive'), { projectId: null, title: '<script>alert(0)</script> Notes' });
            await plant(page.id, JSON.stringify(HOSTILE_PAGE_DOCUMENT), 'js link');
            const version = await runInPmContext(as('olive'), (db) =>
                db.pageVersion.create({ data: { tenantId: A, pageId: page.id, number: 1, origin: 'AUTOMATIC', contentJson: JSON.stringify(HOSTILE_PAGE_DOCUMENT), schemaRevision: 1, contributorIds: [] } }),
            );
            const download = await exportPageMarkdown(as('vic'), page.id, 'en');
            const read = await getPageVersionContent(as('vic'), page.id, version.id, 'en');
            expect([live(download.body), live(read.markdown)]).toEqual([[], []]);
            expect(download.filename).not.toMatch(/[<>]/);
            expect([download.body, read.markdown].filter((out) => !out.includes('js link'))).toEqual([]);
        });

        it("an electrical design's print and pack take no record the canvas schema refuses", async () => {
            await setElectricalDesignSettings(as('olive'), { enabled: true });
            const page = await createPage(as('olive'), { projectId: null, title: 'Forged design', kind: 'CANVAS', canvasKind: 'ELECTRICAL_DESIGN' });
            const forged = { ...INVERTER, props: { ...INVERTER.props, onclick: 'steal()' } };
            await plant(page.id, JSON.stringify({ revision: CANVAS_SCHEMA_REVISION, schema: null, records: [PV_STRING, forged] }), 'PV1');
            const [printed, pack] = [await printPage(as('vic'), page.id), await printPage(as('vic'), page.id, { pack: true })];
            expect([printed, pack].map((p) => JSON.stringify(p.electrical).includes('steal()'))).toEqual([false, false]);
            expect([printed, pack].flatMap((p) => p.electrical!.records.map((r) => r.id)).filter((id) => id === INVERTER.id)).toEqual([]);
        });
    });
});
