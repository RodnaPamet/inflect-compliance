/**
 * How much may leave a bank account (Inflect Business P21), against the real
 * database with row-level security live: a limit is proposed by one person and
 * put in force by another, which supersedes the one before it, and an account
 * never has two in force.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { cmd } from '../helpers/erp-bank-fixture';
import { BIC, paymentBook, paymentMasterTables, type PaymentBook } from '../helpers/erp-payment-master-fixture';
import { runInTenantContext } from '@/lib/db-context';
import { updateErpBankAccount } from '@/app-layer/usecases/erp/bank-accounts';
import { decideErpPaymentLimit, getErpPaymentLimit, limitInForceInTx, listErpPaymentLimits, proposeErpPaymentLimit, type ErpPaymentLimitInput } from '@/app-layer/usecases/erp/payment-limits';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const w = ledgerWorld(prisma, 'erplim');
let b: PaymentBook;

beforeAll(async () => {
    await w.setUp();
    b = await paymentBook(prisma, w);
});
afterEach(async () => { await prisma.erpPaymentLimit.deleteMany({ where: { tenantId: { in: w.tenants } } }); });
afterAll(async () => {
    await w.tearDown(paymentMasterTables(prisma));
    await prisma.$disconnect();
});

const clerk = () => w.ctxOf(w.T1, 'clerk');
const owner = () => w.ctxOf(w.T1, 'owner');
const controller = () => w.ctxOf(w.T1, 'controller');
const terms = (over: Partial<ErpPaymentLimitInput> = {}): ErpPaymentLimitInput => ({
    bankAccountId: b.bankAccountId, debtorBic: BIC, instructionMax: '5000.00', batchMax: '20000.00', dayMax: '50000.00', secondApproverFrom: '10000.00', approvalDays: 3, commandId: cmd(), ...over,
});
const propose = async (over: Partial<ErpPaymentLimitInput> = {}) => (await proposeErpPaymentLimit(await clerk(), b.bookId, terms(over))).limit;
const inForce = async (bankAccountId = b.bankAccountId) => {
    const ctx = await clerk();
    return runInTenantContext(ctx, (db) => limitInForceInTx(db, ctx, bankAccountId));
};

test('nothing is in force until another person decides; the next one supersedes it', async () => {
    const first = await propose();
    expect(first).toMatchObject({
        revision: 1, status: 'PROPOSED', instructionMax: '5000.00', batchMax: '20000.00', dayMax: '50000.00', secondApproverFrom: '10000.00', approvalDays: 3, debtorBic: BIC,
        bankAccount: { id: b.bankAccountId, label: 'Main account', currency: 'EUR' }, can: { decide: false },
    });
    expect(await inForce()).toBeNull();
    expect((await getErpPaymentLimit(await owner(), first.id)).can.decide).toBe(true);
    expect(await decideErpPaymentLimit(await owner(), first.id, { expectedVersion: 1, decision: 'IN_FORCE' })).toMatchObject({ replayed: false, limit: { status: 'IN_FORCE', version: 2 } });
    expect(await decideErpPaymentLimit(await owner(), first.id, { expectedVersion: 1, decision: 'IN_FORCE' })).toMatchObject({ replayed: true });
    expect((await inForce())?.id).toBe(first.id);

    const second = await propose({ dayMax: '30000.00', secondApproverFrom: null });
    expect(second).toMatchObject({ revision: 2, secondApproverFrom: null });
    // A proposal changes nothing by itself.
    expect((await inForce())?.id).toBe(first.id);
    await decideErpPaymentLimit(await controller(), second.id, { expectedVersion: 1, decision: 'IN_FORCE' });
    expect(await inForce()).toMatchObject({ id: second.id, dayMaxMinor: 3_000_000, secondApproverFromMinor: null });
    expect(await getErpPaymentLimit(await clerk(), first.id)).toMatchObject({ status: 'SUPERSEDED', version: 3, decidedByUserId: w.user.owner });
    expect(await inForce(b.usdAccountId)).toBeNull();
    const listed = await listErpPaymentLimits(await clerk(), b.bookId, { bankAccountId: b.bankAccountId, status: 'IN_FORCE' });
    expect(listed.items.map((l) => l.id)).toEqual([second.id]);
});

test('whoever proposed a limit never decides it', async () => {
    const mine = (await proposeErpPaymentLimit(await owner(), b.bookId, terms())).limit;
    expect(await reasonOf(decideErpPaymentLimit(await owner(), mine.id, { expectedVersion: 1, decision: 'IN_FORCE' }))).toBe('ERP_PAYMENT_SELF_APPROVAL');
    expect(await prisma.auditLog.count({ where: { tenantId: w.T1, action: 'AUTHZ_DENIED', entityId: mine.id } })).toBe(1);
    expect(await inForce()).toBeNull();
    // A bookkeeper without the approver's key decides none either.
    expect(await reasonOf(decideErpPaymentLimit(await clerk(), mine.id, { expectedVersion: 1, decision: 'IN_FORCE' }))).not.toBe('resolved');
});

test('two proposals at once leave one waiting; the same command is one proposal', async () => {
    const input = terms();
    const same = await Promise.all([proposeErpPaymentLimit(await clerk(), b.bookId, input), proposeErpPaymentLimit(await clerk(), b.bookId, input)]);
    expect(same[0].limit.id).toBe(same[1].limit.id);
    expect(await reasonOf(proposeErpPaymentLimit(await clerk(), b.bookId, { ...input, dayMax: '60000.00' }))).toBe('ERP_PAYMENT_LIMIT_COMMAND_REUSED');
    expect(await reasonOf(propose())).toBe('ERP_PAYMENT_LIMIT_WAITING');
    await decideErpPaymentLimit(await owner(), same[0].limit.id, { expectedVersion: 1, decision: 'REJECTED' });
    expect(await inForce()).toBeNull();
    const race = await Promise.allSettled([propose(), propose()]);
    expect(race.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((race.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason.details.reason).toBe('ERP_PAYMENT_LIMIT_WAITING');
});

test('two approvers at once: one decision stands', async () => {
    const one = await propose();
    const race = await Promise.allSettled([
        decideErpPaymentLimit(await owner(), one.id, { expectedVersion: 1, decision: 'IN_FORCE' }),
        decideErpPaymentLimit(await controller(), one.id, { expectedVersion: 1, decision: 'REJECTED' }),
    ]);
    expect(race.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((race.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason.details.reason).toBe('ERP_PAYMENT_LIMIT_DECIDED');
});

test('a decision names the version it read, and a limit is never edited in place', async () => {
    const one = await propose();
    expect(await reasonOf(decideErpPaymentLimit(await owner(), one.id, { expectedVersion: 4, decision: 'IN_FORCE' }))).toBe('ERP_STALE_VERSION');
    await expect(prisma.erpPaymentLimit.update({ where: { id: one.id }, data: { dayMaxMinor: 2_000_000_000, version: 2 } })).rejects.toThrow(/ERP_PAYMENT_LIMIT_FIXED/);
});

test('the amounts are in order and the account is open', async () => {
    const as = await clerk();
    const refused = (over: Partial<ErpPaymentLimitInput>) => reasonOf(proposeErpPaymentLimit(as, b.bookId, terms(over)));
    expect(await refused({ batchMax: '4999.99' })).toBe('ERP_PAYMENT_LIMIT_ORDER');
    expect(await refused({ dayMax: '19999.99' })).toBe('ERP_PAYMENT_LIMIT_ORDER');
    expect(await refused({ instructionMax: '0' })).toBe('ERP_FIELD_INVALID');
    expect(await refused({ dayMax: '50000.001' })).toBe('ERP_FIELD_INVALID');
    expect(await refused({ approvalDays: 31 })).toBe('ERP_FIELD_INVALID');
    expect(await refused({ debtorBic: 'BAD' })).toBe('ERP_BIC_INVALID');
    expect(await refused({ bankAccountId: 'nowhere' })).toBe('status-404');

    const waiting = await propose({ bankAccountId: b.usdAccountId });
    const account = await prisma.erpBankAccount.findUniqueOrThrow({ where: { id: b.usdAccountId } });
    await updateErpBankAccount(as, b.usdAccountId, { expectedVersion: account.version, close: true });
    expect(await reasonOf(decideErpPaymentLimit(await owner(), waiting.id, { expectedVersion: 1, decision: 'IN_FORCE' }))).toBe('ERP_BANK_ACCOUNT_CLOSED');
    await decideErpPaymentLimit(await owner(), waiting.id, { expectedVersion: 1, decision: 'REJECTED' });
    expect(await refused({ bankAccountId: b.usdAccountId })).toBe('ERP_BANK_ACCOUNT_CLOSED');
});

test('another workspace, a reader without the key and an API key get nothing', async () => {
    const one = await propose();
    const stranger = await w.ctxOf(w.T2, 'owner2');
    expect(await reasonOf(getErpPaymentLimit(stranger, one.id))).toBe('status-404');
    expect(await reasonOf(decideErpPaymentLimit(stranger, one.id, { expectedVersion: 1, decision: 'IN_FORCE' }))).toBe('status-404');
    expect(await reasonOf(proposeErpPaymentLimit(stranger, b.bookId, terms()))).toBe('status-404');
    expect(await runInTenantContext(stranger, (db) => limitInForceInTx(db, stranger, b.bankAccountId))).toBeNull();
    expect(await reasonOf(getErpPaymentLimit(await w.ctxOf(w.T1, 'reader'), one.id))).toBe('ERP_TREASURY_VIEW_REQUIRED');
    expect(await reasonOf(decideErpPaymentLimit({ ...(await owner()), apiKeyId: 'key' }, one.id, { expectedVersion: 1, decision: 'IN_FORCE' }))).toBe('ERP_PERSON_REQUIRED');
});
