/**
 * What `runInTenantContext` and `runInTenantReadContext` set before the first statement of
 * a use case, against a real Postgres. Both do it in one statement, so this asks the
 * database itself what it was told: the role row-level security binds, the workspace, the
 * person, and, for a read, that nothing may be written. And that none of it is left on the
 * connection for the next request.
 */
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { runInTenantContext, runInTenantReadContext, type PrismaTx } from '@/lib/db-context';
import prisma from '@/lib/prisma';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE, DB_URL } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;

type Bound = { role: string; readOnly: string; tenant: string | null; request: string | null; person: string | null; held: string | null };
const bound = async (db: PrismaTx | PrismaClient): Promise<Bound> => {
    const [row] = await db.$queryRaw<Bound[]>`
        SELECT current_user::text AS "role", current_setting('transaction_read_only') AS "readOnly",
               NULLIF(current_setting('app.tenant_id', true), '') AS "tenant", NULLIF(current_setting('app.request_id', true), '') AS "request",
               NULLIF(current_setting('app.user_id', true), '') AS "person", NULLIF(current_setting('app.held_modules', true), '') AS "held"`;
    return row;
};

describeFn('a request’s transaction is bound in one statement', () => {
    // One connection, so the transaction before and the statement after share it.
    const one = new PrismaClient({ adapter: new PrismaPg({ connectionString: DB_URL, max: 1 }), transactionOptions: TENANT_TX_OPTIONS });
    const ctx = makeRequestContext('EDITOR', { tenantId: 'tenant-binding', userId: 'user-binding', requestId: 'request-binding' });
    const asked = { tenant: 'tenant-binding', request: 'request-binding', person: 'user-binding' };

    afterAll(() => Promise.all([one.$disconnect(), prisma.$disconnect()]));

    it('to the role, the workspace, the request and the person', async () => {
        await expect(runInTenantContext(ctx, bound, { customPrisma: one })).resolves.toMatchObject({ role: 'app_user', readOnly: 'off', ...asked });
    });

    it('and nothing of it is left on the connection afterwards', async () => {
        const before = await bound(one);
        await runInTenantContext(ctx, bound, { customPrisma: one });
        expect(await bound(one)).toEqual(before);
        expect(before).toMatchObject({ readOnly: 'off', tenant: null, person: null, held: null });
        expect(before.role).not.toBe('app_user');
    });

    it('for a read, to read only: a write is refused by the database', async () => {
        await expect(runInTenantReadContext(ctx, bound)).resolves.toMatchObject({ role: 'app_user', readOnly: 'on', ...asked });
        await expect(
            runInTenantReadContext(ctx, (db) => db.$executeRaw`DELETE FROM "Risk" WHERE "tenantId" = 'tenant-binding'`),
        ).rejects.toThrow(/read-only transaction/i);
    });

    it('and it cannot be made to write again from inside', async () => {
        await expect(
            runInTenantReadContext(ctx, async (db) => {
                await bound(db);
                await db.$executeRaw`SELECT set_config('transaction_read_only', 'off', true)`;
            }),
        ).rejects.toThrow(/read-write mode/i);
    });
});
