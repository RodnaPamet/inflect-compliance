/**
 * WHAT PLATFORM TELLS THE PM MODULE WHEN A PERSON'S ACCESS CHANGES (Islestone
 * module A25b; Islestone's owner decision 360), against a real Postgres.
 *
 * Each of Platform's own writers publishes one `access` notice for the person
 * on the workspace's channel, after its commit: a role, a custom role, a
 * module role, a deactivation, a removal; and, in every workspace the person
 * is an active member of, a revocation of their sessions. A refused change
 * publishes nothing, a notice carries an id and nothing else, and a Redis that
 * fails never fails the change. What an open page does on the notice is
 * `pm-collab-server.test.ts`.
 *
 * So does a project's archive, delete and restore, for each of its live pages.
 *
 * Redis is a recorder: what a real one does with a publish is F2's suite.
 */
interface Published {
    channel: string;
    message: unknown;
}
const mockPublished: Published[] = [];
let mockRedisFails = false;
jest.mock('@/lib/redis', () => {
    const actual = jest.requireActual('@/lib/redis');
    return {
        ...actual,
        getRedis: () => ({
            pipeline: () => {
                const sent: Published[] = [];
                const pipeline = {
                    publish: (channel: string, message: string) => {
                        sent.push({ channel, message: JSON.parse(message) });
                        return pipeline;
                    },
                    exec: async () => {
                        if (mockRedisFails) throw new Error('redis is down');
                        mockPublished.push(...sent);
                        return [];
                    },
                };
                return pipeline;
            },
        }),
    };
});

import type { PrismaClient, Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import { setMembershipModuleRole } from '@/app-layer/usecases/module-roles';
import { createPage, deletePage } from '@/app-layer/usecases/pm/page';
import { createProject, deleteProject, restoreProject, setProjectArchived } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { revokeOtherSessions, revokeUserSessions } from '@/app-layer/usecases/session-security';
import { deactivateTenantMember, removeTenantMember, updateTenantMemberRole } from '@/app-layer/usecases/tenant-admin';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { pmNoticeChannel } from '@/lib/pm/live/publish';
import { hashForLookup } from '@/lib/security/encryption';
import { revokeSessionById } from '@/lib/security/session-tracker';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(60_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-ac-a-${SUITE}`;
const B = `pm-ac-b-${SUITE}`;
const ORG = `pm-ac-org-${SUITE}`;
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

describeFn("the PM module hears of a person's access change", () => {
    let orgId = '';
    let ownerId = '';
    const userIds: string[] = [];

    const owner = () => makeRequestContext('OWNER', { tenantId: A, tenantSlug: A, userId: ownerId, heldModules: ['PM'] });

    const pmOwner = () => {
        const moduleRoles = { PM: 'OWNER' };
        return makeRequestContext('OWNER', {
            tenantId: A,
            tenantSlug: A,
            userId: ownerId,
            heldModules: ['PM'],
            moduleRoles,
            appPermissions: withModuleRoles(getPermissionsForRole('OWNER'), moduleRoles as never),
        });
    };

    async function member(name: string, role: Role = 'EDITOR', tenants: readonly string[] = [A]): Promise<{ userId: string; membershipId: string }> {
        const email = `pm-ac-${name}-${SUITE}@example.com`;
        const user = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name } });
        userIds.push(user.id);
        const rows = [];
        for (const tenantId of tenants) rows.push(await prisma.tenantMembership.create({ data: { tenantId, userId: user.id, role } }));
        return { userId: user.id, membershipId: rows[0]!.id };
    }

    /** What `act` published, oldest first. */
    async function published(act: () => Promise<unknown>): Promise<Published[]> {
        mockPublished.length = 0;
        await act();
        return [...mockPublished];
    }
    const accessNotice = (tenantId: string, userId: string): Published => ({ channel: pmNoticeChannel(tenantId), message: { kind: 'access', userId } });

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = `${A},${B}`;
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        for (const t of [A, B]) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        ownerId = (await member('owner', 'OWNER')).userId;
    });

    afterEach(() => {
        mockRedisFails = false;
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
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

    it('a changed role, a deactivation and a removal each say whose access changed, and only that', async () => {
        const nina = await member('nina');
        expect(await published(() => updateTenantMemberRole(owner(), { membershipId: nina.membershipId, role: 'READER' }))).toEqual([accessNotice(A, nina.userId)]);
        expect(await published(() => deactivateTenantMember(owner(), { membershipId: nina.membershipId }))).toEqual([accessNotice(A, nina.userId)]);
        const rob = await member('rob');
        const notices = await published(() => removeTenantMember(owner(), { membershipId: rob.membershipId }));
        expect(notices).toContainEqual(accessNotice(A, rob.userId));
    });

    it('a module role says so when it changed, and nothing when it did not', async () => {
        const mel = await member('mel');
        const set = (version: number | null) => setMembershipModuleRole(owner(), mel.membershipId, { module: 'PM', role: 'VIEWER', version });
        let version: number | null = null;
        expect(await published(async () => ({ version } = await set(null)))).toEqual([accessNotice(A, mel.userId)]);
        expect(await published(() => set(version))).toEqual([]);
    });

    it('a refused change says nothing', async () => {
        const gus = await member('gus');
        const reader = makeRequestContext('READER', { tenantId: A, tenantSlug: A, userId: gus.userId, heldModules: ['PM'] });
        expect(
            await published(async () => {
                await expect(updateTenantMemberRole(reader, { membershipId: gus.membershipId, role: 'ADMIN' })).rejects.toThrow();
            }),
        ).toEqual([]);
    });

    it('a revoked session is said in every workspace the person is an active member of', async () => {
        const ada = await member('ada', 'EDITOR', [A, B]);
        const both = [accessNotice(A, ada.userId), accessNotice(B, ada.userId)];
        const byChannel = (list: Published[]) => [...list].sort((x, y) => x.channel.localeCompare(y.channel));
        expect(byChannel(await published(() => revokeUserSessions(owner(), ada.userId)))).toEqual(byChannel(both));

        const sessionId = randomUUID();
        await prisma.userSession.create({ data: { sessionId, userId: ada.userId, tenantId: A, expiresAt: new Date(Date.now() + 3_600_000) } });
        expect(byChannel(await published(() => revokeSessionById({ sessionId, reason: 'test' })))).toEqual(byChannel(both));
        // Already revoked: nothing changed.
        expect(await published(() => revokeSessionById({ sessionId, reason: 'test' }))).toEqual([]);

        const self = makeRequestContext('EDITOR', { tenantId: A, tenantSlug: A, userId: ada.userId, heldModules: ['PM'] });
        expect(byChannel(await published(() => revokeOtherSessions(self, null)))).toEqual(byChannel(both));

        await prisma.tenantMembership.updateMany({ where: { tenantId: B, userId: ada.userId }, data: { status: 'DEACTIVATED' } });
        expect(await published(() => revokeUserSessions(owner(), ada.userId))).toEqual([accessNotice(A, ada.userId)]);
    });

    it("archiving, unarchiving, deleting and restoring a project each re-check its live pages, and no other page", async () => {
        const as = pmOwner();
        const teamId = (await createTeam(as, { name: 'Core' })).id;
        const projectId = (await createProject(as, { teamId, name: 'Specs', keyPrefix: 'SPC' })).id;
        const live = await createPage(as, { projectId, title: 'Live' });
        const gone = await createPage(as, { projectId, title: 'Gone' });
        await deletePage(as, gone.id);
        await createPage(as, { projectId: null, title: 'The workspace' });
        const scopes = async (act: () => Promise<unknown>) =>
            (await published(act)).filter((n) => (n.message as { kind: string }).kind === 'page');
        const expected = [{ channel: pmNoticeChannel(A), message: { kind: 'page', op: 'scope', pageId: live.id, projectId } }];
        expect(await scopes(() => setProjectArchived(as, projectId, true))).toEqual(expected);
        expect(await scopes(() => setProjectArchived(as, projectId, true))).toEqual([]);
        expect(await scopes(() => setProjectArchived(as, projectId, false))).toEqual(expected);
        expect(await scopes(() => deleteProject(as, projectId))).toEqual(expected);
        expect(await scopes(() => restoreProject(as, projectId))).toEqual(expected);
    });

    it('Redis failing never fails the change', async () => {
        const ivo = await member('ivo');
        mockRedisFails = true;
        await updateTenantMemberRole(owner(), { membershipId: ivo.membershipId, role: 'READER' });
        expect((await prisma.tenantMembership.findUniqueOrThrow({ where: { id: ivo.membershipId } })).role).toBe('READER');
    });
});
