/**
 * A one-person export's life (F4 step 7) against a real database and the
 * local object store: prepared by a handler, released by a second person, or
 * by the same one only while an owner's setting allows it (and then marked),
 * delivered once by its link, its file deleted, its checksum kept; and the
 * daily job ending a lapsed link and a prepared export nobody released.
 *
 * RUN: npx jest tests/integration/person-exports.test.ts
 */
import { Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import JSZip from 'jszip';
import { DB_AVAILABLE } from './db-helper';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import {
    discardPersonExport,
    expirePersonExports,
    listPersonExports,
    openPersonExportLink,
    preparePersonExport,
    releasePersonExport,
    setDsarExportSetting,
} from '@/app-layer/usecases/person-export/person-exports';

const prisma = prismaTestClient();
const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(120_000);

async function reasonOf(p: Promise<unknown>): Promise<string> {
    try {
        await p;
        return 'RESOLVED';
    } catch (e) {
        const err = e as { details?: { reason?: string }; status?: number; message: string };
        return err.details?.reason ?? String(err.status ?? err.message);
    }
}

describeFn('a one-person export, from preparing to delivery (integration)', () => {
    const runId = randomUUID().slice(0, 12);
    let tenant = '';
    let slug = '';
    const ids = { subject: '', handler: '', second: '', owner: '' };
    let requestId = '';
    const ctxOf = (userId: string, role: Role = Role.ADMIN) => makeRequestContext(role, { tenantId: tenant, tenantSlug: slug, userId });

    beforeAll(async () => {
        const t = await prisma.tenant.create({ data: { name: `px-${runId}`, slug: `px-${runId}` } });
        tenant = t.id;
        slug = t.slug;
        for (const k of Object.keys(ids) as (keyof typeof ids)[]) {
            ids[k] = (await prisma.user.create({ data: { email: `px-${k}-${runId}@test.com`, name: `PX ${k}` } })).id;
        }
        const acceptedAt = new Date();
        await prisma.tenantMembership.createMany({
            data: [
                { tenantId: tenant, userId: ids.owner, role: Role.OWNER, status: 'ACTIVE', acceptedAt },
                { tenantId: tenant, userId: ids.subject, role: Role.READER, status: 'ACTIVE', acceptedAt },
                { tenantId: tenant, userId: ids.handler, role: Role.ADMIN, status: 'ACTIVE', acceptedAt },
                { tenantId: tenant, userId: ids.second, role: Role.ADMIN, status: 'ACTIVE', acceptedAt },
            ],
        });
        await prisma.notification.create({ data: { tenantId: tenant, userId: ids.subject, type: 'GENERAL', title: 'Hello', message: 'Hi' } });
        requestId = (await prisma.dataSubjectRequest.create({
            data: { userId: ids.subject, type: 'EXPORT', status: 'VERIFIED', recordedInTenantId: tenant },
        })).id;
    });

    afterAll(async () => {
        await deleteAuditRowsForTenants(prisma, [tenant]);
        await prisma.$transaction(async (tx: typeof prisma) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.$executeRawUnsafe(`DELETE FROM "DsarPersonExport" WHERE "tenantId" = $1`, tenant);
            await tx.$executeRawUnsafe(`DELETE FROM "DsarExportSetting" WHERE "tenantId" = $1`, tenant);
            await tx.$executeRawUnsafe(`DELETE FROM "FileRecord" WHERE "tenantId" = $1`, tenant);
            await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "tenantId" = $1`, tenant);
        });
        await prisma.dataSubjectRequest.deleteMany({ where: { id: requestId } });
        await prisma.notification.deleteMany({ where: { tenantId: tenant } });
        await prisma.user.deleteMany({ where: { id: { in: Object.values(ids) } } });
        await prisma.tenant.deleteMany({ where: { id: tenant } });
    });

    it('is prepared with counts only, released by a second person and delivered once', async () => {
        const prepared = await preparePersonExport(ctxOf(ids.handler), requestId);
        expect(prepared.status).toBe('PREPARED');
        expect(prepared.summary.totalRows).toBeGreaterThan(0);
        expect(JSON.stringify(prepared.summary)).not.toContain('Hello');
        // One open export per request.
        expect(await reasonOf(preparePersonExport(ctxOf(ids.handler), requestId))).toBe('DSAR_EXPORT_ALREADY_OPEN');

        // The handler alone may not release it while the setting is off.
        expect(await reasonOf(releasePersonExport(ctxOf(ids.handler), prepared.id))).toBe('DSAR_EXPORT_NEEDS_A_SECOND_PERSON');
        // Nor may the person it is about.
        expect(await reasonOf(releasePersonExport(ctxOf(ids.subject), prepared.id))).not.toBe('RESOLVED');

        const released = await releasePersonExport(ctxOf(ids.second), prepared.id);
        expect(released.export).toMatchObject({ status: 'RELEASED', releasedByUserId: ids.second, releasedAlone: false });
        expect(released.token).toMatch(/^dsx_/);
        const stored = await prisma.dsarPersonExport.findUniqueOrThrow({ where: { id: prepared.id } });
        expect(stored.linkTokenHash).not.toBe(released.token);

        const file = await openPersonExportLink(released.token);
        const zip = await JSZip.loadAsync(file.bytes);
        expect(Object.keys(zip.files).sort()).toEqual(expect.arrayContaining(['README.txt', 'platform.json']));
        expect(await zip.file('platform.json')!.async('string')).toContain('Hello');

        // Once: the link opens nothing more, the file is gone and the checksum stays.
        expect(await reasonOf(openPersonExportLink(released.token))).toBe('DSAR_EXPORT_LINK_NOT_FOUND');
        const after = await prisma.dsarPersonExport.findUniqueOrThrow({ where: { id: prepared.id } });
        expect(after).toMatchObject({ status: 'DELIVERED', deliveredBy: 'LINK', fileRecordId: null, sha256: stored.sha256 });
        expect(after.fileDeletedAt).not.toBeNull();
        const record = await prisma.fileRecord.findUniqueOrThrow({ where: { id: stored.fileRecordId! } });
        expect(record.status).toBe('DELETED');
    });

    it('lets one person do both only while an owner allows it, and marks it for good', async () => {
        // Only an owner switches the setting.
        expect(await reasonOf(setDsarExportSetting(ctxOf(ids.handler), { onePersonMayRelease: true, version: 0 }))).toBe('DSAR_EXPORT_SETTING_IS_OWNER_TIER');
        await setDsarExportSetting(ctxOf(ids.owner, Role.OWNER), { onePersonMayRelease: true, version: 0 });

        const prepared = await preparePersonExport(ctxOf(ids.handler), requestId);
        const released = await releasePersonExport(ctxOf(ids.handler), prepared.id);
        expect(released.export.releasedAlone).toBe(true);

        // Switching it off afterwards changes nothing that was done.
        await setDsarExportSetting(ctxOf(ids.owner, Role.OWNER), { onePersonMayRelease: false, version: 1 });
        expect((await prisma.dsarPersonExport.findUniqueOrThrow({ where: { id: prepared.id } })).releasedAlone).toBe(true);
        // The database refuses "alone" while the setting is off.
        await expect(
            prisma.dsarPersonExport.update({ where: { id: prepared.id }, data: { releasedAlone: false } }),
        ).rejects.toThrow(/DSAR_EXPORT_FIXED/);
        await openPersonExportLink(released.token);
    });

    it('ends a lapsed link and an export nobody released, and deletes their files', async () => {
        const prepared = await preparePersonExport(ctxOf(ids.handler), requestId);
        const released = await releasePersonExport(ctxOf(ids.second), prepared.id);
        const later = new Date(Date.now() + 8 * 86_400_000);
        const outcome = await expirePersonExports(later);
        expect(outcome.expired).toBeGreaterThanOrEqual(1);
        expect(await reasonOf(openPersonExportLink(released.token))).toBe('DSAR_EXPORT_LINK_NOT_FOUND');
        const row = await prisma.dsarPersonExport.findUniqueOrThrow({ where: { id: prepared.id } });
        expect(row).toMatchObject({ status: 'EXPIRED', fileRecordId: null });

        const unreleased = await preparePersonExport(ctxOf(ids.handler), requestId);
        expect((await expirePersonExports(later)).discarded).toBeGreaterThanOrEqual(1);
        expect((await prisma.dsarPersonExport.findUniqueOrThrow({ where: { id: unreleased.id } })).status).toBe('DISCARDED');
    });

    it("is not another workspace's to read, release or open", async () => {
        const other = await prisma.tenant.create({ data: { name: `px-o-${runId}`, slug: `pxo-${runId}` } });
        try {
            const prepared = await preparePersonExport(ctxOf(ids.handler), requestId);
            const foreign = makeRequestContext(Role.ADMIN, { tenantId: other.id, tenantSlug: other.slug, userId: ids.second });
            expect(await reasonOf(releasePersonExport(foreign, prepared.id))).toBe('404');
            expect(await reasonOf(discardPersonExport(foreign, prepared.id))).not.toBe('RESOLVED');
            expect(await reasonOf(listPersonExports(foreign, requestId))).toBe('404');
            await discardPersonExport(ctxOf(ids.handler), prepared.id);
        } finally {
            await deleteAuditRowsForTenants(prisma, [other.id]);
            await prisma.tenant.delete({ where: { id: other.id } });
        }
    });

    it('is discarded by a handler, and refuses a key and the person it is about', async () => {
        const prepared = await preparePersonExport(ctxOf(ids.handler), requestId);
        expect(await reasonOf(discardPersonExport({ ...ctxOf(ids.handler), apiKeyId: 'k1' }, prepared.id))).toBe('NOT_A_PERSON');
        expect((await discardPersonExport(ctxOf(ids.handler), prepared.id)).status).toBe('DISCARDED');
        expect(await reasonOf(preparePersonExport(ctxOf(ids.subject), requestId))).toBe('DSAR_EXPORT_ABOUT_SELF');
    });

    it('answers a request about a CRM contact with the contact in the file, end to end', async () => {
        const contact = await prisma.crmPerson.create({
            data: { tenantId: tenant, fullName: `Vera Contact ${runId}`, nameKey: `vera contact ${runId}`, visibility: 'PRIVATE', ownerUserId: ids.handler },
        });
        const contactRequest = await prisma.dataSubjectRequest.create({
            data: { subjectKind: 'CRM_CONTACT', crmPersonId: contact.id, type: 'EXPORT', status: 'IN_PROGRESS', recordedInTenantId: tenant },
        });
        try {
            const prepared = await preparePersonExport(ctxOf(ids.handler), contactRequest.id);
            expect(prepared.summary.parts.CRM?.tables).toContainEqual(expect.objectContaining({ model: 'CrmPerson', column: 'id', rows: 1 }));
            const released = await releasePersonExport(ctxOf(ids.second), prepared.id);
            const zip = await JSZip.loadAsync((await openPersonExportLink(released.token)).bytes);
            const crm = await zip.file('crm.json')!.async('string');
            expect(crm).toContain(`Vera Contact ${runId}`);
            const cover = await zip.file('README.txt')!.async('string');
            expect(cover).toContain(`Request: ${contactRequest.id} (CRM_CONTACT)`);
            expect(cover).toMatch(/crm\.json {2}[0-9a-f]{64}/);
        } finally {
            await prisma.$transaction(async (tx: typeof prisma) => {
                await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
                await tx.$executeRawUnsafe(`DELETE FROM "DsarPersonExport" WHERE "requestId" = $1`, contactRequest.id);
                await tx.$executeRawUnsafe(`DELETE FROM "CrmTimelineEvent" WHERE "tenantId" = $1`, tenant);
                await tx.$executeRawUnsafe(`DELETE FROM "CrmPerson" WHERE "id" = $1`, contact.id);
            });
            await prisma.dataSubjectRequest.delete({ where: { id: contactRequest.id } });
        }
    });
});
