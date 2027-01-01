/**
 * One ERP workspace with an employer, and people to employ (Inflect Business
 * P22). Rows are written straight to the database, through the same guards a
 * usecase meets: an employment made ACTIVE here went through an accepted
 * registration and an employee copy, or the trigger would have refused it.
 */
import { randomUUID } from 'crypto';
import type { PrismaClient } from '@prisma/client';
import { Role } from '@prisma/client';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import type { RequestContext } from '@/app-layer/types';
import { registerDeadline } from '@/lib/erp/hr/deadlines';
import { addCalendarDays, isWorkingDay } from '@/lib/working-days';
import { makeRequestContext } from './make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from './audit-cleanup';
import { openErpAreas } from './erp-cutover-fixture';

/** A synthetic employer; no such company. */
export const HR_TAXPAYER = '123456789';
export const asDate = (day: string) => new Date(`${day}T00:00:00.000Z`);
/** A day counted from today in the books' own zone, as the usecases read it: after 22:00 UTC it is already tomorrow there. */
export const todayPlus = (n: number) =>
    addCalendarDays(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Sofia', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()), n);
/** The nearest working day at or after `day`, or at or before it; public holidays are skipped too. */
export function workingDayFrom(day: string, step: 1 | -1 = 1): string {
    let at = day;
    while (!isWorkingDay(at)) at = addCalendarDays(at, step);
    return at;
}

type RestrictedKey = 'erp.payroll_view' | 'erp.bank_view' | 'erp.medical_view' | 'erp.treasury_view';

export interface HrWorkspace {
    readonly tenantId: string;
    readonly bookId: string;
    /** A new member, with the restricted keys an OWNER would have granted. */
    addMember(label: string, role: Role, restricted?: RestrictedKey[]): Promise<string>;
    /** A new row in the HR directory. */
    addEmployee(fullName: string, managerEmployeeId?: string | null): Promise<string>;
    /** The member's context as a request resolves it. */
    ctxOf(userId: string): Promise<RequestContext>;
    /** A live НАП authority for the employment register. */
    addAuthority(service?: 'EMPLOYMENT_REGISTER' | 'SOCIAL_INSURANCE_DECLARATION'): Promise<string>;
    /** An employment at work since `startOn`, registered and in the employee's hands. */
    employ(input: EmployInput): Promise<{ id: string; employmentNumber: string; contractVersionId: string }>;
    cleanup(): Promise<void>;
}

export interface EmployInput {
    readonly employeeId: string;
    readonly startOn: string;
    readonly accountUserId?: string | null;
    /** `PREPARING` stops before the record, `READY_TO_START` before the first day. */
    readonly until?: 'PREPARING' | 'READY_TO_START' | 'ACTIVE' | 'REGISTERED';
    readonly annualLeaveDays?: number;
    readonly workDays?: number[];
    readonly startMinute?: number;
}

/**
 * Open the workspace. ERP is released to it through the preview list, which
 * `cleanup` puts back. `erpOff` makes one whose organization holds no grant.
 */
export async function openHrWorkspace(prisma: PrismaClient, label: string, opts: { erpOff?: boolean } = {}): Promise<HrWorkspace> {
    const suffix = randomUUID().slice(0, 8);
    const tenantId = `hr-${label}-${suffix}`;
    const org = await prisma.organization.create({ data: { name: tenantId, slug: tenantId } });
    if (!opts.erpOff) await prisma.organizationModuleGrant.create({ data: { organizationId: org.id, module: 'ERP' } });
    const former = process.env.MODULE_PREVIEW_ERP_TENANTS;
    process.env.MODULE_PREVIEW_ERP_TENANTS = [former, tenantId].filter(Boolean).join(',');
    await prisma.tenant.create({ data: { id: tenantId, name: tenantId, slug: tenantId, organizationId: org.id } });
    const users: string[] = [];
    const addUser = async (name: string) => {
        const email = `${name}-${suffix}-${users.length}@example.test`;
        const u = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `HR ${name}` } });
        users.push(u.id);
        return u.id;
    };
    const system = await addUser('fixture');
    const second = await addUser('fixture-approver');
    const book = await prisma.erpBook.create({
        data: { tenantId, code: 'HR1', entityLabel: 'HR fixture', taxpayerId: HR_TAXPAYER, createdByUserId: system },
    });
    await openErpAreas(prisma, { tenantId, bookId: book.id, ownerUserId: system, controllerUserId: second });
    let seq = 0;
    let authority: string | null = null;

    const addAuthority = async (service: 'EMPLOYMENT_REGISTER' | 'SOCIAL_INSURANCE_DECLARATION' = 'EMPLOYMENT_REGISTER') => {
        const a = await prisma.erpNapAuthority.create({
            data: {
                tenantId, taxpayerId: HR_TAXPAYER, representativeRef: 'MANDATE-HR/1', services: [service],
                secretRef: 'vault://hsm-1/nap/hr', delegationEvidenceRef: 'DOC-HR-1',
                validFrom: asDate(todayPlus(-2)), validTo: asDate(todayPlus(300)),
                activationCodeHash: 'a'.repeat(64), activationCodeExpiresAt: new Date(Date.now() + 86_400_000), requestedByUserId: system,
            },
        });
        await prisma.erpNapAuthority.update({
            where: { id: a.id },
            data: { status: 'ACTIVE', activationCodeHash: null, activationCodeExpiresAt: null, activatedByUserId: second, activatedAt: new Date(), version: 2 },
        });
        return a.id;
    };

    return {
        tenantId,
        bookId: book.id,
        addAuthority,
        async addMember(name, role, restricted = []) {
            const userId = await addUser(name);
            await prisma.tenantMembership.create({ data: { tenantId, userId, role, restrictedAccess: restricted } });
            return userId;
        },
        async addEmployee(fullName, managerEmployeeId = null) {
            const e = await prisma.employee.create({
                data: { tenantId, fullName, workEmail: `e-${randomUUID().slice(0, 8)}@example.test`, managerEmployeeId },
            });
            return e.id;
        },
        async ctxOf(userId) {
            const t = await resolveTenantContext({ tenantId }, userId);
            return makeRequestContext(t.role, {
                requestId: randomUUID(), userId, tenantId, tenantSlug: t.tenant.slug, role: t.role, membershipRole: t.membership.role,
                permissions: t.permissions, appPermissions: t.appPermissions, heldModules: t.heldModules,
            });
        },
        async employ({ employeeId, startOn, accountUserId = null, until = 'ACTIVE', annualLeaveDays = 20, workDays = [1, 2, 3, 4, 5], startMinute = 540 }) {
            // Past the ones the usecase numbered itself.
            const last = await prisma.erpEmployment.findFirst({ where: { tenantId }, orderBy: { employmentNumber: 'desc' }, select: { employmentNumber: true } });
            seq = Math.max(seq, Number(last?.employmentNumber.slice(2) ?? 0)) + 1;
            const employmentNumber = `E-${String(seq).padStart(4, '0')}`;
            const signedOn = addCalendarDays(startOn, -3);
            const e = await prisma.erpEmployment.create({
                data: {
                    tenantId, bookId: book.id, employeeId, employmentNumber, scheduledStartOn: asDate(startOn),
                    timeZone: 'Europe/Sofia', accountUserId, createdByUserId: system,
                },
            });
            const contract = await prisma.erpEmploymentContractVersion.create({
                data: {
                    tenantId, employmentId: e.id, revision: 1, changeKind: 'INITIAL', signedOn: asDate(signedOn), effectiveFrom: asDate(startOn),
                    positionTitle: 'Accountant', occupationCode: '24112001', contractBasis: 'INDEFINITE', workDays, dailyMinutes: 480,
                    startMinute, breakMinutes: 60, annualLeaveDays, baseSalary: '1850.00', salaryCurrency: 'EUR',
                    contentHash: 'c'.repeat(64), createdByUserId: system,
                },
            });
            const submitBy = asDate(registerDeadline('HIRE', signedOn));
            const event = await prisma.erpEmploymentEvent.create({
                data: {
                    tenantId, employmentId: e.id, eventKind: 'HIRE', contractVersionId: contract.id, occurredOn: asDate(signedOn),
                    effectiveOn: asDate(startOn), submitBy, createdByUserId: system,
                },
            });
            const made = { id: e.id, employmentNumber, contractVersionId: contract.id };
            if (until === 'PREPARING') return made;
            authority ??= await addAuthority();
            const s = await prisma.erpEmploymentSubmission.create({
                data: {
                    tenantId, employmentId: e.id, eventId: event.id, attempt: 1, submissionKind: 'INITIAL', contractVersionId: contract.id,
                    registerPayload: '{"format":"fixture"}', payloadHash: 'd'.repeat(64), submitBy, preparedByUserId: system,
                },
            });
            const now = new Date();
            const steps: Array<Parameters<typeof prisma.erpEmploymentSubmission.update>[0]['data']> = [
                { status: 'VALIDATED', validatedAt: now },
                { status: 'APPROVED', approvedByUserId: second, approvedAt: now },
                { status: 'READY', authorityId: authority, handedOffByUserId: system, handedOffAt: now },
                { status: 'RECEIVED', portalReference: `IN-${suffix}-${seq}`, receivedOn: asDate(signedOn) },
                {
                    status: 'ACCEPTED', protocolReference: `PR-${suffix}-${seq}`, protocolOn: asDate(signedOn), protocolSha256: 'e'.repeat(64),
                    resultRecordedAt: now, resultByUserId: system,
                },
                { employeeCopyOn: asDate(signedOn), employeeCopyByUserId: system },
            ];
            // Registered, and the person still has no copy of the record.
            if (until === 'REGISTERED') steps.pop();
            for (const data of steps) {
                await prisma.erpEmploymentSubmission.update({ where: { id: s.id }, data: { ...data, version: { increment: 1 } } });
            }
            await prisma.erpEmploymentEvent.update({ where: { id: event.id }, data: { status: 'REGISTERED', version: 2 } });
            await prisma.erpEmployment.update({
                where: { id: e.id },
                data: { ...(until === 'REGISTERED' ? {} : { status: 'READY_TO_START' as const }), registeredStartOn: asDate(startOn), version: { increment: 1 } },
            });
            if (until === 'ACTIVE') {
                await prisma.erpEmployment.update({
                    where: { id: e.id },
                    data: { status: 'ACTIVE', actualStartOn: asDate(startOn), version: { increment: 1 } },
                });
            }
            return made;
        },
        async cleanup() {
            if (former === undefined) delete process.env.MODULE_PREVIEW_ERP_TENANTS;
            else process.env.MODULE_PREVIEW_ERP_TENANTS = former;
            const mine = { where: { tenantId } };
            await deleteAuditRowsForTenants(prisma, [tenantId]);
            await prisma.task.deleteMany(mine);
            await prisma.erpTimeMonthApproval.deleteMany(mine);
            await prisma.erpEmployment.deleteMany(mine);
            await prisma.erpEmployeeStatutoryRecord.deleteMany(mine);
            await prisma.erpNapAuthority.deleteMany(mine);
            await prisma.erpBook.deleteMany(mine);
            await prisma.employee.updateMany({ ...mine, data: { managerEmployeeId: null } });
            await prisma.employee.deleteMany(mine);
            await prisma.tenant.update({ where: { id: tenantId }, data: { deletedAt: new Date() } });
            await prisma.tenantMembership.deleteMany(mine);
            await prisma.tenant.delete({ where: { id: tenantId } });
            await prisma.organization.delete({ where: { id: org.id } });
            await deleteAuditRowsForUsers(prisma, users);
            await prisma.user.deleteMany({ where: { id: { in: users } } });
        },
    };
}
