/**
 * A canvas's versions against a real collaboration server and a real Postgres
 * (Islestone module A30b; Islestone's `canvas-versions.test.ts`, sub-phase
 * 4.2d, same licensor; its owner decision 395). The server and its private port
 * run in this process; the live client is Hocuspocus's own provider with the
 * canvas binding over a headless tldraw store.
 *
 *   - a save records the records and the Yjs state, both encrypted, with who
 *     saved it and who had edited; a version's read answers the records, and an
 *     item's shape in them is the item's id alone;
 *   - a restore records what the canvas held, then writes the version over the
 *     live one, which an open editor sees, the next store keeps, and the audit
 *     names by ids only; with nobody in the canvas it is the same;
 *   - the store path's quiet and hourly versions keep the state their content
 *     came from;
 *   - who may: a viewer reads and does neither, an archived project's canvas
 *     takes neither;
 *   - the table: a rotation re-wraps the state or the content alone, anything
 *     else is refused.
 */
import type { PrismaClient, Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import * as Y from 'yjs';

import { storeCanvasContent } from '@/app-layer/usecases/pm/canvas-content-store';
import { createPage } from '@/app-layer/usecases/pm/page';
import { mintCollaborationToken } from '@/app-layer/usecases/pm/page-collaboration';
import { getPageVersionContent, listPageVersions, restorePageVersion, savePageVersion } from '@/app-layer/usecases/pm/page-version';
import { resolveRequesters } from '@/app-layer/usecases/pm/page-version-store';
import { createProject, setProjectArchived } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { CANVAS_META_MAP, CANVAS_META_REVISION, CANVAS_RECORDS_MAP, CANVAS_SCHEMA_REVISION } from '@/lib/pm/canvas/schema';
import { bindCanvas, type CanvasBinding, type CanvasRecordLike, type CanvasStoreLike } from '@/lib/pm/canvas/yjs-binding';
import { createInternalServer } from '@/lib/pm/collab/internal-server';
import { createCollabServer, type CollabServer } from '@/lib/pm/collab/server';
import { pageDocumentName } from '@/lib/pm/collab/token';
import { runInPmReadContext } from '@/lib/pm/db-context';
import { hashForLookup } from '@/lib/security/encryption';

import { ARROW, BINDING_END, BINDING_START, DOCUMENT, GEO, NOTE, PAGE, richText, TEXT, WORK_ITEM } from '../fixtures/pm-canvas/records';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { headlessCanvasStore, type HeadlessCanvasStore } from '../helpers/pm-canvas-store';
import { connectClient, waitFor, type CollabClient } from '../helpers/pm-collab-client';
import { DB_AVAILABLE } from './db-helper';

// The app's client of the private port, pointed at the one this suite starts.
let mockInternalUrl: string | undefined;
jest.mock('@/lib/pm/collab/internal', () => {
    const actual = jest.requireActual('@/lib/pm/collab/internal');
    return { ...actual, applyPageChange: (change: unknown) => actual.applyPageChange(change, fetch, mockInternalUrl) };
});

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-cvv-a-${SUITE}`;
const ORG = `pm-cvv-org-${SUITE}`;
const ORIGIN = 'http://app.canvas-versions.test';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

const people: Record<string, { userId: string; role: Role; pmRole: string; sessionId: string }> = {};
const id = (name: string) => people[name]!.userId;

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
    const email = `pm-cvv-${name}-${SUITE}@example.com`;
    const user = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name } });
    await prisma.tenantMembership.create({ data: { tenantId: A, userId: user.id, role } });
    await prisma.tenantModuleRole.create({ data: { tenantId: A, userId: user.id, module: 'PM', role: pmRole } });
    const sessionId = randomUUID();
    await prisma.userSession.create({ data: { sessionId, userId: user.id, tenantId: A, expiresAt: new Date(Date.now() + 3_600_000) } });
    people[name] = { userId: user.id, role, pmRole, sessionId };
}

/** A canvas document's encoded state holding these records at the current revision. */
function stateOf(...records: ReadonlyArray<{ id: string }>): Uint8Array {
    const doc = new Y.Doc();
    doc.transact(() => {
        const map = doc.getMap(CANVAS_RECORDS_MAP);
        for (const r of [DOCUMENT, PAGE, ...records]) map.set(r.id, r);
        doc.getMap(CANVAS_META_MAP).set(CANVAS_META_REVISION, CANVAS_SCHEMA_REVISION);
    });
    return Y.encodeStateAsUpdate(doc);
}

const canvas = (title: string, projectId: string | null = null) => createPage(as('olive'), { projectId, title, kind: 'CANVAS' });
const refusal = (p: Promise<unknown>) => p.then(() => 'done', (e: { status?: number; details?: { reason?: string } }) => `${e.status} ${e.details?.reason}`);
const drawn = async (pageId: string, versionId: string) =>
    (await getPageVersionContent(as('vic'), pageId, versionId, 'en')).canvas!.records.filter((r) => r.typeName !== 'document' && r.typeName !== 'page').map((r) => r.id as string).sort();
const raw = async (versionId: string) =>
    (await prisma.$queryRaw<Array<{ yjsState: string; contentJson: string }>>`SELECT "yjsState", "contentJson" FROM "pm"."PageVersion" WHERE "id" = ${versionId}`)[0]!;
const idsOf = (...records: ReadonlyArray<{ id: string }>) => records.map((r) => r.id).sort();

describeFn("a PM canvas's versions", () => {
    let collab: CollabServer;
    let internal: ReturnType<typeof createInternalServer>;
    let url = '';
    let orgId = '';
    const clients: CollabClient[] = [];
    const bindings: CanvasBinding[] = [];

    /** An editor of the canvas: a provider with the binding over a headless tldraw store. */
    async function open(name: string, pageId: string): Promise<{ store: HeadlessCanvasStore; put: (...records: ReadonlyArray<Record<string, unknown>>) => void }> {
        const { sessionId } = people[name]!;
        const client = connectClient({
            url,
            documentName: pageDocumentName(A, pageId),
            token: async () => (await mintCollaborationToken(as(name), pageId, { userSessionId: sessionId, sessionVersion: 0 })).token,
            origin: ORIGIN,
        });
        clients.push(client);
        await waitFor(() => client.provider.isSynced, `${name} synced`);
        const store = headlessCanvasStore();
        bindings.push(bindCanvas({ doc: client.doc, store: store as CanvasStoreLike, editable: true }));
        return { store, put: (...records) => store.put(records as unknown as CanvasRecordLike[]) };
    }

    const stored = (pageId: string) =>
        runInPmReadContext(as('olive'), async (db) => {
            const json = (await db.pageContent.findFirst({ where: { pageId }, select: { contentJson: true } }))?.contentJson;
            return json ? (JSON.parse(json) as { records: Array<{ id: string }> }).records.map((r) => r.id).filter((r) => r !== DOCUMENT.id && r !== PAGE.id).sort() : [];
        });
    const holds = (pageId: string, ...records: ReadonlyArray<{ id: string }>) => waitFor(async () => (await stored(pageId)).join() === idsOf(...records).join(), 'the store');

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
        mockInternalUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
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

    it('a save records the records and the state, encrypted, with who saved it and who had edited; its read answers the records', async () => {
        const page = await canvas('Saved');
        const mia = await open('mia', page.id);
        mia.put(NOTE, GEO, WORK_ITEM);
        await holds(page.id, NOTE, GEO, WORK_ITEM);

        const { version } = await savePageVersion(as('max'), page.id, { name: 'First board' });
        expect(version.number).toBe(1);
        const list = await listPageVersions(as('vic'), page.id);
        expect(list.versions).toEqual([expect.objectContaining({ origin: 'SAVED', name: 'First board', createdByUserId: id('max'), contributorIds: [id('mia')] })]);
        expect(list.affordances).toEqual({ save: false, restore: false });
        expect((await listPageVersions(as('max'), page.id)).affordances).toEqual({ save: true, restore: true });

        const read = await getPageVersionContent(as('vic'), page.id, version.id, 'en');
        expect(await drawn(page.id, version.id)).toEqual(idsOf(NOTE, GEO, WORK_ITEM));
        expect(read.canvas!.records.find((r) => r.id === WORK_ITEM.id)).toMatchObject({ props: { workItemId: WORK_ITEM.props.workItemId } });
        // Its words are the shapes', and an item this reader may not see is "No access".
        expect(read.markdown).toContain('A sticky');
        expect(read.markdown).toContain('No access');
        expect(await drawn(page.id, 'current')).toEqual(idsOf(NOTE, GEO, WORK_ITEM));

        const row = await raw(version.id);
        expect([row.yjsState, row.contentJson].filter((v) => !/^v\d+:/.test(v))).toEqual([]);
        expect(`${row.yjsState}${row.contentJson}`).not.toContain(NOTE.id);
    });

    it('a restore records what the canvas held and writes the version over it, which an open editor sees and the next store keeps', async () => {
        const page = await canvas('Restored');
        const mia = await open('mia', page.id);
        mia.put(NOTE, GEO, ARROW, BINDING_START, BINDING_END);
        await holds(page.id, NOTE, GEO, ARROW, BINDING_START, BINDING_END);
        const { version: one } = await savePageVersion(as('max'), page.id, { name: 'One' });

        // Later: the note moved, the drawn shape's words changed, the connector gone, a text added.
        mia.store.remove([ARROW.id, BINDING_START.id, BINDING_END.id]);
        mia.put({ ...NOTE, x: 900 }, { ...GEO, props: { ...GEO.props, richText: richText('Changed') } }, TEXT);
        await holds(page.id, NOTE, GEO, TEXT);

        const restored = await restorePageVersion(as('max'), page.id, one.id);
        expect(restored).toEqual({ version: one, beforeRestoreVersion: { id: expect.any(String), number: 2 } });
        await waitFor(() => mia.store.has(ARROW.id) && !mia.store.has(TEXT.id), 'the open editor');
        expect((mia.store.get(NOTE.id) as unknown as { x: number }).x).toBe(NOTE.x);
        await holds(page.id, NOTE, GEO, ARROW, BINDING_START, BINDING_END);

        // What it held before is a version of its own, by the person who restored, with its state.
        const before = restored.beforeRestoreVersion!;
        expect(await drawn(page.id, before.id)).toEqual(idsOf(NOTE, GEO, TEXT));
        expect((await raw(before.id)).yjsState).toMatch(/^v\d+:/);
        expect((await listPageVersions(as('max'), page.id)).versions.map((v) => [v.origin, v.createdByUserId])).toEqual([
            ['BEFORE_RESTORE', id('max')],
            ['SAVED', id('max')],
        ]);

        // The editor goes on from the restored canvas, and that version restores too.
        mia.put({ ...TEXT, id: 'shape:after' });
        await waitFor(async () => (await stored(page.id)).includes('shape:after'), 'the next store');
        await restorePageVersion(as('mia'), page.id, before.id);
        await holds(page.id, NOTE, GEO, TEXT);

        const entries = await prisma.auditLog.findMany({ where: { tenantId: A, action: 'PAGE_VERSION_RESTORED', entityId: page.id }, orderBy: { createdAt: 'asc' } });
        expect(entries.map((e) => [e.userId, (e.metadataJson as { versionId: string }).versionId])).toEqual([
            [id('max'), one.id],
            [id('mia'), before.id],
        ]);
        expect(JSON.stringify(entries.map((e) => [e.details, e.detailsJson, e.metadataJson]))).not.toMatch(/sticky|Changed|shape:/);
    });

    it('a restore with nobody in the canvas writes the stored canvas back', async () => {
        const page = await canvas('Closed');
        await storeCanvasContent({ tenantId: A, pageId: page.id, state: stateOf(NOTE), auditFor: [] });
        const { version } = await savePageVersion(as('max'), page.id, {});
        await storeCanvasContent({ tenantId: A, pageId: page.id, state: stateOf(NOTE, GEO, TEXT), auditFor: [] });
        await restorePageVersion(as('max'), page.id, version.id);
        await holds(page.id, NOTE);
    });

    it("the store path's quiet and hourly versions keep the state their content came from", async () => {
        const page = await canvas('Sessions');
        const at = (minutes: number) => new Date(Date.parse('2027-01-10T09:00:00Z') + minutes * 60_000);
        const store = async (minutes: number, ...records: ReadonlyArray<{ id: string }>) =>
            (await storeCanvasContent({ tenantId: A, pageId: page.id, state: stateOf(...records), auditFor: [], contributors: [id('mia')], now: at(minutes) })).versions;
        expect(await store(0, NOTE)).toEqual([]);
        expect(await store(5, NOTE, GEO)).toEqual([]);
        const [quiet] = await store(25, NOTE, GEO, TEXT);
        expect(quiet).toMatchObject({ origin: 'AUTOMATIC', number: 1 });
        // It is the canvas as the session left it, dated then.
        expect((await listPageVersions(as('max'), page.id)).versions).toEqual([expect.objectContaining({ createdAt: at(5).toISOString(), contributorIds: [id('mia')] })]);
        expect(await drawn(page.id, quiet!.id)).toEqual(idsOf(NOTE, GEO));
        const [hourly] = await store(34, NOTE, TEXT).then(() => store(43, NOTE)).then(() => store(52, TEXT)).then(() => store(61, NOTE)).then(() => store(70, TEXT)).then(() => store(79, GEO)).then(() => store(88, NOTE, TEXT));
        expect(hourly).toMatchObject({ origin: 'AUTOMATIC', number: 2 });

        // Each restores from its own state.
        await restorePageVersion(as('max'), page.id, quiet!.id);
        await holds(page.id, NOTE, GEO);
        await restorePageVersion(as('max'), page.id, hourly!.id);
        await holds(page.id, NOTE, TEXT);
    });

    it("a viewer neither saves nor restores, and an archived project's canvas takes neither", async () => {
        const team = await createTeam(as('olive'), { name: 'Boards' });
        const project = await createProject(as('olive'), { teamId: team.id, name: 'Boards', keyPrefix: 'BRD' });
        const page = await canvas('Archived', project.id);
        const { version } = await savePageVersion(as('max'), page.id, {});
        expect(await refusal(savePageVersion(as('vic'), page.id, {}))).toMatch(/^403/);
        expect(await refusal(restorePageVersion(as('vic'), page.id, version.id))).toMatch(/^403/);
        expect(await refusal(restorePageVersion(as('max'), page.id, 'cmnoversion'))).toBe('404 PAGE_VERSION_NOT_FOUND');
        await setProjectArchived(as('olive'), project.id, true);
        expect(await refusal(savePageVersion(as('max'), page.id, {}))).toBe('409 PROJECT_ARCHIVED');
        expect(await refusal(restorePageVersion(as('max'), page.id, version.id))).toBe('409 PROJECT_ARCHIVED');
        expect((await listPageVersions(as('max'), page.id)).affordances).toEqual({ save: false, restore: false });
    });

    it('is write-once: the rotations re-wrap the state or the content alone, anything else is refused', async () => {
        const page = await canvas('Write once');
        await storeCanvasContent({ tenantId: A, pageId: page.id, state: stateOf(NOTE), auditFor: [] });
        const { version } = await savePageVersion(as('max'), page.id, {});
        const row = await raw(version.id);
        const FROZEN = /PAGE_VERSION_FROZEN/;
        await expect(prisma.$executeRaw`UPDATE "pm"."PageVersion" SET "yjsState" = 'plain' WHERE "id" = ${version.id}`).rejects.toThrow(FROZEN);
        await expect(prisma.$executeRaw`UPDATE "pm"."PageVersion" SET "yjsState" = NULL WHERE "id" = ${version.id}`).rejects.toThrow(FROZEN);
        await expect(prisma.$executeRaw`UPDATE "pm"."PageVersion" SET "yjsState" = ${`${row.yjsState}x`}, "contentJson" = ${`${row.contentJson}x`} WHERE "id" = ${version.id}`).rejects.toThrow(FROZEN);
        await expect(prisma.$executeRaw`UPDATE "pm"."PageVersion" SET "yjsState" = ${`${row.yjsState}x`}, "number" = 9 WHERE "id" = ${version.id}`).rejects.toThrow(FROZEN);
        expect(await prisma.$executeRaw`UPDATE "pm"."PageVersion" SET "yjsState" = ${`${row.yjsState}rewrapped`} WHERE "id" = ${version.id}`).toBe(1);
        expect(await prisma.$executeRaw`UPDATE "pm"."PageVersion" SET "contentJson" = ${`${row.contentJson}rewrapped`} WHERE "id" = ${version.id}`).toBe(1);
        await expect(prisma.$executeRaw`DELETE FROM "pm"."PageVersion" WHERE "id" = ${version.id}`).rejects.toThrow(/PAGE_VERSION_KEPT/);
    });

    it('a person who asked and has since left the workspace is named by id, never made the actor', async () => {
        await person('gone', 'EDITOR', 'MEMBER');
        const page = await canvas('Asked and left');
        const request = { origin: 'SAVED', actorUserId: id('gone'), name: null } as const;
        await prisma.tenantMembership.updateMany({ where: { tenantId: A, userId: id('gone') }, data: { status: 'DEACTIVATED' } });
        const requesters = await resolveRequesters(A, page.id, [request, request, { ...request, actorUserId: id('max') }]);
        expect([...requesters].map(([userId, ctx]) => [userId, ctx?.userId ?? null])).toEqual([[id('gone'), null], [id('max'), id('max')]]);
        const { versions } = await storeCanvasContent({ tenantId: A, pageId: page.id, state: stateOf(NOTE), auditFor: [], versionRequests: [request] });
        const [entry] = await prisma.auditLog.findMany({ where: { tenantId: A, action: 'PAGE_VERSION_SAVED', entityId: page.id } });
        expect(entry!.userId).not.toBe(id('gone'));
        expect(entry!.metadataJson).toMatchObject({ requestedByUserId: id('gone'), versionId: versions[0]!.id });
    });

    it("a text page's version keeps no state", async () => {
        const page = await createPage(as('olive'), { projectId: null, title: 'Words' });
        const { version } = await savePageVersion(as('max'), page.id, {});
        expect((await raw(version.id)).yjsState).toBeNull();
        expect((await getPageVersionContent(as('max'), page.id, version.id, 'en')).canvas).toBeUndefined();
    });
});
