/**
 * The deadlines of a book (Inflect Business P30.3), against the real database
 * with row-level security live: every duty once, a state that comes only from
 * a recorded result, one task for a duty, and nothing said about employees to
 * somebody who may not read their records.
 *
 * Every number and name here is made up.
 */
import { PrismaClient, Role } from '@prisma/client';
import { withSeatsFor } from '../helpers/module-seats';
import { prismaTestClient } from '../helpers/db';
import { asDate, openHrWorkspace, type HrWorkspace } from '../helpers/erp-hr-fixtures';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { taxWorld, type TaxBook } from '../helpers/erp-tax-fixture';
import { runInTenantContext } from '@/lib/db-context';
import { getErpDeadlines, getErpDutyHistory, openErpDutyTask, recordErpDuty, type ErpDutyRecordInput } from '@/app-layer/usecases/erp/duties';
import { decideErpAccountingPolicy, draftErpAccountingPolicy } from '@/app-layer/usecases/erp/books';
import { dutiesOfYear } from '@/lib/erp/duties/catalogue';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erpduty', { explicitT1: true });
const t = taxWorld(prisma, w);
const NOW = new Date('2027-02-20T09:00:00Z');
let book: TaxBook;
let hr: HrWorkspace;

const listed = async (person: 'clerk' | 'reader' | 'controller' = 'controller', now = NOW) => getErpDeadlines(await t.as(person), { bookId: book.bookId, year: 2027 }, now);
const rowOf = async (code: string, period: string) => {
    const found = (await listed()).rows.filter((r) => r.code === code && r.period === period);
    expect(found).toHaveLength(1);
    return found[0];
};
const record = async (over: Partial<ErpDutyRecordInput>, now = NOW) => recordErpDuty(
    await t.as('controller'), { bookId: book.bookId, dutyCode: 'DIVIDEND_TAX', period: '2027-Q1', state: 'NOT_OWED', expectedRecordNo: 0, commandId: t.cmd(), ...over }, now,
);

beforeAll(async () => {
    await w.setUp();
    book = await t.openTaxBook('DUTY', '200000613', ['2027-01', '2027-02']);
    hr = await openHrWorkspace(prisma, 'duty');
});
afterAll(async () => {
    await hr.cleanup();
    await w.tearDown([(q) => prisma.task.deleteMany(q), (q) => prisma.erpDutyRecord.deleteMany(q), ...t.tables()]);
    await prisma.$disconnect();
});

describe('the list', () => {
    it('names every duty of the year once, with its authority and the text it was read in', async () => {
        const { rows } = await listed();
        expect(rows.map((r) => `${r.code}|${r.period}`)).toEqual(dutiesOfYear(2027).map((o) => `${o.code}|${o.period}`));
        expect(rows.every((r) => r.source.text && r.source.url && r.authority)).toBe(true);
        expect(rows.filter((r) => r.standing === 'DONE')).toEqual([]);
    });

    it('calls a passed day overdue when the duty is owed, and never done', async () => {
        expect(await rowOf('VAT_RETURN', '2027-01')).toMatchObject({ dueDay: '2027-02-15', position: 'OWED', standing: 'OPEN', overdue: true, keeper: 'TAX', recordable: false });
        expect(await rowOf('VAT_PAYMENT', '2027-01')).toMatchObject({ position: 'OWED', standing: 'OPEN', overdue: true, keeper: null, recordable: true });
        expect(await rowOf('DIVIDEND_TAX', '2026-Q4')).toMatchObject({ position: 'CONDITIONAL', standing: 'OPEN', overdue: false });
        expect(await rowOf('PROFIT_TAX_RETURN', '2026')).toMatchObject({ position: 'UNDECIDED', keeper: null, recordable: true });
        expect(await rowOf('ACTIVITY_REPORT', '2026')).toMatchObject({ position: 'OWED', overdue: false, recordable: true });
    });

    it('leaves the months before the books to a person', async () => {
        expect(await rowOf('VAT_RETURN', '2026-12')).toMatchObject({ position: 'CONDITIONAL', keeper: null, recordable: true });
        await record({ dutyCode: 'VAT_RETURN', period: '2026-12', state: 'DONE', authorityReference: 'НАП 2201-1234567', doneOn: '2027-01-14' });
        expect(await rowOf('VAT_RETURN', '2026-12')).toMatchObject({ standing: 'DONE', reference: 'НАП 2201-1234567', doneOn: '2027-01-14' });
        expect(await reasonOf(record({ dutyCode: 'VAT_RETURN', period: '2027-01', state: 'DONE', authorityReference: 'X1', doneOn: '2027-02-14' }))).toBe('ERP_DUTY_KEPT_ELSEWHERE');
    });

    it('reads a filed return from the filing register, with НАП\'s number', async () => {
        const filing = { tenantId: w.T1, bookId: book.bookId, service: 'VAT_RETURN' as const, periodLabel: '2027-01', deadline: asDate('2027-02-15') };
        await prisma.erpFilingObligation.create({ data: filing });
        expect(await rowOf('VAT_RETURN', '2027-01')).toMatchObject({ standing: 'OPEN' });
        // The whole way to a receipt is the filing suites'; here only its end matters.
        await prisma.$transaction(async (tx) => {
            await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
            await tx.erpFilingObligation.updateMany({ where: filing, data: { status: 'FILED', handedOffAt: NOW, handedOffByUserId: w.user.clerk, authorityId: 'authority-1', filingReference: 'IN-77', filedOn: asDate('2027-02-15'), recordedByUserId: w.user.clerk } });
        });
        expect(await rowOf('VAT_RETURN', '2027-01')).toMatchObject({ standing: 'DONE', reference: 'IN-77', overdue: false });
    });
});

describe('what a person records', () => {
    it('is done only with the authority\'s number and a day that has come', async () => {
        const done = { dutyCode: 'ACTIVITY_REPORT', period: '2026', state: 'DONE' };
        expect(await reasonOf(record(done))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(record({ ...done, doneOn: '2027-02-10' }))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(record({ ...done, authorityReference: 'N-1', doneOn: '2027-02-21' }))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(record({ dutyCode: 'ACTIVITY_REPORT', period: '2026', state: 'NOT_OWED', authorityReference: 'N-1' }))).toBe('ERP_FIELD_INVALID');
        await expect(prisma.erpDutyRecord.create({
            data: { tenantId: w.T1, bookId: book.bookId, dutyCode: 'ACTIVITY_REPORT', periodLabel: '2026', recordNo: 1, dutyState: 'DONE', recordedByUserId: 'x', commandId: t.cmd() },
        })).rejects.toThrow('ErpDutyRecord_shape');
        const cmd = t.cmd();
        expect(await record({ ...done, authorityReference: 'N-1', doneOn: '2027-02-10', commandId: cmd })).toMatchObject({ replayed: false, record: { recordNo: 1, state: 'DONE' } });
        expect(await record({ ...done, authorityReference: 'N-1', doneOn: '2027-02-10', commandId: cmd })).toMatchObject({ replayed: true });
        expect(await reasonOf(record({ ...done, authorityReference: 'N-2', doneOn: '2027-02-10', commandId: cmd }))).toBe('ERP_COMMAND_REUSED');
    });

    it('is corrected by the next record, which keeps the first', async () => {
        const about = { dutyCode: 'ACTIVITY_REPORT', period: '2026' };
        expect(await reasonOf(record({ ...about, state: 'WITHDRAWN' }))).toBe('ERP_DUTY_CHANGED');
        await record({ ...about, state: 'WITHDRAWN', expectedRecordNo: 1 });
        expect(await rowOf('ACTIVITY_REPORT', '2026')).toMatchObject({ standing: 'OPEN', position: 'OWED', reference: null });
        expect(await reasonOf(record({ ...about, state: 'WITHDRAWN', expectedRecordNo: 2 }))).toBe('ERP_DUTY_NOTHING_RECORDED');
        const { records } = await getErpDutyHistory(await t.as('reader'), { bookId: book.bookId, dutyCode: 'ACTIVITY_REPORT', period: '2026' });
        expect(records.map((r) => [r.recordNo, r.state, r.authorityReference])).toEqual([[2, 'WITHDRAWN', null], [1, 'DONE', 'N-1']]);
        await expect(prisma.erpDutyRecord.updateMany({ where: { tenantId: w.T1 }, data: { dutyState: 'NOT_OWED' } })).rejects.toThrow('ERP_DUTY_RECORD_FIXED');
    });

    it('may say "not owed" for a whole year at once, and one period still answers for itself', async () => {
        await record({ dutyCode: 'FOREIGN_WITHHOLDING_TAX', period: '2027' });
        expect(await rowOf('FOREIGN_WITHHOLDING_TAX', '2027-Q1')).toMatchObject({ standing: 'NOT_OWED' });
        expect(await rowOf('FOREIGN_WITHHOLDING_TAX', '2026-Q4')).toMatchObject({ standing: 'OPEN' });
        await record({ dutyCode: 'FOREIGN_WITHHOLDING_TAX', period: '2026-Q4', state: 'DONE', authorityReference: 'P-9', doneOn: '2027-02-01' });
        expect(await rowOf('FOREIGN_WITHHOLDING_TAX', '2026-Q4')).toMatchObject({ standing: 'DONE', reference: 'P-9' });
        expect(await reasonOf(record({ dutyCode: 'DIVIDEND_TAX', period: '2027', state: 'DONE', authorityReference: 'P-9', doneOn: '2027-02-01' }))).toBe('ERP_FIELD_INVALID');
        // ERP keeps the VAT return itself: a year said in passing does not speak over its register.
        await record({ dutyCode: 'VAT_RETURN', period: '2027' });
        expect(await rowOf('VAT_RETURN', '2027-02')).toMatchObject({ standing: 'OPEN', keeper: 'TAX' });
    });

    it('notes an event, and its term joins the list', async () => {
        expect(await reasonOf(record({ dutyCode: 'REGISTER_CHANGE', period: '2027-02-21', state: 'OPEN' }))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(record({ dutyCode: 'VAT_PAYMENT', period: '2027-01', state: 'OPEN' }))).toBe('ERP_FIELD_INVALID');
        await record({ dutyCode: 'REGISTER_CHANGE', period: '2027-02-18', state: 'OPEN' });
        expect(await rowOf('REGISTER_CHANGE', '2027-02-18')).toMatchObject({ dueDay: '2027-02-25', position: 'OWED', standing: 'OPEN', authority: 'COMMERCIAL_REGISTER' });
        await record({ dutyCode: 'REGISTER_CHANGE', period: '2027-02-18', state: 'DONE', authorityReference: '20270219101010', doneOn: '2027-02-19', expectedRecordNo: 1 });
        expect(await rowOf('REGISTER_CHANGE', '2027-02-18')).toMatchObject({ standing: 'DONE' });
    });

    it('is a person\'s who may keep filings', async () => {
        const input = { bookId: book.bookId, dutyCode: 'DIVIDEND_TAX', period: '2027-Q1', state: 'NOT_OWED', expectedRecordNo: 0, commandId: t.cmd() };
        for (const person of ['reader', 'clerk'] as const) expect(await reasonOf(recordErpDuty(await t.as(person), input, NOW))).toBe('ERP_FILINGS_MANAGE_REQUIRED');
        expect(await reasonOf(recordErpDuty({ ...(await t.as('controller')), apiKeyId: 'k-1' }, input, NOW))).toBe('ERP_PERSON_REQUIRED');
        const may = async (person: 'reader' | 'clerk' | 'controller') => ({ record: (await listed(person)).can.record, openTask: (await listed(person)).rows.some((r) => r.taskable) });
        expect([await may('reader'), await may('clerk'), await may('controller')]).toEqual([{ record: false, openTask: false }, { record: false, openTask: true }, { record: true, openTask: true }]);
    });
});

describe('what the second read of this phase found', () => {
    it('a month the register lists no VIES statement for is a person\'s to answer', async () => {
        expect(await rowOf('VIES_RETURN', '2027-01')).toMatchObject({ position: 'CONDITIONAL', standing: 'OPEN', keeper: null, recordable: true });
        await record({ dutyCode: 'VIES_RETURN', period: '2027-01' });
        expect(await rowOf('VIES_RETURN', '2027-01')).toMatchObject({ standing: 'NOT_OWED' });
    });

    it('taking back a wrong result leaves the event owed, and one taken off may be noted again', async () => {
        const about = { dutyCode: 'REGISTER_CHANGE', period: '2027-02-16' };
        await record({ ...about, state: 'OPEN' });
        await record({ ...about, state: 'DONE', authorityReference: 'WRONG-1', doneOn: '2027-02-17', expectedRecordNo: 1 });
        const cmd = t.cmd();
        await record({ ...about, state: 'WITHDRAWN', expectedRecordNo: 2, commandId: cmd });
        expect(await record({ ...about, state: 'WITHDRAWN', expectedRecordNo: 2, commandId: cmd })).toMatchObject({ replayed: true });
        expect(await rowOf('REGISTER_CHANGE', '2027-02-16')).toMatchObject({ standing: 'OPEN', position: 'OWED', reference: null });
        await record({ ...about, state: 'WITHDRAWN', expectedRecordNo: 3 });
        expect((await listed()).rows.filter((r) => r.period === '2027-02-16')).toEqual([]);
        await record({ ...about, state: 'OPEN' });
        expect(await rowOf('REGISTER_CHANGE', '2027-02-16')).toMatchObject({ standing: 'OPEN' });
    });

    it('the month a registration ends still owes its VAT', async () => {
        const owner = await t.as('owner');
        const draft = await draftErpAccountingPolicy(await t.as('clerk'), book.bookId, { effectiveFrom: '2027-02-15', vatStatus: 'NOT_REGISTERED', documentSeries: [{ documentKind: 'INVOICE', prefix: '', nextNumber: 1 }] });
        await decideErpAccountingPolicy(owner, draft.id, { decision: 'APPROVE', contentHash: draft.contentHash });
        expect(await rowOf('VAT_PAYMENT', '2027-02')).toMatchObject({ position: 'OWED', standing: 'OPEN' });
        expect(await rowOf('VAT_PAYMENT', '2027-03')).toMatchObject({ standing: 'NOT_OWED' });
    });

    it('a return missed in December is on January\'s page', async () => {
        const january = async (day: string) => (await getErpDeadlines(await t.as('controller'), { bookId: book.bookId, year: 2028 }, new Date(`${day}T09:00:00Z`))).rows;
        const missed = (await january('2028-01-04')).filter((r) => r.dueDay < '2028');
        expect(missed.length).toBeGreaterThan(0);
        expect(missed.every((r) => r.overdue)).toBe(true);
        expect(missed.map((r) => `${r.code}|${r.period}`)).toContain('ACTIVITY_REPORT|2026');
        expect((await getErpDeadlines(await t.as('controller'), { bookId: book.bookId, year: 2028 }, NOW)).rows.every((r) => r.dueDay.startsWith('2028') || r.nominalDay.startsWith('2028'))).toBe(true);
    });
});

describe('the task of a duty', () => {
    it('is opened once, on its day, and closing it marks nothing', async () => {
        const open = async (person: 'clerk' | 'controller') => openErpDutyTask(await t.as(person), { bookId: book.bookId, dutyCode: 'VAT_PAYMENT', period: '2027-02' });
        const first = await open('clerk');
        expect(first.opened).toBe(true);
        expect(await open('controller')).toEqual({ opened: false, task: first.task });
        const task = await prisma.task.findFirstOrThrow({ where: { tenantId: w.T1, sourceModule: 'ERP', createKey: { startsWith: 'erp:duty:' } }, include: { links: true } });
        expect(task).toMatchObject({ title: 'Pay VAT (DUTY, 2027-02)', assigneeUserId: w.user.clerk, dueTimeZone: 'Europe/Sofia', dueOn: asDate('2027-03-15') });
        expect(task.links.map((l) => [l.entityType, l.entityId])).toEqual([['FILING_DUTY', `${book.bookId}:VAT_PAYMENT:2027-02`]]);
        await prisma.task.update({ where: { id: task.id }, data: { status: 'CLOSED', completedAt: NOW } });
        expect(await rowOf('VAT_PAYMENT', '2027-02')).toMatchObject({ standing: 'OPEN', task: { id: task.id, status: 'CLOSED' } });
    });

    it('goes to a member only, and is a person\'s to open', async () => {
        const input = { bookId: book.bookId, dutyCode: 'WAGE_TAX', period: '2027-02' };
        expect(await reasonOf(openErpDutyTask(await t.as('clerk'), { ...input, assigneeUserId: w.user.owner2 }))).toBe('ERP_FIELD_INVALID');
        await withSeatsFor(prisma, w.T1, 'ERP', [w.user.clerk], async () => {
            expect(await reasonOf(openErpDutyTask(await t.as('clerk'), { ...input, assigneeUserId: w.user.controller }))).toBe('ERP_PERSON_WITHOUT_SEAT');
        });
        expect(await reasonOf(openErpDutyTask(await t.as('reader'), input))).toBe('ERP_ACCOUNTING_MANAGE_REQUIRED');
        expect(await reasonOf(openErpDutyTask(await t.as('clerk'), { ...input, dutyCode: 'NONE' }))).toBe('ERP_FIELD_INVALID');
    });
});

describe('the Employment Register and who may see it', () => {
    it('is one line for a kind and a day, without a name, and only for somebody who reads employments', async () => {
        const [owner, editor, reader] = [await hr.addMember('owner', Role.OWNER), await hr.addMember('editor', Role.EDITOR), await hr.addMember('reader', Role.READER)];
        for (const name of ['Ana Petrova', 'Boris Ivanov']) await hr.employ({ employeeId: await hr.addEmployee(name), startOn: '2027-02-15', until: name.startsWith('Ana') ? 'ACTIVE' : 'PREPARING' });
        const hidden = await hr.employ({ employeeId: await hr.addEmployee('Vera Hidden'), startOn: '2027-02-15', until: 'PREPARING' });
        await prisma.erpEmployment.update({ where: { id: hidden.id }, data: { restrictedAt: NOW, restrictionBasis: 'HR_REQUEST', restrictedByUserId: owner, version: { increment: 1 } } });
        const of = async (userId: string) => getErpDeadlines(await hr.ctxOf(userId), { bookId: hr.bookId, year: 2027 }, NOW);
        const seen = await of(owner);
        const lines = seen.rows.filter((r) => r.authority === 'EMPLOYMENT_REGISTER');
        expect(lines).toEqual([expect.objectContaining({ code: 'EMPLOYMENT_HIRE', count: 2, standing: 'OPEN', keeper: 'EMPLOYMENT', recordable: false, overdue: true })]);
        expect(JSON.stringify(seen)).not.toMatch(/Petrova|Ivanov|Hidden|E-000/);
        expect(seen.rows.find((r) => r.code === 'WAGE_TAX' && r.period === '2027-02')?.position).toBe('OWED');

        // Illness and accidents follow the medical key: everybody else gets one answer for every month.
        const nurse = await hr.ctxOf(await hr.addMember('medical', Role.OWNER, ['erp.medical_view' as never]));
        const plain = await hr.ctxOf(owner);
        const note = (ctx: typeof nurse, over: Partial<ErpDutyRecordInput>) => recordErpDuty(ctx, { bookId: hr.bookId, dutyCode: 'WORK_ACCIDENT', period: '2027-02-12', state: 'OPEN', expectedRecordNo: 0, commandId: t.cmd(), ...over }, NOW);
        expect(await reasonOf(note(plain, {}))).toBe('ERP_MEDICAL_VIEW_REQUIRED');
        await note(nurse, {});
        await note(nurse, { dutyCode: 'BENEFIT_CERTIFICATES', period: '2027-01', state: 'DONE', authorityReference: 'NOI-1', doneOn: '2027-02-09' });
        const told = async (ctx: typeof nurse) => (await getErpDeadlines(ctx, { bookId: hr.bookId, year: 2027 }, NOW)).rows;
        expect((await told(nurse)).filter((r) => r.code === 'WORK_ACCIDENT')).toHaveLength(1);
        expect((await told(plain)).filter((r) => r.code === 'WORK_ACCIDENT')).toEqual([]);
        expect(new Set((await told(plain)).filter((r) => r.code === 'BENEFIT_CERTIFICATES').map((r) => `${r.standing} ${r.reference} ${r.recordable} ${r.taskable}`))).toEqual(new Set(['KEPT_ELSEWHERE null false false']));
        expect(await reasonOf(getErpDutyHistory(plain, { bookId: hr.bookId, dutyCode: 'BENEFIT_CERTIFICATES', period: '2027-01' }))).toBe('ERP_MEDICAL_VIEW_REQUIRED');
        expect(await reasonOf(openErpDutyTask(plain, { bookId: hr.bookId, dutyCode: 'WORK_ACCIDENT', period: '2027-02-12' }))).toBe('ERP_MEDICAL_VIEW_REQUIRED');
        await openErpDutyTask(nurse, { bookId: hr.bookId, dutyCode: 'WORK_ACCIDENT', period: '2027-02-12' });
        const readerSees = await runInTenantContext(await hr.ctxOf(reader), (db) => db.task.count({ where: { title: { contains: 'accident' } } }));
        expect(readerSees).toBe(0);
        expect(JSON.stringify(await prisma.auditLog.findMany({ where: { tenantId: hr.tenantId, entity: 'ErpDutyRecord' } }))).not.toMatch(/WORK_ACCIDENT|BENEFIT/);

        for (const userId of [editor, reader]) {
            const ctx = await hr.ctxOf(userId);
            if (ctx.appPermissions.erp_hr?.view) continue;
            const other = await of(userId);
            expect(other.employmentShown).toBe(false);
            expect(other.rows.filter((r) => r.authority === 'EMPLOYMENT_REGISTER')).toEqual([]);
            expect(other.rows.find((r) => r.code === 'WAGE_TAX' && r.period === '2027-02')?.position).toBe('CONDITIONAL');
        }
    });
});

it('keeps one workspace\'s records from another, and from itself once ERP is off', async () => {
    const clerk = await t.as('clerk');
    const count = (db: { erpDutyRecord: { count: () => Promise<number> } }) => db.erpDutyRecord.count();
    expect(await runInTenantContext(clerk, count)).toBeGreaterThan(0);
    expect(await runInTenantContext(await t.as('owner2'), count)).toBe(0);
    expect(await runInTenantContext({ ...clerk, heldModules: [] }, count)).toBe(0);
    await expect(runInTenantContext(clerk, (db) => db.erpDutyRecord.deleteMany({}))).rejects.toThrow();
    expect(await reasonOf(getErpDeadlines({ ...clerk, heldModules: [] }, { bookId: book.bookId, year: 2027 }, NOW))).not.toBe('resolved');
});
