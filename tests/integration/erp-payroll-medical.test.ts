/**
 * WHAT A PAYSLIP SAYS OF A SICKNESS (Inflect Business P23), against the real
 * database with a synthetic person. Whoever may read pay sees that days of
 * sickness were paid, and for how much. Only the medical key adds the day it
 * began and the absence it came from. The person's own payslip says all of it.
 */
import { Role, type PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { asDate } from '../helpers/erp-hr-fixtures';
import { openPayrollShop, weekDays, type PayrollShop } from '../helpers/erp-payroll-fixtures';
import type { RequestContext } from '@/app-layer/types';
import { getErpPayslip, getErpPayslipOfRun, getMyPayslip, listMyPayslips } from '@/app-layer/usecases/erp/hr/payroll/payslips';
import { compareErpPayRunWithLastMonth } from '@/app-layer/usecases/erp/hr/payroll/run-views';
import { verifyErpPayRun } from '@/app-layer/usecases/erp/hr/payroll/verify';
import { runInTenantReadContext } from '@/lib/db-context';
import type { PayslipFigures } from '@/lib/erp/payroll/types';
import { encryptField } from '@/lib/security/encryption';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

const JULY = '2026-07';
/** Wednesday 15 July to Monday 20 July: four working days. */
const [ONSET, LAST] = ['2026-07-15', '2026-07-20'];

let shop: PayrollShop;
let self: string;
let ill: { id: string };
let runId: string;
let absenceId: string;
/** The same person, who may read pay and not why somebody was away. */
let payOnly: RequestContext;

beforeAll(async () => {
    shop = await openPayrollShop(prisma, 'pay-medical');
    self = await shop.ws.addMember('self', Role.READER);
    const people = [await shop.person('Synthetic Ill', { accountUserId: self }), await shop.person('Synthetic Well'), await shop.person('Synthetic Fit')];
    ill = people[0];
    await shop.work([people[0]], JULY, weekDays(JULY).filter((d) => d >= ONSET && d <= LAST));
    await shop.work(people.slice(1), JULY);
    absenceId = (await prisma.erpAbsence.create({
        data: {
            tenantId: shop.ws.tenantId, employmentId: ill.id, absenceKind: 'SICKNESS', startsOn: asDate(ONSET), endsOn: asDate(LAST), workingDays: 4,
            absenceStatus: 'APPROVED', requestedByUserId: shop.hr.userId as string, decidedByUserId: shop.preparer.userId as string, decidedAt: new Date(),
        },
    })).id;
    await shop.approveMonth(JULY);
    ({ runId } = await shop.pay(JULY));
    const { appPermissions } = shop.approver;
    payOnly = { ...shop.approver, appPermissions: { ...appPermissions, erp: { ...appPermissions.erp, medical_view: false } } };
});
afterAll(async () => {
    await shop.close();
    await prisma.$disconnect();
});

const sickPay = <T extends { readonly code: string }>(lines: readonly T[]) => lines.filter((l) => l.code === 'EMPLOYER_SICK_PAY');
/** What of the sickness an answer still says. */
const told = (answer: unknown) => [ONSET, LAST, absenceId, 'onsetOn'].filter((word) => JSON.stringify(answer).includes(word));

it('keeps the step, its days and its amount, and leaves out when it began and what it came from', async () => {
    const full = await getErpPayslipOfRun(shop.approver, runId, ill.id);
    const [step] = sickPay(full.lines);
    expect(step).toMatchObject({ key: `sick-pay:${ONSET}`, operands: { onsetOn: ONSET } });
    expect(step.amountMinor).toBeGreaterThan(0);
    expect(full.medicalWithheld).toBe(false);
    expect(told(full)).toEqual(expect.arrayContaining([ONSET, absenceId, 'onsetOn']));

    for (const withheld of [await getErpPayslipOfRun(payOnly, runId, ill.id), await getErpPayslip(payOnly, full.id)]) {
        expect(withheld.medicalWithheld).toBe(true);
        expect(told(withheld)).toEqual([]);
        const { onsetOn: _onset, ...operands } = step.operands;
        expect(sickPay(withheld.lines)).toEqual([{ ...step, key: 'sick-pay:1', sourceId: null, operands }]);
        // Everything else explains the pay as it did, and the step still adds up with it.
        expect(withheld.lines.filter((l) => l.code !== 'EMPLOYER_SICK_PAY')).toEqual(full.lines.filter((l) => l.code !== 'EMPLOYER_SICK_PAY'));
        expect([withheld.lines.length, withheld.totals]).toEqual([full.lines.length, full.totals]);
        expect(withheld.lastMonth.lines.map((l) => l.key)).toContain('sick-pay:1');
        expect(withheld.input).not.toHaveProperty('sickness');
        expect(withheld.input).toMatchObject({ employmentId: ill.id });
    }
});

it('nor does the comparison or the check of the whole run', async () => {
    expect(told(await compareErpPayRunWithLastMonth(shop.approver, runId))).toEqual([ONSET]);
    const compared = await compareErpPayRunWithLastMonth(payOnly, runId);
    expect(told(compared)).toEqual([]);
    expect(JSON.stringify(compared)).toContain('sick-pay:1');

    // A stored step that is not what the inputs give is named, without its day.
    const slip = await runInTenantReadContext(shop.preparer, (db) => db.erpPayslip.findFirstOrThrow({
        where: { runId, employmentId: ill.id }, select: { id: true, payslipFigures: true },
    }));
    const [sealed] = await prisma.$queryRaw<Array<{ payslipFigures: string }>>`SELECT "payslipFigures" FROM "ErpPayslip" WHERE "id" = ${slip.id}`;
    const put = (value: string) => prisma.$transaction(async (db) => {
        await db.$executeRawUnsafe('SET LOCAL session_replication_role = replica');
        await db.$executeRaw`UPDATE "ErpPayslip" SET "payslipFigures" = ${value} WHERE "id" = ${slip.id}`;
    });
    const figures = JSON.parse(slip.payslipFigures as string) as PayslipFigures;
    const lines = figures.lines.map((l) => (l.code === 'EMPLOYER_SICK_PAY' ? { ...l, amountMinor: l.amountMinor + 1 } : l));
    await put(encryptField(JSON.stringify({ ...figures, lines })));
    const keysFor = async (ctx: RequestContext) => {
        const answer = await verifyErpPayRun(ctx, runId);
        expect(answer.outcome).toBe('DIFFERENT');
        return answer.payslips.flatMap((p) => p.differences.map((d) => d.key));
    };
    expect(await keysFor(shop.approver)).toEqual([`sick-pay:${ONSET}`]);
    expect(await keysFor(payOnly)).toEqual(['sick-pay:1']);
    await put(sealed.payslipFigures);
    expect((await verifyErpPayRun(payOnly, runId)).outcome).toBe('REPRODUCED');
});

it('and the person reads their own in full, with no payroll or medical key', async () => {
    const me = await shop.ws.ctxOf(self);
    expect(me.appPermissions.erp.medical_view).toBe(false);
    const [mine] = await listMyPayslips(me);
    expect(sickPay((await getMyPayslip(me, mine.id)).lines)).toEqual([expect.objectContaining({ key: `sick-pay:${ONSET}`, operands: expect.objectContaining({ onsetOn: ONSET }) })]);
});
