/**
 * The nightly retention of the PM module's own bells (Islestone module A12g),
 * against a real database: what is Done or read past its window goes, an
 * unread row and a row inside its window stay however old they were rung, and
 * so do the other products' bells and another workspace's; one entry a run,
 * counts only.
 *
 * Islestone's `notification-retention` cases, same licensor; its owner
 * decision 135.
 */
import { PrismaClient, type Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { DB_AVAILABLE } from './db-helper';
import { BELL_DONE_RETENTION_DAYS, BELL_READ_RETENTION_DAYS, purgeWorkspaceBells } from '@/app-layer/usecases/pm/notification-retention';
import { hashForLookup } from '@/lib/security/encryption';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-bell-ret-a-${SUITE}`;
const B = `pm-bell-ret-b-${SUITE}`;
const NOW = new Date('2027-06-01T03:00:00.000Z');
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);
let userId = '';

const ctx = () => makeRequestContext('OWNER', { tenantId: A, tenantSlug: A, userId });
const left = async () => (await prisma.notification.findMany({ where: { tenantId: { in: [A, B] } }, orderBy: { title: 'asc' }, select: { title: true } })).map((r) => r.title);

/** One old bell; `readAt` is set in the same write, which the trigger leaves alone. */
const ring = (title: string, over: Partial<Prisma.NotificationUncheckedCreateInput> = {}) =>
    prisma.notification.create({
        data: {
            tenantId: A, userId, type: 'PM_WORK_ITEM_ASSIGNED', title, message: 'm', sourceModule: 'PM',
            dedupeKey: `${title}-${SUITE}`, createdAt: daysAgo(400), ...over,
        },
    });
const readOn = (days: number) => ({ read: true, readAt: daysAgo(days) });

describeFn('the retention of the PM module’s bells', () => {
    beforeAll(async () => {
        for (const id of [A, B]) await prisma.tenant.create({ data: { id, name: id, slug: id } });
        const email = `pm-bell-ret-${SUITE}@example.com`;
        userId = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: 'ana' } })).id;
        for (const tenantId of [A, B]) await prisma.tenantMembership.create({ data: { tenantId, userId, role: 'OWNER' } });
    });
    beforeEach(async () => {
        await prisma.notification.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await deleteAuditRowsForTenants(prisma, [A]);
    });
    afterAll(async () => {
        const both = { in: [A, B] };
        await prisma.notification.deleteMany({ where: { tenantId: both } });
        await deleteAuditRowsForTenants(prisma, [A, B]);
        await prisma.tenant.updateMany({ where: { id: both }, data: { deletedAt: new Date() } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: both } });
        await prisma.tenant.deleteMany({ where: { id: both } });
        await deleteAuditRowsForUsers(prisma, [userId]);
        await prisma.user.deleteMany({ where: { id: userId } });
        await prisma.$disconnect();
    });

    it('removes what is Done or read past its window, and nothing else', async () => {
        await ring('done-old', { ...readOn(300), archivedAt: daysAgo(BELL_DONE_RETENTION_DAYS + 1) });
        await ring('done-recent', { ...readOn(300), archivedAt: daysAgo(BELL_DONE_RETENTION_DAYS - 1) });
        await ring('read-old', readOn(BELL_READ_RETENTION_DAYS + 1));
        await ring('read-recent', readOn(BELL_READ_RETENTION_DAYS - 1));
        await ring('unread-old');
        await ring('platform-read-old', { ...readOn(300), type: 'TASK_ASSIGNED', sourceModule: null });
        await ring('other-workspace', { ...readOn(300), tenantId: B });

        expect(await purgeWorkspaceBells(ctx(), NOW)).toEqual({ purged: 2 });
        // A row Done inside its window stays, though it was read long before.
        expect(await left()).toEqual(['done-recent', 'other-workspace', 'platform-read-old', 'read-recent', 'unread-old']);

        const entries = await prisma.auditLog.findMany({ where: { tenantId: A, action: 'NOTIFICATIONS_PURGED' } });
        expect(entries).toHaveLength(1);
        expect(entries[0]!.detailsJson).toMatchObject({ category: 'data_lifecycle', operation: 'purged', recordCount: 2, model: 'Notification' });
        expect(JSON.stringify(entries[0])).not.toContain('read-old');

        // Nothing left past its window: no second entry.
        expect(await purgeWorkspaceBells(ctx(), NOW)).toEqual({ purged: 0 });
        expect(await prisma.auditLog.count({ where: { tenantId: A, action: 'NOTIFICATIONS_PURGED' } })).toBe(1);
    });

    it('drains in batches', async () => {
        for (const n of [1, 2, 3, 4, 5]) await ring(`old-${n}`, readOn(200));
        expect(await purgeWorkspaceBells(ctx(), NOW, 2)).toEqual({ purged: 5 });
        expect(await left()).toEqual([]);
    });
});
