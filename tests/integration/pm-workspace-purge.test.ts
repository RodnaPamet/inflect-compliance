/**
 * A deleted workspace's projects are really gone (Islestone module H8; the
 * Platform's purge, #2747; owner decision 808).
 *
 * The purge's own suite walks two tables made for it, and each area tests the
 * tables it added. This one fills the whole module, with the workspace the canary
 * is asked about, and reads the module's tables from the database's catalogue: a
 * table that nobody thought of is asked too.
 *
 * The `workspace-purge` VM check says the same of production, where nobody else
 * can look. Its statements are lifted out of `deploy/vm-check/remote.sh` and must
 * name every filled table before the purge and none after it.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';

import { purgeSoftDeletedTenants, TENANT_PURGE_RETAINED } from '@/app-layer/usecases/tenant-purge';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';
import { prisma as appPrisma } from '@/lib/prisma';

import { CANARY_RECORDS } from '../helpers/pm-canary-records';
import { PmCanaryWorld } from '../helpers/pm-canary-world';
import { REPO_ROOT } from '../helpers/repo-files';
import { DB_AVAILABLE, DB_URL } from './db-helper';

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: DB_URL }), transactionOptions: TENANT_TX_OPTIONS });
const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(600_000);

/** The check's two statements: deleted workspaces counted, and what they still hold. */
const [COUNTED, HELD] = readFileSync(path.join(REPO_ROOT, 'deploy/vm-check/remote.sh'), 'utf8')
    .split("<<'SQL'")
    .map((part) => part.split(/^SQL$/m)[0]!)
    .find((sql) => sql.includes('rows_left'))!
    .split(/;\s*$/m) as [string, string];

describeFn('purging a workspace that used the whole module', () => {
    const w = new PmCanaryWorld(prisma);

    beforeAll(() => w.build());
    afterAll(async () => {
        await w.end();
        await appPrisma.$disconnect();
        await prisma.$disconnect();
    });

    /** Rows of the workspace in each of the module's tables; the tables come from the catalogue. */
    async function rowsLeft(): Promise<Map<string, number>> {
        const tables = await prisma.$queryRaw<Array<{ name: string; tenant: boolean }>>`
            SELECT c.relname AS name, EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'tenantId') AS tenant
              FROM pg_class c WHERE c.relnamespace = 'pm'::regnamespace AND c.relkind = 'r'`;
        // A table that does not say whose its rows are would be passed over, here and by the purge.
        expect(tables.filter((t) => !t.tenant)).toEqual([]);
        const union = tables.map((t) => `SELECT '${t.name}' AS name, count(*)::int AS n FROM "pm"."${t.name}" WHERE "tenantId" = $1`).join(' UNION ALL ');
        const counted = await prisma.$queryRawUnsafe<Array<{ name: string; n: number }>>(union, w.tenantId);
        return new Map(counted.filter((r) => r.n > 0).map((r) => [r.name, r.n]));
    }

    /** A statement of the VM check, of this workspace alone: the database holds other suites' too. */
    const check = <T>(sql: string) => prisma.$queryRawUnsafe<T[]>(sql.replace('public."Tenant"', () => `(SELECT * FROM public."Tenant" WHERE id = ${sql === HELD ? `''${w.tenantId}''` : `'${w.tenantId}'`})`));

    it('leaves no row of it in any table of the module, and the VM check can tell', async () => {
        const before = await rowsLeft();
        const filled = [...before.keys()].sort();
        // The records of the canary's list are there, so the purge had something to do in each.
        expect(Object.keys(CANARY_RECORDS).filter((model) => !before.has(model))).toEqual([]);
        expect([...TENANT_PURGE_RETAINED].filter((table) => table.startsWith('pm.'))).toEqual([]);

        // Deleted a day longer ago than its 90 days and not purged: what the check is for.
        await prisma.tenant.update({ where: { id: w.tenantId }, data: { deletedAt: new Date(Date.now() - 92 * 86_400_000) } });
        expect(await check(COUNTED)).toEqual([expect.objectContaining({ due: BigInt(1) })]);
        const named = await check<{ module_table: string; rows_left: bigint }>(HELD);
        expect(named.map((r) => [r.module_table, Number(r.rows_left)]).sort()).toEqual(filled.map((name) => [name, before.get(name)]).sort());

        const [result] = await purgeSoftDeletedTenants({ tenantId: w.tenantId });
        expect(result!.totalRows).toBeGreaterThan(filled.length);
        expect(await rowsLeft()).toEqual(new Map());
        expect(await check(HELD)).toEqual([]);
    });

    it('a workspace within its 90 days is counted as waiting, and nothing of it is named', async () => {
        await prisma.tenant.update({ where: { id: w.tenantId }, data: { deletedAt: new Date() } });
        expect(await check(COUNTED)).toEqual([expect.objectContaining({ waiting: BigInt(1), due: BigInt(0) })]);
        expect(await check(HELD)).toEqual([]);
    });
});
