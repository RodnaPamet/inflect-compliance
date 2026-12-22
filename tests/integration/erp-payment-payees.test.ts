/**
 * Who a book pays (Inflect Business P21), against the real database with
 * row-level security live: an account is entered by one person and verified by
 * another from evidence; it is never edited; the read says when it is not the
 * account on the supplier's last approved bill or is shared with another
 * holder; an employee's account is payroll data.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { cmd, CODES } from '../helpers/erp-bank-fixture';
import { BIC, IBAN_ONE, IBAN_THREE, IBAN_TWO, paymentBook, paymentMasterTables, type PaymentBook } from '../helpers/erp-payment-master-fixture';
import { approveErpSupplierBill, captureErpSupplierBill } from '@/app-layer/usecases/erp/supplier-bills';
import { createErpBook } from '@/app-layer/usecases/erp/books';
import { createErpPayee, decideErpPayee, getErpPayee, listErpPayees, retireErpPayee, type ErpPayeeInput } from '@/app-layer/usecases/erp/payment-payees';

jest.mock('@/lib/storage/av-scan', () => ({
    ...jest.requireActual('@/lib/storage/av-scan'), scanBuffer: async () => ({ status: 'CLEAN', engine: 'test', durationMs: 1 }),
}));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const w = ledgerWorld(prisma, 'erppay');
let b: PaymentBook;

beforeAll(async () => {
    await w.setUp();
    b = await paymentBook(prisma, w);
});
afterEach(async () => {
    await prisma.erpPayee.deleteMany({ where: { tenantId: { in: w.tenants } } });
    await prisma.erpSupplierBill.deleteMany({ where: { tenantId: { in: w.tenants } } });
});
afterAll(async () => {
    await w.tearDown([...paymentMasterTables(prisma), (q) => prisma.fileRecord.deleteMany(q), (q) => prisma.erpTaxRegistration.deleteMany(q), (q) => prisma.erpSupplier.deleteMany(q)]);
    await prisma.$disconnect();
});

const clerk = () => w.ctxOf(w.T1, 'clerk');
const owner = () => w.ctxOf(w.T1, 'owner');
const controller = () => w.ctxOf(w.T1, 'controller');
const supplier = (over: Partial<ErpPayeeInput> = {}): ErpPayeeInput =>
    ({ payeeKind: 'SUPPLIER', supplierId: b.supplierId, legalName: 'Доставчик ЕООД', iban: IBAN_ONE, bic: BIC, commandId: cmd(), ...over });
const other = (over: Partial<ErpPayeeInput> = {}): ErpPayeeInput => ({ payeeKind: 'OTHER', legalName: 'Landlord', iban: IBAN_TWO, bic: BIC, commandId: cmd(), ...over });
const enter = async (input: ErpPayeeInput) => (await createErpPayee(await clerk(), b.bookId, input)).payee;
const VERIFY = { decision: 'VERIFY' as const, verifyMethod: 'CALL_BACK_KNOWN_NUMBER', verifyEvidenceRef: 'Call log 12' };

/** A captured and approved bill of the supplier that states this account. */
async function approvedBill(iban: string, billNumber: string, acknowledgedFlags: string[]) {
    const bytes = Buffer.from([
        'SUPPLIER_VAT: BG123456789 @9800', `NUMBER: ${billNumber} @9900`, 'DATE: 2026-02-10 @9700', 'DUE: 2026-03-12 @9500', 'CURRENCY: EUR @9900', 'TOTAL_NET: 100.00',
        'TOTAL_VAT: 20.00', 'TOTAL: 120.00 @9600', `IBAN: ${iban} @9300`, 'LINE: 2000 100.00 @9400', '',
    ].join('\n'), 'utf8');
    const { bill } = await captureErpSupplierBill(await clerk(), { bookId: b.bookId, supplierId: b.supplierId, commandId: cmd(), mimeType: 'text/plain', bytes });
    await approveErpSupplierBill(await owner(), bill.id, {
        expectedVersion: 1, billNumber, documentDay: '2026-02-10', dueDay: '2026-03-12', currency: 'EUR', lines: [{ vatRateBp: 2000, net: '100.00' }], total: '120.00', iban,
        expenseAccountCode: CODES.fee, acknowledgedFlags,
    });
}

test('an account is entered by one person and verified by another; the list shows its tail, the detail the whole number', async () => {
    const made = await enter(supplier());
    expect(made).toMatchObject({ status: 'PENDING', legalName: 'Dostavchik EOOD', ibanTail: IBAN_ONE.slice(-4), iban: IBAN_ONE, bic: BIC, billAccount: 'NOT_STATED', sharedWithPayees: 0, version: 1 });
    expect(made.can).toEqual({ decide: false, retire: true });
    expect((await getErpPayee(await owner(), made.id)).can).toEqual({ decide: true, retire: true });

    const verified = await decideErpPayee(await owner(), made.id, { expectedVersion: 1, ...VERIFY });
    expect(verified).toMatchObject({ replayed: false, payee: { status: 'VERIFIED', version: 2, verifyMethod: 'CALL_BACK_KNOWN_NUMBER', verifyEvidenceRef: 'Call log 12', decidedByUserId: w.user.owner } });
    expect(await decideErpPayee(await owner(), made.id, { expectedVersion: 1, ...VERIFY })).toMatchObject({ replayed: true, payee: { version: 2 } });

    const { items } = await listErpPayees(await controller(), b.bookId);
    expect(items).toHaveLength(1);
    expect(JSON.stringify(items)).not.toContain(IBAN_ONE);

    const stored = await prisma.$queryRawUnsafe<Record<string, string>[]>('SELECT "payeeLegalName", "payeeAccountNumber" FROM "ErpPayee" WHERE "id" = $1', made.id);
    expect(JSON.stringify(stored)).not.toMatch(/Dostavchik|BNBG/);
    const audit = await prisma.auditLog.findMany({ where: { tenantId: w.T1, entityId: made.id } });
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(['ERP_PAYEE_CREATED', 'ERP_PAYEE_VERIFIED']));
    expect(JSON.stringify(audit)).not.toMatch(/Dostavchik|BNBG96611020300001|Call log/);
});

test('whoever entered an account never verifies it, and the attempt is recorded', async () => {
    const made = (await createErpPayee(await owner(), b.bookId, supplier())).payee;
    expect(await reasonOf(decideErpPayee(await owner(), made.id, { expectedVersion: 1, ...VERIFY }))).toBe('ERP_PAYMENT_SELF_APPROVAL');
    expect(await reasonOf(decideErpPayee(await clerk(), made.id, { expectedVersion: 1, ...VERIFY }))).toMatch(/ERP_/);
    expect(await prisma.auditLog.count({ where: { tenantId: w.T1, action: 'AUTHZ_DENIED', entityId: made.id } })).toBeGreaterThanOrEqual(2);
    expect((await getErpPayee(await clerk(), made.id)).status).toBe('PENDING');
});

test('a command replays for the same person and input, and is refused for any other', async () => {
    const input = supplier();
    const [first, second] = await Promise.all([createErpPayee(await clerk(), b.bookId, input), createErpPayee(await clerk(), b.bookId, input)]);
    expect(first.payee.id).toBe(second.payee.id);
    expect([first.replayed, second.replayed].sort()).toEqual([false, true]);
    expect(await reasonOf(createErpPayee(await clerk(), b.bookId, { ...input, iban: IBAN_TWO }))).toBe('ERP_PAYEE_COMMAND_REUSED');
    expect(await reasonOf(createErpPayee(await owner(), b.bookId, input))).toBe('ERP_PAYEE_COMMAND_REUSED');
    expect(await reasonOf(createErpPayee(await clerk(), b.bookId, { ...input, commandId: cmd() }))).toBe('ERP_PAYEE_EXISTS');
    expect(await prisma.erpPayee.count({ where: { tenantId: w.T1 } })).toBe(1);
});

test('a holder name longer than a bank file carries is refused, never cut', async () => {
    const as = await clerk();
    const add = (legalName: string) => createErpPayee(as, b.bookId, { payeeKind: 'OTHER', legalName, iban: IBAN_ONE, bic: BIC, commandId: cmd() });
    const before = await prisma.erpPayee.count({ where: { tenantId: w.T1 } });
    expect(await reasonOf(add('N'.repeat(71)))).toBe('ERP_PAYEE_NAME_TOO_LONG');
    // Forty letters are eighty in the bank's own alphabet.
    expect(await reasonOf(add('Щ'.repeat(40)))).toBe('ERP_PAYEE_NAME_TOO_LONG');
    expect(await prisma.erpPayee.count({ where: { tenantId: w.T1 } })).toBe(before);
    expect((await add('N'.repeat(70))).payee.legalName).toBe('N'.repeat(70));
});

test('one command sent for two books at once is one payee', async () => {
    const second = await createErpBook(await clerk(), { code: 'PAY2', entityLabel: 'Second Ltd', taxpayerId: '123456782', openingPeriod: '2026-01' });
    const input = supplier();
    const results = await Promise.allSettled([createErpPayee(await clerk(), b.bookId, input), createErpPayee(await clerk(), second.id, input)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(refused.reason.details.reason).toBe('ERP_PAYEE_COMMAND_REUSED');
});

test('two approvers at once: one decision stands, the other is told', async () => {
    const made = await enter(supplier());
    const results = await Promise.allSettled([
        decideErpPayee(await owner(), made.id, { expectedVersion: 1, ...VERIFY }),
        decideErpPayee(await controller(), made.id, { expectedVersion: 1, decision: 'REJECT', rejectCode: 'WRONG_HOLDER' }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason.details.reason).toBe('ERP_PAYEE_DECIDED');
    expect((await getErpPayee(await clerk(), made.id)).version).toBe(2);
});

test('a decision names the version it read', async () => {
    const made = await enter(supplier());
    expect(await reasonOf(decideErpPayee(await owner(), made.id, { expectedVersion: 7, ...VERIFY }))).toBe('ERP_STALE_VERSION');
    expect(await reasonOf(retireErpPayee(await clerk(), made.id, { expectedVersion: 7, retireCode: 'NO_LONGER_PAID' }))).toBe('ERP_STALE_VERSION');
});

test('verifying needs a method and where the evidence is; turning down needs a code', async () => {
    const made = await enter(supplier());
    const as = await owner();
    const refusals = await Promise.all([
        reasonOf(decideErpPayee(as, made.id, { expectedVersion: 1, decision: 'VERIFY', verifyEvidenceRef: 'x' })),
        reasonOf(decideErpPayee(as, made.id, { expectedVersion: 1, decision: 'VERIFY', verifyMethod: 'SIGNED_CONTRACT', verifyEvidenceRef: '  ' })),
        reasonOf(decideErpPayee(as, made.id, { expectedVersion: 1, decision: 'REJECT' })),
        reasonOf(decideErpPayee(as, made.id, { expectedVersion: 1, decision: 'REJECT', rejectCode: 'OTHER', verifyMethod: 'SIGNED_CONTRACT' })),
    ]);
    expect(refusals).toEqual(Array(4).fill('ERP_FIELD_INVALID'));
    expect(await decideErpPayee(as, made.id, { expectedVersion: 1, decision: 'REJECT', rejectCode: 'SUSPECTED_FRAUD' })).toMatchObject({ payee: { status: 'REJECTED', rejectCode: 'SUSPECTED_FRAUD' } });
    // Turned down is not in use, so the right account is entered as a new payee.
    expect(await reasonOf(retireErpPayee(await clerk(), made.id, { expectedVersion: 2, retireCode: 'NO_LONGER_PAID' }))).toBe('ERP_PAYEE_NOT_LIVE');
    expect((await enter(supplier())).status).toBe('PENDING');
});

test('a retired account is final; the same account again waits for verification again', async () => {
    const made = await enter(supplier());
    await decideErpPayee(await owner(), made.id, { expectedVersion: 1, ...VERIFY });
    const gone = await retireErpPayee(await clerk(), made.id, { expectedVersion: 2, retireCode: 'ACCOUNT_CHANGED' });
    expect(gone).toMatchObject({ replayed: false, payee: { status: 'RETIRED', retireCode: 'ACCOUNT_CHANGED', version: 3, can: { decide: false, retire: false } } });
    expect(await retireErpPayee(await clerk(), made.id, { expectedVersion: 2, retireCode: 'ACCOUNT_CHANGED' })).toMatchObject({ replayed: true });
    const again = await enter(supplier());
    expect(again).toMatchObject({ status: 'PENDING' });
    expect(again.id).not.toBe(made.id);
    // The database refuses to change an account in place.
    await expect(prisma.erpPayee.update({ where: { id: again.id }, data: { payeeAccountTail: '9999', version: 2 } })).rejects.toThrow(/ERP_PAYEE_FIXED/);
});

test('an account is checked, and a supplier payee names its supplier', async () => {
    const as = await clerk();
    expect(await reasonOf(createErpPayee(as, b.bookId, supplier({ iban: `${IBAN_ONE.slice(0, -1)}${IBAN_ONE.endsWith('9') ? '8' : '9'}` })))).toBe('ERP_IBAN_INVALID');
    expect(await reasonOf(createErpPayee(as, b.bookId, supplier({ bic: 'NOPE' })))).toBe('ERP_BIC_INVALID');
    expect(await reasonOf(createErpPayee(as, b.bookId, supplier({ legalName: '***' })))).toBe('ERP_FIELD_INVALID');
    expect(await reasonOf(createErpPayee(as, b.bookId, supplier({ supplierId: undefined })))).toBe('ERP_FIELD_INVALID');
    expect(await reasonOf(createErpPayee(as, b.bookId, other({ supplierId: b.supplierId })))).toBe('ERP_FIELD_INVALID');
    expect(await reasonOf(createErpPayee(as, b.bookId, supplier({ supplierId: 'nobody' })))).toBe('ERP_SUPPLIER_UNKNOWN');
});

test('the read compares the account with the newest approved bill and counts other holders', async () => {
    await approvedBill(IBAN_THREE, '0000000001', []);
    const made = await enter(supplier());
    expect(made.billAccount).toBe('DIFFERENT');
    await approvedBill(IBAN_ONE, '0000000002', ['IBAN_CHANGED']);
    expect((await getErpPayee(await owner(), made.id)).billAccount).toBe('SAME');

    const landlord = await enter(other({ iban: IBAN_ONE }));
    expect(landlord).toMatchObject({ billAccount: 'NOT_STATED', sharedWithPayees: 1 });
    expect((await listErpPayees(await owner(), b.bookId)).items.map((p) => p.sharedWithPayees)).toEqual([1, 1]);
    await retireErpPayee(await clerk(), landlord.id, { expectedVersion: 1, retireCode: 'ENTERED_IN_ERROR' });
    expect((await getErpPayee(await owner(), made.id)).sharedWithPayees).toBe(0);
});

test('an employee payee is payroll: unseen and undecided without the payroll key', async () => {
    const made = await enter(other({ payeeKind: 'EMPLOYEE', legalName: 'Ivan Petrov' }));
    await enter(other({ iban: IBAN_THREE }));
    const blind = await controller();
    expect((await listErpPayees(blind, b.bookId)).items.map((p) => p.payeeKind)).toEqual(['OTHER']);
    expect((await listErpPayees(blind, b.bookId, { payeeKind: 'EMPLOYEE' })).items).toEqual([]);
    expect(await reasonOf(getErpPayee(blind, made.id))).toBe('status-404');
    expect(await reasonOf(decideErpPayee(blind, made.id, { expectedVersion: 1, ...VERIFY }))).toBe('ERP_PAYROLL_VIEW_REQUIRED');
    expect(await reasonOf(retireErpPayee(blind, made.id, { expectedVersion: 1, retireCode: 'NO_LONGER_PAID' }))).toBe('ERP_PAYROLL_VIEW_REQUIRED');
    expect(await reasonOf(createErpPayee(blind, b.bookId, other({ payeeKind: 'EMPLOYEE' })))).toBe('ERP_PAYROLL_VIEW_REQUIRED');
    expect((await listErpPayees(await owner(), b.bookId)).items).toHaveLength(2);
    expect((await decideErpPayee(await owner(), made.id, { expectedVersion: 1, ...VERIFY })).payee.status).toBe('VERIFIED');
});

test('another workspace, a reader without the key and a caller that is not a person get nothing', async () => {
    const made = await enter(supplier());
    const stranger = await w.ctxOf(w.T2, 'owner2');
    expect(await reasonOf(getErpPayee(stranger, made.id))).toBe('status-404');
    expect(await reasonOf(decideErpPayee(stranger, made.id, { expectedVersion: 1, ...VERIFY }))).toBe('status-404');
    expect(await reasonOf(listErpPayees(stranger, b.bookId))).toBe('status-404');
    expect(await reasonOf(createErpPayee(stranger, b.bookId, supplier()))).toBe('status-404');
    expect(await reasonOf(listErpPayees(await w.ctxOf(w.T1, 'reader'), b.bookId))).toBe('ERP_TREASURY_VIEW_REQUIRED');
    expect(await reasonOf(createErpPayee({ ...(await clerk()), apiKeyId: 'key' }, b.bookId, supplier()))).toBe('ERP_PERSON_REQUIRED');
    expect((await getErpPayee(await owner(), made.id)).version).toBe(1);
});

test('the list is paged', async () => {
    for (const iban of [IBAN_ONE, IBAN_TWO, IBAN_THREE]) await enter(other({ iban }));
    const first = await listErpPayees(await clerk(), b.bookId, { limit: 2 });
    const rest = await listErpPayees(await clerk(), b.bookId, { limit: 2, cursor: first.nextCursor as string });
    expect([first.items.length, rest.items.length, rest.nextCursor]).toEqual([2, 1, null]);
    expect(new Set([...first.items, ...rest.items].map((p) => p.id)).size).toBe(3);
});
