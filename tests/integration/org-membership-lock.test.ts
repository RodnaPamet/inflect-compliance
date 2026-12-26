/**
 * `lockOrgMembership` makes one person's removal, role change and assignment
 * wait for each other, and answers with what the one before it committed. An
 * answer read before the wait would let an assignment go ahead for somebody
 * who has just left.
 */
import type { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';

import { deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { DB_AVAILABLE } from './db-helper';
import { lockOrgMembership } from '@/app-layer/usecases/org-membership-lock';
import { hashForLookup } from '@/lib/security/encryption';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const tag = `oml-${randomUUID().slice(0, 8)}`;

describeFn('lockOrgMembership', () => {
    const db = prismaTestClient();
    let organizationId = '';
    let userId = '';

    beforeEach(async () => {
        const n = randomUUID().slice(0, 8);
        organizationId = (await db.organization.create({ data: { name: tag, slug: `${tag}-${n}` } })).id;
        const email = `${tag}-${n}@example.test`;
        userId = (await db.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
        await db.orgMembership.create({ data: { organizationId, userId, role: 'ORG_ADMIN' } });
    });

    afterEach(async () => {
        await deleteOrgAuditRowsForOrganizations(db, [organizationId]);
        await deleteAuditRowsForUsers(db, [userId]);
        await db.organization.deleteMany({ where: { id: organizationId } });
        await db.user.deleteMany({ where: { id: userId } });
    });

    afterAll(() => db.$disconnect());

    /** Take the lock second, while `change` holds it, and return what it reads. */
    async function secondReads(change: (tx: Prisma.TransactionClient) => Promise<unknown>) {
        let answered = false;
        const second = await db.$transaction(async (tx: Prisma.TransactionClient) => {
            await lockOrgMembership(tx, organizationId, userId);
            const waiting = db.$transaction((other: Prisma.TransactionClient) =>
                lockOrgMembership(other, organizationId, userId),
            );
            void waiting.then(() => { answered = true; }, () => { answered = true; });
            await expectWaiting();
            expect(answered).toBe(false);
            await change(tx);
            // Wrapped, so this transaction commits rather than waiting for the one it blocks.
            return { waiting };
        });
        return second.waiting;
    }

    /** Until Postgres reports a session waiting for this row's lock. */
    async function expectWaiting() {
        for (let i = 0; i < 200; i++) {
            const rows = await db.$queryRaw<Array<{ n: bigint }>>`
                SELECT count(*) AS n FROM pg_stat_activity
                WHERE wait_event_type = 'Lock' AND query LIKE '%"OrgMembership"%FOR UPDATE%'
                  AND pid <> pg_backend_pid()`;
            if (Number(rows[0].n) > 0) return;
            await new Promise((r) => setTimeout(r, 10));
        }
        throw new Error('the second lock never waited for the first');
    }

    it('the second caller waits, then reads the role the first one committed', async () => {
        const read = await secondReads((tx) => tx.orgMembership.updateMany({
            where: { organizationId, userId }, data: { role: 'ORG_READER' },
        }));
        expect(read?.role).toBe('ORG_READER');
    });

    it('the second caller reads nobody once the first one removed them', async () => {
        const read = await secondReads((tx) => tx.orgMembership.deleteMany({ where: { organizationId, userId } }));
        expect(read).toBeNull();
    });
});
