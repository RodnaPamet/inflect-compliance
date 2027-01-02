/**
 * The Platform's part of a one-person export (F4 step 3) against a real
 * database: it finds the person's own rows and the records that name them, in
 * the recording workspace only, never a secret, and it refuses anybody but a
 * person holding the register key.
 *
 * RUN: npx jest tests/integration/person-export-platform-section.test.ts
 */
import { Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import { DB_AVAILABLE } from './db-helper';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { readPlatformPersonSection } from '@/app-layer/usecases/person-export/platform-section';
import { isSecretField } from '@/lib/dsar-person-export/collect';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';

const prisma = prismaTestClient();
const describeFn = DB_AVAILABLE ? describe : describe.skip;

describeFn('the Platform part of a one-person export (integration)', () => {
    const runId = randomUUID().slice(0, 12);
    let tenantA = '';
    let tenantB = '';
    let person = '';
    let staff = '';
    let requestId = '';
    let ctx: ReturnType<typeof makeRequestContext>;

    beforeAll(async () => {
        const [tA, tB] = await Promise.all([
            prisma.tenant.create({ data: { name: `pe-a-${runId}`, slug: `pea-${runId}` } }),
            prisma.tenant.create({ data: { name: `pe-b-${runId}`, slug: `peb-${runId}` } }),
        ]);
        tenantA = tA.id;
        tenantB = tB.id;
        const [p, s] = await Promise.all([
            prisma.user.create({ data: { email: `pe-person-${runId}@test.com`, name: 'Person' } }),
            prisma.user.create({ data: { email: `pe-staff-${runId}@test.com`, name: 'Staff' } }),
        ]);
        person = p.id;
        staff = s.id;
        const acceptedAt = new Date();
        await prisma.tenantMembership.createMany({
            data: [
                { tenantId: tenantA, userId: person, role: Role.READER, status: 'ACTIVE', acceptedAt },
                { tenantId: tenantB, userId: person, role: Role.READER, status: 'ACTIVE', acceptedAt },
                { tenantId: tenantA, userId: staff, role: Role.ADMIN, status: 'ACTIVE', acceptedAt },
            ],
        });
        await prisma.notification.createMany({
            data: [
                { tenantId: tenantA, userId: person, type: 'GENERAL', title: 'in A', message: 'A' },
                { tenantId: tenantB, userId: person, type: 'GENERAL', title: 'in B', message: 'B' },
            ],
        });
        const request = await prisma.dataSubjectRequest.create({
            data: { userId: person, type: 'EXPORT', status: 'IN_PROGRESS', recordedInTenantId: tenantA },
        });
        requestId = request.id;
        ctx = makeRequestContext(Role.ADMIN, { tenantId: tenantA, tenantSlug: tA.slug, userId: staff });
    });

    afterAll(async () => {
        await prisma.dataSubjectRequest.deleteMany({ where: { id: requestId } });
        await prisma.notification.deleteMany({ where: { tenantId: { in: [tenantA, tenantB] } } });
        await deleteAuditRowsForTenants(prisma, [tenantA, tenantB]);
        await prisma.$transaction(async (tx: typeof prisma) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            for (const id of [tenantA, tenantB]) await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "tenantId" = $1`, id);
        });
        await prisma.user.deleteMany({ where: { id: { in: [person, staff] } } });
        await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
    });

    it("finds the person's account, membership and notifications of this workspace only", async () => {
        const section = await readPlatformPersonSection(ctx, requestId);
        const table = (model: string, column: string) => section.tables.find((t) => t.model === model && t.column === column);

        expect(table('User', 'id')?.rows).toEqual([expect.objectContaining({ id: person, email: `pe-person-${runId}@test.com` })]);
        expect(table('TenantMembership', 'userId')?.rows.map((r) => r.tenantId)).toEqual([tenantA]);
        expect(table('Notification', 'userId')?.rows.map((r) => r.title)).toEqual(['in A']);
        for (const t of section.tables) for (const row of t.rows) expect(Object.keys(row).filter(isSecretField)).toEqual([]);
        expect(section.tables.every((t) => !t.truncated)).toBe(true);
    });

    it('says which tables it did not read, and why', async () => {
        const section = await readPlatformPersonSection(ctx, requestId);
        expect(section.notRead).toContainEqual(expect.objectContaining({ model: 'AssistantChat', reason: 'LEFT_OUT' }));
        expect(section.notRead).toContainEqual(expect.objectContaining({ model: 'Account', reason: 'HELD_ACROSS_WORKSPACES' }));
    });

    it('refuses an API key, and a member without the register key', async () => {
        await expect(readPlatformPersonSection({ ...ctx, apiKeyId: 'k1' }, requestId)).rejects.toMatchObject({ status: 403 });
        const reader = makeRequestContext(Role.READER, { tenantId: tenantA, userId: staff });
        await expect(readPlatformPersonSection(reader, requestId)).rejects.toMatchObject({ status: 403 });
    });

    it("does not answer another workspace's request", async () => {
        const other = makeRequestContext(Role.ADMIN, { tenantId: tenantB, userId: staff });
        const foreign = await prisma.dataSubjectRequest.create({
            data: { subjectKind: 'EMPLOYEE', type: 'EXPORT', recordedInTenantId: tenantA, employeeId: null },
        });
        try {
            await expect(readPlatformPersonSection(other, foreign.id)).rejects.toMatchObject({ status: 404 });
        } finally {
            await prisma.dataSubjectRequest.delete({ where: { id: foreign.id } });
        }
    });
});
