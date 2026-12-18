/**
 * The bell's read and done times, and the PM module's rows on it (owner
 * decisions 812 and 842; pull request P9 of the Islestone module map).
 *
 *   - `readAt` follows `read` for every writer, by trigger: set when a row
 *     becomes read, cleared when it becomes unread, so a container on the
 *     previous release that writes only `read` keeps the pair true.
 *   - The bell lists no row the person marked done (`archivedAt`).
 *   - A row of the PM module's types, carrying `sourceModule = PM`, is listed
 *     only while the workspace holds the module.
 */
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { runInTenantContext } from '@/lib/db-context';
import { NotificationRepository } from '@/app-layer/repositories/NotificationRepository';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const T = `notif-p9-${SUITE}`;
let userId = '';

const row = (data: Record<string, unknown>) =>
    prisma.notification.create({ data: { tenantId: T, userId, title: 't', message: 'm', ...data } as never });
const bell = (heldModules: string[]) =>
    runInTenantContext(makeRequestContext('EDITOR', { tenantId: T, userId, heldModules } as never), (db) =>
        NotificationRepository.listMine(db, makeRequestContext('EDITOR', { tenantId: T, userId, heldModules } as never)),
    );

describeFn('the bell: read and done times, and the PM module (P9)', () => {
    beforeAll(async () => {
        await prisma.tenant.create({ data: { id: T, name: T, slug: T } });
        const email = `notif-p9-${SUITE}@example.com`;
        userId = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
        await prisma.tenantMembership.create({ data: { tenantId: T, userId, role: 'EDITOR' } });
    });

    afterAll(async () => {
        await prisma.notification.deleteMany({ where: { tenantId: T } });
        await deleteAuditRowsForTenants(prisma, [T]);
        await prisma.tenantMembership.deleteMany({ where: { tenantId: T } });
        await prisma.tenant.deleteMany({ where: { id: T } });
        await deleteAuditRowsForUsers(prisma, [userId]);
        await prisma.user.deleteMany({ where: { id: userId } });
        await prisma.$disconnect();
    });

    it('readAt follows read for a writer that names only read, both ways', async () => {
        const n = await row({ read: false });
        expect(n.readAt).toBeNull();
        const read = await prisma.notification.update({ where: { id: n.id }, data: { read: true } });
        expect(read.readAt).toBeInstanceOf(Date);
        const unread = await prisma.notification.update({ where: { id: n.id }, data: { read: false } });
        expect(unread.readAt).toBeNull();
        const insertedRead = await row({ read: true });
        expect(insertedRead.readAt).toBeInstanceOf(Date);
    });

    it('markAsRead sets both', async () => {
        const n = await row({ read: false });
        await runInTenantContext(makeRequestContext('EDITOR', { tenantId: T, userId }), (db) =>
            NotificationRepository.markAsRead(db, makeRequestContext('EDITOR', { tenantId: T, userId }), n.id),
        );
        const after = await prisma.notification.findUniqueOrThrow({ where: { id: n.id } });
        expect(after).toMatchObject({ read: true });
        expect(after.readAt).toBeInstanceOf(Date);
    });

    it('the CHECK holds the pair for a writer that disables the trigger', async () => {
        const n = await row({ read: false });
        await expect(
            prisma.$transaction(async (tx) => {
                await tx.$executeRawUnsafe('ALTER TABLE "Notification" DISABLE TRIGGER notification_read_at_follows_read');
                await tx.$executeRawUnsafe('UPDATE "Notification" SET "read" = true WHERE "id" = $1', n.id);
            }),
        ).rejects.toThrow(/Notification_read_at_with_read/);
        expect((await prisma.notification.findUniqueOrThrow({ where: { id: n.id } })).read).toBe(false);
    });

    it('the bell lists no row marked done', async () => {
        const kept = await row({ title: 'kept' });
        const done = await row({ title: 'done', archivedAt: new Date() });
        const ids = (await bell([])).map((r) => r.id);
        expect(ids).toContain(kept.id);
        expect(ids).not.toContain(done.id);
    });

    it("a PM row is on the bell only where the workspace holds the module", async () => {
        const pm = await row({ type: 'PM_WORK_ITEM_ASSIGNED', sourceModule: 'PM', title: 'pm' });
        expect((await bell([])).map((r) => r.id)).not.toContain(pm.id);
        expect((await bell(['CRM'])).map((r) => r.id)).not.toContain(pm.id);
        expect((await bell(['PM'])).map((r) => r.id)).toContain(pm.id);
    });
});
