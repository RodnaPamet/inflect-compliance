/**
 * ERP PAYROLL'S SET-UP (Inflect Business P23), against the real database: the
 * reviewed rules, the employer's values, the posting accounts, and what
 * payroll keeps about one person.
 *
 * Each act asks for its role key AND the payroll key a person is given by
 * name; nobody decides what they proposed or records their own pay; a repeat
 * changes nothing and a stale page is refused; no amount reaches the audit
 * trail.
 */
import { randomUUID } from 'crypto';
import { Prisma, Role, type PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { asDate, openHrWorkspace, todayPlus, type HrWorkspace } from '../helpers/erp-hr-fixtures';
import type { RequestContext } from '@/app-layer/types';
import { addErpPayComponent, componentsInForceInTx, endErpPayComponent, listErpPayComponents, type PayComponentInput } from '@/app-layer/usecases/erp/hr/payroll/components';
import { listErpPayTerms, payTermsInForceInTx, recordErpPayTerms, type PayTermsInput } from '@/app-layer/usecases/erp/hr/payroll/pay-terms';
import { postingMapInTx, readErpPayrollPostingMap, setErpPayrollPostingMap } from '@/app-layer/usecases/erp/hr/payroll/posting-maps';
import {
    decideErpPayrollProfile, listErpPayrollProfiles, profileInForceInTx, proposeErpPayrollProfile, type EmployerProfileInput,
} from '@/app-layer/usecases/erp/hr/payroll/profiles';
import { listErpReliefStatements, recordErpReliefStatement, reliefsInForceInTx, type ReliefStatementInput } from '@/app-layer/usecases/erp/hr/payroll/reliefs';
import { approvingReviewInTx, listErpPayrollRulesets, reviewErpPayrollRuleset } from '@/app-layer/usecases/erp/hr/payroll/rule-reviews';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { PAYROLL_POSTING_ROLES, type PayrollPostingRole } from '@/lib/erp/payroll/posting';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(240_000);

let ws: HrWorkspace;
let other: HrWorkspace;
let off: HrWorkspace;
let preparer: RequestContext;
let approver: RequestContext;
/** An OWNER nobody gave the payroll key to. */
let owner: RequestContext;
/** Reads employment records and pay, with neither payroll role. */
let reader: RequestContext;
let stranger: RequestContext;
let withoutErp: RequestContext;
let employmentId: string;

beforeAll(async () => {
    ws = await openHrWorkspace(prisma, 'pay-setup');
    other = await openHrWorkspace(prisma, 'pay-setup-b');
    off = await openHrWorkspace(prisma, 'pay-setup-off', { erpOff: true });
    preparer = await ws.ctxOf(await ws.addMember('preparer', Role.OWNER, ['erp.payroll_view']));
    approver = await ws.ctxOf(await ws.addMember('approver', Role.ADMIN, ['erp.payroll_view']));
    owner = await ws.ctxOf(await ws.addMember('owner', Role.OWNER));
    reader = await ws.ctxOf(await ws.addMember('reader', Role.OWNER, ['erp.payroll_view']));
    const { erp_hr: hr } = reader.appPermissions;
    reader = { ...reader, appPermissions: { ...reader.appPermissions, erp_hr: { ...hr, payroll_prepare: false, payroll_approve: false } } };
    stranger = await other.ctxOf(await other.addMember('stranger', Role.OWNER, ['erp.payroll_view']));
    withoutErp = await off.ctxOf(await off.addMember('off', Role.OWNER, ['erp.payroll_view']));
    employmentId = (await ws.employ({ employeeId: await ws.addEmployee('Synthetic Paid'), startOn: todayPlus(-40) })).id;
});
afterAll(async () => {
    await ws.cleanup();
    await other.cleanup();
    await off.cleanup();
    await prisma.$disconnect();
});

interface Refusal { readonly status?: number; readonly details?: { reason?: string; [k: string]: unknown }; readonly message: string }
async function refusal(act: Promise<unknown>): Promise<Refusal> {
    try {
        await act;
    } catch (err) {
        return err as Refusal;
    }
    return { message: 'accepted', details: { reason: 'accepted' } };
}
const reasonOf = async (act: Promise<unknown>) => {
    const r = await refusal(act);
    return r.details?.reason ?? r.message;
};
const inTx = <T>(read: (db: PrismaTx) => Promise<T>) => runInTenantContext(preparer, read);

const profile = (over: Partial<EmployerProfileInput> = {}): EmployerProfileInput => ({
    effectiveFrom: '2026-08', economicActivityCode: '6920', workAccidentBp: 40, occupationFloors: { '2': '1200.00', '4': '720.5' },
    overtimeBp: 5_000, holidayBp: 10_000, nightPerHourMilli: 100_000, sourceReference: 'SYN-PROFILE-1', commandId: randomUUID(), ...over,
});
const terms = (over: Partial<PayTermsInput> = {}): PayTermsInput => ({
    effectiveFrom: '2026-08', workerKind: 'STANDARD', labourCategory: 'III', pensionCohort: 'BORN_FROM_1960', sourceReference: 'SYN-TERMS-1',
    expectedNumber: 0, ...over,
});
const component = (over: Partial<PayComponentInput> = {}): PayComponentInput => ({
    componentKind: 'PERMANENT_ALLOWANCE', label: 'Synthetic allowance', amount: '123.4', fromPeriod: '2026-08', sourceReference: 'SYN-COMP-1',
    commandId: randomUUID(), ...over,
});
const reliefs = (over: Partial<ReliefStatementInput> = {}): ReliefStatementInput => ({
    effectiveFrom: '2027-01', children: [{ bornOn: '2015-03-09', disabled: false }], reducedCapacity: null, sourceReference: 'SYN-RELIEFS-1', expectedNumber: 0, ...over,
});
const newEmployment = async (name: string) => (await ws.employ({ employeeId: await ws.addEmployee(name), startOn: todayPlus(-40) })).id;

let accountSeq = 0;
const account = async (w: HrWorkspace, over: Partial<Prisma.ErpAccountUncheckedCreateInput> = {}) =>
    (await prisma.erpAccount.create({
        data: {
            tenantId: w.tenantId, bookId: w.bookId, code: `4${String((accountSeq += 1)).padStart(4, '0')}`, label: 'Synthetic', nature: 'CREDIT', kind: 'POSTING',
            effectiveFrom: asDate('2026-01-01'), ...over,
        },
    })).id;
const everyRole = (accountId: string) => Object.fromEntries(PAYROLL_POSTING_ROLES.map((r) => [r, accountId])) as Record<PayrollPostingRole, string>;

describe('who', () => {
    /** Every act, asked of one book and one employment. */
    const acts = (ctx: RequestContext, bookId: string, employment: string) => ({
        reads: {
            rules: () => listErpPayrollRulesets(ctx, bookId),
            profiles: () => listErpPayrollProfiles(ctx, bookId),
            map: () => readErpPayrollPostingMap(ctx, bookId),
            terms: () => listErpPayTerms(ctx, employment),
            components: () => listErpPayComponents(ctx, employment),
            reliefs: () => listErpReliefStatements(ctx, employment),
        },
        writes: {
            propose: () => proposeErpPayrollProfile(ctx, bookId, profile()),
            setMap: () => setErpPayrollPostingMap(ctx, bookId, { expectedMapNumber: 0, accounts: everyRole('no-account') }),
            recordTerms: () => recordErpPayTerms(ctx, employment, terms()),
            addComponent: () => addErpPayComponent(ctx, employment, component()),
            recordReliefs: () => recordErpReliefStatement(ctx, employment, reliefs()),
            endComponent: () => endErpPayComponent(ctx, employment, 'no-component', { expectedVersion: 1, toPeriod: '2026-08' }),
        },
        decisions: {
            review: async () => reviewErpPayrollRuleset(ctx, bookId, {
                rulesetCode: 'BG-2026-08', rulesetHash: (await listErpPayrollRulesets(approver, ws.bookId)).rulesets[1].rulesetHash,
                verdict: 'APPROVED', evidenceReference: 'SYN-REVIEW',
            }),
            decide: () => decideErpPayrollProfile(ctx, 'no-profile', { expectedVersion: 1, decision: 'APPROVED' }),
        },
    });
    const said = async (of: Record<string, () => Promise<unknown>>) => {
        const out = new Set<string>();
        for (const act of Object.values(of)) out.add(await reasonOf(act()));
        return [...out];
    };
    const wrote = async () => ({
        profiles: await prisma.erpPayrollEmployerProfile.count({ where: { tenantId: ws.tenantId } }),
        maps: await prisma.erpPayrollPostingMap.count({ where: { tenantId: ws.tenantId } }),
        terms: await prisma.erpPayTerms.count({ where: { tenantId: ws.tenantId } }),
        components: await prisma.erpPayComponent.count({ where: { tenantId: ws.tenantId } }),
        reliefs: await prisma.erpReliefStatement.count({ where: { tenantId: ws.tenantId } }),
        reviews: await prisma.erpPayrollRuleReview.count({ where: { tenantId: ws.tenantId } }),
    });

    it('refuses everybody without both keys, and every caller that is not a person', async () => {
        const before = await wrote();
        const all = (ctx: RequestContext) => {
            const a = acts(ctx, ws.bookId, employmentId);
            return { ...a.reads, ...a.writes, ...a.decisions };
        };
        expect(await said(all(owner))).toEqual(['ERP_PAYROLL_VIEW_REQUIRED']);
        expect(await said(all({ ...preparer, apiKeyId: 'key-1' }))).toEqual(['ERP_PERSON_REQUIRED']);
        expect(await said(all({ ...preparer, agentId: 'agent-1' }))).toEqual(['ERP_PERSON_REQUIRED']);
        expect(await said(all({ ...preparer, actorType: 'JOB' }))).toEqual(['ERP_PERSON_REQUIRED']);
        // The payroll key alone, given to somebody whose role reads no employment records, opens nothing.
        const editor = await ws.ctxOf(await ws.addMember('editor', Role.EDITOR, ['erp.payroll_view']));
        expect(await said(acts(editor, ws.bookId, employmentId).reads)).toEqual(['ERP_HR_VIEW_REQUIRED']);
        const byReader = acts(reader, ws.bookId, employmentId);
        expect(await said(byReader.reads)).toEqual(['accepted']);
        expect(await said(byReader.writes)).toEqual(['ERP_HR_PAYROLL_PREPARE_REQUIRED']);
        expect(await said(byReader.decisions)).toEqual(['ERP_HR_PAYROLL_APPROVE_REQUIRED']);
        expect(await prisma.auditLog.count({ where: { tenantId: ws.tenantId, action: 'AUTHZ_DENIED', userId: owner.userId } })).toBe(14);
        expect(await wrote()).toEqual(before);
    });

    it('offers a reader nothing, and tells another workspace nothing', async () => {
        expect((await listErpPayrollRulesets(reader, ws.bookId)).can.review).toBe(false);
        expect((await listErpPayrollProfiles(reader, ws.bookId)).can.propose).toBe(false);
        expect((await readErpPayrollPostingMap(reader, ws.bookId)).can.set).toBe(false);
        expect((await listErpPayTerms(reader, employmentId)).can.record).toBe(false);
        expect((await listErpPayComponents(reader, employmentId)).can.add).toBe(false);
        expect((await listErpReliefStatements(reader, employmentId)).can.record).toBe(false);

        const across = acts(stranger, ws.bookId, employmentId);
        for (const [name, act] of Object.entries({ ...across.reads, ...across.writes, ...across.decisions })) {
            expect([name, (await refusal(act())).status]).toEqual([name, 404]);
        }
        const unheld = acts(withoutErp, off.bookId, 'no-employment');
        for (const [name, act] of Object.entries({ ...unheld.reads, ...unheld.writes, ...unheld.decisions })) {
            expect([name, (await refusal(act())).status]).toEqual([name, 404]);
        }
    });
});

describe('the rules', () => {
    it('are approved by their exact content, and the latest review decides', async () => {
        const shown = await listErpPayrollRulesets(approver, ws.bookId);
        const { rules, rulesetHash, latestReview, approved } = shown.rulesets[1];
        expect(rules.sources.length).toBeGreaterThan(10);
        expect([latestReview, approved, shown.can.review]).toEqual([null, false, true]);
        const review = (over: Record<string, unknown> = {}) =>
            reviewErpPayrollRuleset(approver, ws.bookId, { rulesetCode: rules.code, rulesetHash, verdict: 'APPROVED', evidenceReference: 'SYN-LETTER-1', ...over });
        const inForce = () => inTx((db) => approvingReviewInTx(db, ws.tenantId, ws.bookId, rules.code, rulesetHash));

        expect(await reasonOf(review({ rulesetHash: 'f'.repeat(64) }))).toBe('ERP_PAYROLL_RULES_CHANGED');
        expect(await reasonOf(review({ rulesetCode: 'BG-1999-01' }))).toBe('ERP_PAYROLL_RULES_UNKNOWN');
        expect(await reasonOf(review({ evidenceReference: '  ' }))).toBe('ERP_FIELD_INVALID');
        expect(await inForce()).toBeNull();

        expect((await review()).rulesets[1]).toMatchObject({ approved: true, latestReview: { verdict: 'APPROVED', evidenceReference: 'SYN-LETTER-1' } });
        expect((await review()).replayed).toBe(true);
        const named = await inForce();
        expect(named).toMatchObject({ rulesetCode: rules.code, rulesetHash, reviewedByUserId: approver.userId });
        // The other set is untouched, and one hash is never read under another code.
        expect((await listErpPayrollRulesets(approver, ws.bookId)).rulesets[0].latestReview).toBeNull();
        expect(await inTx((db) => approvingReviewInTx(db, ws.tenantId, ws.bookId, 'BG-2026-01', rulesetHash))).toBeNull();

        expect((await review({ verdict: 'REJECTED' })).rulesets[1].approved).toBe(false);
        expect(await inForce()).toBeNull();
        await review({ evidenceReference: 'SYN-LETTER-2' });
        expect((await inForce())?.id).not.toBe(named?.id);
        expect(await prisma.erpPayrollRuleReview.count({ where: { tenantId: ws.tenantId } })).toBe(3);
    });
});

describe('the employer’s values', () => {
    it('are proposed by one person and decided once by another', async () => {
        const input = profile();
        const made = await proposeErpPayrollProfile(preparer, ws.bookId, input);
        expect(made).toMatchObject({ status: 'DRAFT', occupationFloors: { '2': '1200.00', '4': '720.50' }, can: { decide: false }, replayed: false });
        expect(await proposeErpPayrollProfile(preparer, ws.bookId, input)).toMatchObject({ id: made.id, replayed: true });
        expect(await reasonOf(proposeErpPayrollProfile(preparer, ws.bookId, { ...input, workAccidentBp: 50 }))).toBe('ERP_HR_COMMAND_REUSED');
        expect(await reasonOf(proposeErpPayrollProfile(approver, ws.bookId, input))).toBe('ERP_HR_COMMAND_REUSED');
        expect(await inTx((db) => profileInForceInTx(db, ws.tenantId, ws.bookId, '2026-08'))).toBeNull();

        const approve = { expectedVersion: 1, decision: 'APPROVED' as const };
        expect(await reasonOf(decideErpPayrollProfile(preparer, made.id, approve))).toBe('ERP_PAYROLL_SELF_APPROVAL');
        expect(await prisma.auditLog.count({ where: { tenantId: ws.tenantId, action: 'AUTHZ_DENIED', entityId: made.id } })).toBe(1);
        expect((await listErpPayrollProfiles(approver, ws.bookId)).profiles[0].can.decide).toBe(true);
        expect(await decideErpPayrollProfile(approver, made.id, approve)).toMatchObject({ status: 'APPROVED', version: 2, replayed: false, can: { decide: false } });
        expect((await decideErpPayrollProfile(approver, made.id, approve)).replayed).toBe(true);
        const late = await refusal(decideErpPayrollProfile(approver, made.id, { expectedVersion: 1, decision: 'REJECTED' }));
        expect([late.status, late.details?.reason]).toEqual([409, 'ERP_STALE_VERSION']);

        expect(await inTx((db) => profileInForceInTx(db, ws.tenantId, ws.bookId, '2026-07'))).toBeNull();
        expect(await inTx((db) => profileInForceInTx(db, ws.tenantId, ws.bookId, '2026-09'))).toMatchObject({
            id: made.id, contentHash: made.contentHash, profile: { economicActivityCode: '6920', occupationFloorsMinor: { '2': 120_000, '4': 72_050 }, nightPerHourMilli: 100_000 },
        });
    });

    it('that start later or were numbered later come first, and a rejected one never', async () => {
        const approved = async (over: Partial<EmployerProfileInput>, decision: 'APPROVED' | 'REJECTED' = 'APPROVED') => {
            const p = await proposeErpPayrollProfile(preparer, ws.bookId, profile(over));
            return (await decideErpPayrollProfile(approver, p.id, { expectedVersion: 1, decision })).id;
        };
        const october = await approved({ effectiveFrom: '2026-10' });
        const correctedAugust = await approved({ workAccidentBp: 60 });
        await approved({ effectiveFrom: '2026-09' }, 'REJECTED');
        const inForce = async (month: string) => (await inTx((db) => profileInForceInTx(db, ws.tenantId, ws.bookId, month)))?.id;
        expect([await inForce('2026-08'), await inForce('2026-09'), await inForce('2026-11')]).toEqual([correctedAugust, correctedAugust, october]);
    });

    it('keep the rules of the month they start in', async () => {
        const problems = async (over: Partial<EmployerProfileInput>) => (await refusal(proposeErpPayrollProfile(preparer, ws.bookId, profile(over)))).details?.problems;
        expect(await problems({ nightPerHourMilli: 93_029 })).toEqual(['NIGHT_BELOW_MINIMUM']);
        expect(await problems({ workAccidentBp: 111, occupationFloors: { '2': '620.19' } })).toEqual(['WORK_ACCIDENT_RATE_OUT_OF_RANGE', 'FLOOR_BELOW_MINIMUM_WAGE']);
        // The amount the law gives group 2 of this activity: 826 from August.
        expect(await problems({ occupationFloors: { '2': '825.99' } })).toEqual(['FLOOR_BELOW_PUBLISHED']);
        // The ceiling moved in August.
        expect(await problems({ effectiveFrom: '2026-07', occupationFloors: { '1': '2200.00' } })).toEqual(['FLOOR_ABOVE_MAXIMUM_BASE']);
        expect(await problems({ occupationFloors: { '1': '2200.00' } })).toBeUndefined();
        expect(await reasonOf(proposeErpPayrollProfile(preparer, ws.bookId, profile({ effectiveFrom: '2028-01' })))).toBe('ERP_PAYROLL_NO_RULES');
        expect(await reasonOf(proposeErpPayrollProfile(preparer, ws.bookId, profile({ occupationFloors: { '1': '1e3' } })))).toBe('ERP_FIELD_INVALID');
    });

    it('proposed at once by two people are numbered in order', async () => {
        const made = await Promise.all([preparer, approver].map((ctx) => proposeErpPayrollProfile(ctx, ws.bookId, profile({ effectiveFrom: '2026-12' }))));
        expect(Math.abs(made[0].profileNumber - made[1].profileNumber)).toBe(1);
    });
});

describe('the posting accounts', () => {
    it('are chosen from the book, kept as numbered maps, and flagged when restricted', async () => {
        const [plain, payroll, closed] = [await account(ws), await account(ws, { controlKind: 'PAYROLL' }), await account(ws, { restricted: true })];
        const set = (accounts: Record<PayrollPostingRole, string>, expectedMapNumber = 0, ctx = preparer) =>
            setErpPayrollPostingMap(ctx, ws.bookId, { expectedMapNumber, accounts });
        expect(await readErpPayrollPostingMap(preparer, ws.bookId)).toMatchObject({ mapNumber: 0, accounts: null, can: { set: true } });
        expect(await inTx((db) => postingMapInTx(db, ws.tenantId, ws.bookId))).toBeNull();

        const withAccount = async (accountId: string) => {
            const r = await refusal(set({ ...everyRole(plain), INCOME_TAX: accountId }));
            return [r.details?.reason, r.details?.field, r.details?.refusal];
        };
        const role = 'ERP_POSTING_ACCOUNT_ROLE';
        const field = 'accounts.INCOME_TAX';
        expect(await withAccount(await account(other))).toEqual(['ERP_ACCOUNT_UNKNOWN', field, undefined]);
        expect(await withAccount(await account(ws, { kind: 'PARENT' }))).toEqual([role, field, 'NOT_POSTING']);
        expect(await withAccount(await account(ws, { controlKind: 'VAT' }))).toEqual([role, field, 'OTHER_SUBLEDGER']);
        expect(await withAccount(await account(ws, { effectiveTo: asDate('2026-06-30') }))).toEqual([role, field, 'CLOSED']);
        expect(await withAccount(await account(ws, { currency: 'USD' }))).toEqual([role, field, 'CURRENCY']);
        expect(await withAccount(await account(ws, { requiredDimensions: ['COST_CENTER'] }))).toEqual([role, field, 'NEEDS_DIMENSION']);
        expect(await withAccount('')).toEqual(['ERP_FIELD_INVALID', field, undefined]);

        const chosen = { ...everyRole(plain), NET_PAY: payroll };
        expect(await set(chosen)).toMatchObject({ mapNumber: 1, restricted: false, replayed: false });
        expect(await set(chosen)).toMatchObject({ mapNumber: 1, replayed: true });
        const withRestricted = { ...chosen, HEALTH_INSURANCE: closed };
        expect(await reasonOf(set(withRestricted))).toBe('ERP_STALE_VERSION');
        const second = await set(withRestricted, 1);
        expect(second).toMatchObject({ mapNumber: 2, restricted: true });
        expect(second.accounts?.HEALTH_INSURANCE.restricted).toBe(true);
        expect(await inTx((db) => postingMapInTx(db, ws.tenantId, ws.bookId))).toMatchObject({
            mapNumber: 2, netPayAccountId: payroll, healthInsuranceAccountId: closed, restricted: true, accounts: { NET_PAY: { accountId: payroll } },
        });
    });

    it('of a map set before 2027 have none for the tax on food vouchers, and the next map names one', async () => {
        const plain = await account(other);
        const theirs = await other.ctxOf(await other.addMember('accountant', Role.OWNER, ['erp.payroll_view']));
        await prisma.erpPayrollPostingMap.create({
            data: {
                tenantId: other.tenantId, bookId: other.bookId, mapNumber: 1, wagesExpenseAccountId: plain, contributionsExpenseAccountId: plain, netPayAccountId: plain,
                incomeTaxAccountId: plain, stateInsuranceAccountId: plain, supplementaryPensionAccountId: plain, professionalPensionAccountId: plain,
                healthInsuranceAccountId: plain, netDeductionsAccountId: plain, preparedByUserId: theirs.userId as string,
            },
        });
        expect(await readErpPayrollPostingMap(theirs, other.bookId)).toMatchObject({ mapNumber: 1, accounts: { VOUCHER_TAX: null, NET_PAY: { accountId: plain } } });
        const set = (accounts: Record<PayrollPostingRole, string>) => setErpPayrollPostingMap(theirs, other.bookId, { expectedMapNumber: 1, accounts });
        expect((await refusal(set({ ...everyRole(plain), VOUCHER_TAX: '' }))).details?.field).toBe('accounts.VOUCHER_TAX');
        expect(await set(everyRole(plain))).toMatchObject({ mapNumber: 2, replayed: false, accounts: { VOUCHER_TAX: { accountId: plain } } });
    });

    it('need the accounting key as well', async () => {
        const { appPermissions } = preparer;
        const payrollOnly = { ...preparer, appPermissions: { ...appPermissions, erp_accounting: { ...appPermissions.erp_accounting, accounting_manage: false } } };
        expect((await readErpPayrollPostingMap(payrollOnly, ws.bookId)).can.set).toBe(false);
        expect(await reasonOf(setErpPayrollPostingMap(payrollOnly, ws.bookId, { expectedMapNumber: 2, accounts: everyRole('any') }))).toBe('ERP_ACCOUNTING_MANAGE_REQUIRED');
    });
});

describe('one person’s payroll details', () => {
    it('are never changed by that person', async () => {
        const self = await ws.ctxOf(await ws.addMember('self', Role.OWNER, ['erp.payroll_view']));
        const mine = await ws.employ({ employeeId: await ws.addEmployee('Synthetic Self'), startOn: todayPlus(-40), accountUserId: self.userId as string });
        const added = await addErpPayComponent(preparer, mine.id, component());
        expect(await reasonOf(recordErpPayTerms(self, mine.id, terms()))).toBe('ERP_HR_OWN_RECORD');
        expect(await reasonOf(addErpPayComponent(self, mine.id, component()))).toBe('ERP_HR_OWN_RECORD');
        expect(await reasonOf(recordErpReliefStatement(self, mine.id, reliefs()))).toBe('ERP_HR_OWN_RECORD');
        expect((await listErpReliefStatements(self, mine.id)).can.record).toBe(false);
        expect(await reasonOf(endErpPayComponent(self, mine.id, added.id, { expectedVersion: 1, toPeriod: '2026-08' }))).toBe('ERP_HR_OWN_RECORD');
        // Naming a colleague's employment around their own component finds nothing.
        expect(await reasonOf(endErpPayComponent(self, employmentId, added.id, { expectedVersion: 1, toPeriod: '2026-08' }))).toBe('ERP_HR_NOT_FOUND');
        const seen = await listErpPayComponents(self, mine.id);
        expect([seen.can.add, seen.components.map((c) => c.can.end)]).toEqual([false, [false]]);
        expect((await listErpPayTerms(self, mine.id)).can.record).toBe(false);
        expect(await prisma.erpPayTerms.count({ where: { employmentId: mine.id } })).toBe(0);
    });

    it('say which tax reliefs they stated, by month, and keep no birth day outside the statement', async () => {
        const id = await newEmployment('Synthetic Parent');
        const record = (over: Partial<ReliefStatementInput> = {}, ctx = preparer) => recordErpReliefStatement(ctx, id, reliefs(over));
        const inForce = async (month: string) => (await inTx((db) => reliefsInForceInTx(db, ws.tenantId, [id], month))).get(id)?.facts ?? null;
        expect(await record()).toMatchObject({ latestNumber: 1, replayed: false, can: { record: true }, statements: [{ children: [{ bornOn: '2015-03-09', disabled: false }], replaced: false }] });
        expect(await record()).toMatchObject({ latestNumber: 1, replayed: true });
        // A page that did not see the first statement is told its number, and nothing of what it says.
        const stale = await refusal(record({ children: [] }));
        expect([stale.details?.reason, stale.details?.latest]).toEqual(['ERP_STALE_VERSION', { latestNumber: 1 }]);
        expect(JSON.stringify([stale.message, stale.details])).not.toContain('2015');

        const corrected = await record({ children: [{ bornOn: '2016-03-09', disabled: true }], expectedNumber: 1 }, approver);
        expect(corrected.statements.map((x) => [x.statementNumber, x.replaced])).toEqual([[2, false], [1, true]]);
        await record({ effectiveFrom: '2027-04', children: [], reducedCapacity: { throughPeriod: '2027-06' }, expectedNumber: 2 });
        expect([await inForce('2026-12'), await inForce('2027-01'), await inForce('2027-03'), await inForce('2027-04')]).toEqual([
            null, { children: [{ bornOn: '2016-03-09', disabled: true }], reducedCapacity: null }, { children: [{ bornOn: '2016-03-09', disabled: true }], reducedCapacity: null },
            { children: [], reducedCapacity: { throughPeriod: '2027-06' } },
        ]);

        const next = { expectedNumber: 3 };
        expect(await reasonOf(record({ ...next, effectiveFrom: '2026-12' }))).toBe('ERP_PAYROLL_NO_RELIEFS_THEN');
        expect(await reasonOf(record({ ...next, children: [{ bornOn: '2099-01-01', disabled: false }] }))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(record({ ...next, children: [{ bornOn: '2015-02-30', disabled: false }] }))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(record({ ...next, effectiveFrom: '2027-07', reducedCapacity: { throughPeriod: '2027-06' } }))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(record({ ...next, children: Array.from({ length: 16 }, () => ({ bornOn: '2015-03-09', disabled: false })) }))).toBe('ERP_FIELD_INVALID');

        // The statement is sealed in the row, and the trail says that it changed and who read it.
        const stored = await prisma.$queryRaw<{ reliefFacts: string }[]>`SELECT "reliefFacts" FROM "ErpReliefStatement" WHERE "employmentId" = ${id}`;
        expect(stored).toHaveLength(3);
        expect(stored.every((x) => /^v[12]:/.test(x.reliefFacts))).toBe(true);
        await listErpReliefStatements(reader, id);
        const trail = await prisma.auditLog.findMany({ where: { tenantId: ws.tenantId, createdAt: { gte: new Date(Date.now() - 600_000) } }, select: { action: true, entityId: true, userId: true, details: true, detailsJson: true, diffJson: true } });
        expect(trail.filter((a) => a.action === 'ERP_PAY_RELIEFS_STATED' && a.entityId === id)).toHaveLength(3);
        expect(trail.some((a) => a.action === 'ERP_PAY_READ' && a.entityId === id && a.userId === reader.userId)).toBe(true);
        expect(JSON.stringify(trail)).not.toMatch(/201[56]-03-09|bornOn|disabled|throughPeriod/);
    });

    it('say how they are insured, by month, the latest number deciding', async () => {
        const id = await newEmployment('Synthetic Insured');
        const second = await newEmployment('Synthetic Second');
        expect(await recordErpPayTerms(preparer, id, terms())).toMatchObject({ latestNumber: 1, replayed: false, can: { record: true } });
        expect(await recordErpPayTerms(preparer, id, terms())).toMatchObject({ latestNumber: 1, replayed: true });
        expect(await reasonOf(recordErpPayTerms(preparer, id, terms({ workerKind: 'PENSIONER' })))).toBe('ERP_STALE_VERSION');
        const corrected = await recordErpPayTerms(approver, id, terms({ workerKind: 'PENSIONER', expectedNumber: 1 }));
        expect(corrected.terms.map((t) => [t.termsNumber, t.replaced])).toEqual([[2, false], [1, true]]);
        await recordErpPayTerms(preparer, id, terms({ effectiveFrom: '2026-10', labourCategory: 'II', expectedNumber: 2 }));
        await recordErpPayTerms(preparer, id, terms({ effectiveFrom: '2026-06', expectedNumber: 3 }));
        await recordErpPayTerms(preparer, second, terms({ effectiveFrom: '2026-07' }));
        expect(await reasonOf(recordErpPayTerms(preparer, id, terms({ effectiveFrom: '2026-13', expectedNumber: 4 })))).toBe('ERP_FIELD_INVALID');

        const numbers = async (month: string) => {
            const found = await inTx((db) => payTermsInForceInTx(db, ws.tenantId, [id, second, employmentId], month));
            return [found.get(id)?.termsNumber, found.get(second)?.termsNumber, found.has(employmentId)];
        };
        expect(await numbers('2026-05')).toEqual([undefined, undefined, false]);
        expect(await numbers('2026-07')).toEqual([4, 1, false]);
        expect(await numbers('2026-09')).toEqual([2, 1, false]);
        expect(await numbers('2026-11')).toEqual([3, 1, false]);
    });

    it('hold components that are added, ended once and never lengthened', async () => {
        const id = await newEmployment('Synthetic Components');
        const input = component({ toPeriod: '2026-11' });
        const made = await addErpPayComponent(preparer, id, input);
        expect(made).toMatchObject({ status: 'ACTIVE', toPeriod: '2026-11', version: 1, replayed: false });
        expect(await addErpPayComponent(preparer, id, { ...input, amount: '123.40' })).toMatchObject({ id: made.id, replayed: true });
        expect(await reasonOf(addErpPayComponent(preparer, id, { ...input, amount: '123.41' }))).toBe('ERP_HR_COMMAND_REUSED');
        expect(await reasonOf(addErpPayComponent(preparer, id, component({ amount: '-1' })))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(addErpPayComponent(preparer, id, component({ toPeriod: '2026-07' })))).toBe('ERP_FIELD_INVALID');

        const amounts = async (month: string) =>
            ((await inTx((db) => componentsInForceInTx(db, ws.tenantId, [id, employmentId], month))).get(id) ?? []).map((c) => [c.componentKind, c.amountMinor]);
        const once = await addErpPayComponent(preparer, id, component({ componentKind: 'BONUS', amount: '50', fromPeriod: '2026-09', toPeriod: '2026-09' }));
        expect(await amounts('2026-07')).toEqual([]);
        expect(await amounts('2026-09')).toEqual([['PERMANENT_ALLOWANCE', 12_340], ['BONUS', 5_000]]);

        const end = (toPeriod: string, expectedVersion = 1, componentId = made.id) => endErpPayComponent(preparer, id, componentId, { expectedVersion, toPeriod });
        expect(await reasonOf(end('2026-12'))).toBe('ERP_PAYROLL_COMPONENT_ENDS_EARLIER');
        expect(await end('2026-09')).toMatchObject({ status: 'ENDED', version: 2, replayed: false });
        expect((await end('2026-09')).replayed).toBe(true);
        expect(await reasonOf(end('2026-08'))).toBe('ERP_STALE_VERSION');
        expect(await reasonOf(end('2026-08', 2))).toBe('ERP_STALE_VERSION');
        // Adding it again by the same command answers what stands, ended since.
        expect(await addErpPayComponent(preparer, id, input)).toMatchObject({ id: made.id, status: 'ENDED', replayed: true });
        // Ended, it still counts up to its last month; withdrawn, for none.
        await end('2026-08', 1, once.id);
        expect(await amounts('2026-09')).toEqual([['PERMANENT_ALLOWANCE', 12_340]]);
        expect(await amounts('2026-10')).toEqual([]);

        const listed = await listErpPayComponents(preparer, id);
        expect(listed.components.map((c) => [c.amount, c.withdrawn, c.can.end])).toEqual([['50.00', true, false], ['123.40', false, false]]);
        expect(listed.truncated).toBe(false);
    });

    it('leave no amount or label in the audit trail, the stored row or a refusal, and each read is recorded', async () => {
        const id = await newEmployment('Synthetic Audited');
        const secret = component({ amount: '4321.09', label: 'Synthetic-Secret-Label' });
        const made = await addErpPayComponent(preparer, id, secret);
        const reused = await refusal(addErpPayComponent(preparer, id, { ...secret, amount: '9876.54' }));
        const stale = await refusal(endErpPayComponent(preparer, id, made.id, { expectedVersion: 7, toPeriod: '2026-08' }));
        expect((await prisma.auditLog.count({ where: { tenantId: ws.tenantId, action: 'ERP_PAY_READ', entityId: id } }))).toBe(0);
        await listErpPayComponents(preparer, id);
        expect((await prisma.auditLog.count({ where: { tenantId: ws.tenantId, action: 'ERP_PAY_READ', entityId: id, userId: preparer.userId } }))).toBe(1);

        const trail = await prisma.auditLog.findMany({ where: { tenantId: ws.tenantId } });
        expect(trail.some((r) => r.action === 'ERP_PAY_COMPONENT_ADDED')).toBe(true);
        const stored = await prisma.$queryRaw`SELECT to_jsonb(c) AS row FROM "ErpPayComponent" c WHERE "id" = ${made.id}`;
        const said = JSON.stringify([trail, stored, reused.message, reused.details, stale.message, stale.details, made]);
        for (const text of ['4321.09', '432109', '9876.54', 'Synthetic-Secret-Label']) expect(said).not.toContain(text);
    });

    it('take no change on a cancelled employment', async () => {
        const e = await ws.employ({ employeeId: await ws.addEmployee('Synthetic Cancelled'), startOn: todayPlus(5), until: 'PREPARING' });
        await prisma.erpEmploymentEvent.updateMany({ where: { employmentId: e.id }, data: { status: 'CANCELLED', version: { increment: 1 } } });
        await prisma.erpEmployment.update({ where: { id: e.id }, data: { status: 'CANCELLED', version: { increment: 1 } } });
        expect(await reasonOf(recordErpPayTerms(preparer, e.id, terms()))).toBe('ERP_HR_EMPLOYMENT_FINISHED');
        expect(await reasonOf(addErpPayComponent(preparer, e.id, component()))).toBe('ERP_HR_EMPLOYMENT_FINISHED');
        expect((await listErpPayTerms(preparer, e.id)).can.record).toBe(false);
    });
});
