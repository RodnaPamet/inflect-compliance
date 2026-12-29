/**
 * What the PM collaboration server asks of the database (Islestone module
 * A25a), against a real one, without the server itself:
 *
 *   - the token route's usecase: `write` for an editor of a writable page,
 *     `read` for a viewer and in an archived project, 404 for a page the
 *     caller cannot read and for another workspace's, 401 without a session,
 *     403 for an API key;
 *   - `authorizeCollaboration`, asked again on every connection, refresh and
 *     notice: a revoked, expired or outdated session, a workspace that gave
 *     PM up, a removed or deactivated member, a role without the page
 *     permission, a deleted page and a page of a deleted project are each
 *     refused, and a narrowed role or an archived project read only;
 *   - the store: the state and its projections encrypted at rest, a state
 *     that does not project keeps the stored projections, one `PAGE_EDITED`
 *     per person asked for that never carries the text, nothing written for
 *     another workspace's page or a workspace without PM;
 *   - the stored projection a reader gets while the editor cannot be reached.
 *
 * Islestone's `tests/integration/collaboration.test.ts` and
 * `collab-access-loss.test.ts` (sub-phase 4.1b, same licensor), the parts
 * that need no socket; the rest is `pm-collab-server.test.ts`.
 */
import type { PrismaClient, Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import * as Y from 'yjs';

import { createPage, deletePage } from '@/app-layer/usecases/pm/page';
import {
    authorizeCollaboration,
    authorizeServerWrite,
    getStoredPageContent,
    loadPageContentState,
    mintCollaborationToken,
} from '@/app-layer/usecases/pm/page-collaboration';
import { storePageContent } from '@/app-layer/usecases/pm/page-content-store';
import { createProject, deleteProject, restoreProject, setProjectArchived } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { verifyCollabToken, type CollabTokenClaims } from '@/lib/pm/collab/token';
import { replaceDocContent } from '@/lib/pm/pages/projection';
import { PAGE_SCHEMA_REVISION } from '@/lib/pm/pages/schema';
import { hashForLookup } from '@/lib/security/encryption';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { withoutModuleRole } from '../helpers/pm-no-module-role';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-co-a-${SUITE}`;
const B = `pm-co-b-${SUITE}`;
const ORG = `pm-co-org-${SUITE}`;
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
    const email = `pm-co-${name}-${SUITE}@example.com`;
    const user = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name } });
    await prisma.tenantMembership.create({ data: { tenantId, userId: user.id, role } });
    await prisma.tenantModuleRole.create({ data: { tenantId, userId: user.id, module: 'PM', role: pmRole } });
    const sessionId = randomUUID();
    await prisma.userSession.create({ data: { sessionId, userId: user.id, tenantId, expiresAt: new Date(Date.now() + 3_600_000) } });
    people[name] = { userId: user.id, tenantId, role, pmRole, session: { userSessionId: sessionId, sessionVersion: 0 } };
    return people[name]!;
}

const status = (p: Promise<unknown>) => p.then(() => 200, (e: { status?: number }) => e.status ?? 500);
const mint = (name: string, pageId: string) => mintCollaborationToken(as(name), pageId, people[name]!.session);

/** What a token minted for `name` would claim. */
function claims(name: string, pageId: string, over: Partial<CollabTokenClaims> = {}): CollabTokenClaims {
    const p = people[name]!;
    return { tenantId: p.tenantId, pageId, userId: p.userId, ...p.session, access: 'write', issuedAt: Date.now(), ...over };
}

/** An encoded Yjs state holding one paragraph. */
function stateOf(text: string): Uint8Array {
    const doc = new Y.Doc();
    if (!replaceDocContent(doc, { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] })) throw new Error('the fixture does not project');
    return Y.encodeStateAsUpdate(doc);
}

describeFn('collaboration on a PM page: tokens, access and the store', () => {
    let projectId = '';

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = `${A},${B}`;
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        for (const t of [A, B]) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        await person('olive', A, 'OWNER', 'OWNER');
        await person('max', A, 'EDITOR', 'MEMBER');
        await person('vic', A, 'READER', 'VIEWER');
        await person('otto', B, 'OWNER', 'OWNER');
        const teamId = (await createTeam(as('olive'), { name: 'Core' })).id;
        projectId = (await createProject(as('olive'), { teamId, name: 'Specs', keyPrefix: 'SPC' })).id;
    });

    afterAll(async () => {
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

    const page = (title: string, inProject: string | null = null) => createPage(as('olive'), { projectId: inProject, title });

    describe('the token', () => {
        it('is `write` for an editor and `read` for a viewer, and names the session, the page and the workspace', async () => {
            const p = await page('Token page');
            const minted = await mint('max', p.id);
            expect(minted).toMatchObject({ access: 'write', documentName: `${A}/page/${p.id}`, expiresInMs: 60_000, refreshInMs: 45_000 });
            expect(verifyCollabToken(minted.token)).toMatchObject({
                ok: true,
                claims: { tenantId: A, pageId: p.id, userId: people.max!.userId, ...people.max!.session, access: 'write' },
            });
            expect((await mint('vic', p.id)).access).toBe('read');
        });

        it("is a 404 for another workspace's page, a 401 without a session, and never an API key's", async () => {
            const p = await page('Not theirs');
            expect(await status(mint('otto', p.id))).toBe(404);
            expect(await status(mintCollaborationToken(as('max'), p.id, null))).toBe(401);
            expect(await status(mintCollaborationToken({ ...as('max'), apiKeyId: 'key-1' }, p.id, people.max!.session))).toBe(403);
        });

        it('is refused without PM, and without the page permission', async () => {
            const p = await page('No key');
            const withoutPm = makeRequestContext('OWNER', { ...as('olive'), heldModules: [], moduleRoles: {} });
            // A module the workspace does not hold is absent, not forbidden.
            expect(await status(mintCollaborationToken(withoutPm, p.id, people.olive!.session))).toBe(404);
            const guest = { ...as('max'), appPermissions: withModuleRoles(getPermissionsForRole('EDITOR'), { PM: 'GUEST' } as never), moduleRoles: { PM: 'GUEST' } };
            expect(await status(mintCollaborationToken(guest as never, p.id, people.max!.session))).toBe(403);
        });

        it('is `read` in an archived project', async () => {
            const p = await page('In a project', projectId);
            expect((await mint('max', p.id)).access).toBe('write');
            await setProjectArchived(as('olive'), projectId, true);
            try {
                expect((await mint('max', p.id)).access).toBe('read');
            } finally {
                await setProjectArchived(as('olive'), projectId, false);
            }
        });
    });

    describe('may this person still hold the connection?', () => {
        it('an editor writes, under their own name, and never past what the token says', async () => {
            const p = await page('Open');
            expect(await authorizeCollaboration(claims('max', p.id))).toEqual({ ok: true, access: 'write', displayName: 'max' });
            expect(await authorizeCollaboration(claims('max', p.id, { access: 'read' }))).toMatchObject({ ok: true, access: 'read' });
            expect(await authorizeCollaboration(claims('vic', p.id))).toMatchObject({ ok: true, access: 'read' });
        });

        it("a session that is revoked, expired, outdated, unknown or another person's is refused", async () => {
            const p = await page('Sessions');
            const s = await person('sam', A, 'EDITOR', 'MEMBER');
            const where = { sessionId: s.session.userSessionId };
            expect(await authorizeCollaboration(claims('sam', p.id))).toMatchObject({ ok: true });
            const refused = { ok: false, reason: 'SESSION' };
            await prisma.userSession.update({ where, data: { revokedAt: new Date() } });
            expect(await authorizeCollaboration(claims('sam', p.id))).toEqual(refused);
            await prisma.userSession.update({ where, data: { revokedAt: null, expiresAt: new Date(Date.now() - 1_000) } });
            expect(await authorizeCollaboration(claims('sam', p.id))).toEqual(refused);
            await prisma.userSession.update({ where, data: { expiresAt: new Date(Date.now() + 3_600_000) } });
            await prisma.user.update({ where: { id: s.userId }, data: { sessionVersion: { increment: 1 } } });
            expect(await authorizeCollaboration(claims('sam', p.id))).toEqual(refused);
            expect(await authorizeCollaboration(claims('max', p.id, { userSessionId: randomUUID() }))).toEqual(refused);
            expect(await authorizeCollaboration(claims('max', p.id, { userSessionId: people.olive!.session.userSessionId }))).toEqual(refused);
        });

        it('a narrowed role reads only; a role without pages, a deactivated and a removed member are refused', async () => {
            const p = await page('Roles');
            const n = await person('nina', A, 'EDITOR', 'MEMBER');
            const membership = { tenantId_userId: { tenantId: A, userId: n.userId } };
            const role = (pmRole: string) => prisma.tenantModuleRole.updateMany({ where: { tenantId: A, userId: n.userId, module: 'PM' }, data: { role: pmRole } });
            expect(await authorizeCollaboration(claims('nina', p.id))).toMatchObject({ ok: true, access: 'write' });
            await role('VIEWER');
            expect(await authorizeCollaboration(claims('nina', p.id))).toMatchObject({ ok: true, access: 'read' });
            expect(await authorizeServerWrite({ tenantId: A, userId: n.userId, pageId: p.id })).toBeNull();
            expect(await withoutModuleRole(prisma, A, n.userId, () => authorizeCollaboration(claims('nina', p.id)))).toEqual({ ok: false, reason: 'MEMBERSHIP' });
            await role('MEMBER');
            await prisma.tenantMembership.update({ where: membership, data: { status: 'DEACTIVATED' } });
            expect(await authorizeCollaboration(claims('nina', p.id))).toEqual({ ok: false, reason: 'MEMBERSHIP' });
            await prisma.tenantModuleRole.deleteMany({ where: { tenantId: A, userId: n.userId } });
            await prisma.tenantMembership.delete({ where: membership });
            expect(await authorizeCollaboration(claims('nina', p.id))).toEqual({ ok: false, reason: 'MEMBERSHIP' });
        });

        it('a workspace that gave PM up is refused, stores nothing, and never loads as an empty page', async () => {
            const p = await page('Withdrawn');
            await storePageContent({ tenantId: A, pageId: p.id, state: stateOf('kept'), auditFor: [] });
            process.env.MODULE_PREVIEW_PM_TENANTS = B;
            const grant = { where: { organizationId: orgId, module: 'PM' as const } };
            await prisma.organizationModuleGrant.deleteMany(grant);
            try {
                expect(await authorizeCollaboration(claims('max', p.id))).toMatchObject({ ok: false });
                expect(await authorizeServerWrite({ tenantId: A, userId: people.max!.userId, pageId: p.id })).toBeNull();
                expect((await storePageContent({ tenantId: A, pageId: p.id, state: stateOf('after'), auditFor: [people.max!.userId] })).stored).toBe(false);
                await expect(loadPageContentState(A, p.id)).rejects.toThrow('Page not found');
            } finally {
                process.env.MODULE_PREVIEW_PM_TENANTS = `${A},${B}`;
                await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
            }
            expect((await getStoredPageContent(as('max'), p.id)).content).toMatchObject({ content: [{ content: [{ text: 'kept' }] }] });
        });

        it("a deleted page, a deleted project's page and another workspace's are refused; an archived project's reads", async () => {
            const gone = await page('Gone');
            await deletePage(as('olive'), gone.id);
            const refused = { ok: false, reason: 'PAGE' };
            expect(await authorizeCollaboration(claims('max', gone.id))).toEqual(refused);
            expect(await authorizeCollaboration(claims('otto', (await page('Ours')).id))).toEqual(refused);

            const p = await page('Its project', projectId);
            await setProjectArchived(as('olive'), projectId, true);
            expect(await authorizeCollaboration(claims('max', p.id))).toMatchObject({ ok: true, access: 'read' });
            expect(await authorizeServerWrite({ tenantId: A, userId: people.max!.userId, pageId: p.id })).toBeNull();
            await setProjectArchived(as('olive'), projectId, false);
            expect(await authorizeServerWrite({ tenantId: A, userId: people.max!.userId, pageId: p.id })).toMatchObject({ ctx: { userId: people.max!.userId, tenantId: A }, kind: 'TEXT' });
            await deleteProject(as('olive'), projectId);
            expect(await authorizeCollaboration(claims('max', p.id))).toEqual(refused);
            await restoreProject(as('olive'), projectId);
            expect(await authorizeCollaboration(claims('max', p.id))).toMatchObject({ ok: true, access: 'write' });
        });
    });

    describe('the store', () => {
        const raw = async (pageId: string) =>
            (await prisma.$queryRaw<Array<{ yjsState: string | null; contentJson: string | null; plainText: string | null; stateBytes: number; schemaRevision: number | null }>>`
                SELECT "yjsState", "contentJson", "plainText", "stateBytes", "schemaRevision" FROM "pm"."PageContent" WHERE "pageId" = ${pageId}`)[0]!;

        it('writes the state and its projections encrypted, stamps the page, and one entry per person that never says what they wrote', async () => {
            const p = await page('Stored');
            expect(await loadPageContentState(A, p.id)).toEqual({ state: null, stateBytes: 0, kind: 'TEXT' });
            expect(await getStoredPageContent(as('vic'), p.id)).toEqual({ content: null, contentUpdatedAt: null });

            const state = stateOf('the secret plan');
            const at = new Date('2026-12-20T10:00:00Z');
            const { max, olive } = people as Record<string, Person>;
            const out = await storePageContent({ tenantId: A, pageId: p.id, state, auditFor: [max!.userId, olive!.userId, max!.userId], now: at });
            expect(out).toEqual({ stored: true, projected: true, drops: { nodes: 0, marks: 0, attributes: 0, links: 0 }, versions: [] });

            const row = await raw(p.id);
            const plain = ['secret plan', Buffer.from(state).toString('base64')];
            expect([row.yjsState, row.contentJson, row.plainText].filter((value) => !/^v[12]:/.test(value ?? '') || plain.some((p) => value!.includes(p)))).toEqual([]);
            expect(row).toMatchObject({ stateBytes: state.byteLength, schemaRevision: PAGE_SCHEMA_REVISION });

            const loaded = await loadPageContentState(A, p.id);
            expect(Buffer.from(loaded.state!).equals(Buffer.from(state))).toBe(true);
            expect(await getStoredPageContent(as('vic'), p.id)).toEqual({
                content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'the secret plan' }] }] },
                contentUpdatedAt: at.toISOString(),
            });

            const entries = await prisma.auditLog.findMany({ where: { tenantId: A, action: 'PAGE_EDITED', entityId: p.id } });
            expect(entries.map((e) => e.userId).sort()).toEqual([max!.userId, olive!.userId].sort());
            expect(JSON.stringify(entries)).not.toContain('secret plan');
        });

        it('keeps the stored projections when a state does not project, and never stores the refused document', async () => {
            const p = await page('Refused');
            await storePageContent({ tenantId: A, pageId: p.id, state: stateOf('good'), auditFor: [] });
            const before = await raw(p.id);
            const doc = new Y.Doc();
            // A table row outside a table: a structure the schema refuses.
            doc.getXmlFragment('default').insert(0, [new Y.XmlElement('tableRow')]);
            const out = await storePageContent({ tenantId: A, pageId: p.id, state: Y.encodeStateAsUpdate(doc), auditFor: [] });
            expect(out).toMatchObject({ stored: true, projected: false });
            const after = await raw(p.id);
            expect({ json: after.contentJson, text: after.plainText }).toEqual({ json: before.contentJson, text: before.plainText });
            expect(after.yjsState).not.toBe(before.yjsState);
        });

        it("names a person who has left in the system user's entry, and never writes another workspace's page", async () => {
            const p = await page('Left');
            const l = await person('leo', A, 'EDITOR', 'MEMBER');
            await prisma.tenantModuleRole.deleteMany({ where: { tenantId: A, userId: l.userId } });
            await prisma.tenantMembership.delete({ where: { tenantId_userId: { tenantId: A, userId: l.userId } } });
            await storePageContent({ tenantId: A, pageId: p.id, state: stateOf('x'), auditFor: [l.userId] });
            const [entry] = await prisma.auditLog.findMany({ where: { tenantId: A, action: 'PAGE_EDITED', entityId: p.id } });
            expect(entry!.userId).not.toBe(l.userId);
            expect(JSON.stringify(entry)).toContain(l.userId);

            expect((await storePageContent({ tenantId: B, pageId: p.id, state: stateOf('theirs'), auditFor: [] })).stored).toBe(false);
            expect(await status(getStoredPageContent(as('otto'), p.id))).toBe(404);
            expect((await getStoredPageContent(as('max'), p.id)).content).toMatchObject({ content: [{ content: [{ text: 'x' }] }] });
        });
    });
});
