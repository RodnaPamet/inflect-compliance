/**
 * The tenant purge walks the Islestone module's `pm` schema as well as
 * `public` (owner decision 808; the module map, P8).
 *
 * The suite makes two tables of its own for the run, in `pm`, so it holds
 * whatever tables the module has: a parent keyed to `public."Tenant"` and a child that references both the
 * parent and a `public."TenantMembership"`, each with NO ACTION keys. So the
 * purge must find the `pm` tables in the catalogue, order them with the
 * `public` ones (the child before both of its parents), and delete one
 * workspace's rows while leaving another's.
 */
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'crypto';

import { DB_URL, DB_AVAILABLE } from './db-helper';
import { createTenantWithDek } from '@/lib/security/tenant-key-manager';
import { purgeSoftDeletedTenants, purgeTableKey, quotedPurgeTable } from '@/app-layer/usecases/tenant-purge';
import { __resetAuditStreamForTests } from '@/app-layer/events/audit-stream';
import { prisma as appPrisma } from '@/lib/prisma';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: DB_URL }), transactionOptions: TENANT_TX_OPTIONS });
const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(180_000);

const SUITE = randomUUID().slice(0, 8);
const PURGED = `pmpurge-p-${SUITE}`;
const KEPT = `pmpurge-k-${SUITE}`;
const PARENT = `PurgeProbeParent_${SUITE}`;
const CHILD = `PurgeProbeChild_${SUITE}`;
const users: string[] = [];

const count = async (table: string, tenantId: string) =>
    ((await prisma.$queryRawUnsafe(`SELECT count(*)::int AS n FROM "pm"."${table}" WHERE "tenantId" = $1`, tenantId)) as Array<{ n: number }>)[0].n;

async function seed(tenantId: string) {
    await createTenantWithDek({ id: tenantId, name: tenantId, slug: tenantId });
    const email = `pmpurge-${tenantId}@example.com`;
    const user = await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } });
    users.push(user.id);
    const membership = await prisma.tenantMembership.create({ data: { tenantId, userId: user.id, role: 'OWNER' } });
    await prisma.$executeRawUnsafe(`INSERT INTO "pm"."${PARENT}" ("id", "tenantId") VALUES ($1, $2)`, `parent-${tenantId}`, tenantId);
    await prisma.$executeRawUnsafe(
        `INSERT INTO "pm"."${CHILD}" ("id", "tenantId", "parentId", "membershipId") VALUES ($1, $2, $3, $4)`,
        `child-${tenantId}`,
        tenantId,
        `parent-${tenantId}`,
        membership.id,
    );
}

describe('purge table keys', () => {
    it('keeps public tables bare and qualifies a module schema', () => {
        expect(purgeTableKey('public', 'Risk')).toBe('Risk');
        expect(purgeTableKey('pm', 'WorkItem')).toBe('pm.WorkItem');
        expect(quotedPurgeTable('Risk')).toBe('"Risk"');
        expect(quotedPurgeTable('pm.WorkItem')).toBe('"pm"."WorkItem"');
    });
});

describeFn('the tenant purge and the pm schema (real DB)', () => {
    beforeAll(async () => {
        await prisma.$executeRawUnsafe(
            `CREATE TABLE "pm"."${PARENT}" ("id" TEXT PRIMARY KEY, "tenantId" TEXT NOT NULL REFERENCES "public"."Tenant"("id"))`,
        );
        await prisma.$executeRawUnsafe(
            `CREATE TABLE "pm"."${CHILD}" ("id" TEXT PRIMARY KEY, "tenantId" TEXT NOT NULL REFERENCES "public"."Tenant"("id"),
               "parentId" TEXT NOT NULL REFERENCES "pm"."${PARENT}"("id"),
               "membershipId" TEXT NOT NULL REFERENCES "public"."TenantMembership"("id"))`,
        );
        await seed(PURGED);
        await seed(KEPT);
        await prisma.tenant.update({ where: { id: PURGED }, data: { deletedAt: new Date() } });
    });

    afterAll(async () => {
        await prisma.$executeRawUnsafe(`DROP TABLE IF EXISTS "pm"."${CHILD}"`);
        await prisma.$executeRawUnsafe(`DROP TABLE IF EXISTS "pm"."${PARENT}"`);
        await prisma.tenant.updateMany({ where: { id: { in: [PURGED, KEPT] } }, data: { deletedAt: new Date() } });
        await deleteAuditRowsForTenants(prisma, [PURGED, KEPT]).catch(() => {});
        await prisma.tenantMembership.deleteMany({ where: { tenantId: { in: [PURGED, KEPT] } } });
        await prisma.tenant.deleteMany({ where: { id: { in: [PURGED, KEPT] } } });
        await deleteAuditRowsForUsers(prisma, users).catch(() => {});
        await prisma.user.deleteMany({ where: { id: { in: users } } });
        await appPrisma.$disconnect();
        await prisma.$disconnect();
        __resetAuditStreamForTests();
    });

    it('a dry run counts the pm rows and deletes nothing', async () => {
        const [result] = await purgeSoftDeletedTenants({ tenantId: PURGED, dryRun: true });
        expect(result.deleted[`pm.${PARENT}`]).toBe(1);
        expect(result.deleted[`pm.${CHILD}`]).toBe(1);
        expect(await count(CHILD, PURGED)).toBe(1);
    });

    it("deletes the workspace's pm rows, children before their parents in either schema, and leaves another's", async () => {
        const [result] = await purgeSoftDeletedTenants({ tenantId: PURGED });
        expect(result.deleted[`pm.${CHILD}`]).toBe(1);
        expect(result.deleted[`pm.${PARENT}`]).toBe(1);
        expect(await count(CHILD, PURGED)).toBe(0);
        expect(await count(PARENT, PURGED)).toBe(0);
        expect(await prisma.tenantMembership.count({ where: { tenantId: PURGED } })).toBe(0);
        expect(await count(CHILD, KEPT)).toBe(1);
        expect(await count(PARENT, KEPT)).toBe(1);
    });
});
