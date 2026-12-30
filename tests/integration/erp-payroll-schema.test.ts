/**
 * What the database itself holds for payroll (Inflect Business P23), whatever
 * code writes to it: two people decide, a run moves one way and is never
 * rewritten, a payslip joins only a run being prepared, what is owed and who is
 * paid follow an approval, and one workspace never reaches another's rows.
 *
 * Rows go in through a plain client, past the field encryption, so a sealed
 * column holds exactly the text given here. Every person and wage is made up.
 */
import { randomUUID } from 'crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { Role } from '@prisma/client';
import { lockPayrollInTx } from '@/app-layer/usecases/erp/hr/payroll/gate';
import { createErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { postErpSourceEvent } from '@/app-layer/usecases/erp/journals';
import { ENCRYPTED_FIELDS } from '@/lib/security/encrypted-fields';
import { prismaTestClient } from '../helpers/db';
import { asDate, openHrWorkspace, type HrWorkspace } from '../helpers/erp-hr-fixtures';

jest.setTimeout(180_000);

const prisma: PrismaClient = prismaTestClient();
type Tx = Parameters<Parameters<PrismaClient['$transaction']>[0]>[0];

const RULES = '1'.repeat(64);
const HOURS = 'a'.repeat(64);
const HEX = 'b'.repeat(64);
const TABLES = [
    'ErpPayrollRuleReview', 'ErpPayrollEmployerProfile', 'ErpPayrollPostingMap', 'ErpPayTerms', 'ErpPayComponent',
    'ErpPayRun', 'ErpPayslip', 'ErpPayrollObligation', 'ErpSalaryInstruction',
] as const;
/** What the application may change after it wrote it. */
const MOVING: readonly string[] = ['ErpPayrollEmployerProfile', 'ErpPayComponent', 'ErpPayRun', 'ErpSalaryInstruction'];

interface Shop {
    ws: HrWorkspace;
    owner: string;
    preparer: string;
    submitter: string;
    approver: string;
    /** Two people at work since January. */
    people: string[];
    reviewId: string;
    profileId: string;
    account: Record<'wages' | 'payable' | 'heading' | 'bank', string>;
}

let shop: Shop;
let other: Shop;
/** A month of `shop` carried to the end, and one of `other`. */
let settled: { runId: string; journalId: string };

const profileData = (at: { ws: HrWorkspace; preparer: string }, profileNumber: number, over: Partial<Prisma.ErpPayrollEmployerProfileUncheckedCreateInput> = {}) => ({
    tenantId: at.ws.tenantId, bookId: at.ws.bookId, profileNumber, effectiveFrom: '2026-01', activityCode: '6920', workAccidentBp: 40,
    floorsJson: {}, overtimeBp: 5000, holidayBp: 10000, nightPerHourMilli: 1000, sourceReference: 'DOC-1', contentHash: HEX,
    preparedByUserId: at.preparer, ...over,
});

async function openShop(label: string): Promise<Shop> {
    const ws = await openHrWorkspace(prisma, label);
    const { tenantId, bookId } = ws;
    const owner = await ws.addMember('owner', Role.OWNER);
    const [preparer, submitter, approver] = [await ws.addMember('preparer', Role.ADMIN), await ws.addMember('submitter', Role.ADMIN), await ws.addMember('approver', Role.ADMIN)];
    const people = [];
    for (const name of ['Ana Example', 'Boris Example']) {
        people.push((await ws.employ({ employeeId: await ws.addEmployee(name), startOn: '2026-01-05' })).id);
    }
    const review = await prisma.erpPayrollRuleReview.create({
        data: { tenantId, bookId, rulesetCode: 'BG-TEST', rulesetHash: RULES, verdict: 'APPROVED', evidenceReference: 'DOC-RULES', reviewedByUserId: approver },
    });
    const profile = await prisma.erpPayrollEmployerProfile.create({ data: profileData({ ws, preparer }, 1) });
    await prisma.erpPayrollEmployerProfile.update({
        where: { id: profile.id }, data: { profileStatus: 'APPROVED', decidedByUserId: approver, decidedAt: new Date(), version: 2 },
    });
    const ctx = await ws.ctxOf(owner);
    const account = async (code: string, extra: Record<string, unknown> = {}) =>
        (await createErpAccount(ctx, bookId, { code, label: `Account ${code}`, nature: 'CREDIT', kind: 'POSTING', effectiveFrom: '2026-01-01', ...extra })).id;
    return {
        ws, owner, preparer, submitter, approver, people, reviewId: review.id, profileId: profile.id,
        account: {
            wages: await account('604', { nature: 'DEBIT' }),
            payable: await account('421', { controlKind: 'PAYROLL' }),
            heading: await account('42', { kind: 'PARENT' }),
            bank: await account('503', { controlKind: 'BANK' }),
        },
    };
}

/** The month's hours, approved once. */
async function hours(at: Shop, periodCode: string) {
    const { tenantId, bookId } = at.ws;
    const found = await prisma.erpTimeMonthApproval.findFirst({ where: { tenantId, periodCode } });
    if (!found) {
        await prisma.erpTimeMonthApproval.create({ data: { tenantId, bookId, periodCode, revision: 1, contentHash: HOURS, approvedByUserId: at.approver } });
    }
}

async function runData(at: Shop, periodCode: string, over: Partial<Prisma.ErpPayRunUncheckedCreateInput> = {}): Promise<Prisma.ErpPayRunUncheckedCreateInput> {
    await hours(at, periodCode);
    const { tenantId, bookId } = at.ws;
    const last = await prisma.erpPayRun.aggregate({ where: { bookId }, _max: { runNumber: true } });
    return {
        tenantId, bookId, periodCode, runKind: 'REGULAR', runNumber: (last._max.runNumber ?? 0) + 1, sequence: 0,
        accrualOn: asDate(`${periodCode}-28`), paymentOn: asDate(`${periodCode}-28`), withholdingOn: asDate(`${periodCode}-28`),
        rulesetCode: 'BG-TEST', rulesetHash: RULES, rulesJson: {}, ruleReviewId: at.reviewId, profileId: at.profileId, profileJson: {},
        timeRevision: 1, timeContentHash: HOURS, engineVersion: 'test/1', inputsHash: HEX, resultsHash: HEX, peopleCount: 2, isolatedCount: 1,
        totalsJson: {}, preparedByUserId: at.preparer, commandId: randomUUID(), ...over,
    };
}

type SlipOver = Partial<Prisma.ErpPayslipUncheckedCreateInput>;
const calculated = (at: Shop, runId: string, employmentId: string, over: SlipOver = {}) => ({
    tenantId: at.ws.tenantId, runId, employmentId, slipStatus: 'CALCULATED' as const, frozenInput: 'v1:input', inputHash: HEX,
    payslipFigures: 'v1:figures', figuresHash: HEX, ...over,
});
const leftOut = (at: Shop, runId: string, employmentId: string, over: SlipOver = {}) => ({
    tenantId: at.ws.tenantId, runId, employmentId, slipStatus: 'ISOLATED' as const, isolationCode: 'TERMS_MISSING', ...over,
});

/** A run with one payslip worked out and one person left out. */
async function prepared(at: Shop, periodCode: string, over: Partial<Prisma.ErpPayRunUncheckedCreateInput> = {}) {
    const run = await prisma.erpPayRun.create({ data: await runData(at, periodCode, over) });
    const delta = run.runKind === 'DELTA' ? { payslipDelta: 'v1:delta' } : {};
    await prisma.erpPayslip.create({ data: calculated(at, run.id, at.people[0], delta) });
    await prisma.erpPayslip.create({ data: leftOut(at, run.id, at.people[1]) });
    return run.id;
}
const bump = { version: { increment: 1 } };
const move = (runId: string, data: Prisma.ErpPayRunUncheckedUpdateInput, db: Tx | PrismaClient = prisma) =>
    db.erpPayRun.update({ where: { id: runId }, data: { ...bump, ...data } });
const submit = (at: Shop, runId: string) => move(runId, { runStatus: 'SUBMITTED', submittedByUserId: at.submitter, submittedAt: new Date() });
/** What an approval records beside who and when. */
const facts = { approverEnteredPay: false, isolatedAcknowledged: true, smallGroupAcknowledged: false };
const approve = (at: Shop, runId: string, by = at.approver, said: Partial<typeof facts> = {}) =>
    move(runId, { runStatus: 'APPROVED', decidedByUserId: by, decidedAt: new Date(), ...facts, ...said });
const discard = (at: Shop, runId: string) => move(runId, { runStatus: 'DISCARDED', discardCode: 'OTHER', decidedByUserId: at.preparer, decidedAt: new Date() });

async function approved(at: Shop, periodCode: string, over: Partial<Prisma.ErpPayRunUncheckedCreateInput> = {}) {
    const runId = await prepared(at, periodCode, over);
    await submit(at, runId);
    await approve(at, runId);
    return runId;
}
const owed = (at: Shop, runId: string, over: Partial<Prisma.ErpPayrollObligationUncheckedCreateInput> = {}) => ({
    tenantId: at.ws.tenantId, runId, liability: 'NET_PAY' as const, dueOn: null, employerMinor: 0, employeeMinor: 1000, amountMinor: 1000, ...over,
});
const instruction = (at: Shop, runId: string, employmentId: string, over: Partial<Prisma.ErpSalaryInstructionUncheckedCreateInput> = {}) => ({
    tenantId: at.ws.tenantId, runId, employmentId, instructionKey: `payroll:${runId}:${employmentId}:1`, payOn: asDate('2026-02-28'),
    instructionAmount: 'v1:10.00', instructionIban: 'v1:iban', instructionPayee: 'v1:payee', ...over,
});

/** A posted journal of the ledger, about the run unless `document` says another. */
async function journalFor(at: Shop, runId: string, periodCode: string, document: { documentType?: string; sourceId?: string } = {}) {
    const { tenantId, bookId } = at.ws;
    if (!(await prisma.erpFiscalPeriod.findFirst({ where: { bookId, periodCode } }))) {
        await prisma.erpFiscalPeriod.create({
            data: { tenantId, bookId, periodCode, startsOn: asDate(`${periodCode}-01`), endsOn: new Date(Date.UTC(Number(periodCode.slice(0, 4)), Number(periodCode.slice(5)), 0)), currency: 'EUR' },
        });
    }
    const posted = await postErpSourceEvent(await at.ws.ctxOf(at.owner), bookId, {
        eventId: randomUUID(), sourceSystem: 'ERP_PAYROLL', documentType: 'PAY_RUN', sourceId: runId, revision: 1, effectType: 'PAYROLL_ACCRUAL',
        subledger: 'PAYROLL', entryDate: `${periodCode}-28`,
        lines: [{ accountCode: '604', side: 'DEBIT', amount: '10.00' }, { accountCode: '421', side: 'CREDIT', amount: '10.00' }],
        ...document,
    });
    expect(posted.status).toBe('POSTED');
    return posted.id;
}
const stamp = (at: Shop, runId: string, postedJournalId: string | null) => move(runId, { postedJournalId, postedAt: new Date(), postedByUserId: at.approver });

/** The refusal's own code, the constraint that refused, or `done`. */
async function outcome(p: Promise<unknown>): Promise<string> {
    try {
        await p;
        return 'done';
    } catch (e) {
        // The last line only: the rest of a client error quotes this file, codes and all.
        const said = `${(e as Error).message.trim().split('\n').pop()} ${JSON.stringify((e as { meta?: unknown }).meta ?? {})}`;
        return said.match(/ERP_PAYROLL_\w+/)?.[0] ?? said.match(/check constraint \\*"(\w+)/)?.[1]
            ?? said.match(/permission denied|row-level security|Unique constraint|duplicate key/)?.[0] ?? said;
    }
}

class Undo extends Error {}
/** Everything `run` does is undone. */
async function undone<T>(run: (db: Tx) => Promise<T>): Promise<T> {
    let out: { value: T } | null = null;
    await prisma
        .$transaction(async (db) => {
            out = { value: await run(db) };
            throw new Undo();
        }, { timeout: 60_000 })
        .catch((e: unknown) => {
            if (!(e instanceof Undo)) throw e;
        });
    return out!.value;
}
const becomeApp = async (db: Tx, tenantId: string | null, held: string | null) => {
    await db.$executeRawUnsafe('SET LOCAL ROLE app_user');
    if (tenantId !== null) await db.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
    if (held !== null) await db.$executeRaw`SELECT set_config('app.held_modules', ${held}, true)`;
};

beforeAll(async () => {
    shop = await openShop('pay-a');
    other = await openShop('pay-b');
    for (const at of [shop, other]) {
        const { tenantId, bookId } = at.ws;
        await prisma.erpPayrollPostingMap.create({ data: mapData(at, 1) });
        await prisma.erpPayTerms.create({ data: termsData(at, 1) });
        await prisma.erpPayComponent.create({ data: componentData(at) });
        const runId = await approved(at, '2026-01', { runNote: 'v1:note' });
        await prisma.erpPayrollObligation.create({ data: owed(at, runId) });
        await prisma.erpSalaryInstruction.create({ data: instruction(at, runId, at.people[0]) });
        const journalId = await journalFor(at, runId, '2026-01');
        await stamp(at, runId, journalId);
        if (at === shop) settled = { runId, journalId };
        expect(await prisma.erpPayRun.count({ where: { tenantId, bookId, postedJournalId: journalId } })).toBe(1);
        // A correction's payslips are the only ones that say what they change.
        if (at === other) await prepared(at, '2026-01', { runKind: 'DELTA', originalRunId: runId, sequence: 1 });
    }
});

afterAll(async () => {
    for (const at of [shop, other].filter(Boolean)) {
        const mine = { where: { tenantId: at.ws.tenantId } };
        // The runs name the review, the profile and the journal, and corrections the run they follow.
        await prisma.erpPayRun.deleteMany({ where: { tenantId: at.ws.tenantId, runKind: 'DELTA' } });
        await prisma.erpPayRun.deleteMany(mine);
        await prisma.erpSourceEvent.deleteMany(mine);
        await prisma.erpJournalLine.deleteMany(mine);
        await prisma.erpJournal.deleteMany(mine);
        await prisma.erpAccount.deleteMany(mine);
        await at.ws.cleanup();
    }
    await prisma.$disconnect();
});

const mapData = (at: Shop, mapNumber: number, over: Partial<Prisma.ErpPayrollPostingMapUncheckedCreateInput> = {}) => ({
    tenantId: at.ws.tenantId, bookId: at.ws.bookId, mapNumber, preparedByUserId: at.preparer,
    wagesExpenseAccountId: at.account.wages, contributionsExpenseAccountId: at.account.wages, netPayAccountId: at.account.payable,
    incomeTaxAccountId: at.account.payable, stateInsuranceAccountId: at.account.payable, supplementaryPensionAccountId: at.account.payable,
    professionalPensionAccountId: at.account.payable, healthInsuranceAccountId: at.account.payable, netDeductionsAccountId: at.account.payable, ...over,
});
const termsData = (at: Shop, termsNumber: number, over: Partial<Prisma.ErpPayTermsUncheckedCreateInput> = {}) => ({
    tenantId: at.ws.tenantId, employmentId: at.people[0], effectiveFrom: '2026-01', termsNumber, workerKind: 'STANDARD' as const,
    labourCategory: 'III' as const, pensionCohort: 'BORN_FROM_1960' as const, sourceReference: 'DOC-T', recordedByUserId: at.preparer, ...over,
});
const componentData = (at: Shop, over: Partial<Prisma.ErpPayComponentUncheckedCreateInput> = {}) => ({
    tenantId: at.ws.tenantId, employmentId: at.people[0], componentKind: 'BONUS' as const, componentLabel: 'v1:label', componentAmount: 'v1:100.00',
    fromPeriod: '2026-02', sourceReference: 'DOC-C', recordedByUserId: at.preparer, ...over,
});

describe('the setup a month is calculated under', () => {
    it('numbers the employer\'s values, and has somebody else decide them once', async () => {
        const { tenantId, bookId } = shop.ws;
        const next = async () => 1 + ((await prisma.erpPayrollEmployerProfile.aggregate({ where: { bookId }, _max: { profileNumber: true } }))._max.profileNumber ?? 0);
        const draft = async (over = {}) => prisma.erpPayrollEmployerProfile.create({ data: profileData(shop, await next(), over) });
        const n = await next();
        expect(await outcome(prisma.erpPayrollEmployerProfile.create({ data: profileData(shop, n + 1) }))).toBe('ERP_PAYROLL_PROFILE_STEP');
        expect(await outcome(prisma.erpPayrollEmployerProfile.create({
            data: profileData(shop, n, { profileStatus: 'APPROVED', decidedByUserId: shop.approver, decidedAt: new Date() }),
        }))).toBe('ERP_PAYROLL_PROFILE_STEP');
        for (const over of [
            { workAccidentBp: 39 }, { workAccidentBp: 111 }, { overtimeBp: 4999 }, { holidayBp: 9999 }, { nightPerHourMilli: 0 },
            { effectiveFrom: '2026-13' }, { contentHash: 'x' }, { floorsJson: [] },
        ]) {
            expect([over, await outcome(draft(over))]).toEqual([over, 'ErpPayrollEmployerProfile_shape']);
        }
        expect(await outcome(prisma.erpPayrollEmployerProfile.create({ data: { ...profileData(shop, 1), bookId: other.ws.bookId } }))).toBe('ERP_PAYROLL_CROSS_TENANT');

        const p = await draft();
        const decide = (data: Prisma.ErpPayrollEmployerProfileUncheckedUpdateInput) =>
            outcome(prisma.erpPayrollEmployerProfile.update({ where: { id: p.id }, data: { profileStatus: 'APPROVED', decidedByUserId: shop.approver, decidedAt: new Date(), version: 2, ...data } }));
        expect(await decide({ decidedByUserId: shop.preparer })).toBe('ErpPayrollEmployerProfile_two_people');
        expect(await decide({ version: 3 })).toBe('ERP_PAYROLL_PROFILE_FIXED');
        expect(await decide({ workAccidentBp: 50 })).toBe('ERP_PAYROLL_PROFILE_FIXED');
        expect(await decide({ profileStatus: 'DRAFT' })).toBe('ERP_PAYROLL_PROFILE_FIXED');
        expect(await decide({ decidedByUserId: null })).toBe('ErpPayrollEmployerProfile_shape');
        expect(await decide({ profileStatus: 'REJECTED' })).toBe('done');
        expect(await decide({ version: 3 })).toBe('ERP_PAYROLL_PROFILE_FIXED');
        expect(await prisma.erpPayrollEmployerProfile.count({ where: { tenantId, id: p.id, profileStatus: 'REJECTED' } })).toBe(1);
    });

    it('takes a review of an exact rule set, of its own book', async () => {
        const { tenantId, bookId } = shop.ws;
        const data = { tenantId, bookId, rulesetCode: 'BG-SHAPE', rulesetHash: HEX, verdict: 'REJECTED' as const, evidenceReference: 'DOC', reviewedByUserId: shop.approver };
        const add = (over: object) => outcome(prisma.erpPayrollRuleReview.create({ data: { ...data, ...over } }));
        expect(await add({ rulesetHash: 'B'.repeat(64) })).toBe('ErpPayrollRuleReview_shape');
        expect(await add({ evidenceReference: '  ' })).toBe('ErpPayrollRuleReview_shape');
        expect(await add({ bookId: other.ws.bookId })).toBe('ERP_PAYROLL_CROSS_TENANT');
        expect(await add({})).toBe('done');
    });

    it('posts only to posting accounts of its own book that payroll may use', async () => {
        const add = (n: number, over = {}) => outcome(prisma.erpPayrollPostingMap.create({ data: mapData(shop, n, over) }));
        expect(await add(3)).toBe('ERP_PAYROLL_MAP_STEP');
        for (const id of [shop.account.heading, shop.account.bank, other.account.payable, 'nothing']) {
            expect([id, await add(2, { netDeductionsAccountId: id })]).toEqual([id, 'ERP_PAYROLL_MAP_ACCOUNT']);
        }
        expect(await add(2)).toBe('done');
    });

    it('numbers a person\'s pay terms, and refuses another workspace\'s person', async () => {
        const add = (n: number, over = {}) => outcome(prisma.erpPayTerms.create({ data: termsData(shop, n, over) }));
        expect(await add(3)).toBe('ERP_PAYROLL_TERMS_STEP');
        expect(await add(2, { effectiveFrom: '2026-1' })).toBe('ErpPayTerms_shape');
        expect(await add(1, { employmentId: other.people[0] })).toBe('ERP_PAYROLL_CROSS_TENANT');
        expect(await add(2)).toBe('done');
    });

    it('ends a pay component once, and never later than it said', async () => {
        const add = (over: Partial<Prisma.ErpPayComponentUncheckedCreateInput>) => outcome(prisma.erpPayComponent.create({ data: componentData(shop, over) }));
        const ended = { componentStatus: 'ENDED' as const, endedByUserId: shop.preparer, endedAt: new Date() };
        expect(await add({ employmentId: other.people[0] })).toBe('ERP_PAYROLL_CROSS_TENANT');
        expect(await add({ ...ended, toPeriod: '2026-03' })).toBe('ERP_PAYROLL_COMPONENT_STEP');
        expect(await add({ toPeriod: '2026-01' })).toBe('ErpPayComponent_shape');
        const c = await prisma.erpPayComponent.create({ data: componentData(shop, { toPeriod: '2026-06' }) });
        const change = (data: Prisma.ErpPayComponentUncheckedUpdateInput) => outcome(prisma.erpPayComponent.update({ where: { id: c.id }, data: { ...ended, version: 2, ...data } }));
        expect(await change({ toPeriod: '2026-07' })).toBe('ERP_PAYROLL_COMPONENT_FIXED');
        expect(await change({ toPeriod: '2026-04', componentAmount: 'v1:9' })).toBe('ERP_PAYROLL_COMPONENT_FIXED');
        expect(await change({ toPeriod: '2026-04', version: 1 })).toBe('ERP_PAYROLL_COMPONENT_FIXED');
        expect(await change({ toPeriod: null })).toBe('ErpPayComponent_shape');
        expect(await change({ toPeriod: '2026-04' })).toBe('done');
        expect(await change({ toPeriod: '2026-03', version: 3 })).toBe('ERP_PAYROLL_COMPONENT_FIXED');
        // Ended before its first month: it was never paid.
        const w = await prisma.erpPayComponent.create({ data: componentData(shop) });
        expect(await outcome(prisma.erpPayComponent.update({ where: { id: w.id }, data: { ...ended, toPeriod: '2026-01', version: 2 } }))).toBe('done');
    });
});

describe('preparing a run', () => {
    const tryRun = async (over: Partial<Prisma.ErpPayRunUncheckedCreateInput>, periodCode = '2026-03') =>
        outcome(prisma.erpPayRun.create({ data: await runData(shop, periodCode, over) }));

    it('refuses one that does not name what a month is calculated under', async () => {
        const stale = await prisma.erpPayrollRuleReview.create({
            data: { tenantId: shop.ws.tenantId, bookId: shop.ws.bookId, rulesetCode: 'BG-OLD', rulesetHash: '2'.repeat(64), verdict: 'APPROVED', evidenceReference: 'DOC', reviewedByUserId: shop.approver, reviewedAt: new Date(Date.now() - 60_000) },
        });
        const withStale = { rulesetCode: 'BG-OLD', rulesetHash: '2'.repeat(64), ruleReviewId: stale.id };
        // Good until somebody rejects the same rules.
        expect(await undone(async (db) => outcome(db.erpPayRun.create({ data: await runData(shop, '2026-03', withStale) })))).toBe('done');
        await prisma.erpPayrollRuleReview.create({ data: { tenantId: shop.ws.tenantId, bookId: shop.ws.bookId, rulesetCode: 'BG-OLD', rulesetHash: '2'.repeat(64), verdict: 'REJECTED', evidenceReference: 'DOC', reviewedByUserId: shop.approver } });
        const draft = await prisma.erpPayrollEmployerProfile.findFirst({ where: { bookId: shop.ws.bookId, profileStatus: { not: 'APPROVED' } } });
        const cases: Array<[string, Partial<Prisma.ErpPayRunUncheckedCreateInput>]> = [
            ['ERP_PAYROLL_RULES_NOT_REVIEWED', withStale],
            ['ERP_PAYROLL_RULES_NOT_REVIEWED', { rulesetHash: '3'.repeat(64) }],
            ['ERP_PAYROLL_RULES_NOT_REVIEWED', { rulesetCode: 'BG-ELSE' }],
            ['ERP_PAYROLL_RULES_NOT_REVIEWED', { ruleReviewId: other.reviewId }],
            ['ERP_PAYROLL_PROFILE_NOT_APPROVED', { profileId: draft!.id }],
            ['ERP_PAYROLL_PROFILE_NOT_APPROVED', { profileId: other.profileId }],
            ['ERP_PAYROLL_TIME_NOT_APPROVED', { timeRevision: 2 }],
            ['ERP_PAYROLL_TIME_NOT_APPROVED', { timeContentHash: HEX }],
            ['ERP_PAYROLL_CROSS_TENANT', { bookId: other.ws.bookId }],
            ['ERP_PAYROLL_RUN_STEP', { runNumber: 900 }],
            ['ERP_PAYROLL_RUN_STEP', { runStatus: 'SUBMITTED', submittedAt: new Date(), submittedByUserId: shop.submitter }],
            ['ERP_PAYROLL_DATES', { accrualOn: asDate('2026-02-28') }],
            ['ERP_PAYROLL_DATES', { paymentOn: asDate('2026-02-28') }],
            ['ERP_PAYROLL_DATES', { withholdingOn: asDate('2026-02-28') }],
            ['ErpPayRun_shape', { peopleCount: 0, isolatedCount: 0 }],
            ['ErpPayRun_shape', { isolatedCount: 3 }],
            ['ErpPayRun_shape', { sequence: 1 }],
            ['ErpPayRun_shape', { inputsHash: 'x' }],
            ['ErpPayRun_shape', { totalsJson: [] }],
            ['ErpPayRun_shape', { postedAt: new Date(), postedByUserId: shop.owner }],
        ];
        for (const [code, over] of cases) expect([Object.keys(over), await tryRun(over)]).toEqual([Object.keys(over), code]);
        // The employer's values must reach back to the month.
        expect(await tryRun({}, '2025-12')).toBe('ERP_PAYROLL_PROFILE_NOT_APPROVED');
    });

    it('refuses a month whose hours were reopened', async () => {
        await hours(shop, '2026-10');
        const month = await prisma.erpTimeMonthApproval.findFirstOrThrow({ where: { tenantId: shop.ws.tenantId, periodCode: '2026-10' } });
        const data = await runData(shop, '2026-10');
        expect(await undone(async (db) => outcome(db.erpPayRun.create({ data })))).toBe('done');
        await prisma.erpTimeMonthApproval.update({
            where: { id: month.id }, data: { approvalStatus: 'REOPENED', reopenedByUserId: shop.preparer, reopenedAt: new Date(), reopenCause: 'LATE_TIME_ENTRY', version: 2 },
        });
        expect(await outcome(prisma.erpPayRun.create({ data }))).toBe('ERP_PAYROLL_TIME_NOT_APPROVED');
    });

    it('keeps one regular run of a month, until it is discarded', async () => {
        const commandId = randomUUID();
        const first = await prepared(shop, '2026-04', { commandId });
        expect(await tryRun({}, '2026-04')).toMatch(/Unique constraint|duplicate key/);
        expect(await tryRun({ commandId }, '2026-05')).toMatch(/Unique constraint|duplicate key/);
        await discard(shop, first);
        expect(await tryRun({}, '2026-04')).toBe('done');
    });
});

describe('a run\'s steps', () => {
    it('is submitted with every payslip it counts, and approved by a third person', async () => {
        const runId = (await prisma.erpPayRun.create({ data: await runData(shop, '2026-06') })).id;
        expect(await outcome(submit(shop, runId))).toBe('ERP_PAYROLL_RUN_INCOMPLETE');
        const slip = (data: Prisma.ErpPayslipUncheckedCreateInput) => outcome(prisma.erpPayslip.create({ data }));
        expect(await slip(calculated(shop, runId, shop.people[0], { payslipFigures: null }))).toBe('ErpPayslip_shape');
        expect(await slip(calculated(shop, runId, shop.people[0], { inputHash: null }))).toBe('ErpPayslip_shape');
        expect(await slip(leftOut(shop, runId, shop.people[1], { isolationCode: 'why not' }))).toBe('ErpPayslip_shape');
        expect(await slip(leftOut(shop, runId, shop.people[1], { payslipFigures: 'v1:x' }))).toBe('ErpPayslip_shape');
        expect(await slip(calculated(shop, runId, shop.people[0], { payslipDelta: 'v1:x' }))).toBe('ERP_PAYROLL_PAYSLIP_DELTA');
        expect(await slip(calculated(shop, runId, other.people[0]))).toBe('ERP_PAYROLL_CROSS_TENANT');
        expect(await slip({ ...calculated(shop, runId, other.people[0]), tenantId: other.ws.tenantId })).toBe('ERP_PAYROLL_CROSS_TENANT');
        expect(await slip(calculated(shop, runId, shop.people[0]))).toBe('done');
        expect(await slip(calculated(shop, runId, shop.people[0]))).toMatch(/Unique constraint|duplicate key/);
        expect(await outcome(submit(shop, runId))).toBe('ERP_PAYROLL_RUN_INCOMPLETE');
        expect(await slip(leftOut(shop, runId, shop.people[1]))).toBe('done');

        expect(await outcome(approve(shop, runId))).toBe('ERP_PAYROLL_RUN_STEP');
        expect(await outcome(move(runId, { runStatus: 'SUBMITTED', submittedByUserId: shop.submitter, submittedAt: new Date(), resultsHash: HOURS }))).toBe('ERP_PAYROLL_RUN_FIXED');
        expect(await outcome(prisma.erpPayRun.update({ where: { id: runId }, data: { runStatus: 'SUBMITTED', submittedByUserId: shop.submitter, submittedAt: new Date() } }))).toBe('ERP_PAYROLL_RUN_VERSION');
        expect(await outcome(prisma.erpPayrollObligation.create({ data: owed(shop, runId) }))).toBe('ERP_PAYROLL_NOT_APPROVED');
        await submit(shop, runId);

        expect(await slip(calculated(shop, runId, shop.people[0]))).toBe('ERP_PAYROLL_RUN_FIXED');
        expect(await outcome(prisma.erpSalaryInstruction.create({ data: instruction(shop, runId, shop.people[0]) }))).toBe('ERP_PAYROLL_NOT_APPROVED');
        expect(await outcome(approve(shop, runId, shop.preparer))).toBe('ErpPayRun_two_people');
        expect(await outcome(approve(shop, runId, shop.submitter))).toBe('ErpPayRun_two_people');
        expect(await outcome(move(runId, { runStatus: 'PREPARED', submittedAt: null, submittedByUserId: null }))).toBe('ERP_PAYROLL_RUN_STEP');
        expect(await outcome(move(runId, { runStatus: 'APPROVED', submittedByUserId: shop.owner, decidedByUserId: shop.submitter, decidedAt: new Date(), ...facts }))).toBe('ERP_PAYROLL_RUN_FIXED');
        expect(await outcome(move(runId, { runStatus: 'APPROVED' }))).toBe('ErpPayRun_shape');
        expect(await outcome(move(runId, { runStatus: 'DISCARDED', decidedByUserId: shop.preparer, decidedAt: new Date() }))).toBe('ErpPayRun_shape');
        // An approval says what it confirmed, and who is left out is always confirmed.
        for (const missing of Object.keys(facts)) {
            expect([missing, await outcome(approve(shop, runId, shop.approver, { [missing]: null }))]).toEqual([missing, 'ErpPayRun_shape']);
        }
        expect(await outcome(approve(shop, runId, shop.approver, { isolatedAcknowledged: false }))).toBe('ErpPayRun_shape');
        await approve(shop, runId);
        expect(await outcome(discard(shop, runId))).toBe('ERP_PAYROLL_RUN_STEP');
        expect(await outcome(move(runId, {}))).toBe('ERP_PAYROLL_RUN_FIXED');
    });

    it('discards a submitted run, and that is final', async () => {
        const runId = await prepared(shop, '2026-07');
        await move(runId, { runStatus: 'SUBMITTED', submittedByUserId: shop.submitter, submittedAt: new Date(), specialistNote: 'v1:checked' });
        expect(await outcome(move(runId, { runStatus: 'APPROVED', decidedByUserId: shop.approver, decidedAt: new Date(), specialistNote: 'v1:other', ...facts }))).toBe('ERP_PAYROLL_RUN_FIXED');
        await discard(shop, runId);
        for (const next of [submit, approve]) expect(await outcome(next(shop, runId))).toBe('ERP_PAYROLL_RUN_STEP');
        expect(await outcome(discard(shop, runId))).toBe('ERP_PAYROLL_RUN_FIXED');
        expect(await outcome(stamp(shop, runId, null))).toBe('ERP_PAYROLL_RUN_FIXED');
        expect(await outcome(prisma.erpPayslip.create({ data: leftOut(shop, runId, shop.people[0]) }))).toBe('ERP_PAYROLL_RUN_FIXED');
    });

    it('never approves a run that worked out nobody', async () => {
        const runId = (await prisma.erpPayRun.create({ data: await runData(shop, '2026-08', { peopleCount: 1 }) })).id;
        await prisma.erpPayslip.create({ data: leftOut(shop, runId, shop.people[0]) });
        await submit(shop, runId);
        expect(await outcome(approve(shop, runId))).toBe('ERP_PAYROLL_NOBODY_CALCULATED');
    });

    it('owes and pays only from an approved run, once each', async () => {
        const runId = await approved(shop, '2026-09');
        const owe = (over: object) => outcome(prisma.erpPayrollObligation.create({ data: owed(shop, runId, over) }));
        expect(await owe({ amountMinor: 999 })).toBe('ErpPayrollObligation_shape');
        expect(await owe({ tenantId: other.ws.tenantId })).toBe('ERP_PAYROLL_NOT_APPROVED');
        expect(await owe({})).toBe('done');
        expect(await owe({})).toMatch(/Unique constraint|duplicate key/);
        expect(await owe({ liability: 'INCOME_TAX', dueOn: asDate('2026-10-26') })).toBe('done');
        const pay = (employmentId: string, over = {}) => outcome(prisma.erpSalaryInstruction.create({ data: instruction(shop, runId, employmentId, over) }));
        expect(await pay(shop.people[1])).toBe('ERP_PAYROLL_NOT_APPROVED');
        expect(await pay(shop.people[0], { instructionKey: 'another' })).toBe('ERP_PAYROLL_INSTRUCTION_KEY');
        expect(await pay(shop.people[0], { instructionKey: `payroll:${runId}:${shop.people[0]}:2` })).toBe('ERP_PAYROLL_INSTRUCTION_KEY');
        expect(await pay(shop.people[0], { instructionStatus: 'WITHDRAWN' })).toBe('ERP_PAYROLL_INSTRUCTION_STEP');
        expect(await pay(shop.people[0])).toBe('done');
        expect(await pay(shop.people[0])).toBe('ERP_PAYROLL_INSTRUCTION_KEY');

        // Posted once, with a posted journal of this very run.
        expect(await outcome(stamp(shop, runId, null))).toBe('ERP_PAYROLL_JOURNAL');
        expect(await outcome(stamp(shop, runId, settled.journalId))).toMatch(/ERP_PAYROLL_JOURNAL/);
        // The other workspace's posted run. Its correction has no journal, which would only repeat the refusal above.
        const foreign = await prisma.erpPayRun.findFirstOrThrow({ where: { tenantId: other.ws.tenantId, postedJournalId: { not: null } } });
        expect(await outcome(stamp(shop, runId, foreign.postedJournalId))).toBe('ERP_PAYROLL_JOURNAL');
        expect(await outcome(stamp(shop, runId, await journalFor(shop, runId, '2026-09', { documentType: 'INVOICE' })))).toBe('ERP_PAYROLL_JOURNAL');
        const journalId = await journalFor(shop, runId, '2026-09');
        expect(await outcome(move(runId, { postedJournalId: journalId, postedAt: new Date(), postedByUserId: shop.owner, resultsHash: HOURS }))).toBe('ERP_PAYROLL_RUN_FIXED');
        expect(await outcome(move(runId, { postedJournalId: journalId, postedAt: new Date() }))).toBe('ErpPayRun_shape');
        await stamp(shop, runId, journalId);
        expect(await outcome(stamp(shop, runId, journalId))).toBe('ERP_PAYROLL_RUN_FIXED');
        expect(await outcome(move(runId, { postedJournalId: null, postedAt: null, postedByUserId: null }))).toBe('ERP_PAYROLL_RUN_FIXED');
        expect(await owe({ liability: 'HEALTH_INSURANCE' })).toBe('ERP_PAYROLL_NOT_APPROVED');
    });
});

describe('a payment instruction', () => {
    const withdrawn = (at: Shop) => ({ instructionStatus: 'WITHDRAWN' as const, withdrawalCode: 'WRONG_ACCOUNT' as const, withdrawnByUserId: at.approver, withdrawnAt: new Date(), ...bump });

    it('is withdrawn once and never rewritten, and only then is another asked for', async () => {
        const runId = await approved(other, '2026-10');
        const [person] = other.people;
        const { id } = await prisma.erpSalaryInstruction.create({ data: instruction(other, runId, person) });
        const second = { instructionKey: `payroll:${runId}:${person}:2` };
        const set = (data: Prisma.ErpSalaryInstructionUncheckedUpdateInput) => outcome(prisma.erpSalaryInstruction.update({ where: { id }, data }));
        expect(await outcome(prisma.erpSalaryInstruction.create({ data: instruction(other, runId, person, second) }))).toMatch(/Unique constraint|duplicate key/);
        expect(await set({ instructionIban: 'v1:another', ...bump })).toBe('ERP_PAYROLL_INSTRUCTION_FIXED');
        expect(await set({ payOn: asDate('2026-11-30'), ...withdrawn(other) })).toBe('ERP_PAYROLL_INSTRUCTION_FIXED');
        expect(await set({ ...withdrawn(other), version: 1 })).toBe('ERP_PAYROLL_INSTRUCTION_STEP');
        expect(await set({ ...withdrawn(other), withdrawalCode: null })).toBe('ErpSalaryInstruction_shape');
        expect(await set({ ...withdrawn(other), withdrawnByUserId: null })).toBe('ErpSalaryInstruction_shape');
        // Not by whoever worked the figures out or handed them over.
        for (const hand of [other.preparer, other.submitter]) expect(await set({ ...withdrawn(other), withdrawnByUserId: hand })).toBe('ERP_PAYROLL_SECOND_PERSON');
        expect(await set(withdrawn(other))).toBe('done');
        expect(await set({ withdrawalCode: 'OTHER_SPECIALIST', ...bump })).toBe('ERP_PAYROLL_INSTRUCTION_STEP');
        expect(await set({ instructionStatus: 'PREPARED', withdrawalCode: null, withdrawnByUserId: null, withdrawnAt: null, ...bump })).toBe('ERP_PAYROLL_INSTRUCTION_STEP');
        expect(await outcome(prisma.erpSalaryInstruction.create({ data: instruction(other, runId, person) }))).toBe('ERP_PAYROLL_INSTRUCTION_KEY');
        expect(await outcome(prisma.erpSalaryInstruction.create({ data: instruction(other, runId, person, second) }))).toBe('done');
    });

    it('is asked for on the newest approved run that holds the person', async () => {
        const first = await approved(other, '2026-03');
        await prisma.erpPayrollObligation.create({ data: owed(other, first) });
        await stamp(other, first, await journalFor(other, first, '2026-03'));
        const later = await approved(other, '2026-03', { runKind: 'DELTA', originalRunId: first, sequence: 1 });
        const ask = (runId: string) => outcome(prisma.erpSalaryInstruction.create({ data: instruction(other, runId, other.people[0]) }));
        expect(await ask(first)).toBe('ERP_PAYROLL_INSTRUCTION_LATER_RUN');
        expect(await ask(later)).toBe('done');
    });

    it('is written in the turn every other payroll write of its book takes', async () => {
        const runId = await approved(shop, '2026-12');
        // The key the usecases lock, held by somebody else.
        const waits = await undone(async (db) => {
            await lockPayrollInTx(db, shop.ws.tenantId, shop.ws.bookId);
            return outcome(prisma.$transaction(async (mine) => {
                await mine.$executeRawUnsafe(`SET LOCAL lock_timeout = '300ms'`);
                await mine.erpSalaryInstruction.create({ data: instruction(shop, runId, shop.people[0]) });
            }));
        });
        expect(waits).toMatch(/lock timeout/);
        expect(await outcome(prisma.erpSalaryInstruction.create({ data: instruction(shop, runId, shop.people[0]) }))).toBe('done');
    });
});

describe('a correction', () => {
    const delta = (originalRunId: string | null, sequence: number) => ({ runKind: 'DELTA' as const, originalRunId, sequence });

    it('follows the month\'s posted run, one at a time and in order', async () => {
        const unposted = await approved(shop, '2026-05');
        const refused = async (periodCode: string, over: Partial<Prisma.ErpPayRunUncheckedCreateInput>) => outcome(prisma.erpPayRun.create({ data: await runData(shop, periodCode, over) }));
        expect(await refused('2026-05', delta(unposted, 1))).toBe('ERP_PAYROLL_NOTHING_POSTED');
        expect(await refused('2026-05', delta(settled.runId, 1))).toBe('ERP_PAYROLL_NOTHING_POSTED');
        expect(await refused('2026-01', delta(null, 1))).toBe('ERP_PAYROLL_NOTHING_POSTED');
        expect(await refused('2026-01', delta(settled.runId, 2))).toBe('ERP_PAYROLL_RUN_STEP');

        const bare = await prisma.erpPayRun.create({ data: await runData(shop, '2026-01', delta(settled.runId, 1)) });
        expect(await outcome(prisma.erpPayslip.create({ data: calculated(shop, bare.id, shop.people[0]) }))).toBe('ERP_PAYROLL_PAYSLIP_DELTA');
        expect(await refused('2026-01', delta(settled.runId, 2))).toMatch(/Unique constraint|duplicate key/);
        await discard(shop, bare.id);

        // One that moves nothing has no journal; one that does must name it.
        const first = await approved(shop, '2026-01', delta(settled.runId, 1));
        await prisma.erpPayrollObligation.create({ data: owed(shop, first, { employeeMinor: 0, amountMinor: 0 }) });
        await stamp(shop, first, null);
        const second = await approved(shop, '2026-01', delta(settled.runId, 2));
        await prisma.erpPayrollObligation.create({ data: owed(shop, second, { employerMinor: 0, employeeMinor: -50, amountMinor: -50 }) });
        expect(await outcome(stamp(shop, second, null))).toBe('ERP_PAYROLL_JOURNAL');
        await stamp(shop, second, await journalFor(shop, second, '2026-01'));
        // A correction is of the month, never of another correction.
        expect(await refused('2026-01', delta(second, 3))).toBe('ERP_PAYROLL_NOTHING_POSTED');
    });
});

describe('written once', () => {
    it.each([
        ['ErpPayrollRuleReview', `"verdict" = 'REJECTED'`],
        ['ErpPayrollPostingMap', `"mapNumber" = 9`],
        ['ErpPayTerms', `"labourCategory" = 'I'`],
        ['ErpPayslip', `"figuresHash" = repeat('0', 64)`],
        ['ErpPayslip', `"payslipFigures" = '99.00'`],
        ['ErpPayrollObligation', `"dueOn" = '2026-05-01'`],
    ])('%s refuses SET %s, even from the owning role', async (table, change) => {
        const only = table === 'ErpPayslip' ? ` AND "slipStatus" = 'CALCULATED'` : '';
        expect(await outcome(prisma.$executeRawUnsafe(`UPDATE "${table}" SET ${change} WHERE "tenantId" = $1${only}`, shop.ws.tenantId))).toBe('ERP_PAYROLL_WRITTEN_ONCE');
    });

    const SEALED: Array<[string, string[], string]> = [
        ['ErpPayComponent', ['componentLabel', 'componentAmount'], 'ERP_PAYROLL_COMPONENT_FIXED'],
        ['ErpPayRun', ['runNote'], 'ERP_PAYROLL_RUN_VERSION'],
        ['ErpPayslip', ['frozenInput', 'payslipFigures', 'payslipDelta'], 'ERP_PAYROLL_WRITTEN_ONCE'],
        ['ErpSalaryInstruction', ['instructionAmount', 'instructionIban', 'instructionPayee'], 'ERP_PAYROLL_INSTRUCTION_FIXED'],
    ];
    it.each(SEALED)('%s takes a key rotation\'s re-wrap of %j, and nothing passed off as one', async (table, columns, code) => {
        for (const column of columns) {
            const [row] = await prisma.$queryRawUnsafe<Array<{ id: string }>>(
                `SELECT "id" FROM "${table}" WHERE "tenantId" = ANY($1) AND "${column}" LIKE 'v1:%' LIMIT 1`, [shop.ws.tenantId, other.ws.tenantId],
            );
            const set = (db: Tx, value: string, more = '') => db.$executeRawUnsafe(`UPDATE "${table}" SET "${column}" = $1${more} WHERE "id" = $2`, value, row.id);
            // A new master key, the workspace's own key, and that key again.
            expect(await undone(async (db) => [await set(db, 'v1:again'), await set(db, 'v2:own'), await set(db, 'v2:next')])).toEqual([1, 1, 1]);
            expect(await outcome(undone((db) => set(db, 'in the clear')))).toBe(code);
            expect(await outcome(undone(async (db) => { await set(db, 'v2:own'); await set(db, 'v1:back'); }))).toBe(code);
            expect(await outcome(undone((db) => set(db, 'v2:own', table === 'ErpPayRun' ? `, "engineVersion" = 'other'` : `, "tenantId" = 'other'`)))).toBe(code);
        }
    });

    it('keeps a payslip as it is where it was empty', async () => {
        const slip = await prisma.erpPayslip.findFirstOrThrow({ where: { tenantId: shop.ws.tenantId, slipStatus: 'ISOLATED' } });
        expect(await outcome(prisma.$executeRaw`UPDATE "ErpPayslip" SET "payslipFigures" = 'v2:new' WHERE "id" = ${slip.id}`)).toBe('ERP_PAYROLL_WRITTEN_ONCE');
    });
});

describe('the nine tables, on a connection that is only app_user', () => {
    const count = (db: Tx, table: string, tenantId: string) =>
        db.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM "${table}" WHERE "tenantId" = $1`, tenantId).then((r) => r[0].n);

    it('carries a month from its hours to what is owed', async () => {
        const { tenantId, bookId } = shop.ws;
        const data = await runData(shop, '2026-11');
        const n = 1 + (await prisma.erpPayrollEmployerProfile.count({ where: { bookId } }));
        const maps = 1 + (await prisma.erpPayrollPostingMap.count({ where: { bookId } }));
        const terms = 1 + (await prisma.erpPayTerms.count({ where: { employmentId: shop.people[0] } }));
        const status = await undone(async (db) => {
            await becomeApp(db, tenantId, 'CRM,ERP');
            const review = await db.erpPayrollRuleReview.create({ data: { tenantId, bookId, rulesetCode: 'BG-APP', rulesetHash: '4'.repeat(64), verdict: 'APPROVED', evidenceReference: 'DOC', reviewedByUserId: shop.approver } });
            const profile = await db.erpPayrollEmployerProfile.create({ data: profileData(shop, n) });
            await db.erpPayrollEmployerProfile.update({ where: { id: profile.id }, data: { profileStatus: 'APPROVED', decidedByUserId: shop.approver, decidedAt: new Date(), version: 2 } });
            await db.erpPayrollPostingMap.create({ data: mapData(shop, maps) });
            await db.erpPayTerms.create({ data: termsData(shop, terms) });
            const c = await db.erpPayComponent.create({ data: componentData(shop) });
            await db.erpPayComponent.update({ where: { id: c.id }, data: { componentStatus: 'ENDED', toPeriod: '2026-03', endedAt: new Date(), endedByUserId: shop.preparer, version: 2 } });
            const run = await db.erpPayRun.create({ data: { ...data, rulesetCode: 'BG-APP', rulesetHash: '4'.repeat(64), ruleReviewId: review.id, profileId: profile.id } });
            await db.erpPayslip.createMany({ data: [calculated(shop, run.id, shop.people[0]), leftOut(shop, run.id, shop.people[1])] });
            await move(run.id, { runStatus: 'SUBMITTED', submittedByUserId: shop.submitter, submittedAt: new Date() }, db);
            await move(run.id, { runStatus: 'APPROVED', decidedByUserId: shop.approver, decidedAt: new Date(), ...facts }, db);
            await db.erpPayrollObligation.create({ data: owed(shop, run.id) });
            await db.erpSalaryInstruction.create({ data: instruction(shop, run.id, shop.people[0]) });
            return (await db.erpPayRun.findUniqueOrThrow({ where: { id: run.id } })).runStatus;
        });
        expect(status).toBe('APPROVED');
    });

    it.each(TABLES)('%s shows one workspace its own rows, and only while it holds ERP', async (table) => {
        const seen = (tenantId: string | null, held: string | null, of: string) => undone(async (db) => {
            await becomeApp(db, tenantId, held);
            return count(db, table, of);
        });
        expect(await seen(shop.ws.tenantId, 'ERP', shop.ws.tenantId)).toBeGreaterThan(0);
        expect(await seen(other.ws.tenantId, 'ERP', other.ws.tenantId)).toBeGreaterThan(0);
        for (const [tenantId, held] of [[other.ws.tenantId, 'ERP'], [null, 'ERP'], [shop.ws.tenantId, null], [shop.ws.tenantId, ''], [shop.ws.tenantId, 'CRM,PM'], [shop.ws.tenantId, 'ERPX']] as const) {
            expect([tenantId, held, await seen(tenantId, held, shop.ws.tenantId)]).toEqual([tenantId, held, 0]);
        }
    });

    it.each(TABLES)('%s takes no row for another workspace, none without ERP, and deletes none', async (table) => {
        const [mine] = await prisma.$queryRawUnsafe<Array<{ id: string; row: string }>>(`SELECT "id", to_jsonb(t)::text AS row FROM "${table}" t WHERE "tenantId" = $1 LIMIT 1`, shop.ws.tenantId);
        const [theirs] = await prisma.$queryRawUnsafe<Array<{ id: string }>>(`SELECT "id" FROM "${table}" WHERE "tenantId" = $1 LIMIT 1`, other.ws.tenantId);
        // The guards are off, so that only the policies answer.
        const insert = (tenantId: string, held: string, row: string) => outcome(undone(async (db) => {
            await db.$executeRawUnsafe(`ALTER TABLE "${table}" DISABLE TRIGGER USER`);
            await becomeApp(db, tenantId, held);
            return db.$executeRawUnsafe(`INSERT INTO "${table}" SELECT * FROM jsonb_populate_record(NULL::"${table}", $1::jsonb)`, row);
        }));
        const copy = (over: object) => JSON.stringify({ ...(JSON.parse(mine.row) as object), id: randomUUID(), ...over });
        expect(await insert(shop.ws.tenantId, 'ERP', copy({}))).toMatch(/done|Unique constraint|duplicate key/);
        expect(await insert(shop.ws.tenantId, 'ERP', copy({ tenantId: other.ws.tenantId }))).toBe('row-level security');
        expect(await insert(other.ws.tenantId, 'ERP', copy({}))).toBe('row-level security');
        expect(await insert(shop.ws.tenantId, 'CRM', copy({}))).toBe('row-level security');

        const asApp = (held: string, sql: string, id: string) => undone(async (db) => {
            await becomeApp(db, shop.ws.tenantId, held);
            return db.$executeRawUnsafe(sql, id);
        });
        const touch = `UPDATE "${table}" SET "${MOVING.includes(table) ? 'version' : 'id'}" = DEFAULT WHERE "id" = $1`;
        if (MOVING.includes(table)) {
            expect(await asApp('ERP', touch, theirs.id)).toBe(0);
            expect(await asApp('CRM', touch, mine.id)).toBe(0);
        } else {
            expect(await outcome(asApp('ERP', touch, mine.id))).toBe('permission denied');
        }
        expect(await outcome(asApp('ERP', `DELETE FROM "${table}" WHERE "id" = $1`, mine.id))).toBe('permission denied');
    });

    it('has row-level security forced on every one, the same policies and rights, and keys only to records payroll keeps', async () => {
        const inOurs = `ANY(SELECT oid FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname = ANY($1))`;
        const flags = await prisma.$queryRawUnsafe<Array<{ relname: string }>>(
            `SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relrowsecurity AND relforcerowsecurity AND relname = ANY($1)`, [...TABLES],
        );
        expect(flags.map((f) => f.relname).sort()).toEqual([...TABLES].sort());
        const policies = await prisma.$queryRawUnsafe<Array<{ said: string; n: number }>>(
            `SELECT policyname || ' ' || permissive || ' ' || cmd AS said, count(*)::int AS n FROM pg_policies WHERE schemaname = 'public' AND tablename = ANY($1) GROUP BY 1 ORDER BY 1`, [...TABLES],
        );
        expect(policies.map((p) => [p.said, p.n])).toEqual([
            ['module_visibility RESTRICTIVE ALL', 9], ['superuser_bypass PERMISSIVE ALL', 9], ['tenant_isolation PERMISSIVE ALL', 9], ['tenant_isolation_insert PERMISSIVE INSERT', 9],
        ]);
        const rights = await prisma.$queryRawUnsafe<Array<{ t: string; p: string }>>(
            `SELECT t, string_agg(p, ',' ORDER BY p) AS p FROM unnest($1::text[]) t, unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE']) p
              WHERE has_table_privilege('app_user', format('public.%I', t), p) GROUP BY t`, [...TABLES],
        );
        expect(Object.fromEntries(rights.map((r) => [r.t, r.p]))).toEqual(Object.fromEntries(TABLES.map((t) => [t, 'INSERT,SELECT'])));
        // What may move, and nothing that says who earns what, on which account.
        const columns = await prisma.$queryRawUnsafe<Array<{ t: string; c: string[] }>>(
            `SELECT table_name AS t, array_agg(column_name::text ORDER BY column_name) AS c FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = ANY($1) AND has_column_privilege('app_user', format('public.%I', table_name), column_name, 'UPDATE') GROUP BY 1`, [...TABLES],
        );
        expect(columns.map((c) => c.t).sort()).toEqual([...MOVING].sort());
        for (const { t, c } of columns) {
            // The note of a step is written with that step.
            const withheld = [...(ENCRYPTED_FIELDS[t] ?? []).filter((name) => name !== 'specialistNote'), 'tenantId', 'id'];
            expect([t, c.filter((name) => withheld.includes(name))]).toEqual([t, []]);
            expect([t, c.includes('version')]).toEqual([t, true]);
        }
        const targets = await prisma.$queryRawUnsafe<Array<{ t: string }>>(`SELECT DISTINCT confrelid::regclass::text AS t FROM pg_constraint WHERE contype = 'f' AND conrelid = ${inOurs}`, [...TABLES]);
        const allowed = [...TABLES, 'Tenant', 'ErpBook', 'ErpEmployment', 'ErpJournal'].map((t) => `"${t}"`);
        expect(targets.map((k) => k.t).filter((t) => !allowed.includes(t))).toEqual([]);
        const sources = await prisma.$queryRawUnsafe<Array<{ t: string }>>(`SELECT DISTINCT conrelid::regclass::text AS t FROM pg_constraint WHERE contype = 'f' AND confrelid = ${inOurs}`, [...TABLES]);
        expect(sources.map((k) => k.t).filter((t) => !TABLES.map((x) => `"${x}"`).includes(t))).toEqual([]);
    });
});
