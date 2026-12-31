/**
 * Taxes and salaries to pay (Inflect Business P21), against the real database
 * with row-level security live: an amount is declared by one person and
 * approved by another, a source key has one live amount, what payments hold is
 * no longer left to pay, what was paid stays paid when the rest is taken back,
 * and a salary is redacted, its figures too, for whoever may not read payroll.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { cmd, CODES } from '../helpers/erp-bank-fixture';
import { BIC, IBAN_ONE, IBAN_THREE, IBAN_TWO, paymentBook, paymentMasterTables, preparedLine, type PaymentBook } from '../helpers/erp-payment-master-fixture';
import { runInTenantContext } from '@/lib/db-context';
import { createErpPayee, decideErpPayee, retireErpPayee } from '@/app-layer/usecases/erp/payment-payees';
import { listErpPayableItems } from '@/app-layer/usecases/erp/payment-payables';
import {
    createErpPaymentObligation, decideErpPaymentObligation, getErpPaymentObligation, listErpPaymentObligations, obligationRemainingInTx, withdrawErpPaymentObligation,
    type ErpPaymentObligationInput,
} from '@/app-layer/usecases/erp/payment-obligations';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const w = ledgerWorld(prisma, 'erpobl');
let b: PaymentBook;
const payee = { tax: '', employee: '', landlord: '' };
let filingId = '';
let key = 0;

const clerk = () => w.ctxOf(w.T1, 'clerk');
const owner = () => w.ctxOf(w.T1, 'owner');
const controller = () => w.ctxOf(w.T1, 'controller');

async function verifiedPayee(payeeKind: 'TAX_AUTHORITY' | 'EMPLOYEE' | 'OTHER', legalName: string, iban: string): Promise<string> {
    const { payee: p } = await createErpPayee(await clerk(), b.bookId, { payeeKind, legalName, iban, bic: BIC, commandId: cmd() });
    await decideErpPayee(await owner(), p.id, { expectedVersion: 1, decision: 'VERIFY', verifyMethod: 'OFFICIAL_REGISTER', verifyEvidenceRef: 'Register' });
    return p.id;
}

beforeAll(async () => {
    await w.setUp();
    b = await paymentBook(prisma, w);
    payee.tax = await verifiedPayee('TAX_AUTHORITY', 'Tax office', IBAN_ONE);
    payee.employee = await verifiedPayee('EMPLOYEE', 'Ivan Petrov', IBAN_TWO);
    payee.landlord = await verifiedPayee('OTHER', 'Landlord', IBAN_THREE);
    filingId = (await prisma.erpFilingObligation.create({ data: { tenantId: w.T1, bookId: b.bookId, service: 'VAT_RETURN', periodLabel: '2026-01', deadline: new Date('2026-02-14') } })).id;
});
afterEach(async () => {
    const inTenants = { where: { tenantId: { in: w.tenants } } };
    await prisma.erpPaymentInstruction.deleteMany(inTenants);
    await prisma.erpPaymentBatch.deleteMany(inTenants);
    await prisma.erpPaymentObligation.deleteMany(inTenants);
});
afterAll(async () => {
    await w.tearDown(paymentMasterTables(prisma));
    await prisma.$disconnect();
});

const vat = (over: Partial<ErpPaymentObligationInput> = {}): ErpPaymentObligationInput => ({
    obligationKind: 'TAX', sourceKey: `VAT/2026-01/${++key}`, sourceRevision: 1, label: 'VAT January 2026', payeeId: payee.tax, ledgerAccountId: b.taxAccountId, amount: '1200.00',
    currency: 'EUR', dueDay: '2026-02-14', commandId: cmd(), ...over,
});
const salary = (over: Partial<ErpPaymentObligationInput> = {}): ErpPaymentObligationInput =>
    vat({ obligationKind: 'PAYROLL', sourceKey: `SAL/2026-01/${++key}`, label: 'Salary Ivan Petrov', payeeId: payee.employee, ledgerAccountId: b.salaryAccountId, amount: '2100.50', ...over });
const declare = async (input: ErpPaymentObligationInput) => (await createErpPaymentObligation(await clerk(), b.bookId, input)).obligation;
/** A payment of an amount the bank carried out, written directly. */
async function settledLine(obligationId: string, amountMinor: number) {
    const line = await preparedLine(prisma, w, b, { batchKind: 'TAX', obligationId, payeeId: payee.tax, amountMinor });
    await prisma.$transaction([
        prisma.$executeRawUnsafe('SET LOCAL session_replication_role = replica'),
        prisma.erpPaymentInstruction.update({ where: { id: line.id }, data: { lineState: 'SETTLED', settledMatchId: `match-${line.id}`, settledAt: new Date(), version: 2 } }),
    ]);
}
const approved = async (input: ErpPaymentObligationInput) => (await decideErpPaymentObligation(await owner(), (await declare(input)).id, { expectedVersion: 1, decision: 'APPROVE' })).obligation;

test('a tax is declared by one person and approved by another; it names its filing and files nothing', async () => {
    const before = await prisma.erpFilingObligation.findUniqueOrThrow({ where: { id: filingId } });
    const made = await declare(vat({ filingId }));
    expect(made).toMatchObject({
        status: 'PROPOSED', source: 'MANUAL', label: 'VAT January 2026', payee: { id: payee.tax, legalName: 'Tax office', status: 'VERIFIED' }, ledgerAccount: { code: '454' },
        amount: '1200.00', inPayments: '0.00', remaining: '1200.00', dueDay: '2026-02-14', filingId, redacted: false, version: 1, can: { decide: false, withdraw: true },
    });
    expect((await getErpPaymentObligation(await owner(), made.id)).can.decide).toBe(true);
    expect(await decideErpPaymentObligation(await owner(), made.id, { expectedVersion: 1, decision: 'APPROVE' })).toMatchObject({ replayed: false, obligation: { status: 'APPROVED', version: 2 } });
    expect(await decideErpPaymentObligation(await owner(), made.id, { expectedVersion: 1, decision: 'APPROVE' })).toMatchObject({ replayed: true });
    expect(await prisma.erpFilingObligation.findUniqueOrThrow({ where: { id: filingId } })).toEqual(before);
});

test('whoever declared an amount never approves it', async () => {
    const mine = (await createErpPaymentObligation(await owner(), b.bookId, vat())).obligation;
    expect(await reasonOf(decideErpPaymentObligation(await owner(), mine.id, { expectedVersion: 1, decision: 'APPROVE' }))).toBe('ERP_PAYMENT_SELF_APPROVAL');
    expect(await prisma.auditLog.count({ where: { tenantId: w.T1, action: 'AUTHZ_DENIED', entityId: mine.id } })).toBe(1);
    expect((await getErpPaymentObligation(await owner(), mine.id)).status).toBe('PROPOSED');
});

test('a command replays; a source key has one live amount; a correction is a later revision', async () => {
    const input = vat();
    const twice = await Promise.all([createErpPaymentObligation(await clerk(), b.bookId, input), createErpPaymentObligation(await clerk(), b.bookId, input)]);
    expect(twice[0].obligation.id).toBe(twice[1].obligation.id);
    const as = await clerk();
    const again = (over: Partial<ErpPaymentObligationInput>) => reasonOf(createErpPaymentObligation(as, b.bookId, { ...input, commandId: cmd(), ...over }));
    expect(await reasonOf(createErpPaymentObligation(as, b.bookId, { ...input, amount: '1.00' }))).toBe('ERP_PAYMENT_OBLIGATION_COMMAND_REUSED');
    expect(await again({ sourceRevision: 2 })).toBe('ERP_PAYMENT_OBLIGATION_LIVE');
    await withdrawErpPaymentObligation(as, twice[0].obligation.id, { expectedVersion: 1 });
    expect(await again({ sourceRevision: 1 })).toBe('ERP_PAYMENT_OBLIGATION_REVISION');
    expect(await declare({ ...input, commandId: cmd(), sourceRevision: 2, amount: '1300.00' })).toMatchObject({ sourceRevision: 2, amount: '1300.00' });
});

test('two amounts declared at once for one source key leave one', async () => {
    const input = vat();
    const race = await Promise.allSettled([
        createErpPaymentObligation(await clerk(), b.bookId, input), createErpPaymentObligation(await owner(), b.bookId, { ...input, commandId: cmd() }),
    ]);
    expect(race.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((race.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason.details.reason).toBe('ERP_PAYMENT_OBLIGATION_LIVE');
});

test('an approval and a withdrawal at once: one wins and the other is told', async () => {
    const made = await declare(vat());
    const race = await Promise.allSettled([
        decideErpPaymentObligation(await owner(), made.id, { expectedVersion: 1, decision: 'APPROVE' }), withdrawErpPaymentObligation(await clerk(), made.id, { expectedVersion: 1 }),
    ]);
    expect(race.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((race.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason.details.reason).toMatch(/^(ERP_STALE_VERSION|ERP_PAYMENT_OBLIGATION_DECIDED)$/);
    expect((await getErpPaymentObligation(await clerk(), made.id)).version).toBe(2);
});

test('what a payment holds is no longer left to pay, and cannot be withdrawn', async () => {
    const o = await approved(vat());
    const untouched = await approved(vat({ amount: '10.00' }));
    await preparedLine(prisma, w, b, { batchKind: 'TAX', obligationId: o.id, payeeId: payee.tax, amountMinor: 50_000 });
    expect(await getErpPaymentObligation(await clerk(), o.id)).toMatchObject({ inPayments: '500.00', remaining: '700.00', can: { withdraw: false } });
    const ctx = await clerk();
    const left = await runInTenantContext(ctx, (db) => obligationRemainingInTx(db, ctx, [o.id, untouched.id, o.id, 'unknown']));
    expect([...left].sort()).toEqual([[o.id, 70_000], [untouched.id, 1_000]].sort());
    expect(await reasonOf(withdrawErpPaymentObligation(ctx, o.id, { expectedVersion: 2 }))).toBe('ERP_PAYMENT_OBLIGATION_IN_BATCH');
    await prisma.erpPaymentInstruction.updateMany({ where: { obligationId: o.id }, data: { lineState: 'WITHDRAWN', version: 2 } });
    expect(await getErpPaymentObligation(ctx, o.id)).toMatchObject({ inPayments: '0.00', remaining: '1200.00' });
    expect(await withdrawErpPaymentObligation(ctx, o.id, { expectedVersion: 2 })).toMatchObject({ replayed: false, obligation: { status: 'WITHDRAWN', decidedByUserId: w.user.owner } });
    expect(await withdrawErpPaymentObligation(ctx, o.id, { expectedVersion: 2 })).toMatchObject({ replayed: true });
});

test('what is left of a part-paid amount is taken back once nothing holds it; what was paid stays, and the next revision may be declared', async () => {
    const input = vat({ filingId });
    const o = await approved(input);
    await settledLine(o.id, 50_000);
    const live = await preparedLine(prisma, w, b, { batchKind: 'TAX', obligationId: o.id, payeeId: payee.tax, amountMinor: 20_000 });
    const as = await clerk();
    expect(await getErpPaymentObligation(as, o.id)).toMatchObject({ inPayments: '700.00', paid: '500.00', remaining: '500.00', can: { withdraw: false } });
    expect(await reasonOf(withdrawErpPaymentObligation(as, o.id, { expectedVersion: 2 }))).toBe('ERP_PAYMENT_OBLIGATION_IN_BATCH');
    const taken = { obligationStatus: 'WITHDRAWN', withdrawnByUserId: w.user.clerk, withdrawnAt: new Date(), version: 3 };
    await expect(prisma.erpPaymentObligation.update({ where: { id: o.id }, data: taken })).rejects.toThrow(/ERP_PAYMENT_OBLIGATION_IN_BATCH/);

    await prisma.erpPaymentInstruction.update({ where: { id: live.id }, data: { lineState: 'WITHDRAWN', version: 2 } });
    // The database takes no taking back that names nobody, and no other change with it.
    await expect(prisma.erpPaymentObligation.update({ where: { id: o.id }, data: { obligationStatus: 'WITHDRAWN', version: 3 } })).rejects.toThrow(/ERP_PAYMENT_OBLIGATION_FIXED/);
    await expect(prisma.erpPaymentObligation.update({ where: { id: o.id }, data: { ...taken, amountMinor: 50_000 } })).rejects.toThrow(/ERP_PAYMENT_OBLIGATION_FIXED/);
    expect((await getErpPaymentObligation(as, o.id)).can.withdraw).toBe(true);
    const back = await withdrawErpPaymentObligation(as, o.id, { expectedVersion: 2 });
    expect(back.obligation).toMatchObject({
        status: 'WITHDRAWN', amount: '1200.00', inPayments: '500.00', paid: '500.00', remaining: '0.00', decidedByUserId: w.user.owner, withdrawnByUserId: w.user.clerk,
        withdrawnAt: expect.any(String), can: { decide: false, withdraw: false },
    });
    expect(await prisma.erpPaymentInstruction.count({ where: { obligationId: o.id, lineState: 'SETTLED', amountMinor: 50_000 } })).toBe(1);
    expect(await runInTenantContext(as, (db) => obligationRemainingInTx(db, as, [o.id]))).toEqual(new Map([[o.id, 0]]));
    expect((await listErpPayableItems(as, b.bookId, { kind: 'TAX', currency: 'EUR' })).items.map((i) => i.itemId)).not.toContain(o.id);
    expect(await declare({ ...input, commandId: cmd(), sourceRevision: 2, amount: '650.00' })).toMatchObject({ sourceRevision: 2, remaining: '650.00' });
});

test('an amount paid in full frees its source key too', async () => {
    const input = vat();
    const o = await approved(input);
    await settledLine(o.id, 120_000);
    expect(await withdrawErpPaymentObligation(await clerk(), o.id, { expectedVersion: 2 })).toMatchObject({ obligation: { status: 'WITHDRAWN', paid: '1200.00', remaining: '0.00' } });
    expect((await declare({ ...input, commandId: cmd(), sourceRevision: 2 })).status).toBe('PROPOSED');
});

test('nothing is left to pay of an amount turned down or taken back', async () => {
    const no = await declare(vat());
    await decideErpPaymentObligation(await owner(), no.id, { expectedVersion: 1, decision: 'REJECT' });
    const back = await declare(vat());
    await withdrawErpPaymentObligation(await clerk(), back.id, { expectedVersion: 1 });
    const as = await clerk();
    expect((await listErpPaymentObligations(as, b.bookId)).items.map((o) => [o.status, o.remaining, o.withdrawnByUserId]).sort()).toEqual([['REJECTED', '0.00', null], ['WITHDRAWN', '0.00', w.user.clerk]]);
    expect(await runInTenantContext(as, (db) => obligationRemainingInTx(db, as, [no.id, back.id]))).toEqual(new Map([[no.id, 0], [back.id, 0]]));
});

test('a salary is redacted, unwritten and undecided without the payroll key', async () => {
    const made = await declare(salary());
    await declare(vat());
    const blind = await controller();
    expect(await getErpPaymentObligation(blind, made.id)).toMatchObject({
        redacted: true, label: null, payee: null, sourceKey: null, amount: null, inPayments: null, paid: null, remaining: null, dueDay: null, paidOutside: null, can: { decide: false, withdraw: false },
    });
    const listed = JSON.stringify(await listErpPaymentObligations(blind, b.bookId));
    // An amount starts a word; a random id can hold the same digits inside one.
    expect(listed).not.toMatch(/Ivan|SAL\/|\b2100/);
    expect(listed).not.toContain(payee.employee);
    expect(listed).toContain('VAT January 2026');
    expect(await reasonOf(decideErpPaymentObligation(blind, made.id, { expectedVersion: 1, decision: 'APPROVE' }))).toBe('ERP_PAYROLL_VIEW_REQUIRED');
    expect(await reasonOf(withdrawErpPaymentObligation(blind, made.id, { expectedVersion: 1 }))).toBe('ERP_PAYROLL_VIEW_REQUIRED');
    expect(await reasonOf(createErpPaymentObligation(blind, b.bookId, salary()))).toBe('ERP_PAYROLL_VIEW_REQUIRED');
    // A tax payee that names an employee is not confirmed to exist either.
    expect(await reasonOf(createErpPaymentObligation(blind, b.bookId, vat({ payeeId: payee.employee })))).toBe('status-404');
    expect(await getErpPaymentObligation(await owner(), made.id)).toMatchObject({ redacted: false, label: 'Salary Ivan Petrov', payee: { legalName: 'Ivan Petrov' }, amount: '2100.50' });

    // The trail tells nobody who is paid what.
    const audit = JSON.stringify(await prisma.auditLog.findMany({ where: { tenantId: w.T1, action: 'ERP_PAYMENT_OBLIGATION_CREATED', entityId: made.id } }));
    expect(audit).toContain('PAYROLL');
    expect(audit).not.toMatch(/Ivan|\b2100|SAL\//);
    expect(audit).not.toContain(payee.employee);
    const [stored] = await prisma.$queryRawUnsafe<{ obligationLabel: string }[]>('SELECT "obligationLabel" FROM "ErpPaymentObligation" WHERE "id" = $1', made.id);
    expect(stored.obligationLabel).not.toContain('Ivan');
});

test('each kind takes its own payee, a liability account it can settle, and a filing of the book', async () => {
    const as = await clerk();
    const refused = (input: ErpPaymentObligationInput) => reasonOf(createErpPaymentObligation(as, b.bookId, input));
    const accountId = async (code: string) => (await prisma.erpAccount.findFirstOrThrow({ where: { bookId: b.bookId, code } })).id;
    expect(await refused(vat({ payeeId: payee.landlord }))).toBe('ERP_PAYMENT_OBLIGATION_PAYEE');
    expect(await refused(salary({ payeeId: payee.tax }))).toBe('ERP_PAYMENT_OBLIGATION_PAYEE');
    expect((await declare(salary({ payeeId: payee.landlord }))).status).toBe('PROPOSED');
    expect(await refused(vat({ payeeId: 'nobody' }))).toBe('status-404');
    expect(await refused(vat({ ledgerAccountId: await accountId(CODES.fee) }))).toBe('ERP_PAYMENT_OBLIGATION_ACCOUNT');
    expect(await refused(vat({ ledgerAccountId: await accountId(CODES.payable) }))).toBe('ERP_PAYMENT_OBLIGATION_ACCOUNT');
    expect(await refused(vat({ ledgerAccountId: 'nowhere' }))).toBe('ERP_ACCOUNT_UNKNOWN');
    expect(await refused(vat({ filingId: 'nothing' }))).toBe('ERP_FILING_UNKNOWN');
    expect(await refused(salary({ filingId }))).toBe('ERP_FIELD_INVALID');
    expect(await refused(vat({ amount: '-1.00' }))).toBe('ERP_FIELD_INVALID');
    expect(await refused(vat({ dueDay: '2026-02-30' }))).toBe('ERP_FIELD_INVALID');
    expect(await refused(vat({ sourceKey: 'Ivan Petrov' }))).toBe('ERP_FIELD_INVALID');
});

test('an amount for a payee that was retired since is not approved', async () => {
    const gone = await verifiedPayee('TAX_AUTHORITY', 'Old tax office', IBAN_TWO);
    const made = await declare(vat({ payeeId: gone }));
    await retireErpPayee(await clerk(), gone, { expectedVersion: 2, retireCode: 'ACCOUNT_CHANGED' });
    expect(await reasonOf(decideErpPaymentObligation(await owner(), made.id, { expectedVersion: 1, decision: 'APPROVE' }))).toBe('ERP_PAYEE_NOT_LIVE');
    expect((await decideErpPaymentObligation(await owner(), made.id, { expectedVersion: 1, decision: 'REJECT' })).obligation.status).toBe('REJECTED');
    expect(await reasonOf(withdrawErpPaymentObligation(await clerk(), made.id, { expectedVersion: 2 }))).toBe('ERP_PAYMENT_OBLIGATION_DECIDED');
});

test('a decision names the version it read; another workspace and a caller that is not a person get nothing', async () => {
    const made = await declare(vat());
    expect(await reasonOf(decideErpPaymentObligation(await owner(), made.id, { expectedVersion: 5, decision: 'APPROVE' }))).toBe('ERP_STALE_VERSION');
    expect(await reasonOf(withdrawErpPaymentObligation(await clerk(), made.id, { expectedVersion: 5 }))).toBe('ERP_STALE_VERSION');
    const stranger = await w.ctxOf(w.T2, 'owner2');
    expect(await reasonOf(getErpPaymentObligation(stranger, made.id))).toBe('status-404');
    expect(await reasonOf(decideErpPaymentObligation(stranger, made.id, { expectedVersion: 1, decision: 'APPROVE' }))).toBe('status-404');
    expect(await reasonOf(withdrawErpPaymentObligation(stranger, made.id, { expectedVersion: 1 }))).toBe('status-404');
    expect(await runInTenantContext(stranger, (db) => obligationRemainingInTx(db, stranger, [made.id]))).toEqual(new Map());
    expect(await reasonOf(getErpPaymentObligation(await w.ctxOf(w.T1, 'reader'), made.id))).toBe('ERP_TREASURY_VIEW_REQUIRED');
    expect(await reasonOf(createErpPaymentObligation({ ...(await clerk()), apiKeyId: 'key' }, b.bookId, vat()))).toBe('ERP_PERSON_REQUIRED');
});
