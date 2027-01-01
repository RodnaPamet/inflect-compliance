/**
 * A data subject request about an employee (F4 step 1), against a real
 * database: the recording workspace alone sees and moves it, through the
 * usecase's filter and the table's row policy, and the database keeps each
 * request's subject as it was recorded.
 *
 * RUN: npx jest tests/integration/dsar-subject-kinds.test.ts
 */
import { Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import { DB_AVAILABLE } from './db-helper';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { listDsarRequests, recordDsarRequest, transitionDsarRequest } from '@/app-layer/usecases/dsar-register';
import { runInTenantContext } from '@/lib/db-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';

const prisma = prismaTestClient();
const describeFn = DB_AVAILABLE ? describe : describe.skip;

describeFn('a data subject request about an employee (integration)', () => {
    const runId = randomUUID().slice(0, 12);
    let tenantA = '';
    let tenantB = '';
    let employeeA = '';
    let employeeB = '';
    let staffA = '';
    let staffB = '';
    const requests: string[] = [];
    let ctxA: ReturnType<typeof makeRequestContext>;
    let ctxB: ReturnType<typeof makeRequestContext>;

    beforeAll(async () => {
        const [tA, tB] = await Promise.all([
            prisma.tenant.create({ data: { name: `dsk-a-${runId}`, slug: `dska-${runId}` } }),
            prisma.tenant.create({ data: { name: `dsk-b-${runId}`, slug: `dskb-${runId}` } }),
        ]);
        tenantA = tA.id;
        tenantB = tB.id;
        const [eA, eB] = await Promise.all([
            prisma.employee.create({ data: { tenantId: tenantA, fullName: 'Ana Employee', workEmail: `ana-${runId}@example.com` } }),
            prisma.employee.create({ data: { tenantId: tenantB, fullName: 'Boris Employee', workEmail: `boris-${runId}@example.com` } }),
        ]);
        employeeA = eA.id;
        employeeB = eB.id;
        const [sA, sB] = await Promise.all([
            prisma.user.create({ data: { email: `dsk-staff-a-${runId}@test.com`, name: 'Staff A' } }),
            prisma.user.create({ data: { email: `dsk-staff-b-${runId}@test.com`, name: 'Staff B' } }),
        ]);
        staffA = sA.id;
        staffB = sB.id;
        ctxA = makeRequestContext(Role.ADMIN, { tenantId: tenantA, tenantSlug: tA.slug, userId: staffA });
        ctxB = makeRequestContext(Role.ADMIN, { tenantId: tenantB, tenantSlug: tB.slug, userId: staffB });
    });

    afterAll(async () => {
        await prisma.dataSubjectRequest.deleteMany({ where: { id: { in: requests } } });
        await deleteAuditRowsForTenants(prisma, [tenantA, tenantB]);
        await prisma.employee.deleteMany({ where: { id: { in: [employeeA, employeeB] } } });
        await prisma.user.deleteMany({ where: { id: { in: [staffA, staffB] } } });
        await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
    });

    it('is recorded by the employee workspace, and seen and moved there alone', async () => {
        const row = await recordDsarRequest(ctxA, { subject: { kind: 'EMPLOYEE', employeeId: employeeA }, type: 'EXPORT' });
        requests.push(row.id);
        expect(row.subject).toEqual({ kind: 'EMPLOYEE', id: employeeA, email: `ana-${runId}@example.com`, name: 'Ana Employee' });

        expect((await listDsarRequests(ctxA)).map((r) => r.id)).toContain(row.id);
        expect((await listDsarRequests(ctxB)).map((r) => r.id)).not.toContain(row.id);
        await expect(transitionDsarRequest(ctxB, row.id, { to: 'VERIFIED' })).rejects.toMatchObject({ status: 404 });
        expect((await transitionDsarRequest(ctxA, row.id, { to: 'VERIFIED' })).status).toBe('VERIFIED');

        // The row policy says the same as the usecase's filter.
        const seenByB = await runInTenantContext(ctxB, (db) => db.dataSubjectRequest.findMany({ where: { id: row.id }, select: { id: true } }));
        expect(seenByB).toEqual([]);
    });

    it("refuses another workspace's employee", async () => {
        await expect(
            recordDsarRequest(ctxA, { subject: { kind: 'EMPLOYEE', employeeId: employeeB }, type: 'EXPORT' }),
        ).rejects.toMatchObject({ status: 404 });
    });

    it("the database refuses a request naming another workspace's employee, whoever writes it", async () => {
        await expect(
            prisma.dataSubjectRequest.create({
                data: { subjectKind: 'EMPLOYEE', employeeId: employeeB, recordedInTenantId: tenantA, type: 'EXPORT' },
            }),
        ).rejects.toThrow(/DSAR_SUBJECT_NOT_OF_THIS_WORKSPACE/);
    });

    it('the database refuses a subject that does not fit the kind', async () => {
        // An account request naming a CRM person as well.
        await expect(
            prisma.dataSubjectRequest.create({ data: { subjectKind: 'ACCOUNT', userId: staffA, crmPersonId: 'p-1', type: 'EXPORT' } }),
        ).rejects.toThrow(/DataSubjectRequest_subject_shape/);
        // An employee request naming an account as well.
        await expect(
            prisma.dataSubjectRequest.create({
                data: { subjectKind: 'EMPLOYEE', employeeId: employeeA, userId: staffA, recordedInTenantId: tenantA, type: 'EXPORT' },
            }),
        ).rejects.toThrow(/DataSubjectRequest_subject_shape/);
        // A CRM contact request no workspace recorded.
        await expect(
            prisma.dataSubjectRequest.create({ data: { subjectKind: 'CRM_CONTACT', crmPersonId: 'p-1', type: 'EXPORT' } }),
        ).rejects.toThrow(/DataSubjectRequest_subject_shape/);
    });

    it('keeps the subject it was recorded for', async () => {
        const created = await prisma.dataSubjectRequest.create({
            data: { subjectKind: 'EMPLOYEE', employeeId: employeeA, recordedInTenantId: tenantA, type: 'EXPORT' },
        });
        requests.push(created.id);
        const other = await prisma.employee.create({ data: { tenantId: tenantA, fullName: 'Other', workEmail: `other-${runId}@example.com` } });
        try {
            await expect(
                prisma.dataSubjectRequest.update({ where: { id: created.id }, data: { employeeId: other.id } }),
            ).rejects.toThrow(/DSAR_SUBJECT_FIXED/);
            await expect(
                prisma.dataSubjectRequest.update({ where: { id: created.id }, data: { subjectKind: 'CRM_CONTACT', employeeId: null, crmPersonId: 'p-1' } }),
            ).rejects.toThrow(/DSAR_SUBJECT_FIXED/);
        } finally {
            await prisma.employee.delete({ where: { id: other.id } });
        }
    });

    it('survives the deletion of the employee record, unlinked', async () => {
        const temp = await prisma.employee.create({ data: { tenantId: tenantA, fullName: 'Temp', workEmail: `temp-${runId}@example.com` } });
        const created = await prisma.dataSubjectRequest.create({
            data: { subjectKind: 'EMPLOYEE', employeeId: temp.id, recordedInTenantId: tenantA, type: 'EXPORT' },
        });
        requests.push(created.id);
        await prisma.employee.delete({ where: { id: temp.id } });
        const after = await prisma.dataSubjectRequest.findUnique({ where: { id: created.id }, select: { employeeId: true, subjectKind: true } });
        expect(after).toEqual({ employeeId: null, subjectKind: 'EMPLOYEE' });
    });
});
