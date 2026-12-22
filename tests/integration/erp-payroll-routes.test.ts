/**
 * Who reaches payroll over HTTP (Inflect Business P23), asked of the real
 * route handlers with real contexts: a month paid through them once however
 * often it is asked, a record of another workspace that is not found, and
 * every handler refused to an API key, to somebody without the payroll key
 * (the shared totals and one's own payslips apart), to a stranger and in a
 * workspace without ERP.
 */
import { randomUUID } from 'crypto';
import { Role, type PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { openHrWorkspace, type HrWorkspace } from '../helpers/erp-hr-fixtures';
import { openPayrollShop, type PaidPerson, type PayrollShop } from '../helpers/erp-payroll-fixtures';
import { session } from '../helpers/erp-hr-routes';
import { callPayroll, loadPayrollHandlers, payrollRoute, payrollRouteName, PAYROLL_ROUTES, type PayrollRequest } from '../helpers/erp-payroll-routes';
import { generateApiKey } from '@/lib/auth/api-key-auth';

jest.mock('@/lib/auth', () => ({
    __esModule: true,
    ...jest.requireActual('@/lib/auth'),
    getSessionOrThrow: async () => ({ ...session, email: '', role: 'READER' }),
}));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(270_000);

const JULY = '2026-07';
const OWN = ['GET own-payslips', 'GET own-payslips/[payslipId]'];
let shop: PayrollShop;
let other: PayrollShop;
let off: HrWorkspace;
let person: PaidPerson;
let account = '';
let runId = '';

interface Told { readonly status: number; readonly reason: string | undefined; readonly json: Record<string, unknown> }
async function ask(as: string, at: string, name: string, over: Omit<PayrollRequest, 'slug'> = {}): Promise<Told> {
    Object.assign(session, { userId: as, tenantId: at });
    const res = await callPayroll(payrollRoute(name), { slug: at, ...over });
    const json = (await res.json()) as Record<string, unknown> & { error?: { details?: { reason?: string } } };
    return { status: res.status, reason: json.error?.details?.reason, json };
}
const preparer = () => shop.preparer.userId as string;
const approver = () => shop.approverId;
const mine = (as: string, name: string, over: Omit<PayrollRequest, 'slug'> = {}) => ask(as, shop.ws.tenantId, name, { ids: { runId, employmentId: person.id }, ...over });
const said = (a: Told) => `${a.status} ${a.reason ?? ''}`.trim();

beforeAll(async () => {
    await loadPayrollHandlers();
    shop = await openPayrollShop(prisma, 'pay-http');
    other = await openPayrollShop(prisma, 'pay-http-other');
    off = await openHrWorkspace(prisma, 'pay-http-off', { erpOff: true });
    account = await shop.ws.addMember('worker', Role.READER);
    person = await shop.person('Synthetic Worker', { accountUserId: account });
    await shop.work([person], JULY);
    await shop.approveMonth(JULY);
});
afterAll(async () => {
    await prisma.tenantApiKey.deleteMany({ where: { tenantId: shop.ws.tenantId } });
    await shop.close();
    await other.close();
    await off.cleanup();
    await prisma.$disconnect();
});

it('pays a month once over HTTP, and each act asked again changes nothing', async () => {
    const body = { bookId: shop.ws.bookId, periodCode: JULY, paymentOn: '2026-07-31', withholdingOn: '2026-07-31' };
    const headers = { 'Idempotency-Key': `cmd-${randomUUID()}` };
    expect(said(await mine(preparer(), 'POST runs', { body }))).toBe('400 ERP_COMMAND_ID_REQUIRED');
    const made = await mine(preparer(), 'POST runs', { body, headers });
    const again = await mine(preparer(), 'POST runs', { body, headers });
    expect([made.status, again.status, again.json.id, again.json.replayed]).toEqual([201, 200, made.json.id, true]);
    runId = made.json.id as string;

    const submitted = await mine(preparer(), 'POST runs/[runId]/submit', { body: { expectedVersion: made.json.version } });
    expect(submitted).toMatchObject({ status: 200, json: { status: 'SUBMITTED' } });
    const decision = { expectedVersion: submitted.json.version, resultsHash: submitted.json.resultsHash };
    expect(said(await mine(preparer(), 'POST runs/[runId]/approve', { body: decision }))).toBe('403 ERP_PAYROLL_SAME_PERSON');
    expect((await mine(approver(), 'POST runs/[runId]/approve', { body: decision })).status).toBe(409);
    expect((await mine(approver(), 'POST runs/[runId]/approve', { body: { ...decision, acknowledgeSmallGroup: true } })).json.status).toBe('APPROVED');
    // The trail says whether the approver is paid by it, and nothing of how many it pays.
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: shop.ws.tenantId, action: 'ERP_PAY_RUN_APPROVED' } });
    expect(audit.detailsJson).toMatchObject({ approverIsPaid: false, runKind: 'REGULAR' });
    expect(Object.keys(audit.detailsJson as object).filter((k) => /acknowledg|count|people/i.test(k))).toEqual([]);

    const posted = await mine(preparer(), 'POST runs/[runId]/posting');
    const postedAgain = await mine(preparer(), 'POST runs/[runId]/posting');
    expect([posted.json.posted, postedAgain.json.replayed, postedAgain.json.journalId]).toEqual([true, true, posted.json.journalId]);
    expect(await mine(approver(), 'POST runs/[runId]/instructions')).toMatchObject({ status: 200, json: { written: false } });
    expect(said(await mine(preparer(), 'GET runs/[runId]/instructions'))).toBe('403 ERP_BANK_VIEW_REQUIRED');
});

it('takes back a payment instruction over HTTP, once, and writes the next', async () => {
    const made = await prisma.erpSalaryInstruction.findFirstOrThrow({ where: { runId, employmentId: person.id } });
    const back = (more: object = {}, as = approver()) => mine(as, 'POST runs/[runId]/instructions/[instructionId]/withdrawal', {
        ids: { runId, instructionId: made.id }, body: { expectedVersion: 1, withdrawalCode: 'WRONG_ACCOUNT', confirmNotPaid: true, ...more },
    });
    // Nobody takes one back without saying that it was not paid.
    // Nor does whoever worked the pay out.
    expect(said(await back({}, preparer()))).toBe('403 ERP_PAYROLL_SECOND_PERSON');
    expect([(await back({ confirmNotPaid: false })).status, (await back({ confirmNotPaid: undefined })).status, (await back({ withdrawalCode: 'PAID_ANOTHER_WAY' })).status]).toEqual([400, 400, 400]);
    expect(said(await ask(other.approverId, other.ws.tenantId, 'POST runs/[runId]/instructions/[instructionId]/withdrawal', {
        ids: { runId, instructionId: made.id }, body: { expectedVersion: 1, withdrawalCode: 'WRONG_ACCOUNT', confirmNotPaid: true },
    }))).toBe('404 ERP_HR_NOT_FOUND');
    expect((await mine(approver(), 'GET runs/[runId]')).json).toMatchObject({ can: { withdrawInstruction: true, completeInstructions: false } });
    expect(await back()).toMatchObject({ status: 200, json: { id: made.id, status: 'WITHDRAWN', version: 2 } });
    expect(await back()).toMatchObject({ status: 200, json: { id: made.id, version: 2, replayed: true } });
    expect(said(await back({ withdrawalCode: 'WRONG_AMOUNT' }))).toBe('409 ERP_STALE_VERSION');
    // Whoever took it back does not write the next one.
    expect((await mine(approver(), 'GET runs/[runId]')).json).toMatchObject({ can: { withdrawInstruction: false, completeInstructions: false } });
    expect(said(await mine(approver(), 'POST runs/[runId]/instructions'))).toBe('403 ERP_PAYROLL_SECOND_PERSON');
    expect((await mine(preparer(), 'GET runs/[runId]')).json).toMatchObject({ can: { completeInstructions: true } });
    expect((await mine(preparer(), 'POST runs/[runId]/instructions')).json).toMatchObject({ written: true });
    expect(await prisma.erpSalaryInstruction.count({ where: { runId, instructionStatus: 'PREPARED' } })).toBe(1);
    expect((await mine(approver(), 'GET books')).json).toEqual({ items: [{ id: shop.ws.bookId, code: 'HR1', name: 'HR fixture' }] });
});

it('shows a payslip by its run and employment, and the person their own', async () => {
    const special = await mine(preparer(), 'GET runs/[runId]/payslips/[employmentId]');
    expect(special).toMatchObject({ status: 200, json: { runId, employmentId: person.id, name: 'Synthetic Worker', totals: { netPayMinor: 143_556 } } });
    const own = await mine(account, 'GET own-payslips');
    expect(own.json).toEqual([{ id: special.json.id, periodCode: JULY, runKind: 'REGULAR', paymentOn: '2026-07-31' }]);
    const slip = await mine(account, 'GET own-payslips/[payslipId]', { ids: { payslipId: special.json.id as string } });
    expect(slip).toMatchObject({ status: 200, json: { netChangeMinor: 143_556 } });
    expect(slip.json).not.toHaveProperty('input');
    // A manager's payslip list is their own, never this person's.
    expect(said(await mine(preparer(), 'GET own-payslips/[payslipId]', { ids: { payslipId: special.json.id as string } }))).toBe('404 ERP_HR_NO_LINKED_EMPLOYMENT');
});

it('finds no payslip of another workspace, another run or another shape', async () => {
    const them = other.preparer.userId as string;
    for (const ids of [{ runId, employmentId: person.id }, { runId, employmentId: `c${'0'.repeat(24)}` }, { runId: 'x'.repeat(400), employmentId: person.id }]) {
        expect(said(await ask(them, other.ws.tenantId, 'GET runs/[runId]/payslips/[employmentId]', { ids }))).toBe('404 ERP_PAYSLIP_NOT_FOUND');
    }
    expect(said(await mine(preparer(), 'GET runs/[runId]/payslips/[employmentId]', { ids: { runId, employmentId: `c${'0'.repeat(24)}` } }))).toBe('404 ERP_PAYSLIP_NOT_FOUND');
    for (const name of ['GET runs/[runId]', 'GET runs/[runId]/comparison', 'GET runs/[runId]/verification', 'POST runs/[runId]/submit', 'POST runs/[runId]/posting']) {
        expect([name, (await ask(them, other.ws.tenantId, name, { ids: { runId } })).status]).toEqual([name, 404]);
    }
});

describe('every handler', () => {
    const everywhere = async (as: string, at: string, over: Omit<PayrollRequest, 'slug'> = {}) => {
        const got: Record<string, string> = {};
        for (const r of PAYROLL_ROUTES) got[payrollRouteName(r)] = said(await ask(as, at, payrollRouteName(r), over));
        return got;
    };
    const all = (answer: string, but: Readonly<Record<string, string>> = {}) => Object.fromEntries(PAYROLL_ROUTES.map((r) => [payrollRouteName(r), but[payrollRouteName(r)] ?? answer]));

    it('is not there in a workspace without ERP, for an owner holding every key', async () => {
        const boss = await off.addMember('boss', Role.OWNER, ['erp.payroll_view', 'erp.bank_view', 'erp.medical_view']);
        expect(await everywhere(boss, off.tenantId)).toEqual(all('404 MODULE_NOT_GRANTED'));
    });

    it('refuses an API key, whatever it was made with, but for the shared totals', async () => {
        const key = generateApiKey();
        await prisma.tenantApiKey.create({
            data: { tenantId: shop.ws.tenantId, name: 'synthetic', keyPrefix: key.keyPrefix, keyHash: key.keyHash, scopes: ['*'], createdById: preparer() },
        });
        const headers = { authorization: `Bearer ${key.plaintext}` };
        // The shared totals are the books', as the journal is: they name nobody, and a run of so few is withheld.
        expect(await everywhere('', shop.ws.tenantId, { headers })).toEqual(all('403 ERP_PERSON_REQUIRED', { 'GET totals': '404 ERP_HR_NOT_FOUND' }));
        const totals = await mine('', 'GET totals', { headers, query: { bookId: shop.ws.bookId, periodCode: JULY } });
        expect(totals.json).toEqual({ periodCode: JULY, runs: [{ runId, runKind: 'REGULAR', withheld: 'TOO_FEW_PEOPLE', liabilities: null }] });
    });

    it('refuses an administrator who was not given the payroll key, but for their own payslips and the shared totals', async () => {
        expect(await everywhere(shop.hr.userId as string, shop.ws.tenantId)).toEqual(all('403 ERP_PAYROLL_VIEW_REQUIRED', {
            ...Object.fromEntries(OWN.map((n) => [n, '404 ERP_HR_NO_LINKED_EMPLOYMENT'])), 'GET totals': '404 ERP_HR_NOT_FOUND',
        }));
    });

    it('refuses somebody of another workspace', async () => {
        const got = await everywhere(other.preparer.userId as string, shop.ws.tenantId);
        expect(Object.values(got).filter((a) => !/^40[34]/.test(a))).toEqual([]);
    });
});
