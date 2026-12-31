/**
 * P21.H, MONEY OUT (Inflect Business): the payment flow of ERP standing alone,
 * reviewed end to end through its route handlers and usecases against the real
 * database with row-level security live. The provider is the synthetic one, in
 * process; nothing here can reach a bank.
 *
 * What is held: a payment leaves once, whatever is lost, repeated or late; a
 * changed beneficiary or an old approval sends nothing; nobody decides their
 * own work, in any number of sessions; and stopping releases stops nothing
 * else. Who sees what, and where ERP is off, is the boundary review's.
 */
import { createHash } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { NextRequest } from 'next/server';
import type { RequestContext } from '@/app-layer/types';
import type { PaymentProviderResult, PaymentRequest } from '@/lib/erp/payment-provider/contract';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { cmd, CODES } from '../helpers/erp-bank-fixture';
import { PAY_BIC, payDay, payeeIban, paymentBook, paymentTables, TREASURY_KEYS, type PaymentBook } from '../helpers/erp-payment-fixture';
import { createErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { getErpSubledgerReconciliation, getErpTrialBalance } from '@/app-layer/usecases/erp/ledger-reports';
import { createErpPayee, decideErpPayee, getErpPayee, retireErpPayee } from '@/app-layer/usecases/erp/payment-payees';
import { decideErpPaymentLimit, proposeErpPaymentLimit } from '@/app-layer/usecases/erp/payment-limits';
import { createErpPaymentObligation, decideErpPaymentObligation } from '@/app-layer/usecases/erp/payment-obligations';
import { createErpPaymentBatch, editErpPaymentBatch } from '@/app-layer/usecases/erp/payment-batches';
import { decideErpPaymentBatch, submitErpPaymentBatch } from '@/app-layer/usecases/erp/payment-approvals';
import { exportErpPaymentFile, refreshErpPaymentStatus, releaseErpPaymentBatch } from '@/app-layer/usecases/erp/payment-dispatch';
import { recordErpPaymentNotice } from '@/app-layer/usecases/erp/payment-notices';
import { readErpCashForecast } from '@/app-layer/usecases/erp/cash-forecast';
import { createErpCashBox } from '@/app-layer/usecases/erp/cash-boxes';
import { decideErpCashVoucher, proposeErpCashVoucher } from '@/app-layer/usecases/erp/cash-vouchers';
import { recordErpCashCount, reviewErpCashCount } from '@/app-layer/usecases/erp/cash-counts';
import * as payeesRoute from '@/app/api/t/[tenantSlug]/erp/books/[bookId]/payees/route';
import * as payeeDecisionRoute from '@/app/api/t/[tenantSlug]/erp/payees/[payeeId]/decision/route';
import * as payeeRetireRoute from '@/app/api/t/[tenantSlug]/erp/payees/[payeeId]/retire/route';
import * as batchesRoute from '@/app/api/t/[tenantSlug]/erp/books/[bookId]/payment-batches/route';
import * as submitRoute from '@/app/api/t/[tenantSlug]/erp/payment-batches/[batchId]/submit/route';
import * as decisionRoute from '@/app/api/t/[tenantSlug]/erp/payment-batches/[batchId]/decision/route';
import * as releaseRoute from '@/app/api/t/[tenantSlug]/erp/payment-batches/[batchId]/release/route';
import * as refreshRoute from '@/app/api/t/[tenantSlug]/erp/payment-batches/[batchId]/refresh/route';
import * as fileRoute from '@/app/api/t/[tenantSlug]/erp/payment-batches/[batchId]/file/route';
import * as noticesRoute from '@/app/api/t/[tenantSlug]/erp/payment-instructions/[instructionId]/notices/route';
import * as forecastRoute from '@/app/api/t/[tenantSlug]/erp/books/[bookId]/cash-forecast/route';

// The synthetic provider, counted, with an answer a test may put in its place.
type Answer = (request: PaymentRequest) => PaymentProviderResult | Promise<PaymentProviderResult>;
const mockProvider = { submitted: [] as PaymentRequest[], asked: 0, submit: null as Answer | null, statusOf: null as Answer | null };
jest.mock('@/lib/erp/payment-provider/resolve', () => {
    const { syntheticPaymentProvider: real } = jest.requireActual('@/lib/erp/payment-provider/synthetic');
    return {
        paymentProviderFor: () => ({
            submit: async (r: PaymentRequest) => { mockProvider.submitted.push(r); return (mockProvider.submit ?? real.submit)(r); },
            statusOf: async (r: PaymentRequest) => { mockProvider.asked += 1; return (mockProvider.statusOf ?? real.statusOf)(r); },
        }),
    };
});
// The brake is a leaf module, so stopping releases is rehearsed without editing it.
const mockBrake = { release: true };
jest.mock('@/lib/erp/payment-brake', () => Object.defineProperties({ ...jest.requireActual('@/lib/erp/payment-brake') }, {
    ERP_PAYMENT_RELEASE_ACTIVE: { enumerable: true, get: () => mockBrake.release },
}));
// A process that dies before its commit: the audit write of one action throws once, inside the transaction.
const mockCrash = { onAction: null as string | null };
jest.mock('@/app-layer/events/audit', () => {
    const actual = jest.requireActual('@/app-layer/events/audit');
    return {
        ...actual,
        logEvent: (...args: unknown[]) => {
            const entry = args[2] as { action?: string } | undefined;
            if (mockCrash.onAction !== null && entry?.action === mockCrash.onAction) {
                mockCrash.onAction = null;
                throw new Error('simulated crash');
            }
            return (actual.logEvent as (...a: unknown[]) => unknown)(...args);
        },
    };
});
// A session is a cookie the edge has checked; here it is the context it gives.
const mockSession = { ctx: null as RequestContext | null };
jest.mock('@/app-layer/context', () => {
    const actual = jest.requireActual('@/app-layer/context');
    return { ...actual, getTenantCtx: (...args: unknown[]) => (mockSession.ctx ? Promise.resolve(mockSession.ctx) : actual.getTenantCtx(...args)) };
});

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
let n = 0;
let w: ReturnType<typeof ledgerWorld>;
let b: PaymentBook;

beforeEach(async () => {
    Object.assign(mockProvider, { submitted: [], asked: 0, submit: null, statusOf: null });
    mockBrake.release = true;
    mockCrash.onAction = null;
    // An organization that bought ERP alone: no CRM, no GRC, no Audit.
    w = ledgerWorld(prisma, `erptr${++n}`, { explicitT1: true });
    await w.setUp();
    b = await paymentBook(prisma, w, { opening: '1000.00' });
});
afterEach(async () => {
    await w.tearDown([
        (q) => prisma.erpCashCount.deleteMany(q), (q) => prisma.erpCashVoucher.deleteMany(q), (q) => prisma.erpCashBox.deleteMany(q), ...paymentTables(prisma),
    ]);
});
afterAll(async () => { await prisma.$disconnect(); });

const PROVIDER = { channel: 'PROVIDER' as const, provider: 'SYNTHETIC' as const };
type Person = 'clerk' | 'owner' | 'controller';
type Json = Record<string, unknown>;
type Made = { id: string; version: number; status: string; contentHash: string | null };
/** One request of a signed-in person through the real handler. */
async function as(person: Person, handler: unknown, method: string, params: Record<string, string>, body?: unknown) {
    mockSession.ctx = await w.ctxOf(w.T1, person);
    try {
        const req = new NextRequest(`http://localhost/api/t/${w.T1}/erp`, {
            method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
        });
        const res = await (handler as (r: NextRequest, c: { params: Promise<Record<string, string>> }) => Promise<Response>)(req, { params: Promise.resolve({ tenantSlug: w.T1, ...params }) });
        const text = await res.text();
        const isJson = (res.headers.get('content-type') ?? '').includes('json');
        return { status: res.status, text, json: (isJson ? JSON.parse(text) : {}) as Json, headers: res.headers };
    } finally {
        mockSession.ctx = null;
    }
}
const refusal = (r: { status: number; json: Json }) => [r.status, (r.json.error as { details?: { reason?: string } } | undefined)?.details?.reason];
const batchOf = (r: { json: Json }) => r.json.batch as Made;
const book = () => ({ bookId: b.bookId });
const bodyOf = (lines: unknown[]) => ({ batchKind: 'SUPPLIER', bankAccountId: b.bankAccountId, executionDay: payDay(), lines, commandId: cmd() });
/** Prepared and submitted by the clerk. */
async function submitted(lines: unknown[]): Promise<Made> {
    const made = await as('clerk', batchesRoute.POST, 'POST', book(), bodyOf(lines));
    expect(made.status).toBe(200);
    const sent = await as('clerk', submitRoute.POST, 'POST', { batchId: batchOf(made).id }, { expectedVersion: 1 });
    expect(sent.status).toBe(200);
    return batchOf(sent);
}
const decide = (person: Person, batch: Made, contentHash = batch.contentHash) =>
    as(person, decisionRoute.POST, 'POST', { batchId: batch.id }, { expectedVersion: batch.version, decision: 'APPROVE', contentHash });
const release = (person: Person, batch: Made, how: Json = PROVIDER) => as(person, releaseRoute.POST, 'POST', { batchId: batch.id }, { expectedVersion: batch.version, ...how });
async function approvedBy(person: Person, lines: unknown[]): Promise<Made> {
    const yes = await decide(person, await submitted(lines));
    expect(yes.status).toBe(200);
    return batchOf(yes);
}

const linesOf = (batchId: string) => prisma.erpPaymentInstruction.findMany({ where: { batchId, lineState: { not: 'WITHDRAWN' } }, orderBy: { position: 'asc' } });
const states = async (batchId: string) => (await linesOf(batchId)).map((l) => l.lineState);
const dispatches = () => prisma.erpPaymentDispatch.findMany({ where: { tenantId: w.T1 }, orderBy: { createdAt: 'asc' } });
const written = () => Promise.all([
    prisma.erpPaymentDispatch.count({ where: { tenantId: w.T1 } }), prisma.erpJournal.count({ where: { tenantId: w.T1 } }), prisma.erpAllocation.count({ where: { tenantId: w.T1 } }),
    prisma.erpPaymentNotice.count({ where: { tenantId: w.T1 } }), prisma.erpPaymentInstruction.count({ where: { tenantId: w.T1 } }),
]);
const tamper = (sql: string, ...values: unknown[]) =>
    prisma.$transaction([prisma.$executeRawUnsafe('SET LOCAL session_replication_role = replica'), prisma.$executeRawUnsafe(sql, ...values)]);
const cents = (text: string) => Math.round(Number(text) * 100);
const euros = (minor: number) => (minor / 100).toFixed(2);

/** Held now, reserved by payments, available, expected out, and the last running figure, as the forecast's own route says. */
async function figures() {
    const r = await as('clerk', forecastRoute.GET, 'GET', book());
    expect(r.status).toBe(200);
    const eur = (r.json as unknown as Awaited<ReturnType<typeof readErpCashForecast>>).currencies.find((c) => c.currency === 'EUR');
    if (!eur) throw new Error('no euro figures');
    return [eur.actual, eur.reserved, eur.available, euros(eur.days.reduce((t, d) => t + cents(d.forecastOut), 0)), eur.days[eur.days.length - 1].running];
}
/** Cash that left, bills that were cleared and payments called settled are one amount, and the books agree. */
async function assertAligned(settledMinor: number) {
    const settled = await prisma.erpPaymentInstruction.aggregate({ where: { tenantId: w.T1, lineState: 'SETTLED' }, _sum: { amountMinor: true } });
    const bills = await prisma.erpOpenItem.findMany({ where: { tenantId: w.T1, documentRef: { startsWith: 'BILL-' } }, select: { id: true } });
    const cleared = await prisma.erpAllocation.aggregate({ where: { tenantId: w.T1, reversedAt: null, creditItemId: { in: bills.map((i) => i.id) } }, _sum: { amountMinor: true } });
    const trial = await getErpTrialBalance(await b.clerk(), b.bookId);
    const bank = trial.currencies[0].rows.find((r) => r.code === CODES.bank);
    const left = 100_000 - (cents(bank?.closingDebit ?? '0') - cents(bank?.closingCredit ?? '0'));
    expect([settled._sum.amountMinor ?? 0, cleared._sum.amountMinor ?? 0, left]).toEqual([settledMinor, settledMinor, settledMinor]);
    expect(trial.currencies.every((c) => c.balanced)).toBe(true);
    expect((await getErpSubledgerReconciliation(await b.clerk(), b.bookId)).agrees).toBe(true);
}
const owed = (items: string[]) => Promise.all(items.map((i) => b.owed(i)));
const three = async () => [await b.payable('BILL-1', '300.00'), await b.payable('BILL-2', '120.00'), await b.payable('BILL-3', '75.50')];

describe('the phase\'s failure case and release gate', () => {
    test('one settled, one rejected, one never answered, and the rejected one\'s payee changed before the retry: only that one returns', async () => {
        const items = await three();
        const [alfa, gama, silent] = [await b.payee('Alfa EOOD'), await b.payee('SYN REJECT Gama'), await b.payee('SYN SILENT Delta')];
        const batch = await approvedBy('owner', [b.line(items[0], alfa, '300.00'), b.line(items[1], gama, '120.00'), b.line(items[2], silent, '75.50')]);
        expect((await release('controller', batch)).status).toBe(200);
        expect(await states(batch.id)).toEqual(['ACCEPTED', 'REJECTED', 'UNKNOWN']);
        const [paid, rejected, unknown] = await linesOf(batch.id);
        await b.matched(await b.movedOut('300.00', paid.endToEndRef), [{ openItemId: items[0], amount: '300.00' }]);
        await assertAligned(30_000);
        // The held payment still reserves its money; the rejected one is only expected again.
        expect(await figures()).toEqual(['700.00', '75.50', '624.50', '120.00', '504.50']);

        // The payee's account changed: the old one is retired and pays nobody.
        const old = await prisma.erpPayee.findUniqueOrThrow({ where: { id: gama } });
        expect((await as('clerk', payeeRetireRoute.POST, 'POST', { payeeId: gama }, { expectedVersion: old.version, retireCode: 'ACCOUNT_CHANGED' })).status).toBe(200);
        const again = async (line: unknown) => refusal(await as('clerk', batchesRoute.POST, 'POST', book(), bodyOf([line])));
        expect(await again(b.line(items[1], gama, '120.00', rejected.id))).toEqual([409, 'ERP_PAYEE_NOT_VERIFIED']);
        const made = await as('clerk', payeesRoute.POST, 'POST', book(), {
            payeeKind: 'SUPPLIER', supplierId: b.supplierId, legalName: 'Gama EOOD', iban: payeeIban(), bic: PAY_BIC, commandId: cmd(),
        });
        const next = (made.json.payee as { id: string }).id;
        const retry = b.line(items[1], next, '120.00', rejected.id);
        expect(await again(retry)).toEqual([409, 'ERP_PAYEE_NOT_VERIFIED']);
        const verify = { expectedVersion: 1, decision: 'VERIFY', verifyMethod: 'BANK_CONFIRMATION', verifyEvidenceRef: 'LETTER-2' };
        expect(await as('clerk', payeeDecisionRoute.POST, 'POST', { payeeId: next }, verify)).toMatchObject({ status: 403 });
        expect((await as('owner', payeeDecisionRoute.POST, 'POST', { payeeId: next }, verify)).status).toBe(200);

        // The new account opens nothing but the rejected payment.
        expect(await again(b.line(items[0], next, '300.00', paid.id))).toEqual([409, 'ERP_PAYMENT_RETRY_INVALID']);
        expect(await again(b.line(items[2], next, '75.50', unknown.id))).toEqual([409, 'ERP_PAYMENT_RETRY_INVALID']);
        expect(await again(b.line(items[2], next, '75.50'))).toEqual([409, 'ERP_PAYMENT_EXCEEDS']);

        // It needs an approval of its own: the first batch's says nothing for it.
        const fresh = await submitted([retry]);
        expect((await release('controller', fresh))).toMatchObject({ status: 409 });
        expect(refusal(await decide('owner', fresh, batch.contentHash))).toEqual([409, 'ERP_PAYMENT_CONTENT_CHANGED']);
        expect(mockProvider.submitted).toHaveLength(1);
        const yes = batchOf(await decide('owner', fresh));
        expect((await release('controller', yes)).status).toBe(200);
        expect(await figures()).toEqual(['700.00', '195.50', '504.50', '0.00', '504.50']);
        const [second] = await linesOf(fresh.id);
        await b.matched(await b.movedOut('120.00', second.endToEndRef), [{ openItemId: items[1], amount: '120.00' }]);
        expect([await states(batch.id), await states(fresh.id), await owed(items)]).toEqual([['SETTLED', 'REJECTED', 'UNKNOWN'], ['SETTLED'], ['0.00', '0.00', '75.50']]);
        await assertAligned(42_000);
        expect(await figures()).toEqual(['580.00', '75.50', '504.50', '0.00', '504.50']);

        // Asked, the provider says the third was taken. Nothing is sent for it.
        expect((await as('clerk', refreshRoute.POST, 'POST', { batchId: batch.id }, {})).status).toBe(200);
        expect(await states(batch.id)).toEqual(['SETTLED', 'REJECTED', 'ACCEPTED']);
        await b.matched(await b.movedOut('75.50', unknown.endToEndRef), [{ openItemId: items[2], amount: '75.50' }]);
        await assertAligned(49_550);
        expect([await owed(items), await figures()]).toEqual([['0.00', '0.00', '0.00'], ['504.50', '0.00', '504.50', '0.00', '504.50']]);

        // Four instructions, three of them taken, each under one reference of ours and one of the provider's.
        const all = [...(await linesOf(batch.id)), ...(await linesOf(fresh.id))];
        expect(new Set(all.map((l) => l.endToEndRef)).size).toBe(4);
        expect(all.map((l) => l.providerLineRef)).toEqual([`SYN-${paid.endToEndRef}`, null, `SYN-${unknown.endToEndRef}`, `SYN-${second.endToEndRef}`]);
        expect(mockProvider.submitted.map((r) => r.lines.map((l) => l.amountMinor))).toEqual([[30_000, 12_000, 7_550], [12_000]]);
        expect(await dispatches()).toHaveLength(2);
    });

    test.each(['PROVIDER', 'BANK_FILE'] as const)('three payments by %s: two settlements clear two bills and two reservations, the third stays due, and doing it all again moves nothing', async (channel) => {
        const items = await three();
        const [alfa, beta, gama] = [await b.payee('Alfa EOOD'), await b.payee('Beta EOOD'), await b.payee('SYN REJECT Gama')];
        expect(await figures()).toEqual(['1000.00', '0.00', '1000.00', '495.50', '504.50']);
        const batch = await approvedBy('owner', [b.line(items[0], alfa, '300.00'), b.line(items[1], beta, '120.00'), b.line(items[2], gama, '75.50')]);
        const how = channel === 'PROVIDER' ? PROVIDER : { channel };
        expect((await release('controller', batch, how)).status).toBe(200);
        const download = () => as('clerk', fileRoute.GET, 'GET', { batchId: batch.id });
        const file = channel === 'BANK_FILE' ? await download() : null;
        if (file) {
            expect(file.headers.get('x-content-sha256')).toBe(createHash('sha256').update(file.text).digest('hex'));
            // Taken again before the bank has answered: the same bytes, and nothing written.
            const before = await written();
            expect((await download()).text).toBe(file.text);
            expect(await written()).toEqual(before);
            const lines = await linesOf(batch.id);
            for (const [i, said] of [{ state: 'ACCEPTED' }, { state: 'ACCEPTED' }, { state: 'REJECTED', code: 'ACCOUNT_CLOSED' }].entries()) {
                const told = await as('clerk', noticesRoute.POST, 'POST', { instructionId: lines[i].id }, { expectedVersion: lines[i].version, ...said, at: new Date().toISOString(), evidenceRef: 'STATUS-1', commandId: cmd() });
                expect(told.status).toBe(201);
            }
        }
        // An accepted payment is not a paid one: all three bills are owed and no cash has moved.
        expect([await states(batch.id), await owed(items)]).toEqual([['ACCEPTED', 'ACCEPTED', 'REJECTED'], ['300.00', '120.00', '75.50']]);
        expect(await figures()).toEqual(['1000.00', '420.00', '580.00', '75.50', '504.50']);
        const lines = await linesOf(batch.id);
        await b.matched(await b.movedOut('300.00', lines[0].endToEndRef), [{ openItemId: items[0], amount: '300.00' }]);
        expect(await figures()).toEqual(['700.00', '120.00', '580.00', '75.50', '504.50']);
        await b.matched(await b.movedOut('120.00', lines[1].endToEndRef), [{ openItemId: items[1], amount: '120.00' }]);
        const end = [['SETTLED', 'SETTLED', 'REJECTED'], ['0.00', '0.00', '75.50'], ['580.00', '0.00', '580.00', '75.50', '504.50']];
        const now = async () => [await states(batch.id), await owed(items), await figures()];
        expect(await now()).toEqual(end);
        await assertAligned(42_000);

        const [rows, sent] = [await written(), mockProvider.submitted.length];
        // The file still names the two that were paid and the one the bank refused.
        if (file) expect(refusal(await download())).toEqual([409, 'ERP_PAYMENT_FILE_OUT_OF_DATE']);
        else expect((await as('clerk', refreshRoute.POST, 'POST', { batchId: batch.id }, {})).status).toBe(200);
        for (const person of ['controller', 'owner'] as const) expect(await release(person, batch, how)).toMatchObject({ status: 200, json: { replayed: true } });
        expect(refusal(await release('owner', { ...batch, version: batch.version + 1 }, channel === 'PROVIDER' ? { channel: 'BANK_FILE' } : PROVIDER))).toEqual([409, 'ERP_PAYMENT_ALREADY_RELEASED']);
        expect([await written(), mockProvider.submitted.length, await now()]).toEqual([rows, sent, end]);
        await assertAligned(42_000);
    });
});

describe('after the approval', () => {
    test('a beneficiary replaced after approval sends nothing until the new one is approved, and only the new account is paid', async () => {
        const item = await b.payable('BILL-1', '300.00');
        const first = await b.payee('Alfa EOOD');
        const batch = await approvedBy('owner', [b.line(item, first, '300.00')]);
        const { version } = await prisma.erpPayee.findUniqueOrThrow({ where: { id: first } });
        await retireErpPayee(await b.clerk(), first, { expectedVersion: version, retireCode: 'ACCOUNT_CHANGED' });
        expect(refusal(await release('controller', batch))).toEqual([409, 'ERP_PAYEE_NOT_VERIFIED']);

        // Putting the new account in the batch withdraws the approval it had.
        const second = await b.payee('Alfa EOOD');
        const edited = (await editErpPaymentBatch(await b.clerk(), batch.id, { expectedVersion: batch.version, lines: [b.line(item, second, '300.00')] })).batch;
        expect(edited).toMatchObject({ status: 'PREPARED' });
        const unapproved = await release('controller', { ...batch, version: edited.version });
        expect(unapproved.status).toBe(409);
        const sent = (await submitErpPaymentBatch(await b.clerk(), batch.id, { expectedVersion: edited.version })).batch as Made;
        expect(sent.contentHash).not.toBe(batch.contentHash);
        expect(refusal(await decide('owner', sent, batch.contentHash))).toEqual([409, 'ERP_PAYMENT_CONTENT_CHANGED']);
        expect([mockProvider.submitted, await dispatches()]).toEqual([[], []]);

        expect((await release('controller', batchOf(await decide('owner', sent)))).status).toBe(200);
        const [line] = await linesOf(batch.id);
        expect(line).toMatchObject({ payeeId: second, lineState: 'ACCEPTED' });
        const account = (await getErpPayee(await b.clerk(), second)).iban;
        expect(mockProvider.submitted).toHaveLength(1);
        expect(mockProvider.submitted[0].lines.map((l) => l.payeeAccount)).toEqual([account]);
    });

    test('an approval past its days sends nothing; approved again, the same batch leaves once', async () => {
        const item = await b.payable('BILL-1', '300.00');
        const batch = await approvedBy('owner', [b.line(item, await b.payee('Alfa EOOD'), '300.00')]);
        await tamper(`UPDATE "ErpPaymentBatch" SET "approvalExpiresAt" = now() - interval '1 minute' WHERE "id" = $1`, batch.id);
        expect(refusal(await release('controller', batch))).toEqual([409, 'ERP_PAYMENT_APPROVAL_EXPIRED']);
        expect([mockProvider.submitted, await dispatches(), await states(batch.id)]).toEqual([[], [], ['PREPARED']]);
        const [line] = await linesOf(batch.id);
        const edited = (await editErpPaymentBatch(await b.clerk(), batch.id, { expectedVersion: batch.version, lines: [b.line(item, line.payeeId, '300.00')] })).batch;
        const sent = (await submitErpPaymentBatch(await b.clerk(), batch.id, { expectedVersion: edited.version })).batch as Made;
        expect((await release('controller', batchOf(await decide('owner', sent)))).status).toBe(200);
        expect([mockProvider.submitted.length, await states(batch.id)]).toEqual([1, ['ACCEPTED']]);
    });

    test('an approver who was demoted, lost the key or left between the approval and the release no longer counts, and neither does such a releaser', async () => {
        const batch = await approvedBy('controller', [b.line(await b.payable('BILL-1', '300.00'), await b.payee('Alfa EOOD'), '300.00')]);
        const whole = { role: 'OWNER' as const, status: 'ACTIVE' as const, restrictedAccess: TREASURY_KEYS };
        const at = (who: Person) => ({ tenantId_userId: { tenantId: w.T1, userId: w.user[who] } });
        for (const lost of [{ role: 'EDITOR' as const }, { restrictedAccess: ['erp.bank_view'] }, { status: 'DEACTIVATED' as const }]) {
            await prisma.tenantMembership.update({ where: at('controller'), data: lost });
            expect(refusal(await release('owner', batch))).toEqual([409, 'ERP_PAYMENT_APPROVER_STANDING']);
            await prisma.tenantMembership.update({ where: at('controller'), data: whole });
        }
        await prisma.tenantMembership.delete({ where: at('controller') });
        expect(refusal(await release('owner', batch))).toEqual([409, 'ERP_PAYMENT_APPROVER_STANDING']);
        await prisma.tenantMembership.create({ data: { tenantId: w.T1, userId: w.user.controller, ...whole } });
        // The releaser's own standing is read when they ask.
        await prisma.tenantMembership.update({ where: at('owner'), data: { restrictedAccess: ['erp.bank_view'] } });
        expect((await release('owner', batch)).status).toBe(403);
        await prisma.tenantMembership.update({ where: at('owner'), data: { restrictedAccess: TREASURY_KEYS } });
        expect([mockProvider.submitted, await dispatches()]).toEqual([[], []]);
        expect((await release('owner', batch)).status).toBe(200);
        expect(mockProvider.submitted).toHaveLength(1);
    });
});

describe('what comes back, or does not', () => {
    test('a batch refused whole reserves nothing and is paid once under a new approval; words after the money moved change nothing', async () => {
        const items = [await b.payable('BILL-1', '300.00'), await b.payable('BILL-2', '120.00')];
        const [refuse, beta] = [await b.payee('SYN REFUSE Alfa'), await b.payee('Beta EOOD')];
        const batch = await approvedBy('owner', [b.line(items[0], refuse, '300.00'), b.line(items[1], beta, '120.00')]);
        expect((await release('controller', batch)).status).toBe(200);
        expect([await dispatches(), await states(batch.id)]).toMatchObject([[{ dispatchState: 'REFUSED' }], ['REJECTED', 'REJECTED']]);
        expect(await figures()).toEqual(['1000.00', '0.00', '1000.00', '420.00', '580.00']);
        const [, second] = await linesOf(batch.id);
        const next = await approvedBy('owner', [b.line(items[1], beta, '120.00', second.id)]);
        expect((await release('controller', next)).status).toBe(200);
        const [line] = await linesOf(next.id);
        const match = await b.matched(await b.movedOut('120.00', line.endToEndRef), [{ openItemId: items[1], amount: '120.00' }]);
        await assertAligned(12_000);

        const told = async (notice: Json) => {
            mockProvider.statusOf = () => ({ ok: true, value: { known: true, batchRef: `SYN-${next.id}`, lines: [{ endToEndRef: line.endToEndRef, ...notice }] } });
            await refreshErpPaymentStatus(await b.clerk(), next.id);
        };
        const stood = await linesOf(next.id);
        const [heard] = await prisma.erpPaymentNotice.findMany({ where: { instructionId: line.id } });
        const at = (minutes: number) => new Date(heard.noticeAt.getTime() + minutes * 60_000).toISOString();
        const reversed = { state: 'REJECTED', code: 'AM04' };
        await told({ noticeId: heard.noticeKey, state: 'ACCEPTED', at: at(0) }); // the same again
        await told({ noticeId: heard.noticeKey, ...reversed, at: at(5) }); // the same key, another story
        await told({ noticeId: 'OLD-1', ...reversed, at: at(-60) }); // out of order
        expect((await linesOf(next.id)).map((l) => [l.lineState, l.settledMatchId, l.version])).toEqual(stood.map((l) => [l.lineState, l.settledMatchId, l.version]));
        await told({ noticeId: 'NEW-1', ...reversed, at: at(60) }); // and a real contradiction
        await told({ noticeId: 'NEW-1', ...reversed, at: at(60) });
        expect((await linesOf(next.id)).map((l) => [l.lineState, l.settledMatchId])).toEqual([['SETTLED', match]]);
        const kept = await prisma.erpPaymentNotice.findMany({ where: { instructionId: line.id }, orderBy: { createdAt: 'asc' } });
        expect(kept.map((k) => k.outcome)).toEqual(['APPLIED', 'CONFLICT', 'CONFLICT']);
        expect(await owed(items)).toEqual(['300.00', '0.00']);
        await assertAligned(12_000);
        expect(mockProvider.submitted).toHaveLength(2);
    });

    test('a first attempt, a lost answer asked for twice at once and a crash recovered all end in one payment each', async () => {
        const ends: unknown[] = [];
        for (const [i, how] of (['CLEAN', 'TIMEOUT', 'CRASH'] as const).entries()) {
            const item = await b.payable(`BILL-${i + 1}`, '100.00');
            const batch = await approvedBy('owner', [b.line(item, await b.payee(how === 'TIMEOUT' ? 'SYN TIMEOUT Alfa' : 'Alfa EOOD'), '100.00')]);
            const sent = mockProvider.submitted.length;
            if (how === 'CRASH') mockCrash.onAction = 'ERP_PAYMENT_PROVIDER_ANSWERED';
            const first = await release('controller', batch);
            expect(first.status).toBe(how === 'CRASH' ? 500 : 200);
            expect(await states(batch.id)).toEqual([{ CLEAN: 'ACCEPTED', TIMEOUT: 'UNKNOWN', CRASH: 'DISPATCHED' }[how]]);
            // The retry: releasing again answers the release there was, and sends nothing.
            expect(await release('owner', batch)).toMatchObject({ status: 200, json: { replayed: true } });
            if (how === 'CRASH') await tamper(`UPDATE "ErpPaymentDispatch" SET "createdAt" = "createdAt" - interval '10 minutes' WHERE "batchId" = $1`, batch.id);
            if (how !== 'CLEAN') await Promise.all([refreshErpPaymentStatus(await b.clerk(), batch.id), refreshErpPaymentStatus(await b.controller(), batch.id)]);
            await refreshErpPaymentStatus(await b.clerk(), batch.id);
            const [line] = await linesOf(batch.id);
            await b.matched(await b.movedOut('100.00', line.endToEndRef), [{ openItemId: item, amount: '100.00' }]);
            const [done] = await linesOf(batch.id);
            const [dispatch, ...others] = await prisma.erpPaymentDispatch.findMany({ where: { batchId: batch.id } });
            const said = await prisma.erpPaymentNotice.findMany({ where: { instructionId: line.id } });
            ends.push({
                sent: mockProvider.submitted.length - sent, underOneKey: mockProvider.submitted[sent].idempotencyKey === dispatch.messageRef, dispatch: dispatch.dispatchState, others: others.length,
                line: [done.lineState, done.providerLineRef === `SYN-${done.endToEndRef}`, done.settledMatchId !== null], said: said.map((s) => s.outcome), owed: await b.owed(item),
            });
        }
        const once = { sent: 1, underOneKey: true, dispatch: 'SENT', others: 0, line: ['SETTLED', true, true], said: ['APPLIED'], owed: '0.00' };
        expect(ends).toEqual([once, once, once]);
        await assertAligned(30_000);
    });

    test('with releases stopped nothing new leaves, while what left is answered for, told, settled and read', async () => {
        const items = await three();
        const [timeout, alfa, waiting] = [await b.payee('SYN TIMEOUT Alfa'), await b.payee('Alfa EOOD'), await b.payee('Beta EOOD')];
        const lost = await approvedBy('owner', [b.line(items[0], timeout, '300.00')]);
        const byFile = await approvedBy('owner', [b.line(items[1], alfa, '120.00')]);
        const next = await approvedBy('owner', [b.line(items[2], waiting, '75.50')]);
        await release('controller', lost);
        await release('controller', byFile, { channel: 'BANK_FILE' });
        const file = await exportErpPaymentFile(await b.clerk(), byFile.id);

        mockBrake.release = false;
        for (const how of [PROVIDER, { channel: 'BANK_FILE' }]) expect(refusal(await release('controller', next, how))).toEqual([409, 'ERP_PAYMENT_RELEASE_PAUSED']);
        expect(await release('controller', lost)).toMatchObject({ status: 200, json: { replayed: true } });
        expect((await as('clerk', refreshRoute.POST, 'POST', { batchId: lost.id }, {})).status).toBe(200);
        expect(await states(lost.id)).toEqual(['ACCEPTED']);
        expect(await exportErpPaymentFile(await b.clerk(), byFile.id)).toEqual(file);
        const [line] = await linesOf(byFile.id);
        const say = { expectedVersion: line.version, state: 'ACCEPTED' as const, at: new Date().toISOString(), evidenceRef: 'STATUS-1', commandId: cmd() };
        expect(await recordErpPaymentNotice(await b.clerk(), line.id, say)).toMatchObject({ outcome: 'APPLIED' });
        await b.matched(await b.movedOut('300.00', (await linesOf(lost.id))[0].endToEndRef), [{ openItemId: items[0], amount: '300.00' }]);
        await b.matched(await b.movedOut('120.00', line.endToEndRef), [{ openItemId: items[1], amount: '120.00' }]);
        expect([await states(lost.id), await states(byFile.id), await states(next.id)]).toEqual([['SETTLED'], ['SETTLED'], ['PREPARED']]);
        await assertAligned(42_000);
        expect([mockProvider.submitted.length, (await dispatches()).length]).toEqual([1, 2]);
        expect(await figures()).toEqual(['580.00', '75.50', '504.50', '0.00', '504.50']);

        // Turned on again, the approval still stands and the batch leaves once.
        mockBrake.release = true;
        expect((await release('controller', next)).status).toBe(200);
        expect([mockProvider.submitted.length, await states(next.id)]).toEqual([2, ['ACCEPTED']]);
    });
});

describe('nobody decides their own work', () => {
    /** Each thing the owner recorded, as whoever decides it would. Nothing here may resolve for the owner. */
    async function ownWork() {
        const owner = await b.owner();
        const account = async (code: string, nature: 'DEBIT' | 'CREDIT') =>
            (await createErpAccount(await b.clerk(), b.bookId, { code, label: `Account ${code}`, nature, kind: 'POSTING', effectiveFrom: '2026-01-01' })).id;
        const [till, variance, tax] = [await account('501', 'DEBIT'), await account('699', 'DEBIT'), await account('454', 'CREDIT')];
        const transit = (await prisma.erpAccount.findFirstOrThrow({ where: { tenantId: w.T1, code: CODES.transit } })).id;
        const payee = (await createErpPayee(owner, b.bookId, { payeeKind: 'SUPPLIER', supplierId: b.supplierId, legalName: 'Own EOOD', iban: payeeIban(), bic: PAY_BIC, commandId: cmd() })).payee;
        const limit = (await proposeErpPaymentLimit(owner, b.bookId, { bankAccountId: b.bankAccountId, debtorBic: PAY_BIC, instructionMax: '9000.00', batchMax: '90000.00', dayMax: '900000.00', approvalDays: 30, commandId: cmd() })).limit;
        const office = (await createErpPayee(await b.clerk(), b.bookId, { payeeKind: 'TAX_AUTHORITY', legalName: 'Tax office', iban: payeeIban(), bic: PAY_BIC, commandId: cmd() })).payee;
        await decideErpPayee(owner, office.id, { expectedVersion: 1, decision: 'VERIFY', verifyMethod: 'OFFICIAL_REGISTER', verifyEvidenceRef: 'Register' });
        const amount = (await createErpPaymentObligation(owner, b.bookId, {
            obligationKind: 'TAX', sourceKey: 'VAT/1', sourceRevision: 1, label: 'VAT', payeeId: office.id, ledgerAccountId: tax, amount: '50.00', currency: 'EUR', dueDay: payDay(), commandId: cmd(),
        })).obligation;
        const made = (await createErpPaymentBatch(owner, b.bookId, {
            batchKind: 'SUPPLIER', bankAccountId: b.bankAccountId, executionDay: payDay(), lines: [b.line(await b.payable('BILL-1', '50.00'), await b.payee('Alfa EOOD'), '50.00')], commandId: cmd(),
        })).batch;
        const batch = (await submitErpPaymentBatch(owner, made.id, { expectedVersion: 1 })).batch;
        const box = await createErpCashBox(await b.clerk(), b.bookId, { boxLabel: 'Front desk', currency: 'EUR', ledgerAccountId: till, custodianUserId: w.user.controller });
        const voucherOf = async (ctx: RequestContext) => (await proposeErpCashVoucher(ctx, b.bookId, { commandId: cmd(), cashBoxId: box.id, kind: 'RECEIPT', amount: '80.00', day: payDay(), counterAccountId: transit, memo: 'Float' })).voucher;
        const float = await voucherOf(await b.clerk());
        await decideErpCashVoucher(owner, float.id, { expectedVersion: 1, decision: 'APPROVE' });
        const voucher = await voucherOf(owner);
        const count = (await recordErpCashCount(owner, b.bookId, { commandId: cmd(), cashBoxId: box.id, countDay: payDay(), denominations: [{ value: '20', pieces: 3 }] })).count;
        const acts: Record<string, (ctx: RequestContext) => Promise<unknown>> = {
            payee: (ctx) => decideErpPayee(ctx, payee.id, { expectedVersion: 1, decision: 'VERIFY', verifyMethod: 'BANK_CONFIRMATION', verifyEvidenceRef: 'LETTER' }),
            limit: (ctx) => decideErpPaymentLimit(ctx, limit.id, { expectedVersion: 1, decision: 'IN_FORCE' }),
            amount: (ctx) => decideErpPaymentObligation(ctx, amount.id, { expectedVersion: 1, decision: 'APPROVE' }),
            batch: (ctx) => decideErpPaymentBatch(ctx, batch.id, { expectedVersion: batch.version, decision: 'APPROVE', contentHash: batch.contentHash as string }),
            voucher: (ctx) => decideErpCashVoucher(ctx, voucher.id, { expectedVersion: 1, decision: 'APPROVE' }),
            count: (ctx) => reviewErpCashCount(ctx, count.id, { expectedVersion: 1, decision: 'ACCEPT', varianceCode: 'UNEXPLAINED', varianceAccountId: variance }),
        };
        return { acts, batch, owner };
    }

    test('a payee, a limit, an amount, a batch, a voucher and a count wait for somebody else, whichever way their author asks', async () => {
        const { acts, batch, owner } = await ownWork();
        const status = async () => [
            (await prisma.erpPayee.findFirstOrThrow({ where: { tenantId: w.T1, createdByUserId: w.user.owner } })).payeeStatus,
            await prisma.erpPaymentLimit.count({ where: { tenantId: w.T1, limitStatus: 'IN_FORCE', proposedByUserId: w.user.owner } }),
            await prisma.erpPaymentApproval.count({ where: { tenantId: w.T1 } }), await prisma.erpJournal.count({ where: { tenantId: w.T1 } }),
        ];
        const before = await status();
        // Two sessions of the same person, at the same moment.
        const other = await b.owner();
        expect(other.requestId).not.toBe(owner.requestId);
        const own = Object.fromEntries(await Promise.all(Object.entries(acts).map(async ([what, act]) => [what, await Promise.all([reasonOf(act(owner)), reasonOf(act(other))])])));
        const twice = (reason: string) => [reason, reason];
        expect(own).toEqual({
            payee: twice('ERP_PAYMENT_SELF_APPROVAL'), limit: twice('ERP_PAYMENT_SELF_APPROVAL'), amount: twice('ERP_PAYMENT_SELF_APPROVAL'), batch: twice('ERP_PAYMENT_SELF_APPROVAL'),
            voucher: twice('ERP_PAYMENT_SELF_APPROVAL'), count: twice('ERP_CASH_COUNT_NOT_INDEPENDENT'),
        });
        // Nor through a key of theirs, an agent or a job; nor may anybody else's.
        for (const who of [owner, await b.controller()]) {
            for (const machine of [{ apiKeyId: 'key-1' }, { agentId: 'agent-1' }, { actorType: 'JOB' as const }]) {
                const said = await Promise.all(Object.values(acts).map((act) => reasonOf(act({ ...who, ...machine }))));
                expect(said).toEqual(Object.keys(acts).map(() => 'ERP_PERSON_REQUIRED'));
            }
        }
        // The clerk prepares money out and decides none of it.
        for (const act of Object.values(acts)) expect(await reasonOf(act(await b.clerk()))).toBe('ERP_ACCOUNTING_APPROVE_REQUIRED');
        expect(await status()).toEqual(before);

        // Somebody else decides each of them, except the drawer they keep themselves.
        const controller = await b.controller();
        for (const what of ['payee', 'limit', 'amount', 'batch', 'voucher'] as const) expect([what, await reasonOf(acts[what](controller))]).toEqual([what, 'resolved']);
        expect(await reasonOf(acts.count(controller))).toBe('ERP_CASH_COUNT_NOT_INDEPENDENT');

        // Whoever prepared a batch does not release it either, and no machine does.
        const yes = await prisma.erpPaymentBatch.findUniqueOrThrow({ where: { id: batch.id } });
        const send = (ctx: RequestContext) => reasonOf(releaseErpPaymentBatch(ctx, batch.id, { expectedVersion: yes.version, ...PROVIDER }));
        expect(await send(owner)).toBe('ERP_PAYMENT_SELF_APPROVAL');
        for (const machine of [{ apiKeyId: 'key-1' }, { agentId: 'agent-1' }, { actorType: 'JOB' as const }]) expect(await send({ ...controller, ...machine })).toBe('ERP_PERSON_REQUIRED');
        expect(await send(await b.clerk())).toBe('ERP_ACCOUNTING_APPROVE_REQUIRED');
        expect(mockProvider.submitted).toHaveLength(0);
    });
});
