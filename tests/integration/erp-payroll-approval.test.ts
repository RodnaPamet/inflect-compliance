/**
 * WHAT STOPS AN APPROVAL (Inflect Business P23), against the real database with
 * synthetic people. Whatever changed since a run was prepared stops it, named
 * by its kind and nothing else, and the reason on the screen is the reason the
 * approval refuses with. Then what the screens read beside it: the books, the
 * later months a correction reached, and a person's own month before.
 */
import { randomUUID } from 'crypto';
import { Role, type PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { asDate, openHrWorkspace } from '../helpers/erp-hr-fixtures';
import { openPayrollShop, reasonOf, weekDays, type PayrollShop } from '../helpers/erp-payroll-fixtures';
import type { RequestContext } from '@/app-layer/types';
import { getTimeMonth, reopenTimeMonth } from '@/app-layer/usecases/erp/hr/months';
import { addErpPayComponent } from '@/app-layer/usecases/erp/hr/payroll/components';
import { recordErpPayTerms } from '@/app-layer/usecases/erp/hr/payroll/pay-terms';
import { getMyPayslip } from '@/app-layer/usecases/erp/hr/payroll/payslips';
import { readErpPayrollPostingMap, setErpPayrollPostingMap } from '@/app-layer/usecases/erp/hr/payroll/posting-maps';
import { decideErpPayrollProfile, proposeErpPayrollProfile } from '@/app-layer/usecases/erp/hr/payroll/profiles';
import { listErpPayrollRulesets, reviewErpPayrollRuleset } from '@/app-layer/usecases/erp/hr/payroll/rule-reviews';
import { approveErpPayRun, discardErpPayRun, submitErpPayRun } from '@/app-layer/usecases/erp/hr/payroll/run-decisions';
import { postErpPayRun } from '@/app-layer/usecases/erp/hr/payroll/run-posting';
import type { PayRunReceipt } from '@/app-layer/usecases/erp/hr/payroll/run-records';
import { getErpPayRun, listErpPayrollBooks } from '@/app-layer/usecases/erp/hr/payroll/run-views';
import { prepareErpPayRunCorrection } from '@/app-layer/usecases/erp/hr/payroll/runs';
import type { PayrollPostingRole } from '@/lib/erp/payroll/posting';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

const JULY = '2026-07';
const AUGUST = '2026-08';

const open: PayrollShop[] = [];
afterAll(async () => {
    for (const s of open) await s.close();
    await prisma.$disconnect();
});

async function shopOf(label: string) {
    const shop = await openPayrollShop(prisma, label);
    open.push(shop);
    return shop;
}
const withoutKey = (ctx: RequestContext, ...keys: Array<keyof RequestContext['appPermissions']['erp_hr']>): RequestContext => ({
    ...ctx, appPermissions: { ...ctx.appPermissions, erp_hr: { ...ctx.appPermissions.erp_hr, ...Object.fromEntries(keys.map((k) => [k, false])) } },
});
/** The refusal of an approval that acknowledges everything: its reason, and what else it says. */
async function refusal(ctx: RequestContext, run: PayRunReceipt): Promise<Record<string, unknown>> {
    try {
        await approveErpPayRun(ctx, run.id, { expectedVersion: run.version, resultsHash: run.resultsHash, acknowledgeIsolated: true, acknowledgeSmallGroup: true });
    } catch (err) {
        return (err as { details?: Record<string, unknown> }).details ?? { message: (err as Error).message };
    }
    return {};
}
const component = (shop: PayrollShop, employmentId: string, componentKind: 'BONUS' | 'PERMANENT_ALLOWANCE') =>
    addErpPayComponent(shop.preparer, employmentId, {
        componentKind, label: 'Synthetic', amount: '100.00', fromPeriod: JULY, toPeriod: JULY, sourceReference: 'SYN-COMP', commandId: randomUUID(),
    });
const reopenJuly = async (shop: PayrollShop) => {
    const { bookId } = shop.ws;
    const { version } = await getTimeMonth(shop.preparer, JULY, { bookId });
    await reopenTimeMonth(shop.preparer, JULY, { bookId, expectedVersion: version as number, reopenCause: 'LATE_ABSENCE' });
};

it('approves nothing whose sources changed since it was prepared', async () => {
    const shop = await shopOf('pay-sources');
    const { bookId } = shop.ws;
    const people = [await shop.person('Synthetic One'), await shop.person('Synthetic Two'), await shop.person('Synthetic Three')];
    await shop.work(people, JULY);
    await shop.approveMonth(JULY);
    const accounts = (await readErpPayrollPostingMap(shop.preparer, bookId)).accounts;
    const accountIds = Object.fromEntries(Object.entries(accounts ?? {}).map(([role, a]) => [role, a?.accountId ?? ''])) as Record<PayrollPostingRole, string>;
    const [july] = (await listErpPayrollRulesets(shop.approver, bookId)).rulesets;
    const review = (verdict: 'APPROVED' | 'REJECTED') => reviewErpPayrollRuleset(shop.approver, bookId, {
        rulesetCode: july.rules.code, rulesetHash: july.rulesetHash, verdict, evidenceReference: `SYN-${verdict}`,
    });
    const terms = (employmentId: string, expectedNumber: number) => recordErpPayTerms(shop.preparer, employmentId, {
        effectiveFrom: JULY, workerKind: 'STANDARD', labourCategory: 'III', pensionCohort: 'BORN_BEFORE_1960', sourceReference: 'SYN-TERMS-2', expectedNumber,
    });

    const changes: Array<readonly [string[], () => Promise<unknown>]> = [
        [['COMPONENTS'], () => component(shop, people[0].id, 'BONUS')],
        [['CONTRACT'], () => terms(people[0].id, 1)],
        [['CONTRACT', 'COMPONENTS'], async () => {
            await component(shop, people[1].id, 'PERMANENT_ALLOWANCE');
            await terms(people[2].id, 1);
        }],
        [['PROFILE'], () => setErpPayrollPostingMap(shop.preparer, bookId, {
            expectedMapNumber: 1, accounts: { ...accountIds, INCOME_TAX: accountIds.STATE_INSURANCE, STATE_INSURANCE: accountIds.INCOME_TAX },
        })],
        [['PROFILE'], async () => {
            const next = await proposeErpPayrollProfile(shop.preparer, bookId, {
                effectiveFrom: JULY, economicActivityCode: '6920', workAccidentBp: 50, occupationFloors: { '2': '1200.00' }, overtimeBp: 5_000,
                holidayBp: 10_000, nightPerHourMilli: 100_000, sourceReference: 'SYN-PROFILE-2', commandId: randomUUID(),
            });
            await decideErpPayrollProfile(shop.approver, next.id, { expectedVersion: 1, decision: 'APPROVED' });
        }],
        [['TIME'], () => reopenJuly(shop)],
        // Approved again: it is another approval, whatever it says.
        [['TIME'], async () => {
            await reopenJuly(shop);
            await shop.approveMonth(JULY);
        }],
        [['RULES'], () => review('REJECTED')],
    ];
    for (const [changed, change] of changes) {
        const prepared = await shop.prepare(JULY);
        const run = await submitErpPayRun(shop.preparer, prepared.id, { expectedVersion: 1 });
        const seen = async () => {
            const { approveBlockedBecause, sourceChanged, can } = await getErpPayRun(shop.approver, run.id);
            return { approveBlockedBecause, sourceChanged, approve: can.approve };
        };
        expect([changed, await seen()]).toEqual([changed, { approveBlockedBecause: null, sourceChanged: [], approve: true }]);
        await change();
        expect(await seen()).toEqual({ approveBlockedBecause: 'SOURCE_CHANGED', sourceChanged: changed, approve: false });
        expect(await refusal(shop.approver, run)).toEqual({ reason: 'ERP_PAYROLL_SOURCE_CHANGED', changed });
        expect((await prisma.erpPayRun.findUniqueOrThrow({ where: { id: run.id } })).runStatus).toBe('SUBMITTED');
        expect(await prisma.erpSalaryInstruction.count({ where: { runId: run.id } })).toBe(0);
        // Discarded and prepared again, the next one says what its sources say.
        if (changed[0] === 'RULES') {
            // A later approval of the same rules lets the same run through.
            await review('APPROVED');
            expect(await seen()).toEqual({ approveBlockedBecause: null, sourceChanged: [], approve: true });
        }
        await discardErpPayRun(shop.approver, run.id, { expectedVersion: run.version, discardCode: 'SOURCE_CHANGED' });
        const month = await getTimeMonth(shop.preparer, JULY, { bookId });
        if (month.state !== 'APPROVED') await shop.approveMonth(JULY);
    }
});

it('approves no correction that would hold somebody else by now', async () => {
    const shop = await shopOf('pay-people');
    const people = [await shop.person('Synthetic Seven'), await shop.person('Synthetic Eight'), await shop.person('Synthetic Nine')];
    await shop.work(people, JULY);
    await shop.approveMonth(JULY);
    await shop.pay(JULY);
    await component(shop, people[0].id, 'BONUS');
    const made = await prepareErpPayRunCorrection(shop.preparer, {
        bookId: shop.ws.bookId, periodCode: JULY, paymentOn: '2026-09-04', withholdingOn: '2026-09-04', commandId: randomUUID(),
    });
    const run = await submitErpPayRun(shop.preparer, made.id, { expectedVersion: 1 });
    expect((await getErpPayRun(shop.approver, run.id)).approveBlockedBecause).toBeNull();
    // Nobody joins a month whose time is approved. A colleague's own month can still move.
    await component(shop, people[1].id, 'BONUS');
    expect(await getErpPayRun(shop.approver, run.id)).toMatchObject({ approveBlockedBecause: 'SOURCE_CHANGED', sourceChanged: ['PEOPLE'] });
    expect(await refusal(shop.approver, run)).toEqual({ reason: 'ERP_PAYROLL_SOURCE_CHANGED', changed: ['PEOPLE'] });
});

it('says to each reader why they cannot approve, as the approval would', async () => {
    const shop = await shopOf('pay-blocks');
    const people = [await shop.person('Synthetic Four'), await shop.person('Synthetic Five'), await shop.person('Synthetic Six')];
    await shop.work(people, JULY);
    await shop.approveMonth(JULY);
    const run = await shop.prepare(JULY);
    const reader = withoutKey(shop.approver, 'payroll_approve');
    const why = async (ctx: RequestContext) => (await getErpPayRun(ctx, run.id)).approveBlockedBecause;

    expect(await why(shop.approver)).toBe('NOT_SUBMITTED');
    expect(await refusal(shop.approver, run)).toEqual({ reason: 'ERP_PAYROLL_RUN_STEP' });
    expect([await why(shop.preparer), await why(reader)]).toEqual(['PREPARED_BY_YOU', 'NO_APPROVE_KEY']);
    // The one who would approve submits it, so somebody else has to.
    const submitted = await submitErpPayRun(shop.approver, run.id, { expectedVersion: 1 });
    expect(await why(shop.approver)).toBe('SUBMITTED_BY_YOU');
    expect(await refusal(shop.approver, submitted)).toMatchObject({ reason: 'ERP_PAYROLL_SAME_PERSON' });
    expect(await refusal(shop.preparer, submitted)).toMatchObject({ reason: 'ERP_PAYROLL_SAME_PERSON' });
    expect(await refusal(reader, submitted)).toMatchObject({ reason: 'ERP_HR_PAYROLL_APPROVE_REQUIRED' });

    const third = await shop.ws.ctxOf(await shop.ws.addMember('third', Role.ADMIN, ['erp.payroll_view']));
    const view = await getErpPayRun(third, run.id);
    expect(view).toMatchObject({ approveBlockedBecause: null, book: { code: 'HR1', name: 'HR fixture' }, can: { approve: true, withdrawInstruction: false } });
    const book = (status: 'ARCHIVED' | 'OPEN') => prisma.erpBook.update({ where: { id: shop.ws.bookId }, data: { status, version: { increment: 1 } } });
    await book('ARCHIVED');
    expect(await why(third)).toBe('BOOK_CLOSED');
    expect(await refusal(third, submitted)).toEqual({ reason: 'ERP_BOOK_ARCHIVED' });
    await book('OPEN');
    expect(await refusal(third, submitted)).toEqual({});
    expect([await why(third), await why(reader)]).toEqual(['ALREADY_DECIDED', 'ALREADY_DECIDED']);

    // The books, for whoever reads payroll and manages nothing else.
    const payrollOnly = withoutKey(shop.approver, 'manage', 'approve', 'payroll_prepare', 'payroll_approve');
    expect(await listErpPayrollBooks(payrollOnly)).toEqual({ items: [{ id: shop.ws.bookId, code: 'HR1', name: 'HR fixture' }] });
    expect(await reasonOf(listErpPayrollBooks(shop.hr))).toBe('ERP_PAYROLL_VIEW_REQUIRED');
    expect(await reasonOf(listErpPayrollBooks({ ...payrollOnly, apiKeyId: 'key' }))).toBe('ERP_PERSON_REQUIRED');
});

it('says that a run nobody could be worked out for cannot be approved', async () => {
    const shop = await shopOf('pay-nobody');
    const person = await shop.person('Synthetic Unclear', { terms: false });
    await shop.work([person], JULY);
    await shop.approveMonth(JULY);
    const run = await submitErpPayRun(shop.preparer, (await shop.prepare(JULY)).id, { expectedVersion: 1 });
    expect((await getErpPayRun(shop.approver, run.id)).approveBlockedBecause).toBe('NOBODY_CALCULATED');
    expect(await refusal(shop.approver, run)).toEqual({ reason: 'ERP_PAYROLL_NOBODY_CALCULATED' });
});

it('names the later month a correction reached, and shows a person their own month before', async () => {
    const shop = await shopOf('pay-later');
    const self = await shop.ws.addMember('self', Role.READER);
    const ill = await shop.person('Synthetic Ill', { accountUserId: self });
    const people = [ill, await shop.person('Synthetic Well'), await shop.person('Synthetic Fit')];
    // Ill from Friday 31 July to Wednesday 5 August: the days in August are measured by July.
    await shop.work([ill], JULY, ['2026-07-31']);
    await shop.work(people.slice(1), JULY);
    await shop.work([ill], AUGUST, weekDays(AUGUST).slice(0, 3));
    await shop.work(people.slice(1), AUGUST);
    await prisma.erpAbsence.create({
        data: {
            tenantId: shop.ws.tenantId, employmentId: ill.id, absenceKind: 'SICKNESS', startsOn: asDate('2026-07-31'), endsOn: asDate('2026-08-05'), workingDays: 4,
            absenceStatus: 'APPROVED', requestedByUserId: shop.hr.userId as string, decidedByUserId: shop.preparer.userId as string, decidedAt: new Date(),
        },
    });
    await shop.approveMonth(JULY);
    const { runId: july } = await shop.pay(JULY);
    await shop.approveMonth(AUGUST);
    const { runId: august } = await shop.pay(AUGUST);
    expect((await getErpPayRun(shop.approver, july)).laterMonthsToReview).toEqual([]);

    const me = await shop.ws.ctxOf(self);
    const slipId = async (runId: string) => (await prisma.erpPayslip.findFirstOrThrow({ where: { runId, employmentId: ill.id }, select: { id: true } })).id;
    const first = await getMyPayslip(me, await slipId(july));
    expect(first.previousMonth).toBeNull();
    const second = await getMyPayslip(me, await slipId(august));
    expect(second.previousMonth).toMatchObject({ periodCode: JULY, now: second.totals, previous: first.totals });
    expect(second.previousMonth?.lines.map((l) => l.key)).toContain('sick-pay:2026-07-31');

    // July gave a well person more: August is left alone. The ill one: August's sick pay was measured by it.
    const correct = async (employmentId: string) => {
        await component(shop, employmentId, 'PERMANENT_ALLOWANCE');
        const run = await prepareErpPayRunCorrection(shop.preparer, {
            bookId: shop.ws.bookId, periodCode: JULY, paymentOn: '2026-09-04', withholdingOn: '2026-09-04', commandId: randomUUID(),
        });
        const months = [(await getErpPayRun(shop.approver, run.id)).laterMonthsToReview];
        await shop.decide(run, { acknowledgeSmallGroup: true });
        await postErpPayRun(shop.preparer, run.id);
        return [...months, (await getErpPayRun(shop.approver, run.id)).laterMonthsToReview];
    };
    expect(await correct(people[1].id)).toEqual([[], []]);
    expect(await correct(ill.id)).toEqual([[AUGUST], [AUGUST]]);
    // The month before is what it came to with its corrections: 1,950.00 x 22 / 23 = 1,865.22, and
    // 1,950.00 / 23 = 84.78 x 70% = 59.35 for the Friday, where it was 1,769.57 and 56.30.
    const again = await getMyPayslip(me, await slipId(august));
    expect(again.previousMonth?.previous?.cashGrossMinor).toBe((first.totals?.cashGrossMinor ?? 0) + 9_870);
});

it('offers no book to a workspace that does not hold ERP', async () => {
    const ws = await openHrWorkspace(prisma, 'pay-no-erp', { erpOff: true });
    const ctx = await ws.ctxOf(await ws.addMember('owner', Role.OWNER, ['erp.payroll_view']));
    await expect(listErpPayrollBooks(ctx)).rejects.toMatchObject({ status: 404 });
    await ws.cleanup();
});
