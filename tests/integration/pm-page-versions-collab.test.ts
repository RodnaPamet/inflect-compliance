/**
 * The versions of a PM page (Islestone module A27a), against a real database,
 * with the collaboration server and its private port running in this process:
 *
 *   - a save goes through the private port and records the live document, named,
 *     with who saved it and who had edited it; a restore records what the page
 *     held, then replaces the live document, which an open editor sees and the
 *     next store keeps;
 *   - the store path's quiet and hourly versions, dated as the rule says;
 *   - who may: a viewer reads but neither saves nor restores, an API key
 *     neither, an archived project's page takes neither, another workspace's
 *     page and version are 404; the server unreachable is a 503;
 *   - what a version's Markdown names is what the reader may see now;
 *   - the audit names ids, never a name or a text;
 *   - the table: write-once but for the rotations' re-wrap, deletes only of an
 *     automatic version, with its page and with its workspace; isolated between
 *     two workspaces as `app_user`, which may not update it;
 *   - the compaction: automatic versions thinned, saved ones kept, counted once,
 *     nothing left for a second run;
 *   - a page read out (A27c): the Markdown file and its headers, the print
 *     view's document, both recorded as `PAGE_EXPORTED` without the title or the
 *     text, what the reader may not see as "No access".
 *
 * Islestone's `tests/integration/page-versions.test.ts` (sub-phase 4.1e, same
 * licensor; its owner decisions 348 to 350 and 361).
 */
import type { PrismaClient, Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import { NextRequest } from 'next/server';
import * as Y from 'yjs';

import { createPage, deletePage } from '@/app-layer/usecases/pm/page';
import { mintCollaborationToken } from '@/app-layer/usecases/pm/page-collaboration';
import { storePageContent } from '@/app-layer/usecases/pm/page-content-store';
import { exportPageMarkdown, printPage } from '@/app-layer/usecases/pm/page-export';
import { pageTextLabels, resolvePageReferences } from '@/app-layer/usecases/pm/page-references';
import { compactWorkspacePageVersions } from '@/app-layer/usecases/pm/page-version-compaction';
import { getPageVersionContent, listPageVersions, restorePageVersion, savePageVersion } from '@/app-layer/usecases/pm/page-version';
import { createProject, setProjectArchived } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem } from '@/app-layer/usecases/pm/work-item';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { purgeSoftDeletedTenants } from '@/app-layer/usecases/tenant-purge';
import { runPmPageVersionCompaction } from '@/lib/modules/pm/jobs';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { createInternalServer } from '@/lib/pm/collab/internal-server';
import { createCollabServer, type CollabServer } from '@/lib/pm/collab/server';
import { pageDocumentName } from '@/lib/pm/collab/token';
import { runInPmContext } from '@/lib/pm/db-context';
import { replaceDocContent } from '@/lib/pm/pages/projection';
import { hashForLookup } from '@/lib/security/encryption';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { connectClient, paragraphs, typeParagraph, waitFor, type CollabClient } from '../helpers/pm-collab-client';
import { DB_AVAILABLE } from './db-helper';

let mockCtx: ReturnType<typeof makeRequestContext>;
jest.mock('@/app-layer/context', () => ({ ...jest.requireActual('@/app-layer/context'), getTenantCtx: async () => mockCtx }));

// The app's client of the private port, pointed at the one this suite starts
// (`COLLAB_INTERNAL_URL` is read once, when `@/env` loads).
let mockInternalUrl: string | undefined;
jest.mock('@/lib/pm/collab/internal', () => {
    const actual = jest.requireActual('@/lib/pm/collab/internal');
    return { ...actual, applyPageChange: (change: unknown) => actual.applyPageChange(change, fetch, mockInternalUrl) };
});

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-pv-a-${SUITE}`;
const B = `pm-pv-b-${SUITE}`;
const ORG = `pm-pv-org-${SUITE}`;
const ORIGIN = 'http://app.versions.test';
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

/** `name` without the work items key: a reader of pages alone. */
function withoutWork(name: string) {
    const ctx = as(name);
    return { ...ctx, appPermissions: { ...ctx.appPermissions, pm_work_items: { ...ctx.appPermissions.pm_work_items, view: false } } };
}

async function person(name: string, tenantId: string, role: Role, pmRole: string): Promise<void> {
    const email = `pm-pv-${name}-${SUITE}@example.com`;
    const user = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name } });
    await prisma.tenantMembership.create({ data: { tenantId, userId: user.id, role } });
    await prisma.tenantModuleRole.create({ data: { tenantId, userId: user.id, module: 'PM', role: pmRole } });
    const sessionId = randomUUID();
    await prisma.userSession.create({ data: { sessionId, userId: user.id, tenantId, expiresAt: new Date(Date.now() + 3_600_000) } });
    people[name] = { userId: user.id, tenantId, role, pmRole, session: { userSessionId: sessionId, sessionVersion: 0 } };
}

const id = (name: string) => people[name]!.userId;
const markdown = async (name: string, pageId: string, versionId: string, locale = 'en') => (await getPageVersionContent(as(name), pageId, versionId, locale)).markdown;

/** A Yjs state holding this document's blocks. */
function stateOf(...content: Array<Record<string, unknown> | string>): Uint8Array {
    const doc = new Y.Doc();
    replaceDocContent(doc, { type: 'doc', content: content.map((c) => (typeof c === 'string' ? { type: 'paragraph', content: [{ type: 'text', text: c }] } : c)) });
    return Y.encodeStateAsUpdate(doc);
}

describeFn("a PM page's versions", () => {
    let collab: CollabServer;
    let internal: ReturnType<typeof createInternalServer>;
    let url = '';
    let teamId = '';
    let projectId = '';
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

    const page = (title: string, tree: string | null = null) => createPage(as('olive'), { projectId: tree, title });
    const store = (pageId: string, state: Uint8Array, over: Partial<Parameters<typeof storePageContent>[0]> = {}) =>
        storePageContent({ tenantId: A, pageId, state, auditFor: [], ...over });
    const plainText = (pageId: string) =>
        runInPmContext(as('olive'), async (db) => (await db.pageContent.findFirst({ where: { pageId }, select: { plainText: true } }))?.plainText ?? null);
    const stored = (pageId: string, text: RegExp) => waitFor(async () => text.test((await plainText(pageId)) ?? ''), `the store of ${text}`);
    const auditOf = (action: string, entityId?: string) =>
        prisma.auditLog.findMany({ where: { tenantId: A, action, ...(entityId ? { entityId } : {}) }, orderBy: { createdAt: 'asc' } });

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
        teamId = (await createTeam(as('olive'), { name: 'Core' })).id;
        projectId = (await createProject(as('olive'), { teamId, name: 'Specs', keyPrefix: 'SPC' })).id;
        collab = createCollabServer({ allowedOrigins: [ORIGIN], port: 0, debounceMs: 50, maxDebounceMs: 300, sweepMs: 100, upgradesPerIpPerMinute: 10_000 });
        await collab.server.listen();
        url = `ws://127.0.0.1:${collab.server.address.port}`;
        internal = createInternalServer(collab);
        await new Promise<void>((r) => internal.listen(0, '127.0.0.1', r));
        const addr = internal.address();
        mockInternalUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
    });

    afterEach(() => {
        for (const c of clients.splice(0)) c.destroy();
    });

    afterAll(async () => {
        await collab.stop();
        await new Promise<void>((r) => internal.close(() => r()));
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
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        await prisma.$disconnect();
    });

    describe('saving and restoring through the collaboration server', () => {
        it('a save records the live document, named, with who saved it and who edited', async () => {
            const p = await page('Saved page');
            const a = connect('mia', p.id);
            await waitFor(() => a.provider.isSynced, 'synced');
            typeParagraph(a, 'the first draft');
            await stored(p.id, /the first draft/);

            const saved = await savePageVersion(as('max'), p.id, { name: '  Draft   one ' });
            expect(saved.version).toMatchObject({ number: 1 });

            const list = await listPageVersions(as('max'), p.id);
            expect(list.versions).toEqual([
                { id: saved.version.id, number: 1, origin: 'SAVED', name: 'Draft one', createdAt: expect.any(String), createdByUserId: id('max'), contributorIds: [id('mia')] },
            ]);
            expect(list).toMatchObject({ truncated: false, affordances: { save: true, restore: true }, people: { [id('mia')]: 'mia', [id('max')]: 'max' } });
            // Without the work items key, nobody is named.
            expect((await listPageVersions(withoutWork('max'), p.id)).people).toEqual({});

            const content = await getPageVersionContent(as('vic'), p.id, saved.version.id, 'en');
            expect(content).toEqual({
                id: saved.version.id,
                number: 1,
                content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'the first draft' }] }] },
                markdown: 'the first draft\n',
            });
            expect(await markdown('vic', p.id, 'current')).toBe('the first draft\n');

            // The audit names ids, never the name or the text.
            const entries = await auditOf('PAGE_VERSION_SAVED', p.id);
            expect(entries.map((e) => [e.userId, e.metadataJson])).toEqual([[id('max'), expect.objectContaining({ versionId: saved.version.id, versionNumber: 1, named: true })]]);
            expect(JSON.stringify(entries)).not.toMatch(/Draft|first draft/);
        });

        it('a save of a page nobody has open records its stored content, and leaves its time; of an untouched page, the empty page', async () => {
            const p = await page('Closed page');
            await store(p.id, stateOf('stored text'), { now: new Date('2027-01-01T00:00:00Z') });
            const saved = await savePageVersion(as('max'), p.id, {});
            expect(await markdown('max', p.id, saved.version.id)).toBe('stored text\n');
            const list = await listPageVersions(as('max'), p.id);
            expect(list.versions[0]).toMatchObject({ name: null, origin: 'SAVED' });
            expect(list.currentAt).toBe('2027-01-01T00:00:00.000Z');

            const untouched = await page('Untouched');
            const empty = await savePageVersion(as('max'), untouched.id, { name: 'Blank' });
            expect(await markdown('max', untouched.id, empty.version.id)).toBe('');
        });

        it('a restore records what the page held, and the live editor sees the version, which the next store keeps', async () => {
            const p = await page('Restored page');
            const a = connect('mia', p.id);
            await waitFor(() => a.provider.isSynced, 'synced');
            typeParagraph(a, 'version one');
            await stored(p.id, /version one/);
            const one = await savePageVersion(as('max'), p.id, { name: 'One' });
            typeParagraph(a, 'later text');
            await stored(p.id, /later text/);

            const restored = await restorePageVersion(as('max'), p.id, one.version.id);
            expect(restored.version).toEqual(one.version);
            expect(restored.beforeRestoreVersion).toMatchObject({ number: 2 });
            await waitFor(() => paragraphs(a).join('|') === 'version one', 'the live editor');
            expect(await plainText(p.id)).toBe('version one');

            expect(await markdown('max', p.id, restored.beforeRestoreVersion!.id)).toBe('version one\n\nlater text\n');
            const list = await listPageVersions(as('max'), p.id);
            expect(list.versions.map((v) => v.origin)).toEqual(['BEFORE_RESTORE', 'SAVED']);
            expect(list.versions[0]).toMatchObject({ createdByUserId: id('max'), contributorIds: [id('mia')] });

            typeParagraph(a, 'after the restore');
            await stored(p.id, /after the restore/);
            expect(await plainText(p.id)).toBe('version one\nafter the restore');

            const entries = await auditOf('PAGE_VERSION_RESTORED', p.id);
            expect(entries.map((e) => [e.userId, e.metadataJson])).toEqual([
                [id('max'), expect.objectContaining({ versionId: one.version.id, versionNumber: 1, beforeRestoreVersionId: restored.beforeRestoreVersion!.id })],
            ]);
            expect(JSON.stringify(entries)).not.toMatch(/version one|later text/);
        });

        it('an edit that only deletes text moves the time of the page like any other', async () => {
            const p = await page('Deletion');
            // A minute ago: under the ten quiet minutes that keep a version. A
            // calendar date here goes red once that date is past.
            const storedAt = new Date(Date.now() - 60_000);
            await store(p.id, stateOf('kept', 'gone'), { now: storedAt });
            const a = connect('mia', p.id);
            await waitFor(() => a.provider.isSynced, 'synced');
            a.doc.getXmlFragment('default').delete(1, 1);
            await waitFor(async () => (await plainText(p.id)) === 'kept', 'the store of the deletion');
            const { currentAt, versions } = await listPageVersions(as('max'), p.id);
            expect(new Date(currentAt!).getTime()).toBeGreaterThan(storedAt.getTime());
            expect(versions).toEqual([]);
        });

        it('refuses a viewer, an API key, a name too long, an archived project, and another page or workspace', async () => {
            const p = await page('Refusals');
            const v = (await savePageVersion(as('max'), p.id, {})).version;
            const other = await page('Other');
            const key = { ...as('max'), apiKeyId: 'key-1' };
            const refusals = [
                savePageVersion(as('vic'), p.id, {}),
                restorePageVersion(as('vic'), p.id, v.id),
                savePageVersion(key, p.id, {}),
                restorePageVersion(key, p.id, v.id),
                savePageVersion(as('max'), p.id, { name: 'x'.repeat(121) }),
                restorePageVersion(as('max'), other.id, v.id),
                getPageVersionContent(as('max'), other.id, v.id, 'en'),
                listPageVersions(as('otto'), p.id),
                getPageVersionContent(as('otto'), p.id, v.id, 'en'),
            ];
            expect((await Promise.allSettled(refusals)).map((r) => (r.status === 'rejected' ? (r.reason as { status?: number }).status : 'passed'))).toEqual([403, 403, 403, 403, 400, 404, 404, 404, 404]);
            expect((await listPageVersions(as('vic'), p.id)).affordances).toEqual({ save: false, restore: false });
            expect((await listPageVersions(key, p.id)).affordances).toEqual({ save: false, restore: false });

            const closing = (await createProject(as('olive'), { teamId, name: 'Closing', keyPrefix: 'CLO' })).id;
            const inside = await page('Inside', closing);
            const kept = (await savePageVersion(as('max'), inside.id, {})).version;
            await setProjectArchived(as('olive'), closing, true);
            await expect(savePageVersion(as('max'), inside.id, {})).rejects.toMatchObject({ status: 409 });
            await expect(restorePageVersion(as('max'), inside.id, kept.id)).rejects.toMatchObject({ status: 409 });
            // Its versions stay readable.
            expect((await listPageVersions(as('max'), inside.id)).affordances).toEqual({ save: false, restore: false });
        });

        it('without the server nothing is saved or restored: 503', async () => {
            const p = await page('Alone');
            const v = (await savePageVersion(as('max'), p.id, {})).version;
            const running = mockInternalUrl;
            mockInternalUrl = undefined;
            try {
                await expect(savePageVersion(as('max'), p.id, {})).rejects.toMatchObject({ status: 503 });
                await expect(restorePageVersion(as('max'), p.id, v.id)).rejects.toMatchObject({ status: 503 });
            } finally {
                mockInternalUrl = running;
            }
            expect((await listPageVersions(as('max'), p.id)).versions).toHaveLength(1);
        });

        it('when the store fails, a save answers 503 and leaves nothing; a restore is applied, and the next store records what it replaced', async () => {
            const p = await page('Failing store');
            const a = connect('mia', p.id);
            await waitFor(() => a.provider.isSynced, 'synced');
            typeParagraph(a, 'one');
            await stored(p.id, /one/);
            const v = (await savePageVersion(as('max'), p.id, {})).version;
            typeParagraph(a, 'two');
            await stored(p.id, /two/);
            // The database refuses every store of this page for a while.
            const gate = `pm_pv_refuse_${SUITE}`;
            await prisma.$executeRawUnsafe(`CREATE FUNCTION "pm"."${gate}"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."pageId" = '${p.id}' THEN RAISE EXCEPTION 'refused'; END IF; RETURN NEW; END; $$`);
            await prisma.$executeRawUnsafe(`CREATE TRIGGER "${gate}" BEFORE UPDATE ON "pm"."PageContent" FOR EACH ROW EXECUTE FUNCTION "pm"."${gate}"()`);
            let restored: Awaited<ReturnType<typeof restorePageVersion>>;
            try {
                await expect(savePageVersion(as('max'), p.id, { name: 'Lost' })).rejects.toMatchObject({ status: 503 });
                restored = await restorePageVersion(as('max'), p.id, v.id);
            } finally {
                await prisma.$executeRawUnsafe(`DROP TRIGGER "${gate}" ON "pm"."PageContent"`);
                await prisma.$executeRawUnsafe(`DROP FUNCTION "pm"."${gate}"()`);
            }
            expect(restored).toMatchObject({ version: v, beforeRestoreVersion: null });
            await waitFor(() => paragraphs(a).join('|') === 'one', 'the live editor');
            typeParagraph(a, 'three');
            await stored(p.id, /three/);
            const list = await listPageVersions(as('max'), p.id);
            expect(list.versions.map((x) => [x.number, x.origin])).toEqual([[2, 'BEFORE_RESTORE'], [1, 'SAVED']]);
            expect(await markdown('max', p.id, list.versions[0]!.id)).toBe('one\n\ntwo\n');
        });
    });

    describe('what a version names', () => {
        it('is read for the reader each time: a key and a title, or "No access", in their language', async () => {
            const typeId = (await listWorkItemTypes(as('olive')))[0]!.id;
            const item = await createWorkItem(as('olive'), { typeId, projectId, title: 'Secret work' });
            const target = await page('Secret plan');
            const p = await page('Names things');
            await store(
                p.id,
                stateOf({
                    type: 'paragraph',
                    content: [
                        { type: 'personMention', attrs: { id: id('mia') } },
                        { type: 'text', text: ' ' },
                        { type: 'workItemMention', attrs: { id: item.id } },
                        { type: 'text', text: ' ' },
                        { type: 'pageLink', attrs: { id: target.id } },
                    ],
                }),
            );
            const v = (await savePageVersion(as('max'), p.id, {})).version;
            const full = await markdown('max', p.id, v.id);
            expect(full.startsWith('@mia [SPC-1](')).toBe(true);
            expect(full).toContain('/pm/work-items/SPC-1) [Secret plan](');

            await deletePage(as('olive'), target.id);
            const narrowed = (await getPageVersionContent(withoutWork('vic'), p.id, v.id, 'bg')).markdown;
            expect(narrowed).toBe('@Неизвестен човек Няма достъп Няма достъп\n');
            expect((await pageTextLabels('bg')).noAccess).toBe('Няма достъп');

            // Another workspace's reader, given the same ids, resolves none of them.
            const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'workItemMention', attrs: { id: item.id } }, { type: 'personMention', attrs: { id: id('mia') } }, { type: 'pageLink', attrs: { id: p.id } }] }] };
            const across = await runInPmContext(as('otto'), (db) => resolvePageReferences(db, as('otto'), doc));
            expect([across.item(item.id), across.person(id('mia')), across.page(p.id)]).toEqual([null, null, null]);
        });
    });

    describe('a page read out', () => {
        const call = async (name: string, pageId: string, query: string) => {
            mockCtx = as(name);
            const { GET } = await import('@/app/api/t/[tenantSlug]/pm/pages/[pageId]/export/route');
            return GET(new NextRequest(`http://localhost/api/t/${A}/pm/pages/${pageId}/export${query}`), { params: Promise.resolve({ tenantSlug: A, pageId }) } as never);
        };

        it('is a Markdown file under its title, and the print view its document, each recorded without what it says', async () => {
            const hidden = await page('Hidden plan');
            const p = await page('Résumé: "Q3" plan');
            await store(p.id, stateOf('The text', { type: 'paragraph', content: [{ type: 'pageLink', attrs: { id: hidden.id } }] }), { now: new Date('2027-01-01T00:00:00Z') });
            await deletePage(as('olive'), hidden.id);

            const res = await call('vic', p.id, '?format=md');
            expect(res.status).toBe(200);
            expect(Object.fromEntries(['content-type', 'content-disposition', 'cache-control', 'x-content-type-options'].map((h) => [h, res.headers.get(h)]))).toEqual({
                'content-type': 'text/markdown; charset=utf-8',
                'content-disposition': 'attachment; filename="Resume Q3 plan.md"',
                'cache-control': 'no-store',
                'x-content-type-options': 'nosniff',
            });
            expect(await res.text()).toBe('# Résumé: "Q3" plan\n\nThe text\n\nNo access\n');

            const printed = await printPage(as('vic'), p.id);
            expect(printed).toMatchObject({ id: p.id, title: 'Résumé: "Q3" plan', contentUpdatedAt: '2027-01-01T00:00:00.000Z' });
            // The document names the page it links by id alone.
            expect(JSON.stringify(printed.content)).toContain(hidden.id);
            expect(JSON.stringify(printed)).not.toContain('Hidden plan');

            const entries = await auditOf('PAGE_EXPORTED', p.id);
            expect(entries.map((e) => [e.userId, e.metadataJson])).toEqual([
                [id('vic'), expect.objectContaining({ format: 'md' })],
                [id('vic'), expect.objectContaining({ format: 'print' })],
            ]);
            expect(JSON.stringify(entries)).not.toMatch(/Q3|The text/);
        });

        it('of a page never stored is its title alone; another format, page or workspace is refused, and nothing is recorded', async () => {
            const p = await page('Bare');
            expect((await exportPageMarkdown(as('max'), p.id, 'en')).body).toBe('# Bare\n');
            expect((await printPage(as('max'), p.id)).content).toBeNull();
            const recorded = await auditOf('PAGE_EXPORTED');
            expect([(await call('max', p.id, '')).status, (await call('max', p.id, '?format=pdf')).status, (await call('max', 'nope', '?format=md')).status]).toEqual([400, 400, 404]);
            await expect(exportPageMarkdown(as('otto'), p.id, 'en')).rejects.toMatchObject({ status: 404 });
            await expect(printPage(as('otto'), p.id)).rejects.toMatchObject({ status: 404 });
            expect(await auditOf('PAGE_EXPORTED')).toHaveLength(recorded.length);
        });
    });

    describe("the store path's automatic versions", () => {
        const T0 = new Date('2027-01-10T09:00:00Z');
        const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);

        it('records the last session when the next starts, and once an hour while one goes on', async () => {
            const p = await page('Sessions');
            const step = (minutes: number, text: string, who: string) => store(p.id, stateOf(text), { auditFor: [id(who)], contributors: [id(who)], now: at(minutes) });
            await step(0, 'A', 'mia');
            await step(5, 'B', 'mia');
            expect((await listPageVersions(as('max'), p.id)).versions).toEqual([]);
            // Twenty minutes quiet: B, as the first session left it, dated when it was stored.
            expect((await step(25, 'C', 'max')).versions).toEqual([expect.objectContaining({ origin: 'AUTOMATIC', number: 1 })]);
            const [first] = (await listPageVersions(as('max'), p.id)).versions;
            expect(first).toMatchObject({ origin: 'AUTOMATIC', createdAt: at(5).toISOString(), createdByUserId: null, contributorIds: [id('mia')] });
            expect(await markdown('max', p.id, first!.id)).toBe('B\n');
            // The session that began at 25 goes on, a store every few minutes: nothing until an hour after it began.
            for (const minutes of [33, 41, 49, 57, 65, 73, 81]) await step(minutes, `D${minutes}`, 'max');
            expect((await listPageVersions(as('max'), p.id)).versions).toHaveLength(1);
            await step(86, 'F', 'max');
            const list = (await listPageVersions(as('max'), p.id)).versions;
            expect(list).toHaveLength(2);
            expect(list[0]).toMatchObject({ origin: 'AUTOMATIC', number: 2, createdAt: at(86).toISOString(), contributorIds: [id('max')] });
            expect(await markdown('max', p.id, list[0]!.id)).toBe('F\n');
        });
    });

    describe('the table', () => {
        it('is write-once: only the rotations re-wrap the content, and only an automatic version is deleted', async () => {
            const p = await page('Write once');
            const versionId = (await savePageVersion(as('max'), p.id, { name: 'Keep' })).version.id;
            await expect(prisma.$executeRaw`UPDATE "pm"."PageVersion" SET "name" = 'Changed' WHERE "id" = ${versionId}`).rejects.toThrow(/PAGE_VERSION_FROZEN/);
            await expect(prisma.$executeRaw`UPDATE "pm"."PageVersion" SET "contentJson" = 'plain text' WHERE "id" = ${versionId}`).rejects.toThrow(/PAGE_VERSION_FROZEN/);
            await expect(prisma.$executeRaw`DELETE FROM "pm"."PageVersion" WHERE "id" = ${versionId}`).rejects.toThrow(/PAGE_VERSION_KEPT/);
            const [row] = await prisma.$queryRaw<Array<{ contentJson: string }>>`SELECT "contentJson" FROM "pm"."PageVersion" WHERE "id" = ${versionId}`;
            expect(row!.contentJson).toMatch(/^v\d+:/);
            expect(await prisma.$executeRaw`UPDATE "pm"."PageVersion" SET "contentJson" = ${`${row!.contentJson}rewrapped`} WHERE "id" = ${versionId}`).toBe(1);
            // Not with any other column changed beside it.
            await expect(prisma.$executeRaw`UPDATE "pm"."PageVersion" SET "contentJson" = ${row!.contentJson}, "name" = 'x' WHERE "id" = ${versionId}`).rejects.toThrow(/PAGE_VERSION_FROZEN/);

            const other = await page('Automatic');
            await store(other.id, stateOf('one'), { now: new Date('2027-01-01T00:00:00Z') });
            const auto = await store(other.id, stateOf('two'), { now: new Date('2027-01-01T01:00:00Z') });
            expect(await prisma.$executeRaw`DELETE FROM "pm"."PageVersion" WHERE "id" = ${auto.versions[0]!.id}`).toBe(1);

            // The page's purge takes its versions, saved ones too.
            await prisma.$executeRaw`DELETE FROM "pm"."Page" WHERE "id" = ${p.id}`;
            expect(await prisma.pageVersion.count({ where: { pageId: p.id } })).toBe(0);
        });

        it('refuses a name on another origin, a person on an automatic version, and a number twice', async () => {
            const p = await page('Checks');
            const refused = (row: Record<string, unknown>) =>
                prisma.pageVersion
                    .create({ data: { tenantId: A, pageId: p.id, number: 1, origin: 'SAVED', contentJson: '{}', schemaRevision: 2, createdByUserId: id('max'), ...row } as never })
                    .then(() => 'made', (e: Error) => /constraint "?(\w+)|Unique constraint/.exec(e.message)?.[1] ?? 'unique');
            expect([
                await refused({ origin: 'BEFORE_RESTORE', name: 'x' }),
                await refused({ name: '' }),
                await refused({ origin: 'AUTOMATIC' }),
                await refused({ createdByUserId: null }),
                await refused({ number: 0 }),
                await refused({}),
                await refused({}),
            ]).toEqual(['PageVersion_name', 'PageVersion_name', 'PageVersion_creator', 'PageVersion_creator', 'PageVersion_number_positive', 'made', 'unique']);
        });

        it('holds each workspace to its own versions as app_user, which may not update one', async () => {
            const p = await page('Isolated');
            const versionId = (await savePageVersion(as('max'), p.id, {})).version.id;
            const rows = (name: string) => runInPmContext(as(name), (db) => db.pageVersion.findMany({ where: { pageId: p.id }, select: { id: true } }));
            expect(await rows('olive')).toEqual([{ id: versionId }]);
            expect(await rows('otto')).toEqual([]);
            await expect(
                runInPmContext(as('otto'), (db) => db.pageVersion.create({ data: { tenantId: A, pageId: p.id, number: 99, origin: 'SAVED', contentJson: '{}', schemaRevision: 2, createdByUserId: id('otto') } })),
            ).rejects.toThrow();
            expect((await runInPmContext(as('otto'), (db) => db.pageVersion.deleteMany({ where: { id: versionId } }))).count).toBe(0);
            await expect(runInPmContext(as('olive'), (db) => db.pageVersion.updateMany({ where: { id: versionId }, data: { name: 'x' } }))).rejects.toThrow(/permission denied/);
        });
    });

    describe('the compaction', () => {
        it('thins automatic versions by age, keeps saved ones, counts once and leaves nothing for a second run', async () => {
            const p = await page('Compacted');
            const now = new Date();
            // Noon, so the hours below fall on one UTC day whatever the time of the run.
            const noon = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 12);
            const ago = (days: number, hours: number) => new Date(noon - days * 86_400_000 - hours * 3_600_000);
            const automatic = [ago(20, 5), ago(20, 4), ago(20, 3), ago(20, 2), ago(20, 1), ago(3, 0), ago(2, 0)].map((createdAt, i) => ({
                tenantId: A,
                pageId: p.id,
                number: i + 1,
                origin: 'AUTOMATIC' as const,
                contentJson: '{}',
                schemaRevision: 2,
                createdAt,
            }));
            await prisma.pageVersion.createMany({ data: [...automatic, { ...automatic[0]!, number: 8, origin: 'SAVED', name: 'Kept', createdByUserId: id('max'), createdAt: ago(20, 6) }] });

            const first = await runPmPageVersionCompaction({ tenantId: A });
            expect(first.versions).toBeGreaterThanOrEqual(4);
            const left = await prisma.pageVersion.findMany({ where: { pageId: p.id }, orderBy: { number: 'asc' }, select: { number: true } });
            expect(left.map((v) => v.number)).toEqual([5, 6, 7, 8]);
            const entries = await auditOf('PAGE_VERSIONS_COMPACTED');
            expect(entries.map((e) => e.detailsJson)).toEqual([expect.objectContaining({ category: 'data_lifecycle', operation: 'purged', recordCount: first.versions, model: 'PageVersion' })]);

            expect(await runPmPageVersionCompaction({ tenantId: A })).toEqual({ pages: 0, versions: 0 });
            expect(await auditOf('PAGE_VERSIONS_COMPACTED')).toHaveLength(1);
            // However old they grow, the newest automatic version and the saved one stay.
            await compactWorkspacePageVersions(as('olive'), new Date(noon + 200 * 86_400_000));
            const later = await prisma.pageVersion.findMany({ where: { pageId: p.id }, orderBy: { number: 'desc' }, select: { number: true } });
            expect(later.slice(0, 2).map((v) => v.number)).toEqual([8, 7]);
        });
    });

    // Last: it takes workspace B away.
    it('the purge of a deleted workspace takes its saved versions', async () => {
        const p = await createPage(as('otto'), { projectId: null, title: 'Going' });
        await savePageVersion(as('otto'), p.id, { name: 'Kept until then' });
        expect(await prisma.pageVersion.count({ where: { tenantId: B } })).toBe(1);
        await prisma.tenant.update({ where: { id: B }, data: { deletedAt: new Date(0) } });
        await purgeSoftDeletedTenants({ tenantId: B });
        expect(await prisma.pageVersion.count({ where: { tenantId: B } })).toBe(0);
        expect(await prisma.page.count({ where: { tenantId: B } })).toBe(0);
    });
});
