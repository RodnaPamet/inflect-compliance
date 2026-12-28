/**
 * The `audit-web-writes` VM check tells the two kinds of audit rows apart: what
 * a use case writes about an act, and what the database client writes about each
 * change by itself (#6923). Its statement is lifted out of
 * `deploy/vm-check/remote.sh`, held to one workspace, and run over rows of both
 * kinds that the product's own code wrote.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { logEvent } from '@/app-layer/events/audit';
import { runInTenantContext, withTenantDb } from '@/lib/db-context';
import { prisma } from '@/lib/prisma';
import { hashForLookup } from '@/lib/security/encryption';

import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { makeRequestContext } from '../helpers/make-context';
import { REPO_ROOT } from '../helpers/repo-files';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;

const TENANT = `t-auditweb-${randomUUID().slice(0, 8)}`;
const SINCE = `WHERE now() - interval '45 weeks' < "createdAt"`;
const QUERY = readFileSync(path.join(REPO_ROOT, 'deploy/vm-check/remote.sh'), 'utf8')
    .split("<<'SQL'")
    .map((part) => part.split(/^SQL$/m)[0]!)
    .find((sql) => sql.includes('automatic_rows_naming_a_person'))!;

/** What the check prints, over this workspace's rows alone. */
const printed = () =>
    prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
        return tx.$queryRawUnsafe<Array<Record<string, string>>>(QUERY.replace(SINCE, `${SINCE} AND "tenantId" = '${TENANT}'`));
    });

describeFn('the audit-web-writes VM check', () => {
    let ctx: ReturnType<typeof makeRequestContext>;
    const bell = (n: number) => ({ tenantId: TENANT, userId: ctx.userId, type: 'GENERAL' as const, title: `Bell ${n}`, message: 'Rings.' });

    beforeAll(async () => {
        const email = `${TENANT}@example.test`;
        await prisma.tenant.create({ data: { id: TENANT, name: TENANT, slug: TENANT } });
        const { id: userId } = await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } });
        ctx = makeRequestContext('OWNER', { tenantId: TENANT, tenantSlug: TENANT, userId });
    });
    afterAll(async () => {
        await prisma.notification.deleteMany({ where: { tenantId: TENANT } });
        await deleteAuditRowsForTenants(prisma, [TENANT]);
        await prisma.user.deleteMany({ where: { id: ctx.userId } });
        await prisma.tenant.deleteMany({ where: { id: TENANT } });
        await prisma.$disconnect();
    });

    it('shows a time in which people acted and no automatic row was written, and one in which they were', async () => {
        expect(QUERY).toContain(SINCE);
        expect(await printed()).toEqual([]);

        const act = { action: 'NOTIFICATION_SENT', entityType: 'Notification', entityId: 'n-1', detailsJson: { category: 'entity_lifecycle' as const, entityName: 'Notification', operation: 'created' } };
        await runInTenantContext(ctx, (db) => logEvent(db, ctx, act));
        const [lost, ...more] = await printed();
        expect(more).toEqual([]);
        expect(lost).toEqual({ period: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), entries_of_people: 'under 10', automatic_rows_naming_a_person: 'none', automatic_rows_naming_nobody: 'none' });

        await runInTenantContext(ctx, (db) => db.notification.create({ data: bell(1) }));
        await withTenantDb(TENANT, async (db) => {
            for (let n = 2; n < 13; n += 1) await db.notification.create({ data: bell(n) }); // guardrail-allow: n+1 — eleven rows of the client's own, one for each write
        });
        expect((await printed()).at(-1)).toMatchObject({ entries_of_people: 'under 10', automatic_rows_naming_a_person: 'under 10', automatic_rows_naming_nobody: 'under 100' });
    });
});
