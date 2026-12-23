/**
 * ERP'S EMPLOYMENT RECORDS (Inflect Business P22), against the real database:
 * nobody changes their own employment, and a hire's or a leaver's steps are
 * read by everybody who manages employment and by nobody else (owner
 * decisions 2026-12-22).
 *
 * "Own" is a linked account or the sign-in address in the HR directory. The
 * steps are tasks of the shared engine, so each assertion is asked of the
 * task list too, and of the row policy itself.
 */
import { randomUUID } from 'crypto';
import { Role, type PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { openHrWorkspace, todayPlus, type HrWorkspace } from '../helpers/erp-hr-fixtures';
import { workingDayFrom } from '../helpers/erp-hr-routes';
import type { RequestContext } from '@/app-layer/types';
import { cancelAbsence, decideAbsence, recordAbsence, saveMedical } from '@/app-layer/usecases/erp/hr/absences';
import { changeContract, readPay } from '@/app-layer/usecases/erp/hr/contracts';
import {
    cancelEmployment, createEmployment, endEmployment, getEmployment, linkEmploymentAccount, restrictEmployment, startEmployment, terminateEmployment,
} from '@/app-layer/usecases/erp/hr/employments';
import { cancelEmploymentEvent, escalateEmploymentEvent, listEmploymentEvents } from '@/app-layer/usecases/erp/hr/events';
import { recordOpeningLeave, requestMyLeave } from '@/app-layer/usecases/erp/hr/leave';
import { ownEmployeeIdsInTx } from '@/app-layer/usecases/erp/hr/own';
import { saveStatutory } from '@/app-layer/usecases/erp/hr/statutory';
import { completeHrStep, listHrSteps } from '@/app-layer/usecases/erp/hr/steps';
import { approveSubmission, prepareSubmission, stepSubmission } from '@/app-layer/usecases/erp/hr/submissions';
import { getTask, listTasks } from '@/app-layer/usecases/task';
import { runInTenantContext } from '@/lib/db-context';
import type { ContractTermsInput, EmploymentCreateInput } from '@/lib/erp/hr/wire';
import type { RestrictedPermissionKey } from '@/lib/permissions';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(240_000);

const ALL_PAY: Exclude<RestrictedPermissionKey, 'erp.treasury_view'>[] = ['erp.payroll_view', 'erp.bank_view', 'erp.medical_view'];
const TERMS: ContractTermsInput = {
    signedOn: todayPlus(-1), effectiveFrom: todayPlus(6), positionTitle: 'Clerk', occupationCode: '43212005', contractBasis: 'INDEFINITE',
    workDays: [1, 2, 3, 4, 5], dailyMinutes: 480, startMinute: 540, breakMinutes: 60, annualLeaveDays: 20, baseSalary: '1850.00',
};

let ws: HrWorkspace;
/** Two people who manage employment and read pay, one without the pay key, and a member who manages none. */
let hr: RequestContext;
let colleague: RequestContext;
let noPay: RequestContext;
let reader: RequestContext;

beforeAll(async () => {
    ws = await openHrWorkspace(prisma, 'own');
    hr = await ws.ctxOf(await ws.addMember('hr', Role.OWNER, ALL_PAY));
    colleague = await ws.ctxOf(await ws.addMember('colleague', Role.ADMIN, ALL_PAY));
    noPay = await ws.ctxOf(await ws.addMember('nopay', Role.ADMIN));
    reader = await ws.ctxOf(await ws.addMember('reader', Role.READER));
});
afterAll(async () => {
    await ws.cleanup();
    await prisma.$disconnect();
});

async function reasonOf(act: Promise<unknown>): Promise<string> {
    try {
        await act;
    } catch (err) {
        const e = err as { message?: string; details?: { reason?: string } };
        return e.details?.reason ?? `no reason: ${e.message}`;
    }
    return 'accepted';
}

const hireInput = (employeeId: string, over: Partial<EmploymentCreateInput> = {}): EmploymentCreateInput => ({
    bookId: ws.bookId, employeeId, profile: 'PRIVATE_SECTOR_LABOUR_CONTRACT', createKey: `key-${randomUUID()}`, contract: TERMS, ...over,
});
const hire = async (ctx: RequestContext, name: string) => createEmployment(ctx, hireInput(await ws.addEmployee(name)));
const addressOf = async (ctx: RequestContext) => (await prisma.user.findUniqueOrThrow({ where: { id: ctx.userId as string } })).email;
const refusals = (ctx: RequestContext) =>
    prisma.auditLog.count({ where: { tenantId: ws.tenantId, action: 'AUTHZ_DENIED', userId: ctx.userId } });

describe('one’s own employment', () => {
    /** Every act that changes an employment, a register record, pay, hours or leave, by its name. */
    const changes = (ctx: RequestContext, on: { employmentId: string; eventId: string; submissionId: string; absenceId: string; stepId: string }) => {
        const v = { expectedVersion: 1 };
        const { employmentId, eventId, submissionId, absenceId } = on;
        return {
            changeContract: () => changeContract(ctx, employmentId, { ...v, changeKind: 'AMENDMENT', terms: { ...TERMS, baseSalary: '9999.00' }, commandId: randomUUID() }),
            cancelEmployment: () => cancelEmployment(ctx, employmentId, v),
            startEmployment: () => startEmployment(ctx, employmentId, { ...v, actualStartOn: todayPlus(0) }),
            terminateEmployment: () => terminateEmployment(ctx, employmentId, { ...v, occurredOn: todayPlus(0), effectiveOn: todayPlus(0), terminationGround: 'MUTUAL_AGREEMENT' }),
            endEmployment: () => endEmployment(ctx, employmentId, v),
            restrictEmployment: () => restrictEmployment(ctx, employmentId, v),
            unlinkAccount: () => linkEmploymentAccount(ctx, employmentId, { ...v, accountUserId: null }),
            recordOpeningLeave: () => recordOpeningLeave(ctx, employmentId, { openingDays: 30, asOf: todayPlus(-10) }),
            saveStatutory: () => saveStatutory(ctx, employmentId, { ...v, statutoryName: 'Synthetic Self', identifierKind: 'EGN', personalIdentifier: '9001011239' }),
            completeHrStep: () => completeHrStep(ctx, employmentId, on.stepId),
            cancelEvent: () => cancelEmploymentEvent(ctx, eventId, v),
            escalateEvent: () => escalateEmploymentEvent(ctx, eventId, { ...v, escalationReference: 'SYN-ESC' }),
            prepareSubmission: () => prepareSubmission(ctx, eventId),
            stepSubmission: () => stepSubmission(ctx, submissionId, { ...v, step: 'VALIDATE' }),
            approveSubmission: () => approveSubmission(ctx, submissionId, v),
            saveMedical: () => saveMedical(ctx, absenceId, { ...v, medicalCertificateRef: 'SYN-1' }),
        };
    };

    it('is every directory person a linked employment or the address names, and nobody else', async () => {
        const self = await ws.ctxOf(await ws.addMember('both_ways', Role.OWNER, ALL_PAY));
        const linked = await ws.addEmployee('Synthetic Linked');
        await ws.employ({ employeeId: linked, startOn: todayPlus(-40), accountUserId: self.userId as string });
        const listed = await ws.addEmployee('Synthetic Listed');
        const alike = await ws.addEmployee('Synthetic Alike');
        const address = await addressOf(self);
        await prisma.employee.update({ where: { id: listed }, data: { workEmail: address } });
        await prisma.employee.update({ where: { id: alike }, data: { workEmail: address.replace('_', 'x') } });

        const own = await runInTenantContext(self, (db) => ownEmployeeIdsInTx(db, self));
        expect([...own].sort()).toEqual([linked, listed].sort());
        expect((await runInTenantContext(colleague, (db) => ownEmployeeIdsInTx(db, colleague))).size).toBe(0);
    });

    it.each(['a linked account', 'the address in the HR directory alone'])('is read and never changed by its own person, known by %s', async (how) => {
        const linked = how === 'a linked account';
        const self = await ws.ctxOf(await ws.addMember(linked ? 'linked' : 'listed', Role.OWNER, ALL_PAY));
        const employeeId = await ws.addEmployee('Synthetic Self');
        // The directory writes addresses its own way.
        if (!linked) await prisma.employee.update({ where: { id: employeeId }, data: { workEmail: (await addressOf(self)).toUpperCase() } });
        const e = await ws.employ({ employeeId, startOn: todayPlus(-40), accountUserId: linked ? (self.userId as string) : null });
        const ill = workingDayFrom(todayPlus(-19), -1);
        const absence = await recordAbsence(hr, {
            employmentId: e.id, absenceKind: 'SICKNESS', startsOn: ill, endsOn: ill, commandId: randomUUID(),
        });
        const event = await prisma.erpEmploymentEvent.findFirstOrThrow({ where: { employmentId: e.id }, include: { submissions: true } });
        const on = { employmentId: e.id, eventId: event.id, submissionId: event.submissions[0].id, absenceId: absence.id, stepId: 'no-step' };

        const before = await prisma.erpEmployment.findUniqueOrThrow({ where: { id: e.id } });
        const acts = changes(self, on);
        const said: Record<string, string> = {};
        for (const [name, act] of Object.entries(acts)) said[name] = await reasonOf(act());
        expect(said).toEqual(Object.fromEntries(Object.keys(acts).map((name) => [name, 'ERP_HR_OWN_RECORD'])));
        expect(await refusals(self)).toBe(Object.keys(acts).length);
        expect(await prisma.erpEmployment.findUniqueOrThrow({ where: { id: e.id } })).toEqual(before);

        // They read it, told that a colleague changes it, and are offered nothing.
        const detail = await getEmployment(self, e.id);
        expect(detail.own).toBe(true);
        expect(Object.entries(detail.can).filter(([, may]) => may).map(([name]) => name)).toEqual(['readPay', 'readBank']);
        expect(await readPay(self, e.id)).toBeDefined();
        const events = (await listEmploymentEvents(self, {})).items.filter((x) => x.employmentId === e.id);
        expect(events.length).toBeGreaterThan(0);
        for (const x of events) expect(Object.values(x.can).some(Boolean)).toBe(false);
        // A colleague works it as anybody else's.
        expect((await getEmployment(colleague, e.id)).own).toBe(false);
        expect(await reasonOf(recordOpeningLeave(colleague, e.id, { openingDays: 3, asOf: todayPlus(-10) }))).not.toBe('ERP_HR_OWN_RECORD');
    });

    it('is not opened for oneself, nor linked to one’s own account by oneself', async () => {
        const self = await ws.ctxOf(await ws.addMember('opener', Role.OWNER, ALL_PAY));
        const employeeId = await ws.addEmployee('Synthetic Opener');
        await prisma.employee.update({ where: { id: employeeId }, data: { workEmail: await addressOf(self) } });
        expect(await reasonOf(createEmployment(self, hireInput(employeeId)))).toBe('ERP_HR_OWN_RECORD');
        expect(await reasonOf(createEmployment(self, hireInput(await ws.addEmployee('Somebody Else'), { accountUserId: self.userId })))).toBe('ERP_HR_OWN_RECORD');
        const other = await hire(hr, 'Synthetic Other');
        expect(await reasonOf(linkEmploymentAccount(self, other.id, { accountUserId: self.userId as string, expectedVersion: other.version }))).toBe('ERP_HR_OWN_RECORD');
        expect(await prisma.erpEmployment.count({ where: { tenantId: ws.tenantId, OR: [{ employeeId }, { accountUserId: self.userId }] } })).toBe(0);
        expect((await createEmployment(hr, hireInput(employeeId, { accountUserId: self.userId }))).own).toBe(false);
    });

    it('takes a like address for nobody’s, and leaves asking for one’s own leave alone', async () => {
        const self = await ws.ctxOf(await ws.addMember('a_b', Role.OWNER, ALL_PAY));
        const employeeId = await ws.addEmployee('Synthetic Like');
        // `_` stands for any letter in the database's own comparison.
        await prisma.employee.update({ where: { id: employeeId }, data: { workEmail: (await addressOf(self)).replace('a_b', 'axb') } });
        const like = await ws.employ({ employeeId, startOn: todayPlus(-40) });
        expect((await getEmployment(self, like.id)).own).toBe(false);

        const mine = await ws.employ({ employeeId: await ws.addEmployee('Synthetic Mine'), startOn: todayPlus(-300), accountUserId: self.userId });
        const asked = await requestMyLeave(self, { absenceKind: 'PAID_LEAVE', startsOn: todayPlus(20), endsOn: workingDayFrom(todayPlus(24), 1), commandId: randomUUID() });
        expect(await prisma.erpAbsence.count({ where: { employmentId: mine.id } })).toBe(1);
        expect(await reasonOf(decideAbsence(self, asked.id, { approve: true, expectedVersion: 1 }))).not.toBe('accepted');
        expect((await cancelAbsence(self, asked.id, { expectedVersion: 1 })).absenceStatus).toBe('CANCELLED');
    });
});

describe('the steps of a hire or a leaver', () => {
    const titlesOf = async (ctx: RequestContext, employmentNumber: string) =>
        (await listTasks(ctx, {})).filter((t) => t.title.endsWith(employmentNumber)).map((t) => t.title).sort();
    const stepIds = async (employmentId: string) =>
        (await prisma.taskLink.findMany({ where: { tenantId: ws.tenantId, entityType: 'EMPLOYMENT', entityId: employmentId }, select: { taskId: true } })).map((l) => l.taskId);
    /** What the row policies alone hand a request: the task, its link and its watchers. */
    const rowsOf = (ctx: RequestContext, ids: string[]) =>
        runInTenantContext(ctx, async (db) => [
            await db.task.count({ where: { id: { in: ids } } }),
            await db.taskLink.count({ where: { taskId: { in: ids } } }),
        ]);

    it('reach everybody who manages employment, and nobody else', async () => {
        const made = await hire(hr, 'Synthetic Steps');
        const ids = await stepIds(made.id);
        expect(ids).toHaveLength(2);
        expect(await prisma.task.count({ where: { id: { in: ids }, visibleToAudience: 'ERP_HR', visibleToUserId: null, assigneeUserId: hr.userId } })).toBe(2);
        const titles = await titlesOf(hr, made.employmentNumber);
        expect(titles).toHaveLength(2);
        for (const ctx of [colleague, noPay]) {
            expect(await titlesOf(ctx, made.employmentNumber)).toEqual(titles);
            expect((await listHrSteps(ctx, made.id)).map((s) => s.taskId).sort()).toEqual([...ids].sort());
            expect(await rowsOf(ctx, ids)).toEqual([2, 2]);
        }
        // A member who manages none, a key and an agent carrying the manager's own permissions.
        const strangers: RequestContext[] = [reader, { ...hr, apiKeyId: 'key-1' }, { ...hr, agentId: 'agent-1' }];
        for (const ctx of strangers) {
            expect(await titlesOf(ctx, made.employmentNumber)).toEqual([]);
            expect(await rowsOf(ctx, ids)).toEqual([0, 0]);
            expect(await reasonOf(getTask(ctx, ids[0]))).toMatch(/not found/i);
        }
    });

    it('a colleague closes a leaver’s, and the person leaving does not', async () => {
        const self = await ws.ctxOf(await ws.addMember('leaver', Role.OWNER, ALL_PAY));
        const e = await ws.employ({ employeeId: await ws.addEmployee('Synthetic Leaver'), startOn: todayPlus(-60), accountUserId: self.userId });
        const { version } = await getEmployment(hr, e.id);
        await terminateEmployment(hr, e.id, {
            expectedVersion: version, occurredOn: todayPlus(0), effectiveOn: todayPlus(0), terminationGround: 'MUTUAL_AGREEMENT',
        });
        const review = (await listHrSteps(colleague, e.id)).find((s) => s.step === 'ACCESS_REVIEW')!;
        expect(review).toMatchObject({ done: false, canComplete: true });
        expect((await listHrSteps(self, e.id)).every((s) => !s.canComplete)).toBe(true);
        expect(await reasonOf(completeHrStep(self, e.id, review.taskId))).toBe('ERP_HR_OWN_RECORD');
        expect(await completeHrStep(colleague, e.id, review.taskId)).toMatchObject({ done: true, canComplete: false });
        expect((await listHrSteps(hr, e.id)).find((s) => s.taskId === review.taskId)).toMatchObject({ done: true });
    });

    it('of a restricted employment stay with those who may read pay, whoever restricted it', async () => {
        const made = await hire(hr, 'Synthetic Restricted');
        const ids = await stepIds(made.id);
        expect(await titlesOf(noPay, made.employmentNumber)).toHaveLength(2);
        expect(await restrictEmployment(noPay, made.id, { expectedVersion: made.version })).toEqual({ id: made.id, restricted: true });
        expect(await prisma.task.count({ where: { id: { in: ids }, visibleToAudience: 'ERP_HR_RESTRICTED' } })).toBe(2);
        expect(await titlesOf(noPay, made.employmentNumber)).toEqual([]);
        expect(await rowsOf(noPay, ids)).toEqual([0, 0]);
        expect(await titlesOf(colleague, made.employmentNumber)).toHaveLength(2);
        expect(await rowsOf(colleague, ids)).toEqual([2, 2]);
    });
});
