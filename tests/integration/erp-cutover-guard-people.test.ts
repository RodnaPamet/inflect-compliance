/**
 * P27 — PAYING PEOPLE ASKS WHO THE WRITER IS (Inflect Business), against the
 * real database with row-level security live: pay runs, salary instructions,
 * payroll's amounts to pay, the declarations to НАП, the employment register
 * and НОИ's certificates.
 *
 * Each act is refused while the former system still does payroll and while it
 * is frozen, and a hand-off in a rehearsal too. What was handed off already
 * answers the same after payroll went back, and what the authority answered is
 * always recorded. Synthetic people; nothing leaves.
 */
import { Role, type PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { mockedBrakes as mockDeclarationBrakes } from '../helpers/erp-declaration-brakes';
import { NOW, openBenefitShop, type BenefitShop } from '../helpers/erp-benefits-fixtures';
import { prismaTestClient } from '../helpers/db';
import { effectGate, refusalOf } from '../helpers/erp-cutover-guard';
import { openFilingShop, type FilingShop } from '../helpers/erp-declaration-review';
import { asDate, openHrWorkspace, todayPlus, type HrWorkspace } from '../helpers/erp-hr-fixtures';
import { egnOf } from '../helpers/erp-hr-routes';
import { payeeIban } from '../helpers/erp-payment-fixture';
import type { RequestContext } from '@/app-layer/types';
import { approveNoiCertificate, submitNoiCertificate } from '@/app-layer/usecases/erp/hr/benefits/certificates';
import { handOffAttempts } from '@/app-layer/usecases/erp/hr/declarations/attempts';
import { approveDeclaration, submitDeclaration } from '@/app-layer/usecases/erp/hr/declarations/declarations';
import { writeDeclarationFile } from '@/app-layer/usecases/erp/hr/declarations/files';
import { proposeDeclarationPayments } from '@/app-layer/usecases/erp/hr/declarations/payments';
import { recordEmploymentEventInTx } from '@/app-layer/usecases/erp/hr/events';
import { registerSalaryPayments } from '@/app-layer/usecases/erp/hr/payroll/instruction-payments';
import { completeErpSalaryInstructions } from '@/app-layer/usecases/erp/hr/payroll/instructions';
import { approveErpPayRun, submitErpPayRun } from '@/app-layer/usecases/erp/hr/payroll/run-decisions';
import { lockEmploymentInTx } from '@/app-layer/usecases/erp/hr/records';
import { approveSubmission, prepareSubmission, stepSubmission } from '@/app-layer/usecases/erp/hr/submissions';
import { runInTenantContext } from '@/lib/db-context';
import { hashForLookup } from '@/lib/security/encryption';

jest.mock('@/lib/erp/declarations/brakes', () => mockDeclarationBrakes());
jest.mock('@/lib/erp/hr/brakes', () => ({ ERP_EMPLOYMENT_HANDOFF_ACTIVE: true, ERP_TIME_APPROVAL_ACTIVE: true }));
jest.mock('@/lib/erp/payroll/brakes', () => ({ ...jest.requireActual('@/lib/erp/payroll/brakes'), ERP_PAYROLL_PAYOUT_ACTIVE: true }));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const cmd = () => randomUUID();
const gateOf = (ws: HrWorkspace, owner: RequestContext, controller: RequestContext) =>
    effectGate(prisma, { tenantId: ws.tenantId, bookId: ws.bookId, ownerUserId: owner.userId as string, controllerUserId: controller.userId as string });
/** What the area's return leaves standing, then the area is ERP's again. */
async function afterReturn(gate: ReturnType<typeof effectGate>, work: () => Promise<void>) {
    await gate.returned('PAYROLL');
    await work();
    await gate.frozen('PAYROLL');
    await gate.native('PAYROLL');
}

afterAll(async () => { await prisma.$disconnect(); });

describe('a month of pay', () => {
    const NAMES = ['Синтетичен Тест Алфа', 'Синтетичен Тест Бета', 'Синтетичен Тест Гама', 'Синтетичен Тест Делта'] as const;
    const ibans = Object.fromEntries(NAMES.map((n) => [n, payeeIban()])) as Record<string, string>;
    const AUGUST = '2026-08';
    let s: FilingShop;
    let gate: ReturnType<typeof effectGate>;

    beforeAll(async () => {
        s = await openFilingShop(prisma, 'guard-pay', NAMES, Object.fromEntries(NAMES.map((n, i) => [n, { iban: i === 3 ? null : ibans[n] }])));
        gate = gateOf(s.w.shop.ws, s.w.clerk, s.w.approver);
    });
    afterAll(async () => {
        if (s) await prisma.erpOfficialFile.deleteMany({ where: { tenantId: s.w.tenantId } });
        await s?.close();
    });

    it('approves a pay run', async () => {
        const { shop, clerk, approver } = s.w;
        await shop.work(s.people, AUGUST);
        await shop.approveMonth(AUGUST);
        const run = await shop.prepare(AUGUST);
        const sent = await submitErpPayRun(clerk, run.id, { expectedVersion: run.version });
        const approval = { expectedVersion: sent.version, resultsHash: sent.resultsHash, acknowledgeSmallGroup: true, acknowledgeIsolated: true };
        expect((await gate.refusesUntilNative('PAYROLL', 'ISSUE', () => approveErpPayRun(approver, run.id, approval))).status).toBe('APPROVED');
    });

    it('writes the salary instructions an account was missing for, and answers when there is nothing to write', async () => {
        const { shop, clerk, tenantId } = s.w;
        const run = await prisma.erpPayRun.findFirstOrThrow({ where: { tenantId, periodCode: '2026-07' }, select: { id: true } });
        await shop.bank(s.people[3], ibans[NAMES[3]]);
        const complete = () => completeErpSalaryInstructions(clerk, run.id);
        expect(await gate.refusesUntilNative('PAYROLL', 'ISSUE', complete)).toEqual({ id: run.id, written: true });
        await afterReturn(gate, async () => { expect(await complete()).toEqual({ id: run.id, written: false }); });
    });

    it('asks for the salaries to be paid, once', async () => {
        const { clerk, tenantId, payee } = s.w;
        for (const n of NAMES) await payee('EMPLOYEE', ibans[n]);
        const run = await prisma.erpPayRun.findFirstOrThrow({ where: { tenantId, periodCode: '2026-07' }, select: { id: true } });
        const input = { commandId: cmd() };
        const register = () => registerSalaryPayments(clerk, run.id, input);
        const made = await gate.refusesUntilNative('PAYROLL', 'ISSUE', register);
        expect(made.items.map((i) => i.outcome)).toEqual(['CREATED', 'CREATED', 'CREATED', 'CREATED']);
        await afterReturn(gate, async () => { expect((await register()).items.map((i) => i.outcome)).toEqual(['EXISTING', 'EXISTING', 'EXISTING', 'EXISTING']); });
    });

    it('approves a declaration, hands it off and asks for what it owes, and records the receipt after payroll went back', async () => {
        const { clerk, approver, payee } = s.w;
        const draft = await s.prepare();
        const sent = await submitDeclaration(clerk, draft.id, { expectedVersion: draft.version });
        const approval = { expectedVersion: sent.version, contentHash: sent.contentHash, acceptedWarnings: sent.warningCodes };
        expect((await gate.refusesUntilNative('PAYROLL', 'ISSUE', () => approveDeclaration(approver, draft.id, approval))).status).toBe('APPROVED');

        // НАП's own file is a paper of ERP's too. What was written before the area went back is still found.
        const write = (form: 'D1' | 'D6') => writeDeclarationFile(clerk, draft.id, form);
        const file = await gate.refusesUntilNative('PAYROLL', 'ISSUE', () => write('D1'));
        await afterReturn(gate, async () => {
            expect((await write('D1')).id).toBe(file.id);
            expect(await refusalOf(write('D6'))).toMatchObject({ reason: 'ERP_AUTHORITY_EXTERNAL' });
        });

        const proposal = { payeeId: await payee('TAX_AUTHORITY'), commandId: cmd() };
        const propose = () => proposeDeclarationPayments(clerk, draft.id, proposal);
        const asked = await gate.refusesUntilNative('PAYROLL', 'ISSUE', propose);
        expect(asked.results.map((r) => r.outcome)).toContain('PROPOSED');

        const ready = Object.values(await s.ready(draft.id));
        const command = { attempts: ready.map((a) => ({ attemptId: a.id, expectedVersion: a.version })), commandId: cmd() };
        const handOff = () => handOffAttempts(clerk, command);
        const handed = await gate.refusesUntilNative('PAYROLL', 'SEND', handOff);
        expect(new Set(handed.attempts.map((a) => a.status))).toEqual(new Set(['DISPATCHING']));
        await afterReturn(gate, async () => {
            expect((await handOff()).attempts.map((a) => a.id)).toEqual(handed.attempts.map((a) => a.id));
            expect((await propose()).results.map((r) => r.outcome)).toEqual(asked.results.map((r) => (r.outcome === 'PROPOSED' ? 'EXISTING' : r.outcome)));
            expect((await s.receipt(handed.attempts[0], 'SYN-IN-1')).status).toBe('RECEIVED');
        });
    });
});

describe('the employment register', () => {
    let ws: HrWorkspace;
    let preparer: RequestContext;
    let approver: RequestContext;

    beforeAll(async () => {
        ws = await openHrWorkspace(prisma, 'guard-register');
        preparer = await ws.ctxOf(await ws.addMember('preparer', Role.ADMIN));
        approver = await ws.ctxOf(await ws.addMember('approver', Role.ADMIN));
    });
    afterAll(async () => { await ws?.cleanup(); });

    /** A hire signed today, with everything its record is made of. */
    async function hired(): Promise<string> {
        const [tenantId, by, today] = [ws.tenantId, preparer.userId as string, todayPlus(0)];
        const employeeId = await ws.addEmployee('Synthetic Newcomer');
        const personalIdentifier = egnOf(77);
        await prisma.erpEmployeeStatutoryRecord.create({
            data: {
                tenantId, employeeId, statutoryName: 'Синтетична Персона', identifierKind: 'EGN', personalIdentifier,
                personalIdentifierHash: hashForLookup(`${tenantId}:${personalIdentifier}`), createdByUserId: by, updatedByUserId: by,
            },
        });
        const e = await prisma.erpEmployment.create({
            data: { tenantId, bookId: ws.bookId, employeeId, employmentNumber: 'E-0001', scheduledStartOn: asDate(todayPlus(10)), timeZone: 'Europe/Sofia', createdByUserId: by },
        });
        const contract = await prisma.erpEmploymentContractVersion.create({
            data: {
                tenantId, employmentId: e.id, revision: 1, changeKind: 'INITIAL', signedOn: asDate(today), effectiveFrom: asDate(todayPlus(10)),
                positionTitle: 'Accountant', occupationCode: '24112001', contractBasis: 'INDEFINITE', workDays: [1, 2, 3, 4, 5], dailyMinutes: 480,
                startMinute: 540, breakMinutes: 60, annualLeaveDays: 20, baseSalary: '1937.45', salaryCurrency: 'EUR', contentHash: 'c'.repeat(64), createdByUserId: by,
            },
        });
        const event = await runInTenantContext(preparer, async (db) => {
            await lockEmploymentInTx(db, tenantId, e.id);
            return recordEmploymentEventInTx(db, preparer, {
                employment: { id: e.id, employmentNumber: 'E-0001' }, eventKind: 'HIRE', contractVersionId: contract.id, occurredOn: today, effectiveOn: todayPlus(10), terminationGround: null,
            });
        });
        return event.id;
    }

    it('approves and hands off a record, and keeps recording what the register answered', async () => {
        const gate = gateOf(ws, preparer, approver);
        const authorityId = await ws.addAuthority();
        const [record] = (await prepareSubmission(preparer, await hired())).submissions;
        const checked = await stepSubmission(preparer, record.id, { step: 'VALIDATE', expectedVersion: record.version });
        const version = checked.submissions[0].version;
        const approved = await gate.refusesUntilNative('PAYROLL', 'ISSUE', () => approveSubmission(approver, record.id, { expectedVersion: version }));
        expect(approved.submissions[0].status).toBe('APPROVED');

        const ready = approved.submissions[0].version;
        const handed = await gate.refusesUntilNative('PAYROLL', 'SEND', () => stepSubmission(preparer, record.id, { step: 'HAND_OFF', authorityId, expectedVersion: ready }));
        expect(handed.submissions[0].status).toBe('READY');

        await gate.returned('PAYROLL');
        const received = await stepSubmission(preparer, record.id, { step: 'RECEIPT', portalReference: 'IN-1', receivedOn: todayPlus(0), expectedVersion: handed.submissions[0].version });
        expect(received.submissions[0].status).toBe('RECEIVED');
    });
});

describe('a certificate to НОИ', () => {
    let shop: BenefitShop;
    beforeAll(async () => { shop = await openBenefitShop(prisma, 'guard-noi'); });
    afterAll(async () => { await shop?.close(); });

    it('is approved only where ERP does the payroll, and its approval answers the same later', async () => {
        const gate = gateOf(shop.ws, shop.preparer, shop.approver);
        const made = await shop.prepare(await shop.paper(await shop.person('Synthetic Insured')));
        const sent = await submitNoiCertificate(shop.preparer, made.id, { expectedVersion: made.version }, NOW);
        const approval = { expectedVersion: sent.version, contentHash: made.contentHash, acceptedWarnings: made.warnings };
        const approve = () => approveNoiCertificate(shop.approver, made.id, approval, NOW);
        const approved = await gate.refusesUntilNative('PAYROLL', 'ISSUE', approve);
        expect(approved.status).toBe('APPROVED');
        await gate.returned('PAYROLL');
        expect(await refusalOf(approve())).toBe('done');
    });
});
