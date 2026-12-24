/**
 * P22.2 — THE EMPLOYMENT REGISTER (Inflect Business), against the real
 * database with row-level security live. Nothing leaves the process: a person
 * files at the portal, and these tests play the person. All data is made up.
 *
 * What the part carries: a hire stays blocked until its protocol AND the
 * employee's copy exist, so a prepared file, an approval or an incoming
 * number starts nobody; a refused record is kept as filed, with a remediation
 * beside it; correcting an accepted record is another act; nobody approves
 * what they prepared; a handoff needs a live authority; a record whose fate
 * is unknown blocks a competing one; ending employment touches no account.
 */
import { Role } from '@prisma/client';
import { runInTenantContext } from '@/lib/db-context';
import { hashForLookup } from '@/lib/security/encryption';
import { registerDeadline, remediationDeadline, type EmploymentEventKind } from '@/lib/erp/hr/deadlines';
import { startBlocker, type StartBlocker } from '@/lib/erp/hr/submissions';
import type { EmploymentEventView, SubmissionStepInput } from '@/lib/erp/hr/wire';
import type { RequestContext } from '@/app-layer/types';
import {
    cancelEmploymentEvent,
    escalateEmploymentEvent,
    listEmploymentEvents,
    recordEmploymentEventInTx,
} from '@/app-layer/usecases/erp/hr/events';
import { completeHrStep, listHrSteps } from '@/app-layer/usecases/erp/hr/steps';
import { approveSubmission, prepareSubmission, readSubmissionPayload, stepSubmission } from '@/app-layer/usecases/erp/hr/submissions';
import { lockEmploymentInTx } from '@/app-layer/usecases/erp/hr/records';
import { revokeNapAuthority } from '@/app-layer/usecases/erp/filings';
import { prismaTestClient } from '../helpers/db';
import { asDate, HR_TAXPAYER, openHrWorkspace, todayPlus, type HrWorkspace } from '../helpers/erp-hr-fixtures';

const brake = { handoff: true };
jest.mock('@/lib/erp/hr/brakes', () => ({
    get ERP_EMPLOYMENT_HANDOFF_ACTIVE() {
        return brake.handoff;
    },
    ERP_TIME_APPROVAL_ACTIVE: true,
}));

const prisma = prismaTestClient();
jest.setTimeout(240_000);

const TODAY = todayPlus(0);
const SALARY = '1937.45';
const NAME = 'Синтетична Персона';
const SHA = 'b'.repeat(64);

let ws: HrWorkspace;
let other: HrWorkspace;
let preparer: RequestContext;
let approver: RequestContext;
let payroll: RequestContext;
let reader: RequestContext;
let stranger: RequestContext;
let authorityId: string;
const identifiers: string[] = [];

async function refusalOf(p: Promise<unknown>): Promise<{ status?: number; reason?: string; problems?: string[] }> {
    try {
        await p;
    } catch (err) {
        const e = err as { status?: number; details?: { reason?: string; problems?: string[] } };
        return { status: e.status, reason: e.details?.reason, problems: e.details?.problems };
    }
    return { reason: 'resolved' };
}
const reasonOf = async (p: Promise<unknown>) => (await refusalOf(p)).reason;

/** A made-up ЕГН that passes the check digit. */
function syntheticEgn(seq: number): string {
    const nine = `900101${String(seq).padStart(3, '0')}`;
    const sum = [2, 4, 8, 5, 10, 9, 7, 3, 6].reduce((n, w, i) => n + w * Number(nine[i]), 0);
    return `${nine}${(sum % 11) % 10}`;
}

let seq = 0;
interface Hired {
    readonly id: string;
    readonly employeeId: string;
    readonly number: string;
    readonly contractId: string;
    readonly eventId: string;
}

async function record(ctx: RequestContext, e: { id: string; number: string }, kind: EmploymentEventKind, on: string, contractId: string | null, effectiveOn = on) {
    const { id } = await runInTenantContext(ctx, async (db) => {
        await lockEmploymentInTx(db, ctx.tenantId, e.id);
        return recordEmploymentEventInTx(db, ctx, {
            employment: { id: e.id, employmentNumber: e.number },
            eventKind: kind,
            contractVersionId: contractId,
            occurredOn: on,
            effectiveOn,
            terminationGround: kind === 'TERMINATION' ? 'MUTUAL_AGREEMENT' : null,
        });
    });
    return id;
}

/** An employment signed on `signedOn`, its hire recorded by the preparer. */
async function hire(opts: { signedOn?: string; startOn?: string; statutory?: boolean; badIdentifier?: boolean } = {}): Promise<Hired> {
    seq += 1;
    const { signedOn = TODAY, startOn = todayPlus(10), statutory = true, badIdentifier = false } = opts;
    const employeeId = await ws.addEmployee(`Person ${seq}`);
    const number = `E-${String(seq).padStart(4, '0')}`;
    const by = preparer.userId as string;
    if (statutory) {
        const egn = syntheticEgn(seq);
        const personalIdentifier = badIdentifier ? `${egn.slice(0, 9)}${(Number(egn[9]) + 1) % 10}` : egn;
        identifiers.push(personalIdentifier);
        await prisma.erpEmployeeStatutoryRecord.create({
            data: {
                tenantId: ws.tenantId, employeeId, statutoryName: NAME, identifierKind: 'EGN', personalIdentifier,
                personalIdentifierHash: hashForLookup(`erp:personal-number:${personalIdentifier}`), createdByUserId: by, updatedByUserId: by,
            },
        });
    }
    const e = await prisma.erpEmployment.create({
        data: { tenantId: ws.tenantId, bookId: ws.bookId, employeeId, employmentNumber: number, scheduledStartOn: asDate(startOn), timeZone: 'Europe/Sofia', createdByUserId: by },
    });
    const contractId = await contract(e.id, 1, 'INITIAL', { signedOn, effectiveFrom: startOn });
    const eventId = await record(preparer, { id: e.id, number }, 'HIRE', signedOn, contractId, startOn);
    return { id: e.id, employeeId, number, contractId, eventId };
}

async function contract(
    employmentId: string,
    revision: number,
    changeKind: 'INITIAL' | 'AMENDMENT' | 'CORRECTION',
    over: { signedOn: string; effectiveFrom: string; occupationCode?: string; baseSalary?: string; correctsVersionId?: string },
): Promise<string> {
    const { signedOn, effectiveFrom, ...rest } = over;
    const v = await prisma.erpEmploymentContractVersion.create({
        data: {
            tenantId: ws.tenantId, employmentId, revision, changeKind, signedOn: asDate(signedOn), effectiveFrom: asDate(effectiveFrom),
            positionTitle: 'Accountant', occupationCode: '24112001', contractBasis: 'INDEFINITE', workDays: [1, 2, 3, 4, 5], dailyMinutes: 480,
            startMinute: 540, breakMinutes: 60, annualLeaveDays: 20, baseSalary: SALARY, salaryCurrency: 'EUR',
            contentHash: 'c'.repeat(64), createdByUserId: preparer.userId as string, ...rest,
        },
    });
    return v.id;
}

const last = (e: EmploymentEventView) => [...e.submissions].sort((a, b) => b.attempt - a.attempt)[0];

type StepWithoutVersion = SubmissionStepInput extends infer S ? (S extends unknown ? Omit<S, 'expectedVersion'> : never) : never;
/** One step on the event's latest record, from the version the last answer showed. */
async function step(e: EmploymentEventView, input: StepWithoutVersion): Promise<EmploymentEventView> {
    return stepSubmission(preparer, last(e).id, { ...input, expectedVersion: last(e).version } as SubmissionStepInput);
}
const approve = (e: EmploymentEventView) => approveSubmission(approver, last(e).id, { expectedVersion: last(e).version });

async function approved(eventId: string): Promise<EmploymentEventView> {
    return approve(await step(await prepareSubmission(preparer, eventId), { step: 'VALIDATE' }));
}
async function received(eventId: string): Promise<EmploymentEventView> {
    const ready = await step(await approved(eventId), { step: 'HAND_OFF', authorityId });
    return step(ready, { step: 'RECEIPT', portalReference: 'IN-2026/1', receivedOn: TODAY });
}
const protocol = (n: string) => ({ protocolReference: `PR-${n}`, protocolOn: TODAY, protocolSha256: SHA });
async function registered(h: Hired): Promise<EmploymentEventView> {
    const accepted = await step(await received(h.eventId), { step: 'ACCEPTED', ...protocol(h.number) });
    return step(accepted, { step: 'EMPLOYEE_COPY', employeeCopyOn: TODAY });
}

const employment = (id: string) => prisma.erpEmployment.findUniqueOrThrow({ where: { id } });
const blockerOf = (e: EmploymentEventView): StartBlocker | null => startBlocker({ attempts: e.submissions });

/** Try to make the person ACTIVE the way any writer would, past every usecase. */
async function forceStart(id: string): Promise<string> {
    try {
        await prisma.erpEmployment.update({ where: { id }, data: { status: 'ACTIVE', actualStartOn: asDate(TODAY), version: { increment: 1 } } });
    } catch (err) {
        return /ERP_START_NEEDS_REGISTRATION|ERP_EMPLOYMENT_STEP|ErpEmployment_/.exec(String(err))?.[0] ?? String(err);
    }
    return 'started';
}

beforeAll(async () => {
    ws = await openHrWorkspace(prisma, 'register');
    other = await openHrWorkspace(prisma, 'register-other');
    preparer = await ws.ctxOf(await ws.addMember('preparer', Role.ADMIN));
    approver = await ws.ctxOf(await ws.addMember('approver', Role.ADMIN));
    payroll = await ws.ctxOf(await ws.addMember('payroll', Role.ADMIN, ['erp.payroll_view']));
    reader = await ws.ctxOf(await ws.addMember('reader', Role.READER));
    stranger = await other.ctxOf(await other.addMember('stranger', Role.OWNER, ['erp.payroll_view']));
    authorityId = await ws.addAuthority();
});

afterEach(() => {
    brake.handoff = true;
});

afterAll(async () => {
    await ws?.cleanup();
    await other?.cleanup();
    await prisma.$disconnect();
});

describe('a hire starts work only on a protocol and the employee copy', () => {
    test('each step short of both leaves the start blocked, here and in the database', async () => {
        const h = await hire({ startOn: TODAY });
        const seen: Array<[string, StartBlocker | null, string]> = [];
        const at = async (e: EmploymentEventView) => {
            const { status } = await employment(h.id);
            seen.push([last(e).status, blockerOf(e), status]);
            if (blockerOf(e) !== null) expect(await forceStart(h.id)).not.toBe('started');
            return e;
        };
        let e = await at(await prepareSubmission(preparer, h.eventId));
        e = await at(await step(e, { step: 'VALIDATE' }));
        e = await at(await approve(e));
        e = await at(await step(e, { step: 'HAND_OFF', authorityId }));
        e = await at(await step(e, { step: 'RECEIPT', portalReference: 'IN-77', receivedOn: TODAY }));
        e = await at(await step(e, { step: 'AWAIT_EVIDENCE' }));
        expect(e.status).toBe('OPEN');
        e = await at(await step(e, { step: 'ACCEPTED', ...protocol('77') }));
        expect(e.status).toBe('REGISTERED');
        expect((await employment(h.id)).registeredStartOn).toEqual(asDate(TODAY));
        await at(await step(e, { step: 'EMPLOYEE_COPY', employeeCopyOn: TODAY }));
        expect(seen).toEqual([
            ['DRAFT', 'NOT_SUBMITTED', 'PREPARING'],
            ['VALIDATED', 'NOT_SUBMITTED', 'PREPARING'],
            ['APPROVED', 'NOT_SUBMITTED', 'PREPARING'],
            ['READY', 'NOT_SUBMITTED', 'PREPARING'],
            ['RECEIVED', 'NO_PROTOCOL', 'PREPARING'],
            ['AWAITING_EVIDENCE', 'NO_PROTOCOL', 'PREPARING'],
            ['ACCEPTED', 'NO_EMPLOYEE_COPY', 'PREPARING'],
            ['ACCEPTED', null, 'READY_TO_START'],
        ]);
        expect(await forceStart(h.id)).toBe('started');
    });

    test('a result cannot be recorded before a receipt, nor a day out of order', async () => {
        const h = await hire();
        const ready = await step(await approved(h.eventId), { step: 'HAND_OFF', authorityId });
        expect(await reasonOf(step(ready, { step: 'ACCEPTED', ...protocol('1') }))).toBe('ERP_HR_SUBMISSION_STEP');
        expect(await reasonOf(step(ready, { step: 'RECEIPT', portalReference: 'IN-1', receivedOn: todayPlus(-1) }))).toBe('ERP_HR_DATE_ORDER');
        expect(await reasonOf(step(ready, { step: 'RECEIPT', portalReference: 'IN-1', receivedOn: todayPlus(3) }))).toBe('ERP_HR_DATE_ORDER');
        const got = await step(ready, { step: 'RECEIPT', portalReference: 'IN-1', receivedOn: TODAY });
        expect(await reasonOf(step(got, { step: 'ACCEPTED', ...protocol('1'), protocolSha256: 'nope' }))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(step(got, { step: 'EMPLOYEE_COPY', employeeCopyOn: TODAY }))).toBe('ERP_HR_SUBMISSION_STEP');
    });

    test('the same step sent twice is one step, and an older version is refused', async () => {
        const h = await hire();
        const draft = await prepareSubmission(preparer, h.eventId);
        const done = await step(draft, { step: 'VALIDATE' });
        expect(last(await step(draft, { step: 'VALIDATE' }))).toEqual(last(done));
        expect(await reasonOf(step(draft, { step: 'CANCEL', outcomeCode: 'PREPARED_WRONG' }))).toBe('ERP_STALE_VERSION');
    });
});

describe('refusal, remediation and correction', () => {
    test('a refused record stays as filed, and its answer is a new record due in three days', async () => {
        const h = await hire({ startOn: TODAY });
        const got = await received(h.eventId);
        const e = await step(got, { step: 'REJECTED', ...protocol('no'), outcomeCode: 'CONTRACT_DATA_INVALID', registerRefusalText: 'Грешен код на длъжност' });
        const refused = last(e);
        expect(refused).toMatchObject({ status: 'REJECTED', remediateBy: remediationDeadline(TODAY), outcomeCode: 'CONTRACT_DATA_INVALID' });
        // The register's own words may name the person, so only payroll reads them.
        expect(refused).toMatchObject({ registerRefusalText: null, registerRefusalTextWithheld: true });
        expect(e.status).toBe('OPEN');
        expect(blockerOf(e)).toBe('REFUSED');
        expect(await forceStart(h.id)).not.toBe('started');
        const before = await prisma.erpEmploymentSubmission.findUniqueOrThrow({ where: { id: refused.id } });

        const again = await prepareSubmission(preparer, h.eventId);
        expect(last(again)).toMatchObject({ attempt: 2, submissionKind: 'REMEDIATION', correctsAttempt: 1, status: 'DRAFT', submitBy: remediationDeadline(TODAY) });
        expect(await prisma.erpEmploymentSubmission.findUniqueOrThrow({ where: { id: refused.id } })).toEqual(before);
        await expect(prisma.erpEmploymentSubmission.update({ where: { id: refused.id }, data: { registerPayload: '{}', version: { increment: 1 } } })).rejects.toThrow();

        const filed = await readSubmissionPayload(payroll, last(again).id);
        expect(filed.record).toMatchObject({ recordKind: 'REMEDIATION', answersProtocol: 'PR-no' });
        const step2 = (await listHrSteps(preparer, h.id)).find((s) => s.step === 'REGISTER_RECORD');
        expect(step2?.dueOn).toBe(remediationDeadline(TODAY));
    });

    test('the three days run to a working day', () => {
        // 1 May 2026 is a holiday and a Friday, so the clock ends on Monday 4 May.
        expect(remediationDeadline('2026-04-28')).toBe('2026-05-04');
        expect(registerDeadline('HIRE', '2026-04-28')).toBe('2026-05-04');
    });

    test('correcting an accepted record is another act and keeps the original', async () => {
        const h = await hire({ startOn: TODAY });
        const e = await registered(h);
        const original = last(e);
        await contract(h.id, 2, 'CORRECTION', { signedOn: TODAY, effectiveFrom: TODAY, occupationCode: '24112002', correctsVersionId: h.contractId });

        const fix = last(await prepareSubmission(preparer, h.eventId));
        expect(fix).toMatchObject({ attempt: 2, submissionKind: 'CORRECTION', correctsAttempt: 1 });
        const { record: said } = await readSubmissionPayload(payroll, fix.id);
        expect(said).toMatchObject({ recordKind: 'CORRECTION', answersProtocol: `PR-${h.number}`, contract: { occupationCode: '24112002' } });

        const [first] = (await listEmploymentEvents(preparer, { kind: 'HIRE', limit: 100 })).items.filter((x) => x.id === h.eventId);
        expect(first.submissions.find((s) => s.attempt === 1)).toMatchObject({ status: 'ACCEPTED', protocolReference: original.protocolReference });
        expect(first.status).toBe('REGISTERED');
        // The start stands on the accepted record while its correction is under way.
        expect((await employment(h.id)).status).toBe('READY_TO_START');
    });

    test('a record that no longer says what the contract says is not approved', async () => {
        const h = await hire();
        const e = await step(await prepareSubmission(preparer, h.eventId), { step: 'VALIDATE' });
        await contract(h.id, 2, 'CORRECTION', { signedOn: TODAY, effectiveFrom: todayPlus(10), baseSalary: '2000.00', correctsVersionId: h.contractId });
        expect(await reasonOf(approve(e))).toBe('ERP_HR_RECORD_OUTDATED');
        const gone = await step(e, { step: 'CANCEL', outcomeCode: 'PREPARED_WRONG' });
        expect(last(await prepareSubmission(preparer, gone.id))).toMatchObject({ attempt: 2, submissionKind: 'INITIAL' });
    });

    test('an incomplete record is refused by code, without the data', async () => {
        const h = await hire({ badIdentifier: true });
        const refusal = await refusalOf(step(await prepareSubmission(preparer, h.eventId), { step: 'VALIDATE' }));
        expect(refusal).toMatchObject({ status: 409, reason: 'ERP_HR_RECORD_PROBLEMS', problems: ['PERSONAL_IDENTIFIER_INVALID'] });
    });
});

describe('who may, and under what authority', () => {
    test('the preparer never approves their own record', async () => {
        const h = await hire();
        const e = await step(await prepareSubmission(preparer, h.eventId), { step: 'VALIDATE' });
        expect(last(e).can.APPROVE).toBe(false);
        expect(await refusalOf(approveSubmission(preparer, last(e).id, { expectedVersion: last(e).version }))).toMatchObject({
            status: 403, reason: 'ERP_HR_SELF_APPROVAL',
        });
        const denied = await prisma.auditLog.findFirst({ where: { tenantId: ws.tenantId, action: 'AUTHZ_DENIED', entityId: last(e).id } });
        expect(denied?.userId).toBe(preparer.userId);
        // Nor past the usecase.
        await expect(
            prisma.erpEmploymentSubmission.update({
                where: { id: last(e).id },
                data: { status: 'APPROVED', approvedByUserId: preparer.userId, approvedAt: new Date(), version: { increment: 1 } },
            }),
        ).rejects.toThrow();
        expect(last(await approve(e)).status).toBe('APPROVED');
    });

    test('an authority withdrawn, for another service or absent refuses the handoff', async () => {
        const e = await approved((await hire()).eventId);
        const revoked = await ws.addAuthority();
        await revokeNapAuthority(approver, revoked, { revocationCode: 'MANDATE_ENDED', expectedVersion: 2 });
        expect(await reasonOf(step(e, { step: 'HAND_OFF', authorityId: revoked }))).toBe('ERP_NAP_AUTHORITY_REVOKED');
        const vat = await prisma.erpNapAuthority.create({
            data: {
                tenantId: ws.tenantId, taxpayerId: HR_TAXPAYER, representativeRef: 'MANDATE-VAT/1', services: ['VAT_RETURN'], secretRef: 'vault://hsm-1/nap/vat',
                delegationEvidenceRef: 'DOC-VAT-1', validFrom: asDate(todayPlus(-2)), validTo: asDate(todayPlus(300)), activationCodeHash: 'a'.repeat(64),
                activationCodeExpiresAt: new Date(Date.now() + 86_400_000), requestedByUserId: preparer.userId as string,
            },
        });
        expect(await reasonOf(step(e, { step: 'HAND_OFF', authorityId: vat.id }))).toBe('ERP_NAP_AUTHORITY_REQUESTED');
        await prisma.erpNapAuthority.update({
            where: { id: vat.id },
            data: { status: 'ACTIVE', activationCodeHash: null, activationCodeExpiresAt: null, activatedByUserId: approver.userId, activatedAt: new Date(), version: 2 },
        });
        expect(await reasonOf(step(e, { step: 'HAND_OFF', authorityId: vat.id }))).toBe('ERP_NAP_AUTHORITY_SERVICE');
        expect((await refusalOf(step(e, { step: 'HAND_OFF', authorityId: 'cabsentauthority000000000' }))).status).toBe(404);
        expect(last(await step(e, { step: 'HAND_OFF', authorityId })).status).toBe('READY');
    });

    test('only HR keys act, and only payroll reads a prepared record', async () => {
        const h = await hire();
        const e = await prepareSubmission(preparer, h.eventId);
        expect(await reasonOf(prepareSubmission(reader, h.eventId))).toBe('ERP_HR_MANAGE_REQUIRED');
        expect(await reasonOf(listEmploymentEvents(reader, {}))).toBe('ERP_HR_VIEW_REQUIRED');
        expect(await reasonOf(readSubmissionPayload(preparer, last(e).id))).toBe('ERP_PAYROLL_VIEW_REQUIRED');
        const own = await readSubmissionPayload(payroll, last(e).id);
        expect(own).toMatchObject({ intact: true, record: { person: { statutoryName: NAME }, contract: { baseSalary: SALARY } } });
    });

    test('a restricted employment is not found by anybody without the payroll key', async () => {
        const h = await hire();
        const e = await prepareSubmission(preparer, h.eventId);
        await prisma.erpEmployment.update({
            where: { id: h.id },
            data: { restrictedAt: new Date(), restrictedByUserId: payroll.userId, restrictionBasis: 'HR_REQUEST', version: { increment: 1 } },
        });
        expect(await reasonOf(step(e, { step: 'VALIDATE' }))).toBe('ERP_HR_NOT_FOUND');
        expect(await reasonOf(prepareSubmission(preparer, h.eventId))).toBe('ERP_HR_NOT_FOUND');
        expect(await reasonOf(listHrSteps(preparer, h.id))).toBe('ERP_HR_NOT_FOUND');
        expect((await listEmploymentEvents(preparer, { limit: 100 })).items.map((x) => x.id)).not.toContain(h.eventId);
        expect((await listEmploymentEvents(payroll, { limit: 100 })).items.map((x) => x.id)).toContain(h.eventId);
    });

    test('another workspace finds nothing', async () => {
        const h = await hire();
        const e = await prepareSubmission(preparer, h.eventId);
        expect(await reasonOf(prepareSubmission(stranger, h.eventId))).toBe('ERP_HR_NOT_FOUND');
        expect(await reasonOf(stepSubmission(stranger, last(e).id, { step: 'VALIDATE', expectedVersion: 1 }))).toBe('ERP_HR_NOT_FOUND');
        expect(await reasonOf(approveSubmission(stranger, last(e).id, { expectedVersion: 1 }))).toBe('ERP_HR_NOT_FOUND');
        expect(await reasonOf(readSubmissionPayload(stranger, last(e).id))).toBe('ERP_HR_NOT_FOUND');
        expect(await reasonOf(cancelEmploymentEvent(stranger, h.eventId, { expectedVersion: 1 }))).toBe('ERP_HR_NOT_FOUND');
        expect((await listEmploymentEvents(stranger, {})).items).toEqual([]);
    });
});

describe('one record at a time', () => {
    test('a record whose fate is unknown blocks another until it is settled', async () => {
        const h = await hire();
        const ready = await step(await approved(h.eventId), { step: 'HAND_OFF', authorityId });
        const lost = await step(ready, { step: 'UNKNOWN' });
        expect(lost.can.prepare).toBe(false);
        expect(lost.prepareRefusal).toBe('RECORD_UNDER_WAY');
        expect(await reasonOf(prepareSubmission(preparer, h.eventId))).toBe('ERP_HR_RECORD_UNDER_WAY');
        await expect(
            prisma.erpEmploymentSubmission.create({
                data: {
                    tenantId: ws.tenantId, employmentId: h.id, eventId: h.eventId, attempt: 2, submissionKind: 'INITIAL', contractVersionId: h.contractId,
                    registerPayload: '{}', payloadHash: 'd'.repeat(64), submitBy: asDate(lost.submitBy), preparedByUserId: preparer.userId as string,
                },
            }),
        ).rejects.toThrow();
        // It may be with the register, so "prepared wrong" does not settle it.
        expect(await reasonOf(step(lost, { step: 'CANCEL', outcomeCode: 'PREPARED_WRONG' }))).toBe('ERP_HR_CANCEL_CODE');
        await step(lost, { step: 'CANCEL', outcomeCode: 'NOT_RECEIVED_BY_PORTAL' });
        expect(last(await prepareSubmission(preparer, h.eventId))).toMatchObject({ attempt: 2, submissionKind: 'INITIAL' });
    });

    test('two people preparing at once leave one record', async () => {
        const h = await hire();
        const reasons = await Promise.all([preparer, approver, payroll].map((ctx) => reasonOf(prepareSubmission(ctx, h.eventId))));
        expect(reasons.sort()).toEqual(['ERP_HR_RECORD_UNDER_WAY', 'ERP_HR_RECORD_UNDER_WAY', 'resolved']);
        expect(await prisma.erpEmploymentSubmission.count({ where: { eventId: h.eventId } })).toBe(1);
    });

    test('nothing is prepared without the identity details', async () => {
        const h = await hire({ statutory: false });
        expect(await reasonOf(prepareSubmission(preparer, h.eventId))).toBe('ERP_HR_STATUTORY_RECORD_MISSING');
        expect(await prisma.erpEmploymentSubmission.count({ where: { eventId: h.eventId } })).toBe(0);
    });
});

describe('late, and paused', () => {
    test('a hire past its window needs the inspectorate reference first', async () => {
        const h = await hire({ signedOn: todayPlus(-20) });
        const [row] = (await listEmploymentEvents(preparer, { deadline: 'LATE', limit: 100 })).items.filter((x) => x.id === h.eventId);
        expect(row).toMatchObject({ deadlineState: 'LATE', prepareRefusal: 'ESCALATION_REQUIRED' });
        expect(await reasonOf(prepareSubmission(preparer, h.eventId))).toBe('ERP_HR_ESCALATION_REQUIRED');
        const said = await escalateEmploymentEvent(preparer, h.eventId, { escalationReference: 'ИТ-2026/114', expectedVersion: row.version });
        expect(said.escalationReference).toBe('ИТ-2026/114');
        const replay = await escalateEmploymentEvent(preparer, h.eventId, { escalationReference: 'ИТ-2026/114', expectedVersion: row.version });
        expect(replay.version).toBe(said.version);
        expect(await reasonOf(escalateEmploymentEvent(preparer, h.eventId, { escalationReference: 'X-2', expectedVersion: said.version }))).toBe(
            'ERP_HR_ESCALATION_NOT_NEEDED',
        );
        expect(last(await prepareSubmission(preparer, h.eventId)).status).toBe('DRAFT');
    });

    test('a hire prepared in time and handed off too late is as late', async () => {
        const e = await approved((await hire()).eventId);
        jest.useFakeTimers({
            now: Date.now() + 10 * 86_400_000,
            doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'],
        });
        try {
            expect(await reasonOf(step(e, { step: 'HAND_OFF', authorityId }))).toBe('ERP_HR_ESCALATION_REQUIRED');
        } finally {
            jest.useRealTimers();
        }
        expect(last(await step(e, { step: 'HAND_OFF', authorityId })).status).toBe('READY');
    });

    test('an event in time takes no escalation', async () => {
        const h = await hire();
        expect(await reasonOf(escalateEmploymentEvent(preparer, h.eventId, { escalationReference: 'X-1', expectedVersion: 1 }))).toBe('ERP_HR_ESCALATION_NOT_NEEDED');
    });

    test('the brake stops handoffs, never results or reading', async () => {
        const waiting = await approved((await hire()).eventId);
        const h = await hire();
        const filed = await received(h.eventId);
        brake.handoff = false;
        expect(await reasonOf(step(waiting, { step: 'HAND_OFF', authorityId }))).toBe('ERP_HR_HANDOFF_PAUSED');
        const accepted = await step(filed, { step: 'ACCEPTED', ...protocol('paused') });
        expect((await step(accepted, { step: 'EMPLOYEE_COPY', employeeCopyOn: TODAY })).status).toBe('REGISTERED');
        expect((await employment(h.id)).status).toBe('READY_TO_START');
        expect((await listEmploymentEvents(preparer, {})).items.length).toBeGreaterThan(0);
        expect((await readSubmissionPayload(payroll, last(filed).id)).intact).toBe(true);
        brake.handoff = true;
        expect(last(await step(waiting, { step: 'HAND_OFF', authorityId })).status).toBe('READY');
    });
});

describe('leaving, and the steps', () => {
    async function atWork(): Promise<Hired> {
        const h = await hire({ startOn: TODAY });
        await registered(h);
        expect(await forceStart(h.id)).toBe('started');
        return h;
    }

    test('a termination needs the registered hire, refers to it, and opens its steps', async () => {
        const directory = async (h: Hired) => ({
            employee: await prisma.employee.findUniqueOrThrow({ where: { id: h.employeeId } }),
            accounts: await prisma.connectedIdentityAccount.count({ where: { tenantId: ws.tenantId } }),
            journal: await prisma.identityWriteJournal.count({ where: { tenantId: ws.tenantId } }),
            members: await prisma.tenantMembership.findMany({ where: { tenantId: ws.tenantId }, orderBy: { id: 'asc' } }),
        });
        const young = await hire();
        const early = await record(preparer, young, 'TERMINATION', TODAY, null);
        expect(await reasonOf(prepareSubmission(preparer, early))).toBe('ERP_HR_HIRE_NOT_REGISTERED');

        const h = await atWork();
        const before = await directory(h);
        const eventId = await record(preparer, h, 'TERMINATION', TODAY, null, todayPlus(5));
        const steps = (await listHrSteps(preparer, h.id)).filter((s) => s.eventId === eventId);
        expect(steps.map((s) => [s.step, s.dueOn, s.done, s.canComplete]).sort()).toEqual([
            ['ACCESS_REVIEW', todayPlus(5), false, true],
            ['LAST_TIME', todayPlus(5), false, true],
            ['REGISTER_RECORD', registerDeadline('TERMINATION', todayPlus(5)), false, false],
        ]);
        const byKind = (k: string) => steps.find((s) => s.step === k)?.taskId as string;
        expect(await reasonOf(completeHrStep(preparer, h.id, byKind('REGISTER_RECORD')))).toBe('ERP_HR_STEP_FOLLOWS_RECORD');
        expect((await completeHrStep(preparer, h.id, byKind('ACCESS_REVIEW'))).done).toBe(true);
        expect((await completeHrStep(preparer, h.id, byKind('ACCESS_REVIEW'))).done).toBe(true);

        const e = await prepareSubmission(preparer, eventId);
        expect((await readSubmissionPayload(payroll, last(e).id)).record).toMatchObject({
            eventKind: 'TERMINATION', contract: null, terminationGround: 'MUTUAL_AGREEMENT', answersProtocol: `PR-${h.number}`,
        });
        let done = await approve(await step(e, { step: 'VALIDATE' }));
        done = await step(done, { step: 'HAND_OFF', authorityId });
        done = await step(done, { step: 'RECEIPT', portalReference: 'IN-9', receivedOn: TODAY });
        expect(await reasonOf(step(done, { step: 'ACCEPTED', ...protocol('9'), registeredStartOn: TODAY }))).toBe('ERP_FIELD_INVALID');
        expect((await step(done, { step: 'ACCEPTED', ...protocol('9') })).status).toBe('REGISTERED');
        const after = (await listHrSteps(preparer, h.id)).filter((s) => s.eventId === eventId);
        expect(after.filter((s) => !s.done).map((s) => s.step)).toEqual(['LAST_TIME']);
        expect(await directory(h)).toEqual(before);
    });

    test('a hire closes its own steps from its record', async () => {
        const h = await hire({ startOn: TODAY });
        const accepted = await step(await received(h.eventId), { step: 'ACCEPTED', ...protocol('steps') });
        const doneSteps = async () => (await listHrSteps(preparer, h.id)).filter((s) => s.done).map((s) => s.step);
        expect(await doneSteps()).toEqual(['REGISTER_RECORD']);
        await step(accepted, { step: 'EMPLOYEE_COPY', employeeCopyOn: TODAY });
        expect((await doneSteps()).sort()).toEqual(['EMPLOYEE_COPY', 'REGISTER_RECORD']);
    });

    test('a withdrawn event cancels its steps and takes no record', async () => {
        const h = await atWork();
        const eventId = await record(preparer, h, 'TERMINATION', TODAY, null, todayPlus(5));
        const e = await cancelEmploymentEvent(preparer, eventId, { expectedVersion: 1 });
        expect(e.status).toBe('CANCELLED');
        expect((await listHrSteps(preparer, h.id)).filter((s) => s.eventId === eventId && !s.done)).toEqual([]);
        expect(await reasonOf(prepareSubmission(preparer, eventId))).toBe('ERP_HR_EVENT_CANCELLED');
        expect(await reasonOf(cancelEmploymentEvent(preparer, h.eventId, { expectedVersion: 2 }))).toBe('ERP_HR_EVENT_SETTLED');
        const hired = await hire();
        expect(await reasonOf(cancelEmploymentEvent(preparer, hired.eventId, { expectedVersion: 1 }))).toBe('ERP_HR_HIRE_CANCELLED_WITH_EMPLOYMENT');
    });
});

test('no task title, audit row or answer carries a salary, an identifier or a name', async () => {
    const rows = [
        ...(await prisma.auditLog.findMany({ where: { tenantId: ws.tenantId } })),
        ...(await prisma.task.findMany({ where: { tenantId: ws.tenantId } })),
        ...(await listEmploymentEvents(preparer, { limit: 100 })).items.flatMap((e) => e.submissions),
    ];
    expect(rows.length).toBeGreaterThan(100);
    const text = JSON.stringify(rows);
    expect(identifiers.length).toBeGreaterThan(10);
    expect(identifiers.filter((id) => text.includes(id))).toEqual([]);
    for (const secret of [SALARY, NAME, 'Грешен код', 'Person ']) expect(text).not.toContain(secret);
    // At rest too: the prepared record is ciphertext in the column.
    const raw = await prisma.$queryRaw<Array<{ p: string }>>`
        SELECT "registerPayload" AS p FROM "ErpEmploymentSubmission" WHERE "tenantId" = ${ws.tenantId}`;
    expect(raw.length).toBeGreaterThan(0);
    expect(raw.filter((r: { p: string }) => !/^v[12]:/.test(r.p))).toEqual([]);
});
