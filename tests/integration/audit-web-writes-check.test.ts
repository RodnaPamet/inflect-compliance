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
const TODAY: unknown = expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/);
const SINCE = `WHERE now() - interval '45 weeks' < "createdAt"`;
const QUERY = readFileSync(path.join(REPO_ROOT, 'deploy/vm-check/remote.sh'), 'utf8')
    .split("<<'SQL'")
    .map((part) => part.split(/^SQL$/m)[0]!)
    .find((sql) => sql.includes('of_them_with_an_automatic_row'))!;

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

    /** One request of the member: its own id, as each has. */
    const request = (requestId: string = randomUUID()) => ({ ...ctx, requestId });
    const act = { action: 'NOTIFICATION_SENT', entityType: 'Notification', entityId: 'n-1', detailsJson: { category: 'entity_lifecycle' as const, entityName: 'Notification', operation: 'created' } };

    it('counts neither for a job that acts for a member', async () => {
        expect(QUERY).toContain(SINCE);
        expect(await printed()).toEqual([]);
        await runInTenantContext(request(`nightly-${TENANT}`), (db) => db.notification.create({ data: bell(1) }));
        expect(await printed()).toEqual([{ period: TODAY, requests_of_people: 'none', of_them_with_an_automatic_row: 'none', automatic_rows_naming_nobody: 'none' }]);
    });

    it('shows a time in which people acted and no automatic row was written, and one in which they were', async () => {
        const refused = request();
        await runInTenantContext(refused, (db) => logEvent(db, refused, act));
        expect(await printed()).toEqual([{ period: TODAY, requests_of_people: 'under 10', of_them_with_an_automatic_row: 'none', automatic_rows_naming_nobody: 'none' }]);

        const change = request();
        await runInTenantContext(change, async (db) => {
            await db.notification.create({ data: bell(2) });
            await logEvent(db, change, act);
        });
        await withTenantDb(TENANT, async (db) => {
            for (let n = 3; n < 14; n += 1) await db.notification.create({ data: bell(n) }); // guardrail-allow: n+1 — eleven rows of the client's own, one for each write
        });
        expect(await printed()).toEqual([{ period: TODAY, requests_of_people: 'under 10', of_them_with_an_automatic_row: 'under 10', automatic_rows_naming_nobody: 'under 100' }]);
    });
});
