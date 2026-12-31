/**
 * Member removal runs each module's hook inside its own transaction (P8; the
 * Islestone module map, section 3, "Reaching Platform tables").
 *
 * The module has no tables yet, so this suite makes one in `pm` for the run:
 * an assignee column keyed to `public."TenantMembership"("tenantId",
 * "userId")` with NO ACTION, the shape Islestone's RESTRICT keys take. A row
 * naming the member refuses the membership's delete, so `removeTenantMember`
 * succeeds only because the hook clears it first, in the same transaction,
 * and a hook that throws leaves the membership as it was.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import type { MemberRemovalHook } from '@/app-layer/usecases/member-removal-hooks';

const probe: { hook: MemberRemovalHook | null } = { hook: null };
jest.mock('@/app-layer/usecases/member-removal-hooks', () => {
    const actual = jest.requireActual('@/app-layer/usecases/member-removal-hooks');
    return {
        ...actual,
        runMemberRemovalHooks: (db: unknown, ctx: unknown, member: unknown) =>
            actual.runMemberRemovalHooks(db, ctx, member, probe.hook ? [probe.hook] : []),
        runAfterMemberRemoved: (ctx: unknown, member: unknown, left: unknown) => actual.runAfterMemberRemoved(ctx, member, left, probe.hook ? [probe.hook] : []),
    };
});

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { removeTenantMember } from '@/app-layer/usecases/tenant-admin';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const T = `rmhook-${SUITE}`;
const TABLE = `RemovalProbe_${SUITE}`;
const users: Record<string, string> = {};
const memberships: Record<string, string> = {};

const member = async (key: string, role: Role) => {
    const email = `rmhook-${key}-${SUITE}@example.com`;
    users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
    memberships[key] = (await prisma.tenantMembership.create({ data: { tenantId: T, userId: users[key], role } })).id;
};
const assigned = async (key: string) =>
    ((await prisma.$queryRawUnsafe(`SELECT count(*)::int AS n FROM "pm"."${TABLE}" WHERE "assigneeUserId" = $1`, users[key])) as Array<{ n: number }>)[0].n;
const admin = () => makeRequestContext('OWNER', { tenantId: T, userId: users.owner, role: 'OWNER' });

/** The rows that name the member held before the membership, and cleared after it. */
const clearingHook: MemberRemovalHook = {
    rowsNaming: async (db, _ctx, m, lock) =>
        ((await db.$queryRawUnsafe(`SELECT "id" FROM "pm"."${TABLE}" WHERE "tenantId" = $1 AND "assigneeUserId" = $2${lock ? ' FOR UPDATE' : ''}`, m.tenantId, m.userId)) as Array<{ id: string }>).map((r) => r.id),
    afterMembershipLock: async (db, _ctx, m) => {
        await db.$executeRawUnsafe(`UPDATE "pm"."${TABLE}" SET "assigneeUserId" = NULL WHERE "tenantId" = $1 AND "assigneeUserId" = $2`, m.tenantId, m.userId);
    },
};

describeFn('member removal and module hooks (real DB)', () => {
    beforeAll(async () => {
        await prisma.tenant.create({ data: { id: T, name: T, slug: T } });
        await member('owner', 'OWNER');
        await member('a', 'EDITOR');
        await member('b', 'EDITOR');
        await prisma.$executeRawUnsafe(
            `CREATE TABLE "pm"."${TABLE}" ("id" TEXT PRIMARY KEY, "tenantId" TEXT NOT NULL, "assigneeUserId" TEXT,
               FOREIGN KEY ("tenantId", "assigneeUserId") REFERENCES "public"."TenantMembership"("tenantId", "userId"))`,
        );
        await prisma.$executeRawUnsafe(`GRANT SELECT, UPDATE ON "pm"."${TABLE}" TO app_user`);
        for (const key of ['a', 'b']) {
            await prisma.$executeRawUnsafe(`INSERT INTO "pm"."${TABLE}" VALUES ($1, $2, $3)`, `item-${key}`, T, users[key]);
        }
    });

    afterAll(async () => {
        await prisma.$executeRawUnsafe(`DROP TABLE IF EXISTS "pm"."${TABLE}"`);
        await deleteAuditRowsForTenants(prisma, [T]);
        await prisma.tenant.updateMany({ where: { id: T }, data: { deletedAt: new Date() } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: T } });
        await prisma.tenant.deleteMany({ where: { id: T } });
        await deleteAuditRowsForUsers(prisma, Object.values(users));
        await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
        await prisma.$disconnect();
    });

    it('with no hook, a module row naming the member refuses the removal, and nothing changes', async () => {
        probe.hook = null;
        await expect(removeTenantMember(admin(), { membershipId: memberships.a })).rejects.toThrow();
        expect(await prisma.tenantMembership.count({ where: { id: memberships.a } })).toBe(1);
        expect(await assigned('a')).toBe(1);
    });

    it("a hook that throws rolls the whole removal back, its own writes included", async () => {
        probe.hook = {
            ...clearingHook,
            afterMembershipLock: async (...args) => {
                await clearingHook.afterMembershipLock!(...args);
                throw new Error('module refused');
            },
        };
        await expect(removeTenantMember(admin(), { membershipId: memberships.a })).rejects.toThrow('module refused');
        expect(await prisma.tenantMembership.count({ where: { id: memberships.a } })).toBe(1);
        expect(await assigned('a')).toBe(1);
    });

    it("the module's hook clears the rows naming the member in the removal's transaction, and no one else's", async () => {
        probe.hook = clearingHook;
        await removeTenantMember(admin(), { membershipId: memberships.a });
        expect(await prisma.tenantMembership.count({ where: { id: memberships.a } })).toBe(0);
        expect(await assigned('a')).toBe(0);
        expect(await assigned('b')).toBe(1);
        expect(await prisma.auditLog.count({ where: { tenantId: T, action: 'MEMBER_REMOVED', entityId: memberships.a } })).toBe(1);
    });

    it("what a module tells others comes after the commit, and its failure leaves the member removed (A35c)", async () => {
        let left = -1;
        probe.hook = {
            ...clearingHook,
            afterCommit: async (_ctx, m) => {
                left = await prisma.tenantMembership.count({ where: { id: m.membershipId } });
                throw new Error('nobody could be told');
            },
        };
        await expect(removeTenantMember(admin(), { membershipId: memberships.b })).resolves.toMatchObject({ userId: users.b });
        expect(left).toBe(0);
        expect(await prisma.tenantMembership.count({ where: { id: memberships.b } })).toBe(0);
    });
});
