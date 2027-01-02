/**
 * A workspace that can run payroll (Inflect Business P23): one book with its
 * accounts, the reviewed rules, the employer's approved values, and synthetic
 * people whose months are worked, approved shift by shift and then as a month,
 * through the same usecases a person uses.
 */
import { randomUUID } from 'crypto';
import { Role, type ErpAccountNature, type PrismaClient } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { approveTimeMonth, getTimeMonth } from '@/app-layer/usecases/erp/hr/months';
import { recordErpPayTerms } from '@/app-layer/usecases/erp/hr/payroll/pay-terms';
import { setErpPayrollPostingMap } from '@/app-layer/usecases/erp/hr/payroll/posting-maps';
import { decideErpPayrollProfile, proposeErpPayrollProfile } from '@/app-layer/usecases/erp/hr/payroll/profiles';
import { listErpPayrollRulesets, reviewErpPayrollRuleset } from '@/app-layer/usecases/erp/hr/payroll/rule-reviews';
import { approveErpPayRun, submitErpPayRun, type ApprovePayRunInput } from '@/app-layer/usecases/erp/hr/payroll/run-decisions';
import { postErpPayRun } from '@/app-layer/usecases/erp/hr/payroll/run-posting';
import type { PayRunReceipt } from '@/app-layer/usecases/erp/hr/payroll/run-records';
import { prepareErpPayRun } from '@/app-layer/usecases/erp/hr/payroll/runs';
import { hashForLookup } from '@/lib/security/encryption';
import { PAYROLL_POSTING_ROLES, type PayrollPostingRole } from '@/lib/erp/payroll/posting';
import { eachDay, isoWeekDay } from '@/lib/erp/hr/contracts';
import { asDate, openHrWorkspace, type HrWorkspace } from './erp-hr-fixtures';

/** The account code each part of payroll posts to. */
export const PAYROLL_CODES: Readonly<Record<PayrollPostingRole, string>> = {
    WAGES_EXPENSE: '604', EMPLOYER_CONTRIBUTIONS_EXPENSE: '605', NET_PAY: '421', INCOME_TAX: '454', STATE_INSURANCE: '455',
    SUPPLEMENTARY_PENSION: '456', PROFESSIONAL_PENSION: '457', HEALTH_INSURANCE: '458', NET_DEDUCTIONS: '499', VOUCHER_TAX: '459',
};
export const BANK_CODE = '503';
/** A valid synthetic account number: Bulgaria's published example. */
export const IBAN = 'BG80BNBG96611020345678';

export interface PaidPerson { readonly id: string; readonly name: string; readonly employeeId: string }

export interface PersonOptions {
    readonly startOn?: string;
    readonly accountUserId?: string;
    /** Left out, the person has no pay terms and needs a specialist. */
    readonly terms?: boolean;
    readonly iban?: string | null;
}

export interface PayrollShop {
    readonly ws: HrWorkspace;
    /** Prepares, submits, posts. */
    readonly preparer: RequestContext;
    /** Approves; keeps the accounts too. */
    readonly approver: RequestContext;
    readonly approverId: string;
    /** Records time; holds no pay key. */
    readonly hr: RequestContext;
    person(name: string, options?: PersonOptions): Promise<PaidPerson>;
    terms(employmentId: string): Promise<void>;
    bank(person: PaidPerson, iban: string | null): Promise<void>;
    /** Work every weekday of a month but these, and have it approved. */
    work(people: readonly PaidPerson[], periodCode: string, except?: readonly string[]): Promise<void>;
    approveMonth(periodCode: string): Promise<void>;
    prepare(periodCode: string, commandId?: string): Promise<PayRunReceipt>;
    /** Submit and approve a prepared run. */
    decide(run: PayRunReceipt, more?: Partial<ApprovePayRunInput>): Promise<PayRunReceipt>;
    /** Prepare, submit, approve and post a month. */
    pay(periodCode: string): Promise<{ readonly runId: string; readonly journalId: string }>;
    close(): Promise<void>;
}

export const monthDays = (periodCode: string): string[] => {
    const [year, month] = periodCode.split('-').map(Number);
    return eachDay(`${periodCode}-01`, new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10));
};
export const weekDays = (periodCode: string): string[] => monthDays(periodCode).filter((d) => isoWeekDay(d) <= 5);

export async function openPayrollShop(prisma: PrismaClient, label: string, periods: readonly string[] = ['2026-07', '2026-08', '2026-09', '2026-10']): Promise<PayrollShop> {
    const ws = await openHrWorkspace(prisma, label);
    const { tenantId, bookId } = ws;
    const pay: Array<'erp.payroll_view' | 'erp.medical_view'> = ['erp.payroll_view', 'erp.medical_view'];
    const preparer = await ws.ctxOf(await ws.addMember('preparer', Role.OWNER, pay));
    const approverId = await ws.addMember('approver', Role.ADMIN, pay);
    const approver = await ws.ctxOf(approverId);
    const hr = await ws.ctxOf(await ws.addMember('hr', Role.ADMIN));
    const owner = preparer.userId as string;
    /** The employer's values and everybody's terms are in force from July, or from an earlier month asked for. */
    const from = periods[0] < '2026-07' ? periods[0] : '2026-07';

    const nature = (role: PayrollPostingRole): ErpAccountNature => (role.endsWith('EXPENSE') ? 'DEBIT' : 'CREDIT');
    const accounts = {} as Record<PayrollPostingRole, string>;
    for (const role of PAYROLL_POSTING_ROLES) {
        const made = await prisma.erpAccount.create({
            data: {
                tenantId, bookId, code: PAYROLL_CODES[role], label: `Synthetic ${role}`, nature: nature(role), kind: 'POSTING',
                controlKind: role.endsWith('EXPENSE') ? 'NONE' : 'PAYROLL', effectiveFrom: asDate('2026-01-01'),
            },
        });
        accounts[role] = made.id;
    }
    await prisma.erpAccount.create({
        data: { tenantId, bookId, code: BANK_CODE, label: 'Synthetic bank', nature: 'DEBIT', kind: 'POSTING', effectiveFrom: asDate('2026-01-01') },
    });
    for (const periodCode of periods) {
        const days = monthDays(periodCode);
        await prisma.erpFiscalPeriod.create({
            data: { tenantId, bookId, periodCode, startsOn: asDate(days[0]), endsOn: asDate(days[days.length - 1]), currency: 'EUR' },
        });
    }
    await setErpPayrollPostingMap(preparer, bookId, { expectedMapNumber: 0, accounts });
    for (const r of (await listErpPayrollRulesets(approver, bookId)).rulesets) {
        await reviewErpPayrollRuleset(approver, bookId, {
            rulesetCode: r.rules.code, rulesetHash: r.rulesetHash, verdict: 'APPROVED', evidenceReference: 'SYN-REVIEW',
        });
    }
    const profile = await proposeErpPayrollProfile(preparer, bookId, {
        effectiveFrom: from, economicActivityCode: '6920', workAccidentBp: 40, occupationFloors: { '2': '1200.00' },
        overtimeBp: 5_000, holidayBp: 10_000, nightPerHourMilli: 100_000, sourceReference: 'SYN-PROFILE', commandId: randomUUID(),
    });
    await decideErpPayrollProfile(approver, profile.id, { expectedVersion: 1, decision: 'APPROVED' });

    const shop: PayrollShop = {
        ws, preparer, approver, approverId, hr,
        async person(name, { startOn = '2026-07-01', accountUserId, terms = true, iban = IBAN } = {}) {
            const employeeId = await ws.addEmployee(name);
            const made = { id: (await ws.employ({ employeeId, startOn, accountUserId })).id, name, employeeId };
            if (terms) await shop.terms(made.id);
            await shop.bank(made, iban);
            return made;
        },
        async terms(employmentId) {
            await recordErpPayTerms(preparer, employmentId, {
                effectiveFrom: from, workerKind: 'STANDARD', labourCategory: 'III', pensionCohort: 'BORN_FROM_1960', sourceReference: 'SYN-TERMS',
                expectedNumber: 0,
            });
        },
        async bank(person, bankIban) {
            const had = await prisma.erpEmployeeStatutoryRecord.findFirst({ where: { tenantId, employeeId: person.employeeId }, select: { id: true, version: true } });
            if (had) {
                await prisma.erpEmployeeStatutoryRecord.update({ where: { id: had.id }, data: { bankIban, version: had.version + 1 } });
                return;
            }
            const personalIdentifier = `SYN${randomUUID().slice(0, 7)}`;
            await prisma.erpEmployeeStatutoryRecord.create({
                data: {
                    tenantId, employeeId: person.employeeId, statutoryName: person.name, identifierKind: 'EGN', personalIdentifier,
                    personalIdentifierHash: hashForLookup(`${tenantId}:${personalIdentifier}`), bankIban, createdByUserId: owner, updatedByUserId: owner,
                },
            });
        },
        async work(people, periodCode, except = []) {
            const days = weekDays(periodCode).filter((d) => !except.includes(d));
            await prisma.erpShift.createMany({
                data: people.flatMap((p) => days.map((day) => ({
                    tenantId, employmentId: p.id, shiftKind: 'WORKED' as const, workedOn: asDate(day), startsAt: new Date(`${day}T06:00:00Z`),
                    endsAt: new Date(`${day}T15:00:00Z`), breakMinutes: 60, recordedByUserId: hr.userId as string,
                }))),
            });
            await prisma.erpShift.updateMany({
                where: { tenantId, shiftStatus: 'RECORDED', employmentId: { in: people.map((p) => p.id) } },
                data: { shiftStatus: 'APPROVED', approvedByUserId: owner, approvedAt: new Date(), version: { increment: 1 } },
            });
        },
        async approveMonth(periodCode) {
            const m = await getTimeMonth(preparer, periodCode, { bookId });
            await approveTimeMonth(preparer, periodCode, { bookId, expectedRevision: m.revision, contentHash: m.contentHash as string });
        },
        prepare: (periodCode, commandId = randomUUID()) => {
            const days = monthDays(periodCode);
            const last = days[days.length - 1];
            return prepareErpPayRun(preparer, { bookId, periodCode, paymentOn: last, withholdingOn: last, commandId });
        },
        async decide(run, more = {}) {
            const submitted = await submitErpPayRun(preparer, run.id, { expectedVersion: run.version });
            return approveErpPayRun(approver, run.id, { expectedVersion: submitted.version, resultsHash: submitted.resultsHash, ...more });
        },
        async pay(periodCode) {
            const run = await shop.decide(await shop.prepare(periodCode), { acknowledgeSmallGroup: true, acknowledgeIsolated: true });
            const posted = await postErpPayRun(preparer, run.id);
            return { runId: run.id, journalId: posted.journalId as string };
        },
        async close() {
            const mine = { where: { tenantId } };
            await prisma.erpPayRun.deleteMany({ where: { tenantId, runKind: 'DELTA' } });
            await prisma.erpPayRun.deleteMany(mine);
            await prisma.erpSourceEvent.deleteMany(mine);
            await prisma.erpJournalLine.deleteMany(mine);
            await prisma.erpJournal.deleteMany(mine);
            await prisma.erpPayrollPostingMap.deleteMany(mine);
            await prisma.erpAccount.deleteMany(mine);
            await ws.cleanup();
        },
    };
    return shop;
}

/** Which of these amounts a text holds, as cents or as decimal text. Whole numbers only: an id or a hash may hold any digits. */
export const amountsIn = (text: string, minor: readonly number[]): string[] =>
    [...new Set(minor.flatMap((n) => [String(n), (n / 100).toFixed(2)]))].filter((said) => new RegExp(`(?<![0-9A-Za-z.])${said.replace('.', '\\.')}(?![0-9A-Za-z])`).test(text));

/** The reason a refusal carries, or `accepted`. */
export async function reasonOf(act: Promise<unknown>): Promise<string> {
    try {
        await act;
    } catch (err) {
        return (err as { details?: { reason?: string } }).details?.reason ?? `no reason: ${(err as Error).message}`;
    }
    return 'accepted';
}
