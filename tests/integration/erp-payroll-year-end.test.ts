/**
 * P32.3 — THE YEAR OF INCOME TAX, ON THE REAL DATABASE (Inflect Business).
 *
 * Ten made-up people paid from January to December 2026 through the product's
 * own pay runs, with a clock on 20 January 2027: what the main employer
 * settles, who may prepare and approve it, the certificate, and НАП's yearly
 * statement with a correction of one person out of the ten.
 */
import { randomUUID } from 'crypto';
import { Role, type PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { HR_TAXPAYER, openHrWorkspace, type HrWorkspace } from '../helpers/erp-hr-fixtures';
import { monthDays, openPayrollShop, reasonOf, weekDays, type PaidPerson, type PayrollShop } from '../helpers/erp-payroll-fixtures';
import { writeAs } from '../helpers/erp-declaration-review';
import { askYear, loadYearHandlers, YEAR_ROUTES, yearRouteName, type YearIds } from '../helpers/erp-year-end-routes';
import { downloadOfficialFile } from '@/app-layer/usecases/erp/hr/official-files';
import { addErpPayComponent } from '@/app-layer/usecases/erp/hr/payroll/components';
import { prepareErpPayRunCorrection } from '@/app-layer/usecases/erp/hr/payroll/runs';
import { approveYearSettlement, discardYearSettlement, prepareYearSettlement, recordYearDifference } from '@/app-layer/usecases/erp/hr/year-end/settlements';
import { payrollOfSubjectInTx, yearSourceInTx } from '@/app-layer/usecases/erp/hr/year-end/sources';
import { approveYearStatement, discardYearStatement, prepareYearStatement, recordStatementResult, writeStatementFile } from '@/app-layer/usecases/erp/hr/year-end/statements';
import { getIncomeCertificate, getYearOverview, getYearPerson, getYearSettlement, getYearStatement } from '@/app-layer/usecases/erp/hr/year-end/views';
import { runInTenantReadContext } from '@/lib/db-context';
import type { YearFacts } from '@/lib/erp/hr/year-end/contract';
import { generateApiKey } from '@/lib/auth/api-key-auth';
import { getPermissionsForRole } from '@/lib/permissions';
import { isWorkingDay } from '@/lib/working-days';
import { session } from '../helpers/erp-hr-routes';

jest.mock('@/lib/auth', () => ({
    __esModule: true,
    ...jest.requireActual('@/lib/auth'),
    getSessionOrThrow: async () => ({ ...session, email: '', role: 'READER' }),
}));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(900_000);

const YEAR = 2026;
const MONTHS = Array.from({ length: 12 }, (_, i) => `${YEAR}-${String(i + 1).padStart(2, '0')}`);
const NOW = new Date('2027-01-20T09:00:00Z');
const PAPER = '2026-12-10';
const ACK = { acknowledgeSmallGroup: true, acknowledgeIsolated: true };
const REAL_TIMERS = ['setTimeout', 'setInterval', 'setImmediate', 'nextTick', 'queueMicrotask', 'clearTimeout', 'clearInterval', 'clearImmediate', 'performance', 'hrtime'] as const;
const FAMILY = ['Първа', 'Втора', 'Трета', 'Четвърта', 'Пета', 'Шеста', 'Седма', 'Осма', 'Девета', 'Десета'];
const OTHER_EMPLOYER = { employerId: '123456786', name: 'Друг синтетичен работодател', taxableMinor: 600_000, contributionsMinor: 80_000, abroadMinor: 0, taxMinor: 40_000, capacityMinor: 0, insuranceMinor: 0, lifeHealthMinor: 0, reference: 'SYN-45-1' };

let shop: PayrollShop;
let off: HrWorkspace;
let stranger: HrWorkspace;
let people: PaidPerson[];
const key = () => ({ bookId: shop.ws.bookId, taxYear: YEAR });

const facts = (n: number, more: Partial<YearFacts> = {}): YearFacts => ({
    firstName: 'Синтетична', middleName: 'Тестова', familyName: FAMILY[n], mainEmployer: true, statementReference: 'SYN-STATEMENT', debts: 'NONE', debtsPaperOn: PAPER, capacity: null, insurance: null, lifeHealth: null,
    retirement: null, donations: null, children: null, disabledChildren: null, otherEmployers: [], untaxed: [], typedReliefs: null, sickPay: null, rounding: 'EXACT', ...more,
});
const prepare = (n: number, more: Partial<YearFacts> = {}, as = shop.preparer, commandId: string = randomUUID()) =>
    prepareYearSettlement(as, { ...key(), employeeId: people[n].employeeId, facts: facts(n, more), commandId });
const approve = async (id: string, as = shop.approver) => {
    const s = await getYearSettlement(shop.preparer, id);
    return approveYearSettlement(as, id, { expectedVersion: s.version, contentHash: s.contentHash, acceptedWarnings: s.warningCodes });
};
/** Prepared, approved, and its difference moved in full on the day of the test. */
const settle = async (n: number, more: Partial<YearFacts> = {}) => {
    const done = await approve((await prepare(n, more)).id);
    const differenceMinor = (await getYearSettlement(shop.preparer, done.id)).figures.settled?.differenceMinor ?? 0;
    if (differenceMinor !== 0) await recordYearDifference(shop.preparer, done.id, { expectedVersion: done.version, movedMinor: differenceMinor, movedOn: '2027-01-20', reference: 'SYN-PAYSLIP' });
    return done.id;
};
const approveStatement = async (id: string) => {
    const s = await getYearStatement(shop.preparer, id);
    return approveYearStatement(shop.approver, id, { expectedVersion: s.version, contentHash: s.contentHash, acceptedWarnings: s.warningCodes });
};
const findingsOf = async (act: Promise<unknown>) => {
    const err = await act.then(() => null, (e: { details?: { findings?: Array<{ code: string; severity: string; about?: string }> } }) => e);
    return (err?.details?.findings ?? []).filter((f) => f.severity === 'BLOCKER').map((f) => (f.about ? `${f.code}:${f.about}` : f.code));
};
const asStored = () => prisma.$queryRaw<unknown[]>`
    SELECT s."id", s."frozenInput", s."inputHash", s."payslipFigures", s."figuresHash", r."resultsHash", r."version"
    FROM "ErpPayslip" s JOIN "ErpPayRun" r ON r."id" = s."runId" WHERE s."tenantId" = ${shop.ws.tenantId} ORDER BY s."id"`;
let paid: unknown;

beforeAll(async () => {
    shop = await openPayrollShop(prisma, 'year', MONTHS);
    off = await openHrWorkspace(prisma, 'year-off', { erpOff: true });
    stranger = await openHrWorkspace(prisma, 'year-other');
    people = [];
    for (const [n, family] of FAMILY.entries()) {
        people.push(await shop.person(`Синтетична Тестова ${family}`, { startOn: n === 2 ? '2026-03-16' : '2026-01-01' }));
        const had = await prisma.erpEmployeeStatutoryRecord.findFirstOrThrow({ where: { employeeId: people[n].employeeId }, select: { id: true, version: true } });
        await prisma.erpEmployeeStatutoryRecord.update({ where: { id: had.id }, data: { personalIdentifier: `80010100${String(n).padStart(2, '0')}`, version: had.version + 1 } });
    }
    jest.useFakeTimers({ now: NOW, advanceTimers: true, doNotFake: [...REAL_TIMERS] });
    for (const month of MONTHS) {
        const holidays = weekDays(month).filter((d) => !isWorkingDay(d));
        const here = people.filter((_, n) => !(n === 3 && month > '2026-06') && !(n === 2 && month < '2026-03'));
        if (month === '2026-03') {
            await shop.work(here.filter((p) => p !== people[2]), month, holidays);
            await shop.work([people[2]], month, [...holidays, ...monthDays(month).filter((d) => d < '2026-03-16')]);
        } else {
            await shop.work(here, month, holidays);
        }
        if (month === '2026-06') {
            // Ended as HR's own act ends it: the act needs a register record, which is not what is tested here.
            await prisma.$transaction(async (tx) => {
                await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
                await tx.$executeRaw`UPDATE "ErpEmployment" SET "endedOn" = '2026-06-30', "status" = 'ENDED', "version" = "version" + 1 WHERE "id" = ${people[3].id}`;
            });
        }
        await shop.approveMonth(month);
        await shop.pay(month);
    }
    paid = await asStored();
    await loadYearHandlers();
});
afterAll(async () => {
    jest.useRealTimers();
    await prisma.erpOfficialFile.deleteMany({ where: { tenantId: shop.ws.tenantId } });
    await prisma.tenantApiKey.deleteMany({ where: { tenantId: shop.ws.tenantId } });
    await prisma.tenantMembership.updateMany({ where: { tenantId: shop.ws.tenantId }, data: { customRoleId: null } });
    await prisma.tenantCustomRole.deleteMany({ where: { tenantId: shop.ws.tenantId } });
    await shop.close();
    await off.cleanup();
    await stranger.cleanup();
    await prisma.$disconnect();
});

it('reads twelve months of payroll, a mid-month start and a leaver included', async () => {
    const o = await getYearOverview(shop.preparer, key());
    expect(o.people).toHaveLength(10);
    expect(new Set(o.people.map((p) => p.state))).toEqual(new Set(['NOT_PREPARED']));
    expect(o.people.filter((p) => !p.employedAtYearEnd).map((p) => p.employeeId)).toEqual([people[3].employeeId]);
    expect(o).toMatchObject({ rulesKnown: true, formPublished: true, can: { prepare: true, prepareStatement: true } });
    const whole = await getYearPerson(shop.preparer, people[0].employeeId, key());
    const late = await getYearPerson(shop.preparer, people[2].employeeId, key());
    const left = await getYearPerson(shop.preparer, people[3].employeeId, key());
    expect(whole.payroll.taxableMinor).toBe(12 * 185_000);
    // From 16 March: nine whole months and the part of March somebody worked.
    expect(late.payroll.taxableMinor).toBeGreaterThan(9 * 185_000);
    expect(late.payroll.taxableMinor).toBeLessThan(10 * 185_000);
    // Six months and the leave they had not used.
    expect(left.payroll.taxableMinor).toBeGreaterThan(6 * 185_000);
    expect(left.payroll.taxableMinor).toBeLessThan(7 * 185_000);
});

it('reads one person alone as it reads them among everybody, and only the year they were paid in', async () => {
    const [all, alone, next] = await runInTenantReadContext(shop.preparer, async (db) => {
        const read = (taxYear: number, employeeId?: string) => yearSourceInTx(db, shop.ws.tenantId, shop.ws.bookId, taxYear, employeeId);
        return [await read(2026), await read(2026, people[2].employeeId), await read(2027)];
    });
    expect([...alone.subjects.keys()]).toEqual([people[2].employeeId]);
    expect(alone.subjects.get(people[2].employeeId)!.sourceHash).toBe(all.subjects.get(people[2].employeeId)!.sourceHash);
    expect(next.subjects.size).toBe(0);
    const paid = await runInTenantReadContext(shop.preparer, (db) => payrollOfSubjectInTx(db, shop.ws.tenantId, alone.subjects.get(people[2].employeeId)!));
    expect(paid).toEqual((await getYearPerson(shop.preparer, people[2].employeeId, key())).payroll);
});

it('names what keeps a year open, and prepares nothing', async () => {
    expect(await findingsOf(prepare(0, { children: { count: 1, paperOn: null } }))).toEqual(['RELIEF_PAPER_MISSING:children']);
    expect(await findingsOf(prepare(0, { children: { count: 1, paperOn: '2027-01-05' }, debts: null, debtsPaperOn: null, rounding: null }))).toEqual(['RELIEF_PAPER_OUTSIDE_TERM:children', 'DEBTS_STATEMENT_MISSING:debts', 'ROUNDING_NOT_CHOSEN']);
    expect(await findingsOf(prepare(0, { familyName: 'Друга' }))).toEqual(['NAME_DIFFERS']);
    // Somebody who left in June has no main employment here on 31 December.
    expect(await findingsOf(prepare(3))).toEqual(['NOT_EMPLOYED_AT_YEAR_END']);
    expect(await findingsOf(prepare(1, { mainEmployer: false, otherEmployers: [OTHER_EMPLOYER] }))).toEqual(['ONLY_MAIN_EMPLOYER_SETTLES']);
    expect(await reasonOf(prepareYearSettlement(shop.preparer, { ...key(), taxYear: 2028, employeeId: people[0].employeeId, facts: facts(0), commandId: randomUUID() }))).toBe('ERP_YEAR_RULES_MISSING');
    expect(await reasonOf(prepareYearSettlement(shop.preparer, { ...key(), employeeId: 'employee-none', facts: facts(0), commandId: randomUUID() }))).toBe('ERP_YEAR_NOT_PAID');
    expect(await reasonOf(prepareYearStatement(shop.preparer, { ...key(), commandId: randomUUID() }))).toBe('ERP_YEAR_STATEMENT_BLOCKED');
    expect(await prisma.erpYearSettlement.count({ where: { tenantId: shop.ws.tenantId } })).toBe(0);
});

it('settles a year with a child: more comes back than a month\'s tax, approved by a second person', async () => {
    const commandId = randomUUID();
    const child = { children: { count: 1, paperOn: PAPER } };
    const made = await prepare(0, child, shop.preparer, commandId);
    expect(await prepare(0, child, shop.preparer, commandId)).toMatchObject({ id: made.id, replayed: true });
    expect(await reasonOf(prepare(0, {}, shop.preparer, commandId))).toBe('ERP_COMMAND_REUSED');
    expect(await reasonOf(prepare(0))).toBe('ERP_YEAR_SETTLEMENT_OPEN');

    const shown = await getYearSettlement(shop.approver, made.id);
    const p = shown.figures.payroll;
    const base = p.taxableMinor - p.contributionsMinor;
    const tax = Math.floor((base - 306_775 + 5) / 10);
    expect(shown.figures.settled).toMatchObject({ baseMinor: base, reducedBaseMinor: base - 306_775, taxMinor: tax, differenceMinor: tax - p.taxMinor });
    // About 306.78 comes back; a month's tax is about 160.
    expect(-shown.figures.settled!.differenceMinor).toBeGreaterThan(p.taxMinor / 12);
    expect(shown).toMatchObject({ outdated: false, can: { approve: true } });
    expect(JSON.stringify(shown)).not.toContain('8001010000');

    const decision = { expectedVersion: shown.version, contentHash: shown.contentHash, acceptedWarnings: shown.warningCodes };
    expect(shown.warningCodes).toEqual(['ROUNDING_NOT_CONFIRMED']);
    // Whoever prepared it may hold the approving key too, and still does not decide it.
    expect(await reasonOf(approveYearSettlement(shop.preparer, made.id, decision))).toBe('ERP_YEAR_SAME_PERSON');
    expect(await reasonOf(approveYearSettlement(shop.approver, made.id, { ...decision, acceptedWarnings: [] }))).toBe('ERP_YEAR_WARNINGS_NOT_ACCEPTED');
    expect(await reasonOf(approveYearSettlement(shop.approver, made.id, { ...decision, contentHash: '0'.repeat(64) }))).toBe('ERP_YEAR_CONTENT_HASH');
    const approved = await approveYearSettlement(shop.approver, made.id, decision);
    expect(approved).toMatchObject({ status: 'APPROVED', version: 2 });
    expect(await approveYearSettlement(shop.approver, made.id, decision)).toMatchObject({ replayed: true });
    expect(await reasonOf(discardYearSettlement(shop.approver, made.id, { expectedVersion: 2, discardCode: 'OTHER' }))).toBe('ERP_YEAR_STEP');

    // The duties name the whole refund, with no later month approved to take it from.
    expect((await getYearOverview(shop.preparer, key())).duties).toMatchObject({ refundMinor: p.taxMinor - tax, withholdMinor: 0, declare: null, waitingMinor: p.taxMinor - tax, setOff: [] });
});

it('makes the certificate once somebody says what became of the difference', async () => {
    const { settlementId: id, differenceMinor } = (await getYearOverview(shop.preparer, key())).people.find((p) => p.employeeId === people[0].employeeId)!;
    expect(await reasonOf(getIncomeCertificate(shop.preparer, id!))).toBe('ERP_YEAR_DIFFERENCE_NOT_RECORDED');
    const record = (movedMinor: number, movedOn: string | null) => recordYearDifference(shop.preparer, id!, { expectedVersion: 2, movedMinor, movedOn, reference: 'SYN-PAYSLIP-1' });
    expect(await reasonOf(record(differenceMinor! - 1, '2027-01-20'))).toBe('ERP_YEAR_DIFFERENCE_TOO_LARGE');
    expect(await reasonOf(record(1, '2027-01-20'))).toBe('ERP_YEAR_DIFFERENCE_TOO_LARGE');
    expect(await reasonOf(record(differenceMinor!, '2027-01-21'))).toBe('ERP_YEAR_DIFFERENCE_DAY');
    expect(await reasonOf(record(differenceMinor!, '2026-12-30'))).toBe('ERP_YEAR_DIFFERENCE_DAY');
    expect(await reasonOf(record(differenceMinor!, null))).toBe('ERP_FIELD_INVALID');
    // Another is not prepared before the money of this one is recorded: its approver would not know it moved.
    expect(await reasonOf(prepare(0))).toBe('ERP_YEAR_DIFFERENCE_OPEN');
    expect(await record(differenceMinor!, '2027-01-20')).toMatchObject({ version: 3, replayed: false });
    expect(await record(differenceMinor!, '2027-01-20')).toMatchObject({ version: 3, replayed: true });
    const pdf = await getIncomeCertificate(shop.preparer, id!);
    expect(pdf.bytes.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.fileName).toBe(`income-certificate-2026-${id}.pdf`);
    expect((await getIncomeCertificate(shop.approver, id!)).bytes.equals(pdf.bytes)).toBe(true);
});

it('keeps what was approved as it was, and every amount sealed and out of the trail', async () => {
    const row = await prisma.erpYearSettlement.findFirstOrThrow({ where: { tenantId: shop.ws.tenantId, settlementStatus: 'APPROVED' }, select: { id: true, version: true } });
    const [raw] = await prisma.$queryRaw<Array<Record<string, string>>>`SELECT "yearFacts", "yearFigures", "differenceEvidence" FROM "ErpYearSettlement" WHERE "id" = ${row.id}`;
    expect(Object.values(raw).map((sealed) => /^v[12]:/.test(sealed))).toEqual([true, true, true]);
    for (const data of [{ yearFigures: '{}' }, { mainEmployer: false }, { settlementStatus: 'DISCARDED', discardCode: 'OTHER' }, { differenceDone: false, differenceOn: null }]) {
        await expect(prisma.erpYearSettlement.update({ where: { id: row.id }, data: { ...data, version: row.version + 1 } })).rejects.toThrow(/ERP_YEAR_FIXED/);
    }
    await expect(prisma.erpYearSettlement.update({ where: { id: row.id }, data: { version: row.version + 2 } })).rejects.toThrow(/ERP_YEAR_STEP/);
    // The workspace's own role may not write what it says or take it away, nor slip another change in beside a new key's text.
    for (const change of [`"yearFigures" = 'v2:next'`, `"taxYear" = 2027`, `"preparedByUserId" = 'other'`]) {
        expect(await writeAs(prisma, shop.ws.tenantId, `UPDATE "ErpYearSettlement" SET ${change} WHERE "id" = '${row.id}'`, 'app_user')).toBe('denied');
    }
    expect(await writeAs(prisma, shop.ws.tenantId, `DELETE FROM "ErpYearSettlement" WHERE "id" = '${row.id}'`, 'app_user')).toBe('denied');
    for (const change of [`"yearFigures" = 'plain'`, `"yearFigures" = 'v2:next', "mainEmployer" = false`]) {
        expect(await writeAs(prisma, shop.ws.tenantId, `UPDATE "ErpYearSettlement" SET ${change} WHERE "id" = '${row.id}'`, 'owner')).toBe('ERP_YEAR_STEP');
    }
    const trail = await prisma.auditLog.findMany({ where: { tenantId: shop.ws.tenantId, entity: 'ErpYearSettlement' }, select: { action: true, details: true, detailsJson: true } });
    const known = ['ERP_PAY_READ', 'AUTHZ_DENIED', 'ERP_YEAR_SETTLEMENT_PREPARED', 'ERP_YEAR_SETTLEMENT_APPROVED', 'ERP_YEAR_SETTLEMENT_DIFFERENCE_RECORDED', 'ERP_YEAR_SETTLEMENT_DISCARDED', 'CREATE', 'UPDATE'];
    expect(trail.map((t) => t.action).filter((a) => !known.includes(a))).toEqual([]);
    expect(trail.map((t) => t.action)).toEqual(expect.arrayContaining(known.slice(0, 5)));
    const said = JSON.stringify(trail);
    // Nor what sort of relief or pay somebody has, which a warning's code would say beside their id.
    for (const secret of ['Синтетична', '8001010000', '2220000', 'SYN-STATEMENT', 'SYN-PAYSLIP-1', 'RELIEF', 'SICK_PAY', 'ROUNDING_NOT', 'warningCodes']) expect(said).not.toContain(secret);
});

it('settles nobody\'s own year', async () => {
    await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
        await tx.$executeRaw`UPDATE "ErpEmployment" SET "accountUserId" = ${shop.preparer.userId} WHERE "id" = ${people[4].id}`;
        await tx.$executeRaw`UPDATE "ErpEmployment" SET "accountUserId" = ${shop.approverId} WHERE "id" = ${people[5].id}`;
    });
    expect(await reasonOf(prepare(4))).toBe('ERP_HR_OWN_RECORD');
    const other = await prepare(5);
    expect(await reasonOf(approve(other.id))).toBe('ERP_HR_OWN_RECORD');
    expect(await reasonOf(discardYearSettlement(shop.approver, other.id, { expectedVersion: 1, discardCode: 'OTHER' }))).toBe('ERP_HR_OWN_RECORD');
    await discardYearSettlement(shop.preparer, other.id, { expectedVersion: 1, discardCode: 'OTHER' });
    await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
        await tx.$executeRaw`UPDATE "ErpEmployment" SET "accountUserId" = NULL WHERE "tenantId" = ${shop.ws.tenantId}`;
    });
});

it('refuses an approval once payroll moved, and settles what it says now', async () => {
    const made = await prepare(6);
    await addErpPayComponent(shop.preparer, people[6].id, { componentKind: 'BONUS', label: 'Synthetic bonus', amount: '100.00', fromPeriod: '2026-11', toPeriod: '2026-11', sourceReference: 'SYN-BONUS', commandId: randomUUID() });
    const correct = (paymentOn: string) => prepareErpPayRunCorrection(shop.preparer, { bookId: shop.ws.bookId, periodCode: '2026-11', paymentOn, withholdingOn: paymentOn, commandId: randomUUID() });
    const run = await correct('2026-12-31');
    expect(await reasonOf(approve(made.id))).toBe('ERP_YEAR_SOURCE_CHANGED');
    // The certificate of a settlement payroll has moved past is not handed out.
    const held = (await getYearOverview(shop.preparer, key())).people.find((p) => p.employeeId === people[0].employeeId)!.settlementId!;
    await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
        await tx.$executeRaw`UPDATE "ErpBook" SET "entityLabel" = "entityLabel" || ' (ново)' WHERE "id" = ${shop.ws.bookId}`;
    });
    expect(await reasonOf(getIncomeCertificate(shop.preparer, held))).toBe('ERP_YEAR_SETTLEMENT_OUTDATED');
    expect((await getYearSettlement(shop.preparer, held)).can.certificate).toBe(false);
    await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
        await tx.$executeRaw`UPDATE "ErpBook" SET "entityLabel" = replace("entityLabel", ' (ново)', '') WHERE "id" = ${shop.ws.bookId}`;
    });
    expect((await getYearOverview(shop.preparer, key())).people.filter((p) => p.state === 'OUTDATED').map((p) => p.employeeId)).toEqual([people[6].employeeId]);
    await discardYearSettlement(shop.approver, made.id, { expectedVersion: 1, discardCode: 'SOURCE_CHANGED' });
    // Their pay of the year still waits for a decision.
    expect(await findingsOf(prepare(6))).toEqual(['RUN_WAITING']);
    await shop.decide(run, ACK);
    const again = await getYearSettlement(shop.preparer, (await prepare(6)).id);
    expect(again).toMatchObject({ revision: 2, warningCodes: ['ROUNDING_NOT_CONFIRMED', 'RUN_NOT_POSTED'], figures: { payroll: { taxableMinor: 12 * 185_000 + 10_000 } } });
    await approve(again.id);
});

describe('the yearly statement', () => {
    let first = '';
    it('is made when everybody paid is settled, and its sums are payroll\'s', async () => {
        await settle(1, { otherEmployers: [OTHER_EMPLOYER] });
        await settle(2);
        // Left in June, and another employer is the main one: a certificate and nothing more.
        const left = await settle(3, { mainEmployer: false, debts: null, debtsPaperOn: null, rounding: null });
        expect((await getYearSettlement(shop.preparer, left)).figures.settled).toBeNull();
        expect((await getIncomeCertificate(shop.preparer, left)).bytes.length).toBeGreaterThan(1_000);
        for (const n of [4, 5, 7, 8, 9]) await settle(n);
        const gaps = await prepareYearStatement(shop.preparer, { ...key(), commandId: randomUUID() }).then(() => null, (e: { details: { gaps: Array<{ code: string; employeeId: string }> } }) => e.details.gaps);
        // Rounding each month leaves a cent or two over the year, and somebody has to say what became of them.
        expect(gaps).toEqual([expect.objectContaining({ code: 'DIFFERENCE_NOT_RECORDED', employeeId: people[6].employeeId })]);
        const seventh = (await getYearOverview(shop.preparer, key())).people.find((p) => p.employeeId === people[6].employeeId)!;
        await recordYearDifference(shop.preparer, seventh.settlementId!, { expectedVersion: 2, movedMinor: 0, movedOn: null, reference: 'SYN-NOT-WITHHELD' });
        first = (await prepareYearStatement(shop.preparer, { ...key(), commandId: randomUUID() })).id;
        const s = await getYearStatement(shop.approver, first);
        expect(s).toMatchObject({ sequence: 1, peopleCount: 10, warningCodes: ['FORM_NOT_CONFIRMED'], can: { approve: true, writeFile: false } });
        expect(s.people.every((p) => p.code === 0)).toBe(true);
        const runs = await prisma.erpPayRun.findMany({ where: { tenantId: shop.ws.tenantId, runStatus: 'APPROVED' }, select: { totalsJson: true } });
        const sum = (pick: 'incomeTaxMinor' | 'employeeContributionsMinor' | 'cashGrossMinor') => runs.reduce((n, r) => n + (r.totalsJson as { totals: Record<string, number> }).totals[pick], 0);
        expect(s.totals).toEqual({ taxMinor: sum('incomeTaxMinor'), contributionsMinor: sum('employeeContributionsMinor'), incomeMinor: sum('cashGrossMinor'), untaxedMinor: 0 });
    });

    it('is approved by a second person, written in НАП\'s layout and kept', async () => {
        const s = await getYearStatement(shop.preparer, first);
        const decision = { expectedVersion: s.version, contentHash: s.contentHash, acceptedWarnings: s.warningCodes };
        expect(await reasonOf(writeStatementFile(shop.preparer, first))).toBe('ERP_YEAR_NOT_APPROVED');
        expect(await reasonOf(approveYearStatement(shop.preparer, first, decision))).toBe('ERP_YEAR_SAME_PERSON');
        await approveYearStatement(shop.approver, first, decision);
        const answer = { expectedVersion: 2, result: 'ACCEPTED' as const, reference: 'SYN-IN-1', resultOn: '2027-01-20' };
        expect(await reasonOf(recordStatementResult(shop.preparer, first, answer))).toBe('ERP_YEAR_STATEMENT_NOT_WRITTEN');
        const file = await writeStatementFile(shop.preparer, first);
        expect(file).toMatchObject({ name: 'SPR73_6.xml', layout: 'NAP_ART_73_6', layoutAccepted: false });
        expect((await writeStatementFile(shop.approver, first)).id).toBe(file.id);
        const text = new TextDecoder('windows-1251').decode((await downloadOfficialFile(shop.approver, file.id)).bytes);
        expect(text).toContain('<?xml version="1.0" encoding="windows-1251"?>');
        expect(text).toContain(`<eik>${HR_TAXPAYER}</eik>`);
        expect(text.match(/<correctioncode>0<\/correctioncode>/g)).toHaveLength(10);
        expect(text).toContain('<thirdname>Първа</thirdname>');
        expect(await reasonOf(downloadOfficialFile(shop.hr, file.id))).not.toBe('accepted');
        expect(await reasonOf(prepareYearStatement(shop.preparer, { ...key(), commandId: randomUUID() }))).toBe('ERP_YEAR_STATEMENT_OPEN');
        await recordStatementResult(shop.preparer, first, answer);
        expect(await reasonOf(prepareYearStatement(shop.preparer, { ...key(), commandId: randomUUID() }))).toBe('ERP_YEAR_STATEMENT_NOTHING_NEW');
        const stored = prisma.erpYearStatement.update({ where: { id: first }, data: { statementResult: 'REFUSED', version: 4 } });
        await expect(stored).rejects.toThrow(/ERP_YEAR_FIXED/);
    });

    it('corrects one person out of ten, and only them', async () => {
        const second = await settle(7, { disabledChildren: { count: 1, paperOn: PAPER } });
        expect(await getYearSettlement(shop.preparer, second)).toMatchObject({ revision: 2, can: { certificate: true } });
        const made = await prepareYearStatement(shop.preparer, { ...key(), commandId: randomUUID() });
        const s = await getYearStatement(shop.preparer, made.id);
        expect(s.people).toEqual([expect.objectContaining({ employeeId: people[7].employeeId, code: 1 })]);
        // Refused by НАП: what it holds is still the first filing, so the next one says the same again.
        await approveStatement(made.id);
        await writeStatementFile(shop.preparer, made.id);
        await recordStatementResult(shop.preparer, made.id, { expectedVersion: 2, result: 'REFUSED', reference: 'SYN-REFUSAL', resultOn: '2027-01-20' });
        const third = await prepareYearStatement(shop.preparer, { ...key(), commandId: randomUUID() });
        expect((await getYearStatement(shop.preparer, third.id)).contentHash).toBe(s.contentHash);
        await discardYearStatement(shop.approver, third.id, { expectedVersion: 1, discardCode: 'OTHER' });
    });

    it('deletes an entry under a corrected number first, and says that a second filing states the person anew', async () => {
        const had = await prisma.erpEmployeeStatutoryRecord.findFirstOrThrow({ where: { employeeId: people[8].employeeId }, select: { id: true, version: true } });
        await prisma.erpEmployeeStatutoryRecord.update({ where: { id: had.id }, data: { personalIdentifier: '8001010099', version: had.version + 1 } });
        await settle(8);
        const made = await prepareYearStatement(shop.preparer, { ...key(), commandId: randomUUID() });
        const s = await getYearStatement(shop.preparer, made.id);
        expect(s.warningCodes).toContain('SECOND_FILING_NEEDED');
        expect(s.people.filter((p) => p.employeeId === people[8].employeeId).map((p) => p.code)).toEqual([8]);
        await discardYearStatement(shop.approver, made.id, { expectedVersion: 1, discardCode: 'OTHER' });
    });
});

it('asks again about money an earlier settlement moved, though the newer one finds no difference', async () => {
    const plain = { rounding: 'WHOLE_EURO' as const };
    const before = await prepare(7, plain);
    await approve(before.id);
    const shown = await getYearSettlement(shop.preparer, before.id);
    expect(shown).toMatchObject({ revision: 3, figures: { settled: { differenceMinor: 0 } }, can: { recordDifference: true, certificate: false } });
    expect(shown.warningCodes).toContain('DIFFERENCE_ALREADY_SETTLED');
    expect(await reasonOf(getIncomeCertificate(shop.preparer, before.id))).toBe('ERP_YEAR_DIFFERENCE_NOT_RECORDED');
    // Until somebody says so, no newer settlement takes its place and hides the question.
    expect(await reasonOf(prepare(7))).toBe('ERP_YEAR_DIFFERENCE_OPEN');
    // What was given back stays given back: the newest settlement finds no such difference, and НАП would refuse the whole file.
    const earlier = (await getYearOverview(shop.preparer, key())).people.find((p) => p.employeeId === people[7].employeeId)!;
    expect(earlier).toMatchObject({ differenceMinor: 0, movedMinor: null });
    await recordYearDifference(shop.preparer, before.id, { expectedVersion: 2, movedMinor: -1_000, movedOn: '2027-01-20', reference: 'SYN-PAYSLIP' });
    const gaps = await prepareYearStatement(shop.preparer, { ...key(), commandId: randomUUID() }).then(() => null, (e: { details: { gaps: Array<{ code: string; employeeId: string }> } }) => e.details.gaps);
    expect(gaps).toEqual([expect.objectContaining({ code: 'MOVED_BEYOND_DIFFERENCE', employeeId: people[7].employeeId })]);
    // It is put right, the year is settled again, and nothing of it is moved any more.
    const last = await approve((await prepare(7, plain)).id);
    await recordYearDifference(shop.preparer, last.id, { expectedVersion: last.version, movedMinor: 0, movedOn: null, reference: 'SYN-PAYSLIP' });
    expect((await getIncomeCertificate(shop.preparer, last.id)).bytes.length).toBeGreaterThan(1_000);
});

it('leaves every payslip and every pay run as they were', async () => {
    const before = new Map((paid as Array<{ id: string }>).map((r) => [r.id, r]));
    const now = (await asStored()) as Array<{ id: string }>;
    expect(before.size).toBe(10 * 12 - 6 - 2);
    for (const [id, row] of before) expect(now.find((r) => r.id === id)).toEqual(row);
});

describe('every handler', () => {
    let ids: YearIds;
    beforeAll(async () => {
        const settlementId = (await prisma.erpYearSettlement.findFirstOrThrow({ where: { tenantId: shop.ws.tenantId, employeeId: people[7].employeeId }, orderBy: { revision: 'desc' }, select: { id: true } })).id;
        const statementId = (await prisma.erpYearStatement.findFirstOrThrow({ where: { tenantId: shop.ws.tenantId, sequence: 1 }, select: { id: true } })).id;
        ids = { bookId: shop.ws.bookId, employeeId: people[7].employeeId, settlementId, statementId };
    });
    const everywhere = async (as: string, slug: string, headers: Record<string, string> = {}) => {
        const got: Record<string, string> = {};
        for (const r of YEAR_ROUTES) got[yearRouteName(r)] = (await askYear(as, slug, r, ids, headers)).said;
        return got;
    };
    const all = (answer: string) => Object.fromEntries(YEAR_ROUTES.map((r) => [yearRouteName(r), answer]));

    it('is listed', async () => {
        expect(YEAR_ROUTES.map(yearRouteName).sort()).toEqual(await loadYearHandlers());
    });
    it('answers a payroll reader, and refuses each act by its own key', async () => {
        const reader = await shop.ws.addMember('reader', Role.ADMIN, ['erp.payroll_view']);
        const full = getPermissionsForRole('ADMIN');
        const role = await prisma.tenantCustomRole.create({ data: {
            tenantId: shop.ws.tenantId, name: 'Reads payroll', baseRole: 'ADMIN', permissionsJson: JSON.parse(JSON.stringify({ ...full, erp_hr: { ...full.erp_hr, payroll_prepare: false, payroll_approve: false } })),
        } });
        await prisma.tenantMembership.updateMany({ where: { tenantId: shop.ws.tenantId, userId: reader }, data: { customRoleId: role.id } });
        const got = await everywhere(reader, shop.ws.tenantId);
        for (const r of YEAR_ROUTES) expect([yearRouteName(r), got[yearRouteName(r)].slice(0, 3)]).toEqual([yearRouteName(r), r.method === 'GET' ? '200' : '403']);
        const boss = await everywhere(shop.preparer.userId as string, shop.ws.tenantId);
        for (const r of YEAR_ROUTES) expect([yearRouteName(r), boss[yearRouteName(r)]]).toEqual([yearRouteName(r), r.answers]);
    });
    it('is not there without ERP, and refuses a key, somebody without the payroll key and a stranger', async () => {
        const boss = await off.addMember('boss', Role.OWNER, ['erp.payroll_view', 'erp.medical_view']);
        expect(await everywhere(boss, off.tenantId)).toEqual(all('404 MODULE_NOT_GRANTED'));
        const made = generateApiKey();
        await prisma.tenantApiKey.create({ data: { tenantId: shop.ws.tenantId, name: 'synthetic', keyPrefix: made.keyPrefix, keyHash: made.keyHash, scopes: ['*'], createdById: shop.preparer.userId as string } });
        expect(await everywhere('', shop.ws.tenantId, { authorization: `Bearer ${made.plaintext}` })).toEqual(all('403 ERP_PERSON_REQUIRED'));
        expect(await everywhere(shop.hr.userId as string, shop.ws.tenantId)).toEqual(all('403 ERP_PAYROLL_VIEW_REQUIRED'));
        const foreign = await stranger.addMember('boss', Role.OWNER, ['erp.payroll_view', 'erp.medical_view']);
        expect(Object.values(await everywhere(foreign, stranger.tenantId)).filter((a) => !a.startsWith('404'))).toEqual(['409 ERP_YEAR_FORM_NOT_PUBLISHED']);
        expect(Object.values(await everywhere(foreign, shop.ws.tenantId)).filter((a) => !/^40[34]/.test(a))).toEqual([]);
    });
});
