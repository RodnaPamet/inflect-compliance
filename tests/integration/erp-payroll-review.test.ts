/**
 * P23.H review — IS EVERY PAYSLIP RIGHT TO THE CENT, AND NEVER PAID TWICE?
 * (Inflect Business P23.) Against the real database, through the route
 * handlers, by the person who takes each step. Every person is made up.
 *
 * Each figure below was worked out on paper from the published 2026 rates
 * before the engine was run, and is written as whole cents. Nothing here is
 * read back from the engine to build an expectation. The paper is not a
 * payroll specialist's: that sign-off is still owed (the release gate's
 * external half, recorded as BLOCKED in the review).
 *
 *   Rates, labour category III, share of the insurable base, employee / employer:
 *     pensions 6.58 / 8.22 % (born before 1960: 8.78 / 11.02 %)
 *     sickness and maternity 1.40 / 2.10 %, unemployment 0.40 / 0.60 %
 *     universal pension fund 2.20 / 2.80 % (born from 1960 only)
 *     health 3.20 / 4.80 %, work accident 0 / 0.40 % (this employer's rate)
 *   Highest monthly base: 2,111.64 to July, 2,300.00 from August.
 *   Lowest monthly base for this employer's position group 2: 1,200.00.
 *   Self-insured minimum: 550.66 to July, 620.20 from August.
 *   Income tax 10 % after the employee's own contributions.
 *   State insurance (pensions, sickness, unemployment) is one contribution for each side: 8.38 / 10.92 %, or 10.58 / 13.72 %
 *   born before 1960. It is rounded once, a half cent up, and a cent over or short falls on the fund with the largest, or
 *   smallest, part of a cent. The others are rounded on their own.
 *
 *   Working days: July 23, August 21 (no public holiday in either).
 */
import { randomUUID } from 'crypto';
import { Role, type PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { session } from '../helpers/erp-hr-routes';
import { BANK_CODE, PAYROLL_CODES, openPayrollShop, type PaidPerson } from '../helpers/erp-payroll-fixtures';
import {
    PayrollTeam, ask, askHr, done, fundsOf, fundsPaid, loadReviewHandlers, owedBy, said, sum, totalsOf,
    type Hand, type PayslipRead, type RunReceipt,
} from '../helpers/erp-payroll-review';
import { postErpSourceEvent } from '@/app-layer/usecases/erp/journals';

jest.mock('@/lib/auth', () => ({
    __esModule: true,
    ...jest.requireActual('@/lib/auth'),
    getSessionOrThrow: async () => ({ ...session, email: '', role: 'READER' }),
}));
const mockBrakes = { prepare: true, payout: true, declarations: true };
jest.mock('@/lib/erp/payroll/brakes', () => ({
    __esModule: true,
    get ERP_PAYROLL_PREPARE_ACTIVE() { return mockBrakes.prepare; },
    get ERP_PAYROLL_PAYOUT_ACTIVE() { return mockBrakes.payout; },
    get ERP_PAYROLL_DECLARATIONS_ACTIVE() { return mockBrakes.declarations; },
}));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const JULY = '2026-07';
const AUGUST = '2026-08';

// ─── The paper ─────────────────────────────────────────────────────────────
// Order of each six: pensions, sickness, unemployment, accident, universal pension, health.

/** 1,850.00 for a whole month, July or August: under both ceilings and over the floor. Tax base 1595.07, tax 159.507. */
const WHOLE: Hand = {
    gross: 185_000, base: 185_000, employee: [12_173, 2_590, 740, 0, 4_070, 5_920], employer: [15_207, 3_885, 1_110, 740, 5_180, 8_880],
    taxBase: 159_507, tax: 15_951, deductions: 0, net: 143_556, cost: 220_002,
};
/** 900.00 is under the position's floor: contributions are on 1,200.00, tax on what is left of 900.00 (734.64, tax 73.464). */
const FLOOR: Hand = {
    gross: 90_000, base: 120_000, employee: [7_896, 1_680, 480, 0, 2_640, 3_840], employer: [9_864, 2_520, 720, 480, 3_360, 5_760],
    taxBase: 73_464, tax: 7_346, deductions: 0, net: 66_118, cost: 112_704,
};
/** 2,500.00 in July: contributions stop at 2,111.64. E.g. pensions 138.945912, health 67.57248. Tax 220.901. */
const CEILING_JULY: Hand = {
    gross: 250_000, base: 211_164, employee: [13_895, 2_956, 845, 0, 4_646, 6_757], employer: [17_358, 4_434, 1_267, 845, 5_913, 10_136],
    taxBase: 220_901, tax: 22_090, deductions: 0, net: 198_811, cost: 289_953,
};
/** The same 2,500.00 in August: they stop at 2,300.00. Tax 218.306. */
const CEILING_AUGUST: Hand = {
    gross: 250_000, base: 230_000, employee: [15_134, 3_220, 920, 0, 5_060, 7_360], employer: [18_906, 4_830, 1_380, 920, 6_440, 11_040],
    taxBase: 218_306, tax: 21_831, deductions: 0, net: 196_475, cost: 293_516,
};
/** Hired on Thursday 16 July: 12 of 23 days, 1850 x 12 / 23 = 965.2174. The floor for those days is 626.09. State insurance 80.8854, so 80.89. */
const HIRED_MIDMONTH: Hand = {
    gross: 96_522, base: 96_522, employee: [6_352, 1_351, 386, 0, 2_123, 3_089], employer: [7_934, 2_027, 579, 386, 2_703, 4_633],
    taxBase: 83_221, tax: 8_322, deductions: 0, net: 74_899, cost: 114_784,
};
/**
 * Three working days unpaid (6 to 8 July): 1850 x 20 / 23 = 1608.6957. The person also pays 8 % health for those days on half
 * the self-insured minimum: 275.33 x 3 / 23 = 35.91, so 2.87 on top of 51.48. State insurance 134.8091, so 134.81.
 */
const UNPAID_DAYS: Hand = {
    gross: 160_870, base: 160_870, employee: [10_585, 2_252, 644, 0, 3_539, 5_148 + 287], employer: [13_224, 3_378, 965, 643, 4_504, 7_722],
    taxBase: 138_415, tax: 13_842, deductions: 0, net: 124_573, cost: 191_306,
};
/**
 * Ill Monday 13 to Friday 17 July: 18 days worked, 1850 x 18 / 23 = 1447.8261. The employer pays 70 % of the day for the first
 * two: 80.435 x 2 x 0.7 = 112.609. For the other three it owes 4.8 % health on 550.66 x 3 / 23 = 71.83, so 3.45 on top of 74.90.
 * State insurance 130.7649, so 130.76.
 */
const ILL_IN_JULY: Hand = {
    gross: 144_783 + 11_261, base: 156_044, employee: [10_267, 2_185, 624, 0, 3_433, 4_993], employer: [12_827, 3_277, 936, 624, 4_369, 7_490 + 345],
    taxBase: 134_542, tax: 13_454, deductions: 0, net: 121_088, cost: 185_912,
};
/**
 * Employed since 5 January, last day Friday 17 July. 13 days worked, 1045.6522. Leave of 20 days a year earned over 194 days is
 * 10.63, so 11 days, none taken: 11 x 1850 / 23 = 884.7826, taxed and not insured. State insurance 87.6255, so 87.63.
 */
const LEFT_IN_JULY: Hand = {
    gross: 104_565 + 88_478, base: 104_565, employee: [6_881, 1_464, 418, 0, 2_300, 3_346], employer: [8_595, 2_196, 627, 418, 2_928, 5_019],
    taxBase: 178_634, tax: 17_863, deductions: 0, net: 160_771, cost: 212_826,
};
/** Ill 30 July to 2 August and again from 3 August, without a day between: both employer days are July's. 1850 x 21 / 23 + 112.61. State insurance 150.9858, so 150.99. */
const ILL_OVER_THE_MONTH_END: Hand = {
    gross: 168_913 + 11_261, base: 180_174, employee: [11_856, 2_522, 721, 0, 3_964, 5_766], employer: [14_810, 3_784, 1_081, 721, 5_045, 8_648],
    taxBase: 155_345, tax: 15_535, deductions: 0, net: 139_810, cost: 214_263,
};
/** ... so 3 to 5 August are the fund's: 1850 x 18 / 21, no sick pay, and 4.8 % health on 620.20 x 3 / 21 = 88.60, so 4.25. */
const STILL_ILL_IN_AUGUST: Hand = {
    gross: 158_571, base: 158_571, employee: [10_434, 2_220, 634, 0, 3_489, 5_074], employer: [13_035, 3_330, 951, 634, 4_440, 7_611 + 425],
    taxBase: 136_720, tax: 13_672, deductions: 0, net: 123_048, cost: 188_997,
};
/**
 * Two days of paid leave, 10 and 11 August. July's average day is 1608.70 / 20 = 80.435, kept to the cent as 80.44, brought to
 * August's 21 days: 80.44 x 23 / 21 x 2 = 176.20. With 1850 x 19 / 21 = 1673.81 of salary the month is 1850.01.
 * (Kept exactly, the day would give 176.19 and 1850.00. Which one is right is a question for the payroll specialist.)
 */
const ON_LEAVE_IN_AUGUST: Hand = { ...WHOLE, gross: 185_001, base: 185_001, taxBase: 159_508, net: 143_557, cost: 220_003 };
/** Born before 1960: the whole pension share goes to the state. 50.00 of net pay is owed to somebody else, in July only. */
const OLDER_WITH_A_DEDUCTION: Hand = {
    ...WHOLE, employee: [16_243, 2_590, 740, 0, 0, 5_920], employer: [20_387, 3_885, 1_110, 740, 0, 8_880], deductions: 5_000, net: 138_556,
};
const OLDER: Hand = { ...OLDER_WITH_A_DEDUCTION, deductions: 0, net: 143_556 };

const PAPER: ReadonlyArray<readonly [who: string, july: Hand, august: Hand | null]> = [
    ['Floor', FLOOR, FLOOR],
    ['Ceiling', CEILING_JULY, CEILING_AUGUST],
    ['Hired midmonth', HIRED_MIDMONTH, WHOLE],
    ['Unpaid days', UNPAID_DAYS, ON_LEAVE_IN_AUGUST],
    ['Ill in July', ILL_IN_JULY, WHOLE],
    ['Left in July', LEFT_IN_JULY, null],
    ['Ill over the month end', ILL_OVER_THE_MONTH_END, STILL_ILL_IN_AUGUST],
    ['Older', OLDER_WITH_A_DEDUCTION, OLDER],
];
const JULY_HANDS = PAPER.map(([, h]) => h);
const AUGUST_HANDS = PAPER.flatMap(([, , h]) => (h ? [h] : []));

it('the paper itself adds up: gross less what is withheld is net, and the cost is net and every liability', () => {
    for (const [who, ...months] of PAPER) {
        for (const h of months) {
            if (!h) continue;
            const owed = owedBy([h]);
            expect([who, h.gross - sum(h.employee) - h.tax - h.deductions]).toEqual([who, h.net]);
            expect([who, h.gross - sum(h.employee)]).toEqual([who, h.taxBase]);
            expect([who, sum(Object.values(owed))]).toEqual([who, h.cost]);
            expect([who, h.gross + sum(h.employer)]).toEqual([who, h.cost]);
        }
    }
});

// ─── The month as a payroll team runs it ───────────────────────────────────

let team: PayrollTeam;
const people = new Map<string, PaidPerson>();
const who = (name: string) => people.get(name) as PaidPerson;
interface RunRead {
    status: string; rulesetCode: string; resultsHash: string; inputsHash: string; peopleCount: number; reconciled: boolean; journalId: string | null;
    totals: ReturnType<typeof totalsOf>; liabilities: { liability: string; amountMinor: number; dueOn: string | null }[];
    people: { employmentId: string; isolation: string | null }[]; recoveries: string[]
}
let treasurer: string;
interface Paying { instructions: { employmentId: string; amount: string; instructionKey: string }[]; recoveries: string[]; notPayable: { employmentId: string; amount: string }[]; withdrawFirst: string[] }
/** What the person who pays is handed for a run. */
const toPay = (runId: string) => done<Paying>(ask(treasurer, team.slug, 'GET runs/[runId]/instructions', { ids: { runId } }));
let july: { runId: string; journalId: string };
let august: { runId: string; journalId: string };
/** What every payslip in this file came to, for the release gate at the end. */
const gate: { who: string; month: string; slip: PayslipRead }[] = [];

/** Credit less debit, by account code, of the lines a filter picks. */
async function owedOn(where: { journalId?: string } = {}): Promise<Record<string, number>> {
    const lines = await prisma.erpJournalLine.findMany({ where: { tenantId: team.slug, ...where }, include: { account: { select: { code: true } } } });
    const out: Record<string, number> = {};
    for (const l of lines) out[l.account.code] = (out[l.account.code] ?? 0) + Number(l.creditMinor) - Number(l.debitMinor);
    return out;
}
/** The ledger, in the words of the payslips. */
const inBooks = (owed: ReturnType<typeof owedBy>, gross: number, employer: number) =>
    Object.fromEntries([
        [PAYROLL_CODES.WAGES_EXPENSE, 0 - gross], [PAYROLL_CODES.EMPLOYER_CONTRIBUTIONS_EXPENSE, 0 - employer],
        ...Object.entries(owed).map(([k, v]) => [PAYROLL_CODES[k as keyof typeof PAYROLL_CODES], v]),
    ].filter(([, v]) => v !== 0));

beforeAll(async () => {
    await loadReviewHandlers();
    const shop = await openPayrollShop(prisma, 'payreview');
    team = new PayrollTeam(prisma, shop);
    treasurer = await shop.ws.addMember('treasurer', Role.ADMIN, ['erp.payroll_view', 'erp.bank_view']);
    for (const [name] of PAPER) {
        const startOn = name === 'Hired midmonth' ? '2026-07-16' : name === 'Left in July' ? '2026-01-05' : '2026-07-01';
        people.set(name, await shop.person(name, { startOn, terms: name !== 'Older' }));
    }
    await team.salary(who('Floor'), '900.00');
    await team.salary(who('Ceiling'), '2500.00');
    await done(ask(team.preparer, team.slug, 'POST employments/[employmentId]/terms', {
        ids: { employmentId: who('Older').id },
        body: { effectiveFrom: JULY, workerKind: 'STANDARD', labourCategory: 'III', pensionCohort: 'BORN_BEFORE_1960', sourceReference: 'SYN-TERMS', expectedNumber: 0 },
    }));
    await done(ask(team.preparer, team.slug, 'POST employments/[employmentId]/components', {
        ids: { employmentId: who('Older').id },
        body: { componentKind: 'NET_DEDUCTION', label: 'Synthetic order', amount: '50.00', fromPeriod: JULY, toPeriod: JULY, sourceReference: 'SYN-ORDER', commandId: randomUUID() },
    }));
    await team.away(who('Unpaid days'), 'UNPAID_LEAVE', '2026-07-06', '2026-07-08');
    await team.away(who('Ill in July'), 'SICKNESS', '2026-07-13', '2026-07-17');
    await team.away(who('Ill over the month end'), 'SICKNESS', '2026-07-30', '2026-08-02');
    await team.away(who('Ill over the month end'), 'SICKNESS', '2026-08-03', '2026-08-05');
    await team.away(who('Unpaid days'), 'PAID_LEAVE', '2026-08-10', '2026-08-11');
    const leaving = who('Left in July').id;
    const { version } = await prisma.erpEmployment.findUniqueOrThrow({ where: { id: leaving } });
    const after = await done<{ version: number }>(askHr(team.hr, team.slug, 'POST employments/[employmentId]/termination', { employmentId: leaving }, {
        body: { occurredOn: '2026-07-17', effectiveOn: '2026-07-17', terminationGround: 'MUTUAL_AGREEMENT', expectedVersion: version },
    }));
    await done(askHr(team.hr, team.slug, 'POST employments/[employmentId]/end', { employmentId: leaving }, { body: { expectedVersion: after.version } }));
    for (const [name, person] of people) {
        await team.work(person, name === 'Hired midmonth' ? '2026-07-16' : '2026-07-01', name === 'Left in July' ? '2026-07-17' : '2026-07-31');
        if (name !== 'Left in July') await team.work(person, '2026-08-01', '2026-08-31');
    }
    await team.approveMonth(JULY);
    await team.approveMonth(AUGUST);
});
afterAll(async () => {
    Object.assign(mockBrakes, { prepare: true, payout: true, declarations: true });
    await team?.shop.close();
    await prisma.$disconnect();
});

describe('July, asked for twice', () => {
    let first: RunReceipt;
    const command = `cmd-${randomUUID()}`;

    it('one command, repeated and raced, makes one run', async () => {
        const answers = await Promise.all([team.prepare(JULY, { command }), team.prepare(JULY, { command }), team.prepare(JULY)]);
        const made = answers.filter((a) => a.status < 300).map((a) => JSON.parse(a.text) as RunReceipt);
        expect(made.filter((r) => !r.replayed)).toHaveLength(1);
        expect(answers.filter((a) => a.status >= 300).every((a) => a.status === 409)).toBe(true);
        expect(await prisma.erpPayRun.count({ where: { tenantId: team.slug } })).toBe(1);
        first = made[0];
        // A command of somebody else's making, or for another month, is not a replay.
        expect(said(await team.prepare(JULY))).toBe('409 ERP_PAYROLL_RUN_EXISTS');
        const mine = await prisma.erpPayRun.findUniqueOrThrow({ where: { id: first.id } });
        expect(said(await team.prepare(AUGUST, { command: mine.commandId }))).toBe('409 ERP_COMMAND_REUSED');
    });

    it('thrown away and worked out again, the same inputs give the same figures', async () => {
        const before = await team.run<RunRead>(first.id);
        const slips = await Promise.all([...people.values()].map((p) => team.payslip(first.id, p)));
        await done(ask(team.preparer, team.slug, 'POST runs/[runId]/discard', { ids: { runId: first.id }, body: { expectedVersion: first.version, discardCode: 'DATES_WRONG', note: null } }));
        const second = await done<RunReceipt>(team.prepare(JULY));
        const again = await team.run<RunRead>(second.id);
        expect(second.id).not.toBe(first.id);
        expect({ hash: again.resultsHash, inputs: again.inputsHash, totals: again.totals, liabilities: again.liabilities })
            .toEqual({ hash: before.resultsHash, inputs: before.inputsHash, totals: before.totals, liabilities: before.liabilities });
        const figures = (s: PayslipRead) => ({ totals: s.totals, funds: s.funds, notices: s.notices });
        const repeated = await Promise.all([...people.values()].map((p) => team.payslip(second.id, p)));
        expect(repeated.map(figures)).toEqual(slips.map(figures));

        const approved = await team.approve(second);
        // Posted by two requests at once, and once more: one journal.
        const posts = await Promise.all([team.post(approved.id), team.post(approved.id)]);
        const third = await done<{ journalId: string; replayed: boolean }>(team.post(approved.id));
        const journals = new Set([...posts.filter((a) => a.status < 300).map((a) => (JSON.parse(a.text) as { journalId: string }).journalId), third.journalId]);
        expect(journals.size).toBe(1);
        expect(third.replayed).toBe(true);
        expect(await prisma.erpJournal.count({ where: { tenantId: team.slug } })).toBe(1);
        july = { runId: approved.id, journalId: third.journalId };
        // Approving again changes nothing and instructs nobody twice.
        const twice = await ask(team.approver, team.slug, 'POST runs/[runId]/approve', {
            ids: { runId: approved.id }, body: { expectedVersion: approved.version, resultsHash: approved.resultsHash, acknowledgeSmallGroup: true, acknowledgeIsolated: false },
        });
        expect(twice.status === 200 || twice.status === 409).toBe(true);
        expect(await prisma.erpSalaryInstruction.count({ where: { tenantId: team.slug } })).toBe(people.size);
        // Nor does a finished month gain a person who may read it: no row grants access to a payslip.
        expect(await prisma.erpPayslip.count({ where: { runId: approved.id } })).toBe(people.size);
    });
});

describe('each hand-worked payslip', () => {
    const check = async (runId: string, month: string, name: string, hand: Hand) => {
        const slip = await team.payslip(runId, who(name));
        gate.push({ who: name, month, slip });
        expect(slip.isolation).toBeNull();
        expect(slip.totals).toEqual(totalsOf(hand));
        expect(fundsPaid(slip.funds)).toEqual({ ...fundsOf(hand) });
    };
    it.each(PAPER.map(([name, hand]) => [name, hand] as const))('July: %s', async (name, hand) => {
        await check(july.runId, JULY, name, hand);
    });
    it('August is prepared, approved and posted by its own rules', async () => {
        august = await team.pay(AUGUST);
        expect(await team.run<RunRead>(august.runId)).toMatchObject({ rulesetCode: 'BG-2026-08', reconciled: true });
        expect(await team.run<RunRead>(july.runId)).toMatchObject({ rulesetCode: 'BG-2026-01', reconciled: true });
    });
    it.each(PAPER.flatMap(([name, , hand]) => (hand ? [[name, hand] as const] : [])))('August: %s', async (name, hand) => {
        await check(august.runId, AUGUST, name, hand);
    });
    it('says which people were insured on more than they earned', async () => {
        const raised = gate.filter((g) => g.slip.notices.includes('BASE_RAISED_TO_FLOOR')).map((g) => `${g.month} ${g.who}`);
        expect(raised).toEqual([`${JULY} Floor`, `${AUGUST} Floor`]);
    });
});

describe('what a month owes', () => {
    const DUE: Record<string, { funds: string; tax: string }> = { [JULY]: { funds: '2026-08-25', tax: '2026-08-25' }, [AUGUST]: { funds: '2026-09-25', tax: '2026-09-25' } };
    it.each([[JULY, JULY_HANDS], [AUGUST, AUGUST_HANDS]] as const)('%s: the run, its liabilities, its journal and its declarations are the payslips added up', async (month, hands) => {
        const { runId, journalId } = month === JULY ? july : august;
        const owed = owedBy(hands);
        const run = await team.run<RunRead>(runId);
        expect(run.peopleCount).toBe(hands.length);
        expect(run.totals.cashGrossMinor).toBe(sum(hands.map((h) => h.gross)));
        expect(run.totals.employerCostMinor).toBe(sum(Object.values(owed)));
        expect(Object.fromEntries(run.liabilities.filter((l) => l.amountMinor !== 0).map((l) => [l.liability, l.amountMinor])))
            .toEqual(Object.fromEntries(Object.entries(owed).filter(([, v]) => v !== 0)));
        for (const l of run.liabilities) {
            if (['STATE_INSURANCE', 'SUPPLEMENTARY_PENSION', 'HEALTH_INSURANCE'].includes(l.liability)) expect([l.liability, l.dueOn]).toEqual([l.liability, DUE[month].funds]);
            if (l.liability === 'INCOME_TAX') expect(l.dueOn).toBe(DUE[month].tax);
        }
        expect(await owedOn({ journalId })).toEqual(inBooks(owed, sum(hands.map((h) => h.gross)), sum(hands.map((h) => sum(h.employer)))));

        // Declaration 1 is per person, declaration 6 per liability; both by the frozen month and the day the tax was withheld.
        const source = await done<{
            d1: { employmentId: string; serviceMonth: string; withholdingMonth: string; insurableBaseMinor: number; taxBaseMinor: number; incomeTaxMinor: number; funds: { employerMinor: number; employeeMinor: number }[] }[];
            d6: { liability: string; month: string; amountMinor: number }[];
        }>(ask(team.preparer, team.slug, 'GET runs/[runId]/declaration-source', { ids: { runId } }));
        const paid = PAPER.flatMap(([name, a, b]) => { const h = month === JULY ? a : b; return h ? [[who(name).id, h] as const] : []; });
        expect(source.d1).toHaveLength(paid.length);
        for (const [id, h] of paid) {
            expect(source.d1.find((d) => d.employmentId === id)).toMatchObject({
                serviceMonth: month, withholdingMonth: month, insurableBaseMinor: h.base, taxBaseMinor: h.taxBase, incomeTaxMinor: h.tax,
            });
        }
        const declared = Object.fromEntries(source.d6.map((d) => [d.liability, d.amountMinor]));
        expect(declared).toEqual({
            INCOME_TAX: owed.INCOME_TAX, STATE_INSURANCE: owed.STATE_INSURANCE, SUPPLEMENTARY_PENSION: owed.SUPPLEMENTARY_PENSION,
            PROFESSIONAL_PENSION: 0, HEALTH_INSURANCE: owed.HEALTH_INSURANCE,
        });
        expect(sum(source.d1.flatMap((d) => d.funds.map((f) => f.employeeMinor + f.employerMinor)))).toBe(sum(Object.values(declared)) - declared.INCOME_TAX);
        expect(source.d6.every((d) => d.month === month)).toBe(true);
    });

    it('asks for each person\'s net pay once, to their account, and pays nobody', async () => {
        const { instructions } = await toPay(july.runId);
        expect(instructions).toHaveLength(people.size);
        expect(Object.fromEntries(instructions.map((r) => [r.employmentId, r.amount])))
            .toEqual(Object.fromEntries(PAPER.map(([name, h]) => [who(name).id, (h.net / 100).toFixed(2)])));
        // The only journals are the two accruals: no payment was booked by the product.
        const sources = await prisma.erpSourceEvent.findMany({ where: { tenantId: team.slug }, select: { documentType: true } });
        expect(sources.map((s) => s.documentType)).toEqual(['PAY_RUN', 'PAY_RUN']);
    });
});

/** A payslip read by the specialist, without what a read may legitimately change (last month's comparison). */
const stored = async (runId: string) => ({
    run: await prisma.erpPayRun.findUniqueOrThrow({ where: { id: runId } }),
    slips: await prisma.$queryRaw<unknown[]>`SELECT to_jsonb(s)::text FROM "ErpPayslip" s WHERE s."runId" = ${runId} ORDER BY s."id"`,
    owed: await prisma.erpPayrollObligation.findMany({ where: { runId }, orderBy: { id: 'asc' } }),
    instructed: await prisma.$queryRaw<unknown[]>`SELECT to_jsonb(s)::text FROM "ErpSalaryInstruction" s WHERE s."runId" = ${runId} ORDER BY s."id"`,
});

/**
 * The roadmap's failure case. "Correction duplicates salary: post a pay run, settle it and then correct an earlier absence.
 * Repeat calculation after the effective rates change."
 *
 * On paper, for July and by July's rules, once August is paid by August's:
 *   Older (cohort before 1960) turns out to have been away unpaid on 14 and 15 July. 1850 x 21 / 23 = 1689.13. State
 *   insurance 178.71 (148.30, 23.65, 6.76), health 54.05 and 8 % of 275.33 x 2 / 23 = 23.94, so 1.92: 234.68 in all.
 *   Tax base 1454.45: exactly half a cent of tax, up to 145.45. Net 1689.13 - 234.68 - 145.45 - 50.00 = 1259.00, 126.56
 *   less than was paid. The employer's state insurance is 231.7486, so 231.75.
 *   Ceiling is owed a bonus of 100.00. July's ceiling of 2,111.64 was already reached, so nothing more is insured: tax
 *   10.00, net 90.00. By August's ceiling the same bonus would cost another 13.78 % in contributions.
 */
const OLDER_CORRECTED: Hand = {
    gross: 168_913, base: 168_913, employee: [14_830, 2_365, 676, 0, 0, 5_405 + 192], employer: [18_614, 3_547, 1_014, 676, 0, 8_108],
    taxBase: 145_445, tax: 14_545, deductions: 5_000, net: 125_900, cost: 200_872,
};
const CEILING_CORRECTED: Hand = { ...CEILING_JULY, gross: 260_000, taxBase: 230_901, tax: 23_090, net: 207_811, cost: 299_953 };

describe('correction duplicates salary', () => {
    let correction: { runId: string; journalId: string };
    let before: Awaited<ReturnType<typeof stored>>;
    let ledger: Record<string, number>;
    const change = (from: Hand, to: Hand) => {
        const [a, b] = [owedBy([from]), owedBy([to])];
        return Object.fromEntries(Object.keys(a).map((k) => [k, b[k as keyof typeof b] - a[k as keyof typeof a]]));
    };
    const [olderChange, ceilingChange] = [change(OLDER_WITH_A_DEDUCTION, OLDER_CORRECTED), change(CEILING_JULY, CEILING_CORRECTED)];
    const both = Object.fromEntries(Object.keys(olderChange).map((k) => [k, olderChange[k] + ceilingChange[k]]));

    it('July is settled at the bank, and August has changed the rules', async () => {
        const amount = (owedBy(JULY_HANDS).NET_PAY / 100).toFixed(2);
        await postErpSourceEvent(team.shop.preparer, team.bookId, {
            eventId: randomUUID(), sourceSystem: 'ERP', documentType: 'SALARY_PAYMENT', sourceId: `payout-${july.runId}`, revision: 1, effectType: 'PAYROLL_PAYMENT',
            subledger: 'PAYROLL', entryDate: '2026-07-31',
            lines: [{ accountCode: PAYROLL_CODES.NET_PAY, side: 'DEBIT', amount }, { accountCode: BANK_CODE, side: 'CREDIT', amount }],
        });
        // What is still owed to people is August's alone.
        ledger = await owedOn();
        expect(ledger[PAYROLL_CODES.NET_PAY]).toBe(owedBy(AUGUST_HANDS).NET_PAY);
        before = await stored(july.runId);
        expect(said(await team.prepare(JULY))).toBe('409 ERP_PAYROLL_RUN_EXISTS');
        expect(said(await team.prepare(JULY, { correction: true, on: '2026-09-04' }))).toBe('409 ERP_PAYROLL_NOTHING_TO_CORRECT');
    });

    it('the late facts are recorded, and the correction holds the two people and their difference alone', async () => {
        await team.reopenMonth(JULY);
        const days = await prisma.erpShift.findMany({
            where: { employmentId: who('Older').id, shiftKind: 'WORKED', workedOn: { in: [new Date('2026-07-14'), new Date('2026-07-15')] } },
        });
        for (const s of days) await done(askHr(team.hr, team.slug, 'POST shifts/[shiftId]/void', { shiftId: s.id }, { body: { expectedVersion: s.version } }));
        await team.away(who('Older'), 'UNPAID_LEAVE', '2026-07-14', '2026-07-15');
        await done(ask(team.preparer, team.slug, 'POST employments/[employmentId]/components', {
            ids: { employmentId: who('Ceiling').id },
            body: { componentKind: 'BONUS', label: 'Synthetic late bonus', amount: '100.00', fromPeriod: JULY, toPeriod: JULY, sourceReference: 'SYN-LATE', commandId: randomUUID() },
        }));
        await team.approveMonth(JULY);

        const command = `cmd-${randomUUID()}`;
        const asked = await Promise.all([1, 2].map(() => team.prepare(JULY, { correction: true, on: '2026-09-04', command })));
        const fresh = asked.map((a) => JSON.parse(a.text) as RunReceipt);
        expect(new Set(fresh.map((r) => r.id)).size).toBe(1);
        expect(said(await team.prepare(JULY, { correction: true, on: '2026-09-04' }))).toBe('409 ERP_PAYROLL_CORRECTION_OPEN');
        const run = await team.run<RunRead>(fresh[0].id);
        expect(run).toMatchObject({ rulesetCode: 'BG-2026-01', reconciled: true });
        expect(run.people.map((p) => p.employmentId).sort()).toEqual([who('Older').id, who('Ceiling').id].sort());
        const approved = await team.approve(fresh[0]);
        const { journalId } = await done<{ journalId: string }>(team.post(approved.id));
        correction = { runId: approved.id, journalId };
    });

    it.each([['Older', OLDER_WITH_A_DEDUCTION, OLDER_CORRECTED], ['Ceiling', CEILING_JULY, CEILING_CORRECTED]] as const)(
        '%s: the month is restated by July\'s rules, and only the difference is new', async (name, from, to) => {
            const slip = await team.payslip(correction.runId, who(name));
            gate.push({ who: name, month: `${JULY} corrected`, slip });
            expect(slip.totals).toEqual(totalsOf(to));
            expect(fundsPaid(slip.funds)).toEqual(fundsOf(to));
            expect(slip.correction?.previous).toEqual(totalsOf(from));
            expect(slip.netChangeMinor).toBe(to.net - from.net);
        },
    );

    it('the change in every liability is the correction\'s own journal, to the cent', async () => {
        const run = await team.run<RunRead>(correction.runId);
        expect(Object.fromEntries(run.liabilities.filter((l) => l.amountMinor !== 0).map((l) => [l.liability, l.amountMinor])))
            .toEqual(Object.fromEntries(Object.entries(both).filter(([, v]) => v !== 0)));
        const gross = OLDER_CORRECTED.gross - OLDER_WITH_A_DEDUCTION.gross + 10_000;
        const employer = sum(OLDER_CORRECTED.employer) - sum(OLDER_WITH_A_DEDUCTION.employer);
        const own = inBooks(both as ReturnType<typeof owedBy>, gross, employer);
        expect(await owedOn({ journalId: correction.journalId })).toEqual(own);
        const now = await owedOn();
        for (const code of Object.values(PAYROLL_CODES)) expect([code, now[code] ?? 0]).toEqual([code, (ledger[code] ?? 0) + (own[code] ?? 0)]);
        // The declarations keep the corrected run apart: contributions for July, tax for the month it was withheld again.
        const source = await done<{ d6: { liability: string; month: string; amountMinor: number }[] }>(ask(team.preparer, team.slug, 'GET runs/[runId]/declaration-source', { ids: { runId: correction.runId } }));
        for (const d of source.d6) expect(d).toEqual({ liability: d.liability, month: d.liability === 'INCOME_TAX' ? '2026-09' : JULY, amountMinor: both[d.liability] });
    });

    it('nobody is paid July again: one owes the money back, the other is asked for 90.00 more', async () => {
        const [first, second] = [await toPay(july.runId), await toPay(correction.runId)];
        const all = [...first.instructions, ...second.instructions];
        const of = (name: string) => all.filter((i) => i.employmentId === who(name).id).map((i) => i.amount).sort();
        // What July asked for the one who owes money back is more than is owed now, so it is on nobody's list to pay.
        expect(of('Older')).toEqual([]);
        expect(first.notPayable.map((i) => [i.employmentId, i.amount])).toEqual([[who('Older').id, '1385.56']]);
        expect(first.withdrawFirst).toEqual([who('Older').id]);
        expect(of('Ceiling')).toEqual(['1988.11', '90.00']);
        expect(all).toHaveLength(people.size);
        expect(new Set(all.map((i) => i.instructionKey)).size).toBe(all.length);
        expect(second.recoveries).toEqual([who('Older').id]);
        // Completing again writes nothing.
        expect(JSON.parse((await ask(team.approver, team.slug, 'POST runs/[runId]/instructions', { ids: { runId: correction.runId } })).text)).toMatchObject({ written: false });
        expect(await prisma.erpSalaryInstruction.count({ where: { tenantId: team.slug, run: { periodCode: JULY } } })).toBe(people.size + 1);
        expect(said(await team.prepare(JULY, { correction: true, on: '2026-09-04' }))).toBe('409 ERP_PAYROLL_NOTHING_TO_CORRECT');
    });

    it('July as it was paid is byte for byte what it was, and still comes out of its frozen inputs', async () => {
        expect(await stored(july.runId)).toEqual(before);
        for (const runId of [july.runId, august.runId, correction.runId]) {
            expect(await done(ask(team.preparer, team.slug, 'GET runs/[runId]/verification', { ids: { runId } }))).toMatchObject({ outcome: 'REPRODUCED', rulesSame: true, totalsSame: true });
        }
        expect((await team.payslip(july.runId, who('Older'))).totals).toEqual(totalsOf(OLDER_WITH_A_DEDUCTION));
    });
});

describe('recovery: payout and declarations frozen', () => {
    it('stops new work, keeps every approved payslip readable and verifiable, and lets the freeze end', async () => {
        const kept = await stored(july.runId);
        Object.assign(mockBrakes, { prepare: false, payout: false, declarations: false });
        expect(said(await team.prepare('2026-09'))).toBe('409 ERP_PAYROLL_PREPARE_PAUSED');
        expect(said(await team.prepare(JULY, { correction: true, on: '2026-09-04' }))).toBe('409 ERP_PAYROLL_PREPARE_PAUSED');
        const at = { ids: { runId: july.runId } };
        expect(said(await ask(team.preparer, team.slug, 'GET runs/[runId]/declaration-source', at))).toBe('409 ERP_PAYROLL_DECLARATIONS_PAUSED');
        expect(said(await ask(team.approver, team.slug, 'POST runs/[runId]/instructions', at))).toBe('409 ERP_PAYROLL_PAYOUT_PAUSED');
        expect((await team.payslip(july.runId, who('Ceiling'))).totals).toEqual(totalsOf(CEILING_JULY));
        expect(await done(ask(team.preparer, team.slug, 'GET runs/[runId]/verification', at))).toMatchObject({ outcome: 'REPRODUCED' });
        Object.assign(mockBrakes, { prepare: true, payout: true, declarations: true });
        expect((await ask(team.preparer, team.slug, 'GET runs/[runId]/declaration-source', at)).status).toBe(200);
        expect(await stored(july.runId)).toEqual(kept);
    });

    it('a posted statement cannot be edited in place, whoever asks', async () => {
        const slip = await prisma.erpPayslip.findFirstOrThrow({ where: { runId: july.runId, employmentId: who('Older').id } });
        await expect(prisma.$executeRaw`UPDATE "ErpPayslip" SET "payslipFigures" = 'v1:rewritten' WHERE "id" = ${slip.id}`).rejects.toThrow('ERP_PAYROLL_WRITTEN_ONCE');
        await expect(prisma.$executeRaw`UPDATE "ErpPayRun" SET "resultsHash" = ${'0'.repeat(64)} WHERE "id" = ${july.runId}`).rejects.toThrow('ERP_PAYROLL');
        await expect(prisma.$executeRaw`UPDATE "ErpPayRun" SET "runStatus" = 'PREPARED' WHERE "id" = ${july.runId}`).rejects.toThrow('ERP_PAYROLL');
        const version = (await prisma.erpPayRun.findUniqueOrThrow({ where: { id: july.runId } })).version;
        const discard = await ask(team.preparer, team.slug, 'POST runs/[runId]/discard', { ids: { runId: july.runId }, body: { expectedVersion: version, discardCode: 'OTHER', note: 'x' } });
        expect(discard.status).toBe(409);
    });
});

it('RELEASE GATE: for every payslip above, gross less what is withheld is net, and the employer\'s cost is net and every liability', () => {
    expect(gate).toHaveLength(JULY_HANDS.length + AUGUST_HANDS.length + 2);
    const table = gate.map(({ who: name, month, slip }) => {
        const t = slip.totals as NonNullable<PayslipRead['totals']>;
        const funds = sum(slip.funds.map((f) => f.employeeMinor + f.employerMinor));
        return {
            payslip: `${month} ${name}`,
            netOff: t.cashGrossMinor - t.employeeContributionsMinor - t.incomeTaxMinor - t.netDeductionsMinor - t.netPayMinor,
            costOff: t.employerCostMinor - (t.netPayMinor + t.incomeTaxMinor + t.netDeductionsMinor + funds),
        };
    });
    expect(table).toEqual(table.map(({ payslip }) => ({ payslip, netOff: 0, costOff: 0 })));
});
