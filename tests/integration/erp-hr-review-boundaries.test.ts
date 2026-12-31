/**
 * P22.H — ERP'S EMPLOYMENT RECORDS AND THE REST OF THE PRODUCT (Inflect
 * Business), against the real database and the product's own jobs.
 *
 * What the part carries: ending an employment in ERP is not a leaver for the
 * directory, and a leaver in HR does not end an employment; an erasure
 * restricts what the law keeps and leaves nothing of the account behind; a
 * purged workspace keeps exactly the ten tables the retention policy names; a
 * step of a workspace without ERP is neither shown nor sent, nor sent later;
 * and both key rotations reach every encrypted column, frozen rows included.
 */
const mockDisable = jest.fn(async () => undefined);
jest.mock('@/app-layer/integrations/identity-writer-factory', () => ({
    resolveDirectoryWriter: jest.fn(async () => ({
        kind: 'live',
        writer: {
            provider: 'entra-id',
            selfAccountIds: [],
            readState: async () => ({ enabled: true, priorState: { accountEnabled: true } }),
            disable: () => mockDisable(),
        },
        close: async () => undefined,
        readiness: { readiness: 'WRITE_READY', detail: 'stub writer' },
    })),
}));
const mockEnqueue = jest.fn(async (..._args: unknown[]) => ({ id: 'job' }));
jest.mock('@/app-layer/jobs/queue', () => ({
    ...jest.requireActual('@/app-layer/jobs/queue'),
    enqueue: (...args: unknown[]) => mockEnqueue(...args),
}));

import { randomUUID } from 'crypto';
import { Role, type IdentityWriteMode, type PrismaClient } from '@prisma/client';
import { elapseDekHold } from '../helpers/dek-rotation';
import { prismaTestClient } from '../helpers/db';
import { asDate, openHrWorkspace, todayPlus, type HrWorkspace } from '../helpers/erp-hr-fixtures';
import type { RequestContext } from '@/app-layer/types';
import { eraseUser, ErasureBlockedError } from '@/app-layer/jobs/dsar-erasure';
import { runKeyRotation } from '@/app-layer/jobs/key-rotation';
import { dispatchTaskReminders } from '@/app-layer/jobs/task-reminder-dispatch';
import { runTenantDekRotation } from '@/app-layer/jobs/tenant-dek-rotation';
import { cancelAbsence, decideAbsence, readMedical, recordAbsence } from '@/app-layer/usecases/erp/hr/absences';
import { readPay } from '@/app-layer/usecases/erp/hr/contracts';
import {
    createEmployment, endEmployment, getEmployment, linkEmploymentAccount, listEmployments, terminateEmployment,
} from '@/app-layer/usecases/erp/hr/employments';
import { restrictEmploymentRecordsOf } from '@/app-layer/usecases/erp/hr/erasure';
import { listEmploymentEvents } from '@/app-layer/usecases/erp/hr/events';
import { approveTimeMonth, getTimeMonth } from '@/app-layer/usecases/erp/hr/months';
import { approveShifts, recordShift } from '@/app-layer/usecases/erp/hr/shifts';
import { readStatutory } from '@/app-layer/usecases/erp/hr/statutory';
import { listHrSteps } from '@/app-layer/usecases/erp/hr/steps';
import { readSubmissionPayload } from '@/app-layer/usecases/erp/hr/submissions';
import { runHrisSync } from '@/app-layer/usecases/hris-sync';
import { runIdentityLeaverPass } from '@/app-layer/usecases/identity-leaver-pass';
import { getTask, getTaskMetrics, listTasks } from '@/app-layer/usecases/task';
import { removeTenantMember } from '@/app-layer/usecases/tenant-admin';
import { purgeSoftDeletedTenants } from '@/app-layer/usecases/tenant-purge';
import { ENCRYPTED_FIELDS } from '@/lib/security/encrypted-fields';
import { _resetKeyCache, decryptField, decryptWithKey, encryptField, encryptWithKey, hashForLookup } from '@/lib/security/encryption';
import { _resetTenantDekCache, ensureTenantDek, getTenantDek, rotateTenantDek } from '@/lib/security/tenant-key-manager';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(240_000);

/** The ten tables docs/data-retention.md keeps for fifty years. */
const KEPT = [
    'ErpAbsence', 'ErpEmployeeStatutoryRecord', 'ErpEmployment', 'ErpEmploymentContractVersion', 'ErpEmploymentEvent',
    'ErpEmploymentSubmission', 'ErpLeaveEntry', 'ErpShift', 'ErpTimeMonthApproval', 'ErpTimeMonthLine',
] as const;
const EGN = '9001011239';
const IBAN = 'BG80BNBG96611020345678';
const NOTE = 'synthetic medical note';

const opened: HrWorkspace[] = [];
async function workspace(label: string): Promise<HrWorkspace> {
    const ws = await openHrWorkspace(prisma, `edge-${label}`);
    opened.push(ws);
    return ws;
}

afterAll(async () => {
    for (const ws of opened.reverse()) {
        for (const t of [
            'Notification', 'NotificationOutbox', 'IdentityWriteJournal', 'IntegrationExecution', 'IdentityAccountLink',
            'ConnectedIdentityAccount', 'IntegrationConnection', 'TenantSecuritySettings', 'TaskReminder',
        ]) {
            await prisma.$executeRawUnsafe(`DELETE FROM "${t}" WHERE "tenantId" = $1`, ws.tenantId);
        }
        await ws.cleanup();
    }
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

/** The stored row, byte for byte. */
const rowOf = async (table: string, id: string) =>
    (await prisma.$queryRawUnsafe<Array<{ row: string }>>(`SELECT to_jsonb(t)::text AS row FROM "${table}" t WHERE "id" = $1`, id))[0]?.row;
const countOf = async (table: string, tenantId: string) =>
    (await prisma.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM "${table}" WHERE "tenantId" = $1`, tenantId))[0].n;
const countsOf = async (tenantId: string) => Object.fromEntries(await Promise.all(KEPT.map(async (t) => [t, await countOf(t, tenantId)] as const)));

async function terminate(ctx: RequestContext, employmentId: string, day: string, end = true) {
    const at = await getEmployment(ctx, employmentId);
    const after = await terminateEmployment(ctx, employmentId, {
        occurredOn: day, effectiveOn: day, terminationGround: 'MUTUAL_AGREEMENT', expectedVersion: at.version,
    });
    return end ? endEmployment(ctx, employmentId, { expectedVersion: after.version }) : after;
}

/** An employment of a person hired through the usecase, so its steps are open for `ctx`. */
async function hire(ws: HrWorkspace, ctx: RequestContext, name: string) {
    return createEmployment(ctx, {
        bookId: ws.bookId, employeeId: await ws.addEmployee(name), profile: 'PRIVATE_SECTOR_LABOUR_CONTRACT', createKey: `key-${randomUUID()}`,
        contract: {
            signedOn: todayPlus(-1), effectiveFrom: todayPlus(6), positionTitle: 'Clerk', occupationCode: '43212005', contractBasis: 'INDEFINITE',
            workDays: [1, 2, 3, 4, 5], dailyMinutes: 480, startMinute: 540, breakMinutes: 60, annualLeaveDays: 20, baseSalary: '1850.00',
        },
    });
}

// ─── 1 and 2: the directory and HR ─────────────────────────────────────────

/** Somebody with a directory account, matched to them by address, and an employment. */
async function directoryPerson(ws: HrWorkspace, mode: IdentityWriteMode) {
    const { tenantId } = ws;
    await prisma.tenantSecuritySettings.create({ data: { tenantId, identityLeaverMode: mode } });
    const employeeId = await ws.addEmployee('Synthetic Leaver');
    const { workEmail } = await prisma.employee.findUniqueOrThrow({ where: { id: employeeId } });
    const entra = await prisma.integrationConnection.create({ data: { tenantId, provider: 'entra-id', name: 'entra', configJson: {} } });
    const hris = await prisma.integrationConnection.create({ data: { tenantId, provider: 'bamboohr', name: 'hris', configJson: {} } });
    const account = await prisma.connectedIdentityAccount.create({
        data: {
            tenantId, provider: 'entra-id', connectionId: entra.id, externalUserId: `ext-${randomUUID()}`, email: workEmail, syncedAt: new Date(),
            onPremisesSyncEnabled: false, onPremStateObservedAt: new Date(),
        },
    });
    await prisma.identityAccountLink.create({
        data: { tenantId, employeeId, connectedAccountId: account.id, matchMethod: 'EMAIL_EXACT', lastVerifiedAt: new Date() },
    });
    const e = await ws.employ({ employeeId, startOn: todayPlus(-30) });
    const hr = await ws.ctxOf(await ws.addMember('hr', Role.ADMIN, ['erp.payroll_view']));
    return { tenantId, employeeId, workEmail, accountId: account.id, hrisId: hris.id, employmentId: e.id, hr };
}

type Reported = { fullName: string; workEmail: string; status: 'ACTIVE' | 'TERMINATED'; managerEmail?: string };
const syncHr = (tenantId: string, connectionId: string, people: Reported[]) =>
    runHrisSync({
        tenantId,
        connectionId,
        provider: {
            listEmployees: async () => ({ employees: people.map((p) => ({ externalId: p.workEmail, ...p })), complete: true, resumeToken: null }),
        } as never,
    });

describe('ending an employment and the directory', () => {
    it.each(['DRY_RUN', 'AUTOMATIC'] as const)('makes nobody a leaver at %s; HR still does, and does not end the employment', async (mode) => {
        const ws = await workspace(`leaver-${mode === 'DRY_RUN' ? 'dry' : 'auto'}`);
        const p = await directoryPerson(ws, mode);
        const pass = () => runIdentityLeaverPass({ tenantId: p.tenantId, provider: 'entra-id' });
        mockDisable.mockClear();

        const before = await pass();
        const [employee, account] = [await rowOf('Employee', p.employeeId), await rowOf('ConnectedIdentityAccount', p.accountId)];
        mockEnqueue.mockClear();
        expect(await terminate(p.hr, p.employmentId, todayPlus(-1))).toMatchObject({ status: 'ENDED' });

        expect(mockEnqueue.mock.calls).toEqual([]);
        expect(await rowOf('Employee', p.employeeId)).toBe(employee);
        const after = await pass();
        expect({ status: after.status, counts: after.counts }).toEqual({ status: before.status, counts: before.counts });
        expect(after.counts).toEqual({});
        expect(mockDisable).not.toHaveBeenCalled();
        expect(await prisma.identityWriteJournal.count({ where: { tenantId: p.tenantId } })).toBe(0);
        expect(await rowOf('ConnectedIdentityAccount', p.accountId)).toBe(account);

        // HR says they left: the pass finds them exactly as it did before ERP existed.
        const ended = await rowOf('ErpEmployment', p.employmentId);
        await syncHr(p.tenantId, p.hrisId, [{ fullName: 'Synthetic Leaver', workEmail: p.workEmail, status: 'TERMINATED' }]);
        const found = await pass();
        expect(Object.values(found.counts).reduce((a, b) => a + (b ?? 0), 0)).toBe(1);
        expect(mockDisable).toHaveBeenCalledTimes(mode === 'AUTOMATIC' ? 1 : 0);
        expect(await prisma.identityWriteJournal.count({ where: { tenantId: p.tenantId } })).toBe(mode === 'AUTOMATIC' ? 1 : 0);
        expect(await rowOf('ErpEmployment', p.employmentId)).toBe(ended);
    });
});

describe('what HR reports about somebody employed', () => {
    it('renames, moves, ends or drops them without touching the employment, and ERP writes nothing back', async () => {
        const ws = await workspace('hris');
        const p = await directoryPerson(ws, 'DISABLED');
        const managerId = await ws.addEmployee('Synthetic Manager');
        const manager = await prisma.employee.findUniqueOrThrow({ where: { id: managerId } });
        // Enough others that dropping one is not refused as a broken feed.
        const others: Reported[] = Array.from({ length: 12 }, (_, i) => ({ fullName: `Other ${i}`, workEmail: `o${i}-${randomUUID().slice(0, 6)}@example.test`, status: 'ACTIVE' }));
        const boss: Reported = { fullName: manager.fullName, workEmail: manager.workEmail, status: 'ACTIVE' };
        const me = (over: Partial<Reported>): Reported => ({ fullName: 'Renamed Leaver', workEmail: p.workEmail, status: 'ACTIVE', managerEmail: manager.workEmail, ...over });
        const employment = await rowOf('ErpEmployment', p.employmentId);
        const seen = async () => {
            expect(await rowOf('ErpEmployment', p.employmentId)).toBe(employment);
            const row = await rowOf('Employee', p.employeeId);
            const view = await getEmployment(p.hr, p.employmentId);
            const listed = (await listEmployments(p.hr, {})).items.find((e) => e.id === p.employmentId);
            expect(listed?.employeeName).toBe(view.employeeName);
            // Reading an employment never writes the person.
            expect(await rowOf('Employee', p.employeeId)).toBe(row);
            return view;
        };

        await syncHr(p.tenantId, p.hrisId, [...others, boss, me({})]);
        expect(await seen()).toMatchObject({ employeeName: 'Renamed Leaver', status: 'ACTIVE' });
        expect((await prisma.employee.findUniqueOrThrow({ where: { id: p.employeeId } })).managerEmployeeId).toBe(managerId);
        await syncHr(p.tenantId, p.hrisId, [...others, boss, me({ status: 'TERMINATED' })]);
        expect(await seen()).toMatchObject({ status: 'ACTIVE', endedOn: null });
        await syncHr(p.tenantId, p.hrisId, [...others, boss, me({})]);
        await syncHr(p.tenantId, p.hrisId, [...others, boss]);
        expect((await prisma.employee.findUniqueOrThrow({ where: { id: p.employeeId } })).status).toBe('TERMINATED');
        expect(await seen()).toMatchObject({ employeeName: 'Renamed Leaver', status: 'ACTIVE', endedOn: null });

        // The directory row itself goes; the employment stays, unnamed and still workable.
        await prisma.identityAccountLink.deleteMany({ where: { tenantId: p.tenantId } });
        await prisma.employee.delete({ where: { id: p.employeeId } });
        expect(await rowOf('ErpEmployment', p.employmentId)).toBe(employment);
        expect(await getEmployment(p.hr, p.employmentId)).toMatchObject({ employeeName: null, status: 'ACTIVE' });
        expect(await terminate(p.hr, p.employmentId, todayPlus(-1))).toMatchObject({ status: 'ENDED' });
        expect(await prisma.employee.findUnique({ where: { id: p.employeeId } })).toBeNull();
    });
});

// ─── A person with everything ──────────────────────────────────────────────

/** An ended month of work: every one of the ten tables holds something. */
async function fullRecord(ws: HrWorkspace, accountUserId: string | null = null) {
    const { tenantId } = ws;
    const hrUserId = await ws.addMember('hr', Role.ADMIN, ['erp.payroll_view', 'erp.bank_view', 'erp.medical_view']);
    const secondUserId = await ws.addMember('second', Role.ADMIN);
    const hr = await ws.ctxOf(hrUserId);
    const second = await ws.ctxOf(secondUserId);
    const employeeId = await ws.addEmployee('Synthetic Everything');
    const e = await ws.employ({ employeeId, startOn: '2026-11-26', accountUserId });
    await prisma.erpEmployeeStatutoryRecord.create({
        data: {
            tenantId, employeeId, statutoryName: 'Синтетичен Човек', identifierKind: 'EGN', personalIdentifier: EGN, bankIban: IBAN,
            personalIdentifierHash: hashForLookup(`erp:personal-number:${EGN}`), createdByUserId: hrUserId, updatedByUserId: hrUserId,
        },
    });
    const ids: string[] = [];
    for (const workedOn of ['2026-11-26', '2026-11-27', '2026-11-30']) {
        ids.push((await recordShift(hr, { employmentId: e.id, workedOn, shiftKind: 'WORKED', startMinute: 540, endMinute: 1080, breakMinutes: 60, commandId: randomUUID() })).id);
    }
    await approveShifts(second, { shiftIds: ids });
    const month = await getTimeMonth(second, '2026-11');
    await approveTimeMonth(second, '2026-11', { expectedRevision: month.revision, contentHash: month.contentHash as string });
    const leave = await recordAbsence(hr, { employmentId: e.id, absenceKind: 'PAID_LEAVE', startsOn: '2026-12-01', endsOn: '2026-12-01', commandId: randomUUID() });
    await decideAbsence(second, leave.id, { approve: true, expectedVersion: leave.version });
    const ill = (day: string) =>
        recordAbsence(hr, { employmentId: e.id, absenceKind: 'SICKNESS', startsOn: day, endsOn: day, commandId: randomUUID(), medicalCertificateRef: 'E20260099887', medicalNote: NOTE });
    const kept = await ill('2026-12-03');
    const cancelled = await ill('2026-12-07');
    await cancelAbsence(hr, cancelled.id, { expectedVersion: cancelled.version });
    const submission = await prisma.erpEmploymentSubmission.findFirstOrThrow({ where: { employmentId: e.id } });
    return { employmentId: e.id, employeeId, hr, hrUserId, second, secondUserId, submissionId: submission.id, absences: [kept.id, cancelled.id] };
}
type FullRecord = Awaited<ReturnType<typeof fullRecord>>;

/** Every encrypted value of the record, as somebody holding the restricted keys reads it. */
async function readAll(r: FullRecord) {
    const statutory = await readStatutory(r.hr, r.employmentId);
    return JSON.stringify([
        await readPay(r.hr, r.employmentId), statutory, await readSubmissionPayload(r.hr, r.submissionId),
        await Promise.all(r.absences.map((id) => readMedical(r.hr, id))),
    ]);
}

// ─── 3: erasure, purge and removal ─────────────────────────────────────────

const erase = (userId: string) => eraseUser(userId, { db: prisma as never, afterCommit: async () => undefined });
async function leaveWorkspaces(userId: string) {
    await prisma.tenantMembership.deleteMany({ where: { userId } });
}

describe('an erasure of somebody employed', () => {
    it('restricts what the law keeps in every workspace, unlinks the account, and is safe to repeat', async () => {
        const ws = await workspace('dsar');
        const subject = await ws.addMember('subject', Role.READER);
        // One that already ended, the live one, one in a workspace whose ERP is switched off, and somebody else's.
        const closer = await ws.ctxOf(await ws.addMember('closer', Role.ADMIN));
        const past = await ws.employ({ employeeId: await ws.addEmployee('Synthetic Past'), startOn: '2026-08-03', accountUserId: subject });
        await terminate(closer, past.id, '2026-09-30');
        const r = await fullRecord(ws, subject);
        const elsewhere = await workspace('dsar-off');
        const far = await elsewhere.employ({ employeeId: await elsewhere.addEmployee('Synthetic Far'), startOn: '2026-12-01', accountUserId: subject });
        await prisma.organizationModuleGrant.deleteMany({ where: { organization: { slug: elsewhere.tenantId } } });
        const bystander = await ws.employ({ employeeId: await ws.addEmployee('Synthetic Bystander'), startOn: '2026-12-01', accountUserId: r.secondUserId });
        const [before, employee, other] = [await readAll(r), await rowOf('Employee', r.employeeId), await rowOf('ErpEmployment', bystander.id)];
        const counts = await countsOf(ws.tenantId);

        await expect(erase(subject)).rejects.toBeInstanceOf(ErasureBlockedError);
        expect(await prisma.erpEmployment.count({ where: { accountUserId: subject, restrictedAt: null } })).toBe(3);
        await leaveWorkspaces(subject);
        const receipt = await erase(subject);
        expect(receipt).toMatchObject({ employmentRecordsRestricted: 3, userDeleted: true });

        for (const id of [r.employmentId, past.id, far.id]) {
            expect(await prisma.erpEmployment.findUniqueOrThrow({ where: { id } })).toMatchObject({
                accountUserId: null, restrictionBasis: 'DSAR_ERASURE', restrictedAt: expect.any(Date),
            });
        }
        expect(await countsOf(ws.tenantId)).toEqual(counts);
        expect(await readAll(r)).toBe(before);
        expect(await rowOf('Employee', r.employeeId)).toBe(employee);
        expect(await rowOf('ErpEmployment', bystander.id)).toBe(other);

        // Nobody without the payroll key finds it any more, an OWNER included.
        const owner = await ws.ctxOf(await ws.addMember('owner', Role.OWNER));
        for (const ctx of [r.second, owner]) {
            expect(await reasonOf(getEmployment(ctx, r.employmentId))).toBe('ERP_HR_NOT_FOUND');
            expect((await listEmployments(ctx, {})).items.map((e) => e.id)).toEqual([bystander.id]);
            expect((await listEmploymentEvents(ctx, {})).items.every((e) => e.employmentId === bystander.id)).toBe(true);
            expect(JSON.stringify(await getTimeMonth(ctx, '2026-11'))).not.toContain('Synthetic Everything');
        }
        // It is not given back, and the work the law asks for still goes on.
        const row = await prisma.erpEmployment.findUniqueOrThrow({ where: { id: r.employmentId } });
        await expect(prisma.erpEmployment.update({ where: { id: row.id }, data: { restrictedAt: null, restrictionBasis: null, version: { increment: 1 } } })).rejects.toThrow();
        expect(await reasonOf(linkEmploymentAccount(r.hr, r.employmentId, { accountUserId: r.secondUserId, expectedVersion: row.version }))).not.toBe('accepted');
        expect(await terminate(r.hr, r.employmentId, todayPlus(-1))).toMatchObject({ status: 'ENDED' });

        const again = { ...(await prisma.erpEmployment.findUniqueOrThrow({ where: { id: r.employmentId } })) };
        expect(await restrictEmploymentRecordsOf(prisma as never, subject, new Date())).toBe(0);
        expect(await reasonOf(erase(subject))).not.toBe('accepted');
        expect(await prisma.erpEmployment.findUniqueOrThrow({ where: { id: r.employmentId } })).toEqual(again);
        // The trail says who acted by id only, and no longer names the subject.
        const trail = await prisma.auditLog.findMany({ where: { tenantId: ws.tenantId } });
        expect(trail.some((a) => a.userId === subject)).toBe(false);
        for (const secret of [EGN, IBAN, NOTE, 'Synthetic Everything']) expect(JSON.stringify(trail)).not.toContain(secret);
        // The salary as a value of its own: a hash or a request id may hold the bare digits.
        expect(JSON.stringify(trail)).not.toMatch(/(?<![\w-])1850(?![\w-])/);
    });

    it('erases somebody who only recorded or approved, and leaves their work readable', async () => {
        const ws = await workspace('actor');
        const r = await fullRecord(ws);
        const reader = await ws.ctxOf(await ws.addMember('payroll', Role.ADMIN, ['erp.payroll_view', 'erp.bank_view', 'erp.medical_view']));
        const before = await readAll({ ...r, hr: reader });
        const counts = await countsOf(ws.tenantId);
        // Recorder and approver alike: their ids are plain, so nothing refuses the delete.
        for (const userId of [r.hrUserId, r.secondUserId]) {
            await leaveWorkspaces(userId);
            expect(await erase(userId)).toMatchObject({ employmentRecordsRestricted: 0, userDeleted: true });
        }
        expect(await countsOf(ws.tenantId)).toEqual(counts);
        expect(await readAll({ ...r, hr: reader })).toBe(before);
        expect((await getEmployment(reader, r.employmentId)).restricted).toBe(false);
        expect(await getTimeMonth(reader, '2026-11')).toMatchObject({ state: 'APPROVED', approvedByName: null });
    });

    it('is refused, with nothing written, while steps the person opened still name them', async () => {
        const ws = await workspace('actor-steps');
        const userId = await ws.addMember('opener', Role.ADMIN, ['erp.payroll_view']);
        const e = await hire(ws, await ws.ctxOf(userId), 'Synthetic Hired');
        await leaveWorkspaces(userId);
        const refused = await erase(userId).then(() => null, (err: unknown) => err);
        expect(refused).toBeInstanceOf(ErasureBlockedError);
        // The task engine's own rule for whoever created a task; no ERP column is among the reasons.
        expect((refused as ErasureBlockedError).blockers.map((b) => `${b.table}.${b.column}`)).toEqual(['Task.createdByUserId']);
        expect(await prisma.erpEmployment.findUniqueOrThrow({ where: { id: e.id } })).toMatchObject({ restrictedAt: null, createdByUserId: userId });
    });
});

describe('a purged workspace', () => {
    it('keeps the ten tables whole and readable, and nothing else of the people', async () => {
        const ws = await workspace('purge');
        await ensureTenantDek(ws.tenantId);
        const r = await fullRecord(ws);
        await hire(ws, r.hr, 'Synthetic Hired');
        const counts = await countsOf(ws.tenantId);
        for (const [table, n] of Object.entries(counts)) expect([table, n > 0]).toEqual([table, true]);
        const kept = await rowOf('ErpEmploymentContractVersion', (await prisma.erpEmploymentContractVersion.findFirstOrThrow({ where: { employmentId: r.employmentId } })).id);

        await prisma.tenant.update({ where: { id: ws.tenantId }, data: { deletedAt: new Date(Date.now() - 100 * 86_400_000) } });
        const [purged] = await purgeSoftDeletedTenants({ tenantId: ws.tenantId });
        expect(purged.deleted).toMatchObject({ Task: 2, Employee: 2 });
        expect(Object.keys(purged.deleted).filter((t) => t.startsWith('Erp'))).toEqual([]);

        expect(await countsOf(ws.tenantId)).toEqual(counts);
        for (const table of ['Task', 'TaskReminder', 'Employee', 'TenantMembership']) expect([table, await countOf(table, ws.tenantId)]).toEqual([table, 0]);
        const version = await prisma.erpEmploymentContractVersion.findFirstOrThrow({ where: { employmentId: r.employmentId } });
        expect(await rowOf('ErpEmploymentContractVersion', version.id)).toBe(kept);
        // The workspace's own key outlives the purge, or fifty years of ciphertext would be kept for nobody.
        expect(version.baseSalary).toBe('1850.00');
        // A second pass finds nothing more to take.
        const [twice] = await purgeSoftDeletedTenants({ tenantId: ws.tenantId });
        expect(twice?.totalRows ?? 0).toBe(0);
        expect(await countsOf(ws.tenantId)).toEqual(counts);
    });
});

describe('removing the member who recorded a hire', () => {
    it('leaves the records, their steps and their deadlines with HR, and reminds nobody who has gone', async () => {
        const ws = await workspace('removed');
        const opener = await ws.addMember('opener', Role.ADMIN, ['erp.payroll_view']);
        const colleague = await ws.ctxOf(await ws.addMember('colleague', Role.ADMIN));
        const owner = await ws.ctxOf(await ws.addMember('owner', Role.OWNER));
        const e = await hire(ws, await ws.ctxOf(opener), 'Synthetic Hired');
        const membership = await prisma.tenantMembership.findFirstOrThrow({ where: { tenantId: ws.tenantId, userId: opener } });
        await removeTenantMember(owner, { membershipId: membership.id });

        expect((await listEmployments(colleague, {})).items.find((x) => x.id === e.id)?.nextDeadline).not.toBeNull();
        expect((await listEmploymentEvents(colleague, {})).items.map((x) => x.employmentId)).toEqual([e.id]);
        // The steps are everybody's who manages employment, so they outlast whoever opened the hire.
        for (const reader of [colleague, owner]) {
            expect((await listHrSteps(reader, e.id)).map((x) => [x.done, x.canComplete])).toEqual([[false, expect.any(Boolean)], [false, expect.any(Boolean)]]);
        }
        const run = await dispatchTaskReminders({ tenantId: ws.tenantId, now: new Date(Date.now() + 30 * 86_400_000) });
        expect(run).toMatchObject({ sent: 0, failed: 0 });
        expect(await prisma.notification.count({ where: { tenantId: ws.tenantId, sourceModule: 'ERP' } })).toBe(0);
    });
});

// ─── 4: ERP switched off and on ────────────────────────────────────────────

describe('a workspace whose ERP is switched off', () => {
    it('shows no step, sends no reminder, and sends none of them once it is back', async () => {
        const ws = await workspace('switch');
        const userId = await ws.addMember('hr', Role.ADMIN, ['erp.payroll_view']);
        const on = await ws.ctxOf(userId);
        const e = await hire(ws, on, 'Synthetic Hired');
        const steps = await listHrSteps(on, e.id);
        expect(steps).toHaveLength(2);
        const mine = async (ctx: RequestContext) => (await listTasks(ctx, {})).filter((t) => steps.some((s) => s.taskId === t.id)).length;
        expect(await mine(on)).toBe(2);
        const total = JSON.stringify(await getTaskMetrics(on));
        const reminders = await prisma.taskReminder.findMany({ where: { tenantId: ws.tenantId }, orderBy: { fireAt: 'asc' } });
        expect(reminders.map((r) => r.status)).toEqual(['PENDING', 'PENDING']);
        const due = new Date(reminders[1].fireAt.getTime() + 1_000);

        const grant = await prisma.organizationModuleGrant.findFirstOrThrow({ where: { organization: { slug: ws.tenantId } } });
        await prisma.organizationModuleGrant.delete({ where: { id: grant.id } });
        const off = await ws.ctxOf(userId);
        expect(off.heldModules).not.toContain('ERP');
        expect(await mine(off)).toBe(0);
        for (const s of steps) await expect(getTask(off, s.taskId)).rejects.toMatchObject({ status: 404 });
        expect(JSON.stringify(await getTaskMetrics(off))).not.toBe(total);
        await expect(listHrSteps(off, e.id)).rejects.toMatchObject({ status: 404 });
        await expect(listEmployments(off, {})).rejects.toMatchObject({ status: 404 });
        expect(await dispatchTaskReminders({ tenantId: ws.tenantId, now: due })).toMatchObject({ sent: 0, skipped: 2, failed: 0 });

        await prisma.organizationModuleGrant.create({ data: { organizationId: grant.organizationId, module: 'ERP' } });
        expect(await mine(await ws.ctxOf(userId))).toBe(2);
        expect(await dispatchTaskReminders({ tenantId: ws.tenantId, now: due })).toMatchObject({ sent: 0, skipped: 0, failed: 0 });
        expect(await prisma.notification.count({ where: { tenantId: ws.tenantId } })).toBe(0);
        expect((await prisma.taskReminder.findMany({ where: { tenantId: ws.tenantId } })).map((r) => [r.status, r.outcome]))
            .toEqual([['SKIPPED', 'MODULE_NOT_HELD'], ['SKIPPED', 'MODULE_NOT_HELD']]);
        // It writes no outbox event of its own, so none can wait or be replayed.
        expect(await prisma.moduleOutboxEvent.count({ where: { tenantId: ws.tenantId } })).toBe(0);
    });

    it('sends the reminder to whoever holds the step while ERP is on', async () => {
        const ws = await workspace('reminded');
        const userId = await ws.addMember('hr', Role.ADMIN, ['erp.payroll_view']);
        await hire(ws, await ws.ctxOf(userId), 'Synthetic Hired');
        const last = await prisma.taskReminder.findFirstOrThrow({ where: { tenantId: ws.tenantId }, orderBy: { fireAt: 'asc' } });
        expect(await dispatchTaskReminders({ tenantId: ws.tenantId, now: new Date(last.fireAt.getTime() + 1_000) })).toMatchObject({ sent: 1, failed: 0 });
        const [bell] = await prisma.notification.findMany({ where: { tenantId: ws.tenantId } });
        expect(bell).toMatchObject({ userId, sourceModule: 'ERP' });
        expect(`${bell.title} ${bell.message}`).not.toContain('Synthetic Hired');
    });
});

// ─── 5: key rotation ───────────────────────────────────────────────────────

const HR_FIELDS = Object.entries(ENCRYPTED_FIELDS)
    .filter(([model]) => (KEPT as readonly string[]).includes(model))
    .flatMap(([model, fields]) => fields.map((field) => ({ model, field })));

/** Every stored ciphertext of the workspace's employment records, by column. */
async function ciphertexts(tenantId: string) {
    const all: Array<{ at: string; id: string; value: string }> = [];
    for (const { model, field } of HR_FIELDS) {
        const rows = await prisma.$queryRawUnsafe<Array<{ id: string; value: string }>>(
            `SELECT "id", "${field}" AS value FROM "${model}" WHERE "tenantId" = $1 AND "${field}" IS NOT NULL ORDER BY "id"`, tenantId,
        );
        all.push(...rows.map((r) => ({ at: `${model}.${field}`, ...r })));
    }
    return all;
}

describe('rotating the keys', () => {
    const saved = { primary: process.env.DATA_ENCRYPTION_KEY, previous: process.env.DATA_ENCRYPTION_KEY_PREVIOUS, lookup: process.env.LOOKUP_HASH_KEY };
    const put = (name: string, value: string | undefined) => {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    };
    const useKeys = (primary: string | undefined, previous?: string) => {
        put('DATA_ENCRYPTION_KEY', primary);
        put('DATA_ENCRYPTION_KEY_PREVIOUS', previous);
        _resetKeyCache();
        _resetTenantDekCache();
    };
    afterEach(() => {
        put('LOOKUP_HASH_KEY', saved.lookup);
        useKeys(saved.primary, saved.previous);
    });

    /** Seal every value again, past the guards: where a rotation starts from. */
    async function sealAll(tenantId: string, under: 'v1' | 'v2') {
        const dek = await getTenantDek(tenantId);
        for (const { at, id, value } of await ciphertexts(tenantId)) {
            const [model, field] = at.split('.');
            // The fixture's own rows are written past the encryption, in the clear.
            const text = value.startsWith('v2:') ? decryptWithKey(dek, value) : value.startsWith('v1:') ? decryptField(value) : value;
            await prisma.$transaction([
                prisma.$executeRawUnsafe(`ALTER TABLE "${model}" DISABLE TRIGGER USER`),
                prisma.$executeRawUnsafe(
                    `UPDATE "${model}" SET "${field}" = $1 WHERE "id" = $2`, under === 'v2' ? encryptWithKey(dek, text) : encryptField(text), id,
                ),
                prisma.$executeRawUnsafe(`ALTER TABLE "${model}" ENABLE TRIGGER USER`),
            ]);
        }
    }

    /** What each column of a frozen, ended, restricted record holds. */
    async function settled(label: string) {
        const ws = await workspace(label);
        await ensureTenantDek(ws.tenantId);
        const r = await fullRecord(ws);
        await terminate(r.hr, r.employmentId, todayPlus(-1));
        await prisma.erpEmployment.update({
            where: { id: r.employmentId }, data: { restrictedAt: new Date(), restrictionBasis: 'HR_REQUEST', version: { increment: 1 } },
        });
        return { ws, r };
    }

    it('moves every column to the workspace\'s new key', async () => {
        const { ws, r } = await settled('dek');
        await sealAll(ws.tenantId, 'v2');
        const [before, plain] = [await ciphertexts(ws.tenantId), await readAll(r)];
        // registerRefusalText is only on a refused record; every other column must hold something.
        expect(new Set(before.map((c) => c.at)).size).toBe(HR_FIELDS.length - 1);
        expect(before.every((c) => c.value.startsWith('v2:'))).toBe(true);

        await rotateTenantDek({ tenantId: ws.tenantId, initiatedByUserId: r.hrUserId });
        await elapseDekHold(prisma, ws.tenantId);
        const run = await runTenantDekRotation({ tenantId: ws.tenantId, initiatedByUserId: r.hrUserId });
        expect(run).toMatchObject({ totalErrors: 0, previousEncryptedDekCleared: true });
        const after = await ciphertexts(ws.tenantId);
        expect(after.map(({ at, id }) => ({ at, id }))).toEqual(before.map(({ at, id }) => ({ at, id })));
        expect(after.filter((c, i) => c.value === before[i].value)).toEqual([]);
        _resetTenantDekCache();
        expect(await readAll(r)).toBe(plain);
    });

    it('moves values under the master key to the new one, and they read once the old one is retired', async () => {
        // As the runbook's first step: the lookup hashes keep their own key.
        const oldKey = saved.primary ?? `${randomUUID()}${randomUUID()}`;
        put('LOOKUP_HASH_KEY', saved.lookup ?? oldKey);
        useKeys(oldKey);
        const { ws, r } = await settled('kek');
        const plain = await readAll(r);
        await sealAll(ws.tenantId, 'v1');
        const before = await ciphertexts(ws.tenantId);
        expect(before.every((c) => c.value.startsWith('v1:'))).toBe(true);

        const newKey = `${randomUUID()}${randomUUID()}`;
        useKeys(newKey, oldKey);
        const run = await runKeyRotation({ tenantId: ws.tenantId, initiatedByUserId: r.hrUserId });
        expect(run.perField.filter((f) => f.errors > 0)).toEqual([]);
        const after = await ciphertexts(ws.tenantId);
        expect(after.filter((c, i) => c.value === before[i].value).map((c) => c.at)).toEqual([]);

        useKeys(newKey);
        expect(await readAll(r)).toBe(plain);
    });

    it('lets no other change ride along, nor a value go back to the master key', async () => {
        const ws = await workspace('rewrap');
        await ensureTenantDek(ws.tenantId);
        const { contractVersionId: id } = await ws.employ({ employeeId: await ws.addEmployee('Synthetic Frozen'), startOn: '2026-12-01' });
        const set = (sql: string) => prisma.$executeRawUnsafe(`UPDATE "ErpEmploymentContractVersion" SET ${sql} WHERE "id" = $1`, id);
        await expect(set(`"baseSalary" = 'v1:back'`)).rejects.toThrow('ERP_CONTRACT_WRITTEN_ONCE');
        await expect(set(`"baseSalary" = '9999.00'`)).rejects.toThrow('ERP_CONTRACT_WRITTEN_ONCE');
        await expect(set('"baseSalary" = NULL')).rejects.toThrow('ERP_CONTRACT_WRITTEN_ONCE');
        await expect(set(`"baseSalary" = 'v2:next', "annualLeaveDays" = 1`)).rejects.toThrow('ERP_CONTRACT_WRITTEN_ONCE');
        expect(asDate('2026-12-01')).toEqual((await prisma.erpEmploymentContractVersion.findUniqueOrThrow({ where: { id } })).effectiveFrom);
    });
});
