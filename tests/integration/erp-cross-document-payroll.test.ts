/**
 * Mistakes that need two documents to be seen, the payroll half. The VAT,
 * SAF-T and VIES half is in `erp-cross-document-mistakes.test.ts`, which says
 * how a mistake nothing in ERP reports would be recorded. There is none now.
 *
 * Synthetic people. Every step is the usecase a person reaches, except where
 * a line says it is not.
 */
import { randomUUID } from 'crypto';
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { closeCommand } from '../helpers/erp-close';
import { cmd, JULY, openFilingShop, PERMISSION, type FilingShop } from '../helpers/erp-declaration-review';
import { openPayrollShop, PAYROLL_CODES, reasonOf, weekDays, type PaidPerson, type PayrollShop } from '../helpers/erp-payroll-fixtures';
import { readCloseReadingsInTx } from '@/app-layer/usecases/erp/close/items';
import { freezeErpCloseRun, lockErpCloseRun } from '@/app-layer/usecases/erp/close/lock';
import { getErpCloseRun, signErpCloseItem, startErpCloseRun } from '@/app-layer/usecases/erp/close/runs';
import { escalateEmploymentEvent, listEmploymentEvents } from '@/app-layer/usecases/erp/hr/events';
import { createEmployment, startEmployment } from '@/app-layer/usecases/erp/hr/employments';
import { getTimeMonth, reopenTimeMonth } from '@/app-layer/usecases/erp/hr/months';
import { listHrSteps } from '@/app-layer/usecases/erp/hr/steps';
import { getErpPayRun } from '@/app-layer/usecases/erp/hr/payroll/run-views';
import { postErpPayRun } from '@/app-layer/usecases/erp/hr/payroll/run-posting';
import { prepareErpPayRunCorrection } from '@/app-layer/usecases/erp/hr/payroll/runs';
import { prepareDeclaration, type DeclarationReceipt } from '@/app-layer/usecases/erp/hr/declarations/declarations';
import { readDeclaration, readDeclarationMonth } from '@/app-layer/usecases/erp/hr/declarations/views';
import { approveSubmission, prepareSubmission, stepSubmission } from '@/app-layer/usecases/erp/hr/submissions';
import { postErpSourceEvent } from '@/app-layer/usecases/erp/journals';
import { runInTenantContext } from '@/lib/db-context';
import type { EmploymentEventView, SubmissionStepInput } from '@/lib/erp/hr/wire';
import { figureMatches, type CloseSourceReading } from '@/lib/erp/close/contract';

jest.mock('@/lib/erp/declarations/brakes', () => require('../helpers/erp-declaration-brakes').mockedBrakes());

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
/** A made-up personal number that passes the check digit. */
const EGN = '9001011238';
const [AUGUST, SEPTEMBER] = ['2026-08', '2026-09'];

/** Every account gets its place in the statements, so only payroll can hold a month here. */
async function placeAccounts(tenantId: string): Promise<void> {
    await prisma.erpAccount.updateMany({ where: { tenantId, nature: 'DEBIT' }, data: { statementLine: 'PL.13', version: { increment: 1 } } });
    await prisma.erpAccount.updateMany({ where: { tenantId, nature: 'CREDIT' }, data: { statementLine: 'BS.E.8.1', version: { increment: 1 } } });
}
async function dropCloses(tenantId: string): Promise<void> {
    const mine = { where: { tenantId } };
    await prisma.taskLink.deleteMany(mine);
    await prisma.erpCloseItem.deleteMany(mine);
    await prisma.erpCloseSnapshot.deleteMany(mine);
    await prisma.erpCloseRun.deleteMany(mine);
}
/** What the month's close says about payroll and unposted work: the checks a close asks. */
async function closeSays(shop: PayrollShop, periodCode: string): Promise<{ agrees: boolean; waits: string[]; differs: string[]; warns: string[]; payroll: CloseSourceReading }> {
    const { tenantId, bookId } = shop.ws;
    const all = await runInTenantContext(shop.preparer, (db) => readCloseReadingsInTx(db, tenantId, bookId, periodCode));
    const [payroll, unposted] = [all.byCode.get('PAYROLL') as CloseSourceReading, all.byCode.get('UNPOSTED') as CloseSourceReading];
    return {
        agrees: payroll.agrees && unposted.blockers.length === 0,
        waits: [...payroll.blockers, ...unposted.blockers].map((b) => b.code),
        differs: payroll.figures.filter((f) => !figureMatches(f)).map((f) => `${f.figure} ${f.differenceMinor}`),
        // Named by its run, and holds nothing.
        warns: (payroll.warnings ?? []).map((w) => `${w.code} ${w.ref}`),
        payroll,
    };
}
/** Sign every line of the month's close, freeze it, and lock it as a second person. */
async function closeMonth(shop: PayrollShop, periodCode: string): Promise<string> {
    const { bookId } = shop.ws;
    const run = await startErpCloseRun(shop.preparer, { bookId, periodCode, commandId: closeCommand() });
    for (const i of (await getErpCloseRun(shop.preparer, bookId, run.id)).items) {
        if (i.itemStatus !== 'NOT_APPLICABLE' && !i.current) await signErpCloseItem(shop.preparer, bookId, run.id, i.itemCode, { expectedVersion: i.version });
    }
    const frozen = await freezeErpCloseRun(shop.preparer, bookId, run.id, { expectedVersion: 1 });
    return (await lockErpCloseRun(shop.approver, bookId, run.id, { expectedVersion: frozen.version })).closeStatus;
}
const AGREES = { agrees: true, waits: [], differs: [], warns: [] };

afterAll(() => prisma.$disconnect());

describe('a month whose payroll has not all arrived, and one that is a cent out', () => {
    let shop: PayrollShop;
    let people: PaidPerson[] = [];
    let runId = '';
    beforeAll(async () => {
        shop = await openPayrollShop(prisma, 'cross-pay');
        await placeAccounts(shop.ws.tenantId);
        people = [];
        for (const name of ['Synthetic A', 'Synthetic B', 'Synthetic C']) people.push(await shop.person(name));
        await shop.work(people, JULY);
        await shop.approveMonth(JULY);
    });
    afterAll(async () => { await dropCloses(shop.ws.tenantId); await shop.close(); });

    it('is named by the close at each step until the run is in the ledger', async () => {
        const seen: string[][] = [(await closeSays(shop, JULY)).waits];
        const prepared = await shop.prepare(JULY);
        seen.push((await closeSays(shop, JULY)).waits);
        runId = (await shop.decide(prepared)).id;
        const approved = await closeSays(shop, JULY);
        seen.push(approved.waits);
        expect(approved.differs.length).toBeGreaterThan(0);
        await postErpPayRun(shop.preparer, runId);
        expect(seen).toEqual([['PAYROLL_MISSING'], ['PAYROLL_MISSING', 'PAY_RUN_NOT_APPROVED'], ['PAY_RUN_NOT_POSTED']]);
        expect(await closeSays(shop, JULY)).toMatchObject(AGREES);
    });

    it('one cent in a payroll journal that no pay run explains differs by that cent, and the line cannot be signed', async () => {
        await postErpSourceEvent(shop.preparer, shop.ws.bookId, {
            eventId: randomUUID(), sourceSystem: 'TEST', documentType: 'ENTRY', sourceId: randomUUID(), revision: 1, effectType: 'POST', subledger: 'PAYROLL', entryDate: '2026-07-31',
            lines: [{ accountCode: '604', side: 'DEBIT', amount: '0.01' }, { accountCode: PAYROLL_CODES.NET_PAY, side: 'CREDIT', amount: '0.01' }],
        });
        const { differs, agrees } = await closeSays(shop, JULY);
        expect([agrees, differs]).toEqual([false, ['PAYROLL_NET_PAY -1']]);
        expect(await reasonOf(closeMonth(shop, JULY))).toBe('ERP_CLOSE_SOURCE_UNRESOLVED');
    });
});

describe('somebody payroll could not work out', () => {
    let s: FilingShop;
    beforeAll(async () => {
        s = await openFilingShop(prisma, 'cross-left', ['Синтетичен Тест Делта', 'Синтетичен Тест Ехо', 'Синтетичен Тест Фокстрот', 'Синтетичен Тест Голф'], { 'Синтетичен Тест Голф': { terms: false } });
        await placeAccounts(s.w.tenantId);
    });
    afterAll(async () => { await dropCloses(s.w.tenantId); await s.close(); });

    it('is named before the run is approved, on the run, in the declaration and in the month read against НАП', async () => {
        const { shop } = s.w;
        const run = await prisma.erpPayRun.findFirstOrThrow({ where: { tenantId: s.w.tenantId, periodCode: JULY } });
        expect((await getErpPayRun(shop.preparer, run.id)).isolatedCount).toBe(1);
        // The approver of July said so in as many words. The next month asks again.
        await shop.work(s.people, AUGUST);
        await shop.approveMonth(AUGUST);
        expect(await reasonOf(shop.decide(await shop.prepare(AUGUST)))).toMatch(/^ERP_PAYROLL_.*ISOLATED/);

        const d = await s.prepare();
        expect(d.warningCodes).toContain('PERSON_LEFT_OUT');
        await s.accepted((await s.approved(d)).id, 'LO1');
        const month = await s.month();
        expect(month.reconciled).toBe(false);
        expect(month.people.filter((p) => p.state !== 'ACCEPTED').map((p) => [p.employmentId, p.state])).toEqual([[s.people[3].id, 'NOT_ACCEPTED']]);
    });

    it('is said by the close too, by the number of the run alone, and the month may still be locked', async () => {
        const says = await closeSays(s.w.shop, JULY);
        const run = await prisma.erpPayRun.findFirstOrThrow({ where: { tenantId: s.w.tenantId, periodCode: JULY } });
        expect(says).toMatchObject({ ...AGREES, warns: [`PAY_RUN_PEOPLE_LEFT_OUT ${JULY}/${run.runNumber}`] });
        // Neither who, nor how many people, nor why: a controller may not see pay. The count is of runs.
        expect(says.payroll.warnings).toEqual([{ code: 'PAY_RUN_PEOPLE_LEFT_OUT', ref: `${JULY}/${run.runNumber}`, count: 1 }]);
        expect(await closeMonth(s.w.shop, JULY)).toBe('LOCKED');
    });

    it('is no longer said once a correction of the month works them out', async () => {
        const { shop, bookId } = s.w;
        await shop.terms(s.people[3].id);
        const on = '2026-08-31';
        const run = await shop.decide(
            await prepareErpPayRunCorrection(shop.preparer, { bookId, periodCode: JULY, paymentOn: on, withholdingOn: on, accrualOn: on, commandId: randomUUID() }),
            { acknowledgeSmallGroup: true, acknowledgeIsolated: true },
        );
        await postErpPayRun(shop.preparer, run.id);
        expect((await closeSays(shop, JULY)).warns).toEqual([]);
        expect((await closeSays(shop, AUGUST)).warns).toEqual([]);
    });
});

describe('somebody hired in a month that was approved before the register took their record', () => {
    let s: FilingShop;
    let late: PaidPerson;
    const signedOn = '2026-08-07';
    const startOn = '2026-08-10';
    const declaration = () => readDeclarationMonth(s.w.clerk, { bookId: s.w.bookId, declarationKind: 'CONTRIBUTIONS', periodLabel: AUGUST });
    const accept = async (number: string) => {
        const d = await s.approved(await prepareDeclaration(s.w.clerk, { bookId: s.w.bookId, declarationKind: 'CONTRIBUTIONS', periodLabel: AUGUST, permissionReference: PERMISSION, commandId: cmd() }));
        await s.accepted(d.id, number);
    };
    /** The record goes to the register and comes back, as a person carries it to the portal. */
    const register = async () => {
        const { hr, approver, ws } = s.w.shop;
        const { id: eventId, version } = await prisma.erpEmploymentEvent.findFirstOrThrow({ where: { employmentId: late.id, eventKind: 'HIRE' } });
        // Past the deadline the record also asks for the labour inspectorate's reference.
        expect(await reasonOf(prepareSubmission(hr, eventId))).toBe('ERP_HR_ESCALATION_REQUIRED');
        await escalateEmploymentEvent(hr, eventId, { expectedVersion: version, escalationReference: 'SYN-ESC' });
        const last = (e: EmploymentEventView) => [...e.submissions].sort((x, y) => y.attempt - x.attempt)[0];
        const step = (e: EmploymentEventView, input: Record<string, unknown>) => stepSubmission(hr, last(e).id, { ...input, expectedVersion: last(e).version } as SubmissionStepInput);
        const validated = await step(await prepareSubmission(hr, eventId), { step: 'VALIDATE' });
        let e = await approveSubmission(approver, last(validated).id, { expectedVersion: last(validated).version });
        e = await step(e, { step: 'HAND_OFF', authorityId: await ws.addAuthority() });
        e = await step(e, { step: 'RECEIPT', portalReference: 'IN-LATE', receivedOn: signedOn });
        e = await step(e, { step: 'ACCEPTED', protocolReference: 'PR-LATE', protocolOn: signedOn, protocolSha256: 'b'.repeat(64) });
        // Registered, and still not somebody who can start: the month says which of the two it is.
        expect((await getTimeMonth(s.w.shop.preparer, AUGUST, { bookId: ws.bookId })).warnings.map((w) => w.code)).toEqual(['HIRE_COPY_NOT_GIVEN']);
        await step(e, { step: 'EMPLOYEE_COPY', employeeCopyOn: signedOn });
    };
    const start = async () => {
        const { version } = await prisma.erpEmployment.findUniqueOrThrow({ where: { id: late.id }, select: { version: true } });
        return reasonOf(startEmployment(s.w.shop.hr, late.id, { actualStartOn: startOn, expectedVersion: version }));
    };

    beforeAll(async () => {
        s = await openFilingShop(prisma, 'cross-late', ['Синтетичен Тест Хотел', 'Синтетичен Тест Индия', 'Синтетичен Тест Жулиета']);
        await placeAccounts(s.w.tenantId);
        expect(await closeMonth(s.w.shop, JULY)).toBe('LOCKED');
        const { ws } = s.w.shop;
        const name = 'Синтетичен Тест Кило';
        const employeeId = await ws.addEmployee(name);
        const made = await createEmployment(s.w.shop.preparer, {
            bookId: ws.bookId, employeeId, profile: 'PRIVATE_SECTOR_LABOUR_CONTRACT', createKey: `key-${randomUUID()}`,
            contract: {
                signedOn, effectiveFrom: startOn, positionTitle: 'Clerk', occupationCode: '24112001', contractBasis: 'INDEFINITE', workDays: [1, 2, 3, 4, 5],
                dailyMinutes: 480, startMinute: 540, breakMinutes: 60, annualLeaveDays: 20, baseSalary: '1850.00',
            },
            statutory: { statutoryName: name, identifierKind: 'EGN', personalIdentifier: EGN },
        });
        late = { id: made.id, name, employeeId };
        await s.w.shop.terms(late.id);
    });
    afterAll(async () => { await dropCloses(s.w.tenantId); await s.close(); });

    it('is named by HR from the day they are hired: a late record, and a task to send it', async () => {
        const { hr } = s.w.shop;
        expect((await listEmploymentEvents(hr, { deadline: 'LATE' })).items.filter((e) => e.employmentId === late.id)).toMatchObject([{ eventKind: 'HIRE', status: 'OPEN' }]);
        expect(await listHrSteps(hr, late.id)).toEqual(expect.arrayContaining([expect.objectContaining({ step: 'REGISTER_RECORD', done: false })]));
    });

    it('is named by the month itself before it is approved, which may still be, and is until the record is registered', async () => {
        const { shop } = s.w;
        await shop.work(s.people, AUGUST);
        const open = await getTimeMonth(shop.preparer, AUGUST, { bookId: shop.ws.bookId });
        const { employmentNumber: number } = await prisma.erpEmployment.findUniqueOrThrow({ where: { id: late.id }, select: { employmentNumber: true } });
        const said = [{ code: 'HIRE_NOT_REGISTERED', employmentId: late.id, employmentNumber: number, day: startOn }];
        expect([open.state, open.blockers, open.warnings]).toEqual(['OPEN', [], said]);
        // July was over before they were to start.
        expect((await getTimeMonth(shop.preparer, JULY, { bookId: shop.ws.bookId })).warnings).toEqual([]);
        await shop.approveMonth(AUGUST);
        expect((await getTimeMonth(shop.preparer, AUGUST, { bookId: shop.ws.bookId })).warnings).toEqual(said);
        const { runId } = await shop.pay(AUGUST);
        expect(await prisma.erpPayRun.findUniqueOrThrow({ where: { id: runId }, select: { peopleCount: true, isolatedCount: true } })).toEqual({ peopleCount: 3, isolatedCount: 0 });
        await accept('LA1');

        await register();
        expect(await prisma.erpEmployment.findUniqueOrThrow({ where: { id: late.id } })).toMatchObject({ status: 'READY_TO_START', registeredStartOn: new Date(`${startOn}T00:00:00Z`) });
        const time = await getTimeMonth(shop.preparer, AUGUST, { bookId: shop.ws.bookId });
        expect([time.state, time.blockers, time.warnings, time.lines.some((l) => l.employmentId === late.id)]).toEqual(['APPROVED', [], [], false]);
        const month = await declaration();
        expect([month.reconciled, month.people.length, month.people.some((p) => p.employmentId === late.id)]).toEqual([true, 3, false]);
        expect(await closeSays(shop, AUGUST)).toMatchObject(AGREES);
        expect(await closeMonth(shop, AUGUST)).toBe('LOCKED');
    });

    it('is named after it: the next month cannot be approved, and their start is refused while August is', async () => {
        const { shop } = s.w;
        const september = await getTimeMonth(shop.preparer, SEPTEMBER, { bookId: shop.ws.bookId });
        expect(september.blockers.filter((x) => x.employmentId === late.id).map((x) => x.code)).toEqual(['START_NOT_RECORDED']);
        expect(await start()).toBe('ERP_TIME_MONTH_APPROVED');
    });

    it('is owed to НАП once the month is reopened, worked and corrected', async () => {
        const { shop } = s.w;
        const { bookId } = shop.ws;
        const { version } = await getTimeMonth(shop.preparer, AUGUST, { bookId });
        await reopenTimeMonth(shop.preparer, AUGUST, { bookId, expectedVersion: version as number, reopenCause: 'LATE_ABSENCE' });
        expect((await getTimeMonth(shop.preparer, AUGUST, { bookId })).blockers.map((x) => [x.code, x.employmentId])).toEqual([['START_NOT_RECORDED', late.id]]);
        expect(await start()).toBe('accepted');
        await shop.work([late], AUGUST, weekDays(AUGUST).filter((d) => d < startOn));
        await shop.approveMonth(AUGUST);
        const on = '2026-09-30';
        const run = await shop.decide(await prepareErpPayRunCorrection(shop.preparer, { bookId, periodCode: AUGUST, paymentOn: on, withholdingOn: on, accrualOn: on, commandId: randomUUID() }), { acknowledgeSmallGroup: true, acknowledgeIsolated: true });
        await postErpPayRun(shop.preparer, run.id);
        const month = await declaration();
        expect(month.reconciled).toBe(false);
        expect(month.people.filter((p) => p.state !== 'ACCEPTED').map((p) => [p.employmentId, p.state])).toEqual([[late.id, 'NOT_ACCEPTED']]);
    });
});

describe('ordinary months of payroll', () => {
    let s: FilingShop;
    beforeAll(async () => {
        s = await openFilingShop(prisma, 'cross-plain', ['Синтетичен Тест Лима', 'Синтетичен Тест Майк', 'Синтетичен Тест Ноември']);
        await placeAccounts(s.w.tenantId);
    });
    afterAll(async () => { await dropCloses(s.w.tenantId); await s.close(); });

    const declare = async (periodLabel: string, declarationKind: 'CONTRIBUTIONS' | 'TAX', number: string, increaseBasis?: 'PAY_FOR_MONTH'): Promise<DeclarationReceipt> => {
        const d = await s.approved(await prepareDeclaration(s.w.clerk, { bookId: s.w.bookId, declarationKind, periodLabel, permissionReference: PERMISSION, commandId: cmd(), ...(increaseBasis ? { increaseBasis } : {}) }));
        await s.accepted(d.id, number);
        return d;
    };
    const whole = async (periodLabel: string) => {
        const read = (declarationKind: 'CONTRIBUTIONS' | 'TAX') => readDeclarationMonth(s.w.clerk, { bookId: s.w.bookId, declarationKind, periodLabel });
        return [(await read('CONTRIBUTIONS')).reconciled, (await read('TAX')).reconciled];
    };

    it('July to September are paid, declared, corrected once and closed without one objection', async () => {
        const { shop } = s.w;
        const alarms: string[] = [];
        const approveMonth = async (periodCode: string) => {
            const { warnings } = await getTimeMonth(shop.preparer, periodCode, { bookId: s.w.bookId });
            alarms.push(...warnings.map((w) => `${periodCode} time ${w.code}`));
            await shop.approveMonth(periodCode);
        };
        const look = async (periodCode: string) => {
            const { agrees, waits, differs, warns } = await closeSays(shop, periodCode);
            alarms.push(...warns.map((w) => `${periodCode} close warns ${w}`));
            if (!agrees) alarms.push(`${periodCode} close ${[...waits, ...differs].join(', ')}`);
            const [contributions, tax] = await whole(periodCode);
            if (!contributions) alarms.push(`${periodCode} contributions`);
            if (!tax) alarms.push(`${periodCode} tax`);
        };
        await declare(JULY, 'CONTRIBUTIONS', 'J1');
        await declare(JULY, 'TAX', 'J2');
        await look(JULY);
        expect(await closeMonth(shop, JULY)).toBe('LOCKED');

        // August: one of the three is hired on the 10th, before the month is approved.
        const hired = await shop.person('Синтетичен Тест Оскар', { startOn: '2026-08-10' });
        await shop.work(s.people, AUGUST);
        await shop.work([hired], AUGUST, ['2026-08-03', '2026-08-04', '2026-08-05', '2026-08-06', '2026-08-07']);
        await approveMonth(AUGUST);
        await shop.pay(AUGUST);
        await declare(AUGUST, 'CONTRIBUTIONS', 'A1');
        await declare(AUGUST, 'TAX', 'A2');
        await look(AUGUST);
        expect(await closeMonth(shop, AUGUST)).toBe('LOCKED');

        // September: July turns out to owe a bonus, paid and accrued in September, and declared for July again.
        await shop.work([...s.people, hired], SEPTEMBER);
        await approveMonth(SEPTEMBER);
        await shop.pay(SEPTEMBER);
        await s.raise(s.people[0], '100.00');
        const again = await declare(JULY, 'CONTRIBUTIONS', 'J3', 'PAY_FOR_MONTH');
        expect((await readDeclaration(s.w.clerk, again.id)).records.map((r) => r.code)).toEqual(['CORRECTION']);
        await declare(SEPTEMBER, 'CONTRIBUTIONS', 'S1');
        await declare(SEPTEMBER, 'TAX', 'S2');
        await look(SEPTEMBER);
        expect(await closeMonth(shop, SEPTEMBER)).toBe('LOCKED');

        // A month already closed is not called wrong by what came after it.
        for (const month of [JULY, AUGUST]) await look(month);
        expect(alarms).toEqual([]);
    });
});
