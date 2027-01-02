/**
 * P32.2 — AN APPROVED REGISTER RECORD AS НАП'S OWN FILE, against the real
 * database with row-level security live. Nothing leaves the process: a person
 * files at the portal, and these tests play the person. All data is made up.
 *
 * What the part carries: a file only from what two people approved and the
 * employment still says; every missing detail by name; a filed record
 * corrected in place while its key stands, deleted and filed anew once it does
 * not; a late one only on a prescription; and nobody without the keys.
 */
import { randomUUID } from 'crypto';
import { Role } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { changeContract } from '@/app-layer/usecases/erp/hr/contracts';
import { createEmployment, getEmployment, startEmployment, terminateEmployment } from '@/app-layer/usecases/erp/hr/employments';
import { escalateEmploymentEvent, recordPrescription } from '@/app-layer/usecases/erp/hr/events';
import { downloadOfficialFile } from '@/app-layer/usecases/erp/hr/official-files';
import { runInTenantContext } from '@/lib/db-context';
import { readRow, recordIntact } from '@/app-layer/usecases/erp/hr/register-build';
import { writeRegisterFile } from '@/app-layer/usecases/erp/hr/register-files';
import { approveSubmission, prepareSubmission, readSubmissionPayload, stepSubmission } from '@/app-layer/usecases/erp/hr/submissions';
import { registerFactDeadline } from '@/lib/erp/hr/deadlines';
import type { ContractTermsInput, EmploymentDetail, EmploymentEventView, RegisterDetailsInput, SubmissionStepInput } from '@/lib/erp/hr/wire';
import { checkOfficialXml } from '@/lib/erp/official/open.server';
import { decodeCp1251 } from '@/lib/erp/vat/cp1251';
import { addCalendarDays } from '@/lib/working-days';
import { prismaTestClient } from '../helpers/db';
import { HR_TAXPAYER, openHrWorkspace, todayPlus, type HrWorkspace } from '../helpers/erp-hr-fixtures';
import { egnOf } from '../helpers/erp-hr-routes';

const prisma = prismaTestClient();
jest.setTimeout(240_000);

const TODAY = todayPlus(0);
const CODES = { registerBasis: '001', activityCode: '6201', workplaceCode: '68134', hoursBasis: 'DAY' } as const;
const NO_CODES = { registerBasis: null, activityCode: null, workplaceCode: null, hoursBasis: null } as const;
const END = { reasonCode: '002', usedLeaveDays: 3, serviceTime: '000004' } as const;

let ws: HrWorkspace;
let other: HrWorkspace;
let preparer: RequestContext;
let approver: RequestContext;
/** Keeps employments and reads no pay. */
let clerk: RequestContext;
let reader: RequestContext;
let stranger: RequestContext;
let authorityId: string;
let serial = 300;

const command = () => `cmd-${randomUUID()}`;
const terms = (over: Partial<ContractTermsInput> = {}): ContractTermsInput => ({
    signedOn: TODAY, effectiveFrom: TODAY, positionTitle: 'Счетоводител', occupationCode: '24112001', contractBasis: 'INDEFINITE', workDays: [1, 2, 3, 4, 5],
    dailyMinutes: 480, startMinute: 540, breakMinutes: 60, annualLeaveDays: 20, baseSalary: '1937.45', ...CODES, ...over,
});
async function refusalOf(p: Promise<unknown>): Promise<{ reason?: string; fields?: string[]; problems?: unknown }> {
    try {
        await p;
    } catch (err) {
        return (err as { details?: { reason?: string } }).details ?? { reason: String(err) };
    }
    return { reason: 'resolved' };
}
const reasonOf = async (p: Promise<unknown>) => (await refusalOf(p)).reason;

async function hire(over: Partial<ContractTermsInput> = {}, statutoryName = 'Иван Петров Георгиев'): Promise<EmploymentDetail> {
    serial += 1;
    return createEmployment(preparer, {
        bookId: ws.bookId, employeeId: await ws.addEmployee(`Person ${serial}`), contract: terms(over), profile: 'PRIVATE_SECTOR_LABOUR_CONTRACT', createKey: command(),
        statutory: { statutoryName, identifierKind: 'EGN', personalIdentifier: egnOf(serial) },
    });
}
const detail = (id: string) => getEmployment(preparer, id);
const event = async (id: string, kind: EmploymentEventView['eventKind']) => (await detail(id)).events.filter((e) => e.eventKind === kind).at(-1) as EmploymentEventView;
const last = (e: EmploymentEventView) => [...e.submissions].sort((a, b) => b.attempt - a.attempt)[0];
type Step = SubmissionStepInput extends infer S ? (S extends unknown ? Omit<S, 'expectedVersion'> : never) : never;
const step = (e: EmploymentEventView, s: Step) => stepSubmission(preparer, last(e).id, { ...s, expectedVersion: last(e).version } as SubmissionStepInput);

async function approved(eventId: string, details: RegisterDetailsInput = {}): Promise<EmploymentEventView> {
    const e = await step(await prepareSubmission(preparer, eventId, details), { step: 'VALIDATE' });
    return approveSubmission(approver, last(e).id, { expectedVersion: last(e).version });
}
async function accepted(e: EmploymentEventView): Promise<EmploymentEventView> {
    let at = await step(e, { step: 'HAND_OFF', authorityId });
    at = await step(at, { step: 'RECEIPT', portalReference: 'IN-1', receivedOn: TODAY });
    at = await step(at, { step: 'ACCEPTED', protocolReference: `PR-${randomUUID().slice(0, 8)}`, protocolOn: TODAY, protocolSha256: 'b'.repeat(64) });
    return step(at, { step: 'EMPLOYEE_COPY', employeeCopyOn: TODAY });
}
async function registered(over: Partial<ContractTermsInput> = {}, details: RegisterDetailsInput = {}): Promise<EmploymentDetail> {
    const e = await hire(over);
    await accepted(await approved(e.events[0].id, details));
    return detail(e.id);
}
async function change(id: string, changeKind: 'AMENDMENT' | 'CORRECTION', over: Partial<ContractTermsInput>): Promise<EmploymentDetail> {
    const e = await detail(id);
    return changeContract(preparer, id, {
        changeKind, terms: terms(over), expectedVersion: e.version, commandId: command(),
        ...(changeKind === 'CORRECTION' ? { correctsVersionId: e.contracts.filter((v) => !v.corrected).at(-1)?.id } : {}),
    });
}
/** The file's text, once the pinned layout took it. */
async function textOf(e: EmploymentEventView): Promise<string> {
    const file = await writeRegisterFile(preparer, last(e).id);
    const { bytes, name } = await downloadOfficialFile(preparer, file.id);
    expect(name).toBe(`ETZ${HR_TAXPAYER}.XML`);
    const xml = decodeCp1251(bytes);
    expect(checkOfficialXml('NAP_EMPLOYMENT_RECORD', xml)).toEqual([]);
    return xml;
}
const value = (xml: string, name: string) => [...xml.matchAll(new RegExp(`<${name}>([^<]*)</${name}>`, 'g'))].map((m) => m[1]);

beforeAll(async () => {
    ws = await openHrWorkspace(prisma, 'etz');
    other = await openHrWorkspace(prisma, 'etz-other');
    preparer = await ws.ctxOf(await ws.addMember('preparer', Role.ADMIN, ['erp.payroll_view']));
    approver = await ws.ctxOf(await ws.addMember('approver', Role.ADMIN, ['erp.payroll_view']));
    clerk = await ws.ctxOf(await ws.addMember('clerk', Role.ADMIN));
    reader = await ws.ctxOf(await ws.addMember('reader', Role.READER));
    stranger = await other.ctxOf(await other.addMember('stranger', Role.OWNER, ['erp.payroll_view']));
    authorityId = await ws.addAuthority();
});
afterAll(async () => {
    await ws?.cleanup();
    await other?.cleanup();
    await prisma.$disconnect();
});

describe('the file of a contract', () => {
    test('is written from an approved record only, once, and only for who may keep and read pay', async () => {
        const e = await hire();
        let at = await step(await prepareSubmission(preparer, e.events[0].id), { step: 'VALIDATE' });
        const id = last(at).id;
        expect(await reasonOf(writeRegisterFile(preparer, id))).toBe('ERP_REGISTER_RECORD_NOT_APPROVED');
        at = await approveSubmission(approver, id, { expectedVersion: last(at).version });
        const xml = await textOf(at);
        expect([value(xml, 'eik'), value(xml, 'codecorrection'), value(xml, 'documenttype'), value(xml, 'firstname'), value(xml, 'begindate'), value(xml, 'salary')])
            .toEqual([[HR_TAXPAYER], ['0'], ['1'], ['Иван'], [TODAY], ['1937.45']]);

        const again = await writeRegisterFile(approver, id);
        const view = await readSubmissionPayload(preparer, id);
        expect(view.files.map((f) => f.id)).toEqual([again.id]);
        expect(view.file).toEqual({ missing: [], problems: [], obstacle: null, replaces: false, late: false, prescribed: false, canWrite: true });

        expect(await reasonOf(writeRegisterFile(clerk, id))).toBe('ERP_PAYROLL_VIEW_REQUIRED');
        expect(await reasonOf(downloadOfficialFile(clerk, again.id))).toBe('ERP_PAYROLL_VIEW_REQUIRED');
        for (const ctx of [reader, stranger]) {
            expect(await reasonOf(writeRegisterFile(ctx, id))).not.toBe('resolved');
            expect(await reasonOf(downloadOfficialFile(ctx, again.id))).not.toBe('resolved');
        }
        // Who was refused, who wrote and who took which bytes; nothing of what they say.
        const rows = await prisma.auditLog.findMany({ where: { tenantId: ws.tenantId, entityId: again.id }, select: { action: true, detailsJson: true } });
        expect(rows.map((r: { action: string }) => r.action).sort()).toEqual(['AUTHZ_DENIED', 'ERP_OFFICIAL_FILE_DOWNLOADED', 'ERP_OFFICIAL_FILE_WRITTEN']);
        expect(JSON.stringify(rows)).not.toMatch(/Георгиев|1937|850715/);
        const stored = await prisma.$queryRaw<{ officialFileBase64: string }[]>`SELECT "officialFileBase64" FROM "ErpOfficialFile" WHERE "id" = ${again.id}`;
        expect(stored[0].officialFileBase64).toMatch(/^v[12]:/);
    });

    test('is written only from the record as it was prepared', async () => {
        const e = await hire();
        const { id } = last(await approved(e.events[0].id));
        const stored = await runInTenantContext(preparer, (db) => readRow(db, preparer, id));
        expect(recordIntact(stored)).toBe(true);
        expect(recordIntact({ ...stored, registerPayload: stored.registerPayload.replace('1937.45', '9937.45') })).toBe(false);
    });

    test('names every detail nobody recorded, and is written once they are', async () => {
        const e = await hire(NO_CODES, 'Ана Мария Петрова Иванова');
        const eventId = e.events[0].id;
        const at = await approved(eventId);
        expect(await refusalOf(writeRegisterFile(preparer, last(at).id))).toEqual({
            reason: 'ERP_OFFICIAL_DETAILS_MISSING', fields: ['registerBasis', 'personNames', 'activityCode', 'workplaceCode', 'hoursBasis'],
        });
        await change(e.id, 'CORRECTION', {});
        // Approved for what the contract said before: the codes wait for another approval.
        expect(await reasonOf(writeRegisterFile(preparer, last(at).id))).toBe('ERP_HR_RECORD_OUTDATED');
        await step(at, { step: 'CANCEL', outcomeCode: 'PREPARED_WRONG' });
        expect(await reasonOf(prepareSubmission(preparer, eventId, { names: { first: 'Ана', middle: null, family: 'Друга' } }))).toBe('ERP_FIELD_INVALID');
        const xml = await textOf(await approved(eventId, { names: { first: 'Ана Мария', middle: 'Петрова', family: 'Иванова' } }));
        expect([value(xml, 'firstname'), value(xml, 'secondname'), value(xml, 'thirdname')]).toEqual([['Ана Мария'], ['Петрова'], ['Иванова']]);
    });

    test('says which value does not fit the form', async () => {
        const e = await hire({ dailyMinutes: 450, registerBasis: '021' });
        expect(await refusalOf(writeRegisterFile(preparer, last(await approved(e.events[0].id)).id))).toEqual({
            reason: 'ERP_OFFICIAL_FILE_INVALID', problems: [{ field: 'workinghours', code: 'BAD_VALUE' }, { field: 'contracttype', code: 'BAD_VALUE' }],
        });
        expect(await reasonOf(hire({ activityCode: '620' }))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(hire({ registerBasis: '007' }))).toBe('ERP_FIELD_INVALID');
    });
});

describe('a change and an end', () => {
    test('the change states its own ground, and the end the contract’s', async () => {
        const e = await registered();
        await startEmployment(preparer, e.id, { actualStartOn: TODAY, expectedVersion: e.version });
        await change(e.id, 'AMENDMENT', { effectiveFrom: todayPlus(1), baseSalary: '2100.00', registerBasis: '019' });
        const amended = await approved((await event(e.id, 'AMENDMENT')).id);
        const xml = await textOf(amended);
        expect([value(xml, 'documenttype'), value(xml, 'contracttype'), value(xml, 'contractdate'), value(xml, 'changedate'), value(xml, 'entrydate'), value(xml, 'salary')])
            .toEqual([['2'], ['019'], [TODAY], [TODAY], [todayPlus(1)], ['2100.00']]);
        await accepted(amended);

        await terminateEmployment(preparer, e.id, { occurredOn: TODAY, effectiveOn: todayPlus(4), terminationGround: 'MUTUAL_AGREEMENT', expectedVersion: (await detail(e.id)).version });
        const ending = (await event(e.id, 'TERMINATION')).id;
        const bare = await approved(ending);
        expect((await refusalOf(writeRegisterFile(preparer, last(bare).id))).fields).toEqual(['endReason', 'usedLeaveDays', 'serviceTime']);
        await step(bare, { step: 'CANCEL', outcomeCode: 'PREPARED_WRONG' });
        expect(await reasonOf(prepareSubmission(preparer, ending, { end: { ...END, reasonCode: '048' } }))).toBe('ERP_FIELD_INVALID');
        const end = await textOf(await approved(ending, { end: END }));
        expect([value(end, 'documenttype'), value(end, 'contracttype'), value(end, 'enddate'), value(end, 'endreason'), value(end, 'usedvacation'), value(end, 'salary')])
            .toEqual([['3'], ['001'], [todayPlus(4)], ['002'], ['3'], []]);
    });
});

describe('a record the register already holds', () => {
    test('keeps its key: corrected in place, with the day the person really started', async () => {
        const signedOn = todayPlus(-1);
        const e = await registered({ signedOn, effectiveFrom: signedOn });
        expect((await event(e.id, 'HIRE')).correctBy).toBeNull();
        await startEmployment(preparer, e.id, { actualStartOn: TODAY, expectedVersion: e.version });
        const owed = await event(e.id, 'HIRE');
        expect(owed.correctBy).not.toBeNull();
        const at = await approved(owed.id);
        const xml = await textOf(at);
        expect([value(xml, 'codecorrection'), value(xml, 'begindate')]).toEqual([['1'], [TODAY]]);
        expect((await accepted(at)).correctBy).toBeNull();
        expect((await detail(e.id)).registeredStartOn).toBe(TODAY);
    });

    test('changes its key: deleted by what was filed, then filed anew, in one file', async () => {
        const e = await registered({ signedOn: todayPlus(-1), effectiveFrom: todayPlus(5) });
        await change(e.id, 'CORRECTION', { signedOn: TODAY, effectiveFrom: todayPlus(5) });
        const at = await approved((await event(e.id, 'HIRE')).id);
        const xml = await textOf(at);
        expect([value(xml, 'codecorrection'), value(xml, 'contractdate'), value(xml, 'salary')]).toEqual([['2', '0'], [todayPlus(-1), TODAY], ['1937.45']]);
        expect((await readSubmissionPayload(preparer, last(at).id)).file.replaces).toBe(true);
    });

    test('is not deleted while a later record of it stands', async () => {
        const e = await registered({ signedOn: todayPlus(-1), effectiveFrom: TODAY });
        await change(e.id, 'AMENDMENT', { effectiveFrom: todayPlus(3), registerBasis: '021', positionTitle: 'Старши счетоводител' });
        await accepted(await approved((await event(e.id, 'AMENDMENT')).id));
        const now = await detail(e.id);
        await changeContract(preparer, e.id, {
            changeKind: 'CORRECTION', correctsVersionId: now.contracts[0].id, terms: terms({ signedOn: TODAY, effectiveFrom: TODAY }), expectedVersion: now.version, commandId: command(),
        });
        const at = await approved((await event(e.id, 'HIRE')).id);
        expect(await reasonOf(writeRegisterFile(preparer, last(at).id))).toBe('ERP_REGISTER_LATER_RECORDS_STAND');
    });

    test('filed without these codes cannot be named to the register, so its correction goes by hand', async () => {
        const made = await ws.employ({ employeeId: await ws.addEmployee('Filed earlier'), startOn: todayPlus(-1) });
        await prisma.erpEmployeeStatutoryRecord.create({
            data: {
                tenantId: ws.tenantId, employeeId: (await detail(made.id)).employeeId, statutoryName: 'Иван Петров Георгиев', identifierKind: 'EGN',
                personalIdentifier: egnOf(299), personalIdentifierHash: 'f'.repeat(64), createdByUserId: preparer.userId as string, updatedByUserId: preparer.userId as string,
            },
        });
        const from = await detail(made.id);
        await changeContract(preparer, made.id, {
            changeKind: 'CORRECTION', correctsVersionId: made.contractVersionId, expectedVersion: from.version, commandId: command(),
            terms: terms({ signedOn: from.contracts[0].signedOn, effectiveFrom: from.contracts[0].effectiveFrom, positionTitle: 'Accountant', baseSalary: undefined }),
        });
        // The codes only fill a gap, so nothing is owed to the register for them.
        const hired = await event(made.id, 'HIRE');
        expect(hired.correctBy).toBeNull();
        expect(await reasonOf(writeRegisterFile(preparer, last(await approved(hired.id)).id))).toBe('ERP_REGISTER_PRIOR_UNKNOWN');
    });

    test('a garnishment is a correcting record with a term of its own', async () => {
        const e = await registered();
        const { id } = await event(e.id, 'HIRE');
        const at = await approved(id, { because: { kind: 'GARNISHMENT_RECEIVED', on: TODAY } });
        expect(last(at)).toMatchObject({ submissionKind: 'CORRECTION', submitBy: registerFactDeadline('GARNISHMENT_RECEIVED', TODAY) });
        expect([value(await textOf(at), 'commcode'), value(await textOf(at), 'codecorrection')]).toEqual([['1'], ['1']]);
        const fresh = await hire();
        expect(await reasonOf(prepareSubmission(preparer, fresh.events[0].id, { because: { kind: 'COURT_DECISION', on: TODAY } }))).toBe('ERP_FIELD_INVALID');
    });
});

describe('a record past its term', () => {
    test('has no file until the prescription is recorded, and none is recorded for one in time', async () => {
        const inTime = await hire();
        const prescription = { prescriptionNumber: 'ПАМ-2026/17', prescriptionOn: TODAY };
        expect(await reasonOf(recordPrescription(preparer, inTime.events[0].id, { ...prescription, expectedVersion: 1 }))).toBe('ERP_REGISTER_PRESCRIPTION_NOT_NEEDED');

        const signedOn = todayPlus(-25);
        const e = await hire({ signedOn, effectiveFrom: todayPlus(5) });
        const escalated = await escalateEmploymentEvent(preparer, e.events[0].id, { escalationReference: 'CASE-1', expectedVersion: 1 });
        const at = await approved(escalated.id);
        const { id } = last(at);
        // The delay was reported; that lets nobody into the register.
        expect(await reasonOf(writeRegisterFile(preparer, id))).toBe('ERP_REGISTER_PRESCRIPTION_REQUIRED');
        expect((await readSubmissionPayload(preparer, id)).file).toMatchObject({ late: true, prescribed: false });
        expect(at.can.prescribe).toBe(true);

        expect(await reasonOf(recordPrescription(reader, at.id, { ...prescription, expectedVersion: at.version }))).not.toBe('resolved');
        expect(await reasonOf(recordPrescription(preparer, at.id, { ...prescription, prescriptionOn: todayPlus(1), expectedVersion: at.version }))).toBe('ERP_HR_DATE_ORDER');
        expect(await reasonOf(recordPrescription(preparer, at.id, { ...prescription, prescriptionOn: addCalendarDays(signedOn, -1), expectedVersion: at.version }))).toBe('ERP_HR_DATE_ORDER');
        const held = await recordPrescription(preparer, at.id, { ...prescription, expectedVersion: at.version });
        expect(held).toMatchObject({ prescriptionNumber: 'ПАМ-2026/17', prescriptionOn: TODAY, version: at.version + 1 });
        expect(await recordPrescription(preparer, at.id, { ...prescription, expectedVersion: at.version })).toEqual(held);
        expect(value(await textOf(held), 'codecorrection')).toEqual(['0']);

        await expect(prisma.erpEmploymentEvent.update({
            where: { id: at.id }, data: { prescriptionNumber: null, prescriptionOn: null, prescriptionByUserId: null, prescriptionAt: null, version: { increment: 1 } },
        })).rejects.toThrow(/ERP_EVENT_FIXED/);
    });

    test('is not deleted by its key after the contract’s own term either, while a plain correction is', async () => {
        const signedOn = todayPlus(-25);
        const e = await hire({ signedOn, effectiveFrom: todayPlus(5) });
        // Filed by hand, which the register's own people decide about.
        await accepted(await approved((await escalateEmploymentEvent(preparer, e.events[0].id, { escalationReference: 'CASE-2', expectedVersion: 1 })).id));
        await change(e.id, 'CORRECTION', { signedOn, effectiveFrom: todayPlus(5), positionTitle: 'Касиер', occupationCode: '42112001' });
        const plain = await approved((await event(e.id, 'HIRE')).id);
        expect(value(await textOf(plain), 'codecorrection')).toEqual(['1']);
        await accepted(plain);

        await change(e.id, 'CORRECTION', { signedOn: todayPlus(-24), effectiveFrom: todayPlus(5), positionTitle: 'Касиер', occupationCode: '42112001' });
        const at = await approved((await event(e.id, 'HIRE')).id);
        expect(await reasonOf(writeRegisterFile(preparer, last(at).id))).toBe('ERP_REGISTER_PRESCRIPTION_REQUIRED');
        const held = await recordPrescription(preparer, at.id, { prescriptionNumber: 'ПАМ-2026/18', prescriptionOn: TODAY, expectedVersion: at.version });
        expect(value(await textOf(held), 'codecorrection')).toEqual(['2', '0']);
    });
});
