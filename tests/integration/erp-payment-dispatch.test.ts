/**
 * P21.3 — RELEASING A BATCH ONCE, AND WHAT IS SAID AFTERWARDS (Inflect
 * Business), against the real database with row-level security live. The
 * provider is the synthetic one, in process, with a counter on it: nothing in
 * this suite can reach a network, and every file is a test file.
 *
 * A lost answer is never sent again: it is held until somebody asks. A notice
 * that comes twice, with other content or late changes nothing. An acceptance
 * after a rejection holds the payment and stops the one prepared instead.
 */
import type { PrismaClient } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import type { PaymentProviderResult, PaymentRequest } from '@/lib/erp/payment-provider/contract';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { cmd, grantRestricted, IBAN_MAIN } from '../helpers/erp-bank-fixture';
import { callRoute } from '../helpers/erp-payment-master-fixture';
import { PAY_BIC, payDay, payeeIban, paymentBook, paymentTables, TREASURY_KEYS, type PaymentBook } from '../helpers/erp-payment-fixture';
import { generateApiKey } from '@/lib/auth/api-key-auth';
import { createErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { createErpPayee, decideErpPayee } from '@/app-layer/usecases/erp/payment-payees';
import { createErpPaymentObligation, decideErpPaymentObligation } from '@/app-layer/usecases/erp/payment-obligations';
import { createErpPaymentBatch, readErpPaymentBatch } from '@/app-layer/usecases/erp/payment-batches';
import { decideErpPaymentBatch, submitErpPaymentBatch } from '@/app-layer/usecases/erp/payment-approvals';
import { exportErpPaymentFile, refreshErpPaymentStatus, releaseErpPaymentBatch } from '@/app-layer/usecases/erp/payment-dispatch';
import { getErpPaymentInstruction, recordErpPaymentNotice } from '@/app-layer/usecases/erp/payment-notices';
import { linkErpPaymentSettlement } from '@/app-layer/usecases/erp/payment-settlement';
import * as releaseRoute from '@/app/api/t/[tenantSlug]/erp/payment-batches/[batchId]/release/route';
import * as refreshRoute from '@/app/api/t/[tenantSlug]/erp/payment-batches/[batchId]/refresh/route';
import * as fileRoute from '@/app/api/t/[tenantSlug]/erp/payment-batches/[batchId]/file/route';
import * as noticesRoute from '@/app/api/t/[tenantSlug]/erp/payment-instructions/[instructionId]/notices/route';
import * as settlementRoute from '@/app/api/t/[tenantSlug]/erp/payment-instructions/[instructionId]/settlement/route';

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
// A process that dies before its commit: the audit write of one action throws
// once, inside the transaction, so everything it wrote rolls back.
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
const w = ledgerWorld(prisma, 'erppd');
let b: PaymentBook;
let key = '';
let bills = 0;

beforeAll(async () => {
    await w.setUp();
    b = await paymentBook(prisma, w);
    const { plaintext, keyHash, keyPrefix } = generateApiKey();
    await prisma.tenantApiKey.create({ data: { tenantId: w.T1, name: 'all scopes', keyPrefix, keyHash, scopes: ['*'], createdById: w.user.owner } });
    key = plaintext;
});
beforeEach(() => { Object.assign(mockProvider, { submitted: [], asked: 0, submit: null, statusOf: null }); mockBrake.release = true; mockCrash.onAction = null; });
afterAll(async () => {
    await w.tearDown([(q) => prisma.tenantApiKey.deleteMany(q), ...paymentTables(prisma)]);
    await prisma.$disconnect();
});

const PROVIDER = { channel: 'PROVIDER' as const, provider: 'SYNTHETIC' as const };
const FILE = { channel: 'BANK_FILE' as const };
const linesOf = (batchId: string) => prisma.erpPaymentInstruction.findMany({ where: { batchId, lineState: { not: 'WITHDRAWN' } }, orderBy: { position: 'asc' } });
const states = async (batchId: string) => (await linesOf(batchId)).map((l) => [l.lineState, l.stateCode]);
const dispatchOf = (batchId: string) => prisma.erpPaymentDispatch.findMany({ where: { batchId } });
const notices = (instructionId: string) => prisma.erpPaymentNotice.findMany({ where: { instructionId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
const audited = (action: string, entityId: string) => prisma.auditLog.findMany({ where: { tenantId: w.T1, action, entityId }, orderBy: { createdAt: 'asc' } });

/** An approved batch paying a bill of its own to each named payee. */
async function approved(...names: string[]) {
    const items = [];
    for (const name of names) {
        const item = await b.payable(`D-${++bills}`, '50.00');
        items.push({ item, payee: await b.payee(name) });
    }
    const batch = await b.approved(items.map((i) => b.line(i.item, i.payee, '50.00')));
    return { batch, items };
}
async function released(how: typeof PROVIDER | typeof FILE, ...names: string[]) {
    const made = await approved(...names);
    await releaseErpPaymentBatch(await b.owner(), made.batch.id, { expectedVersion: made.batch.version, ...how });
    return made;
}
const say = async (id: string, state: 'ACCEPTED' | 'REJECTED', more: { code?: string; at?: Date; commandId?: string; expectedVersion?: number } = {}) =>
    recordErpPaymentNotice(await b.clerk(), id, {
        expectedVersion: more.expectedVersion ?? (await prisma.erpPaymentInstruction.findUniqueOrThrow({ where: { id } })).version,
        state, code: more.code, at: (more.at ?? new Date()).toISOString(), evidenceRef: 'BANK-MESSAGE-1', commandId: more.commandId ?? cmd(),
    });
const answer = (batchId: string, lines: unknown[]): PaymentProviderResult => ({ ok: true, value: { known: true, batchRef: `SYN-${batchId}`, lines } });

test('two people releasing at once send the batch once', async () => {
    const { batch } = await approved('Alfa EOOD');
    const [owner, controller] = [await b.owner(), await b.controller()];
    const input = { expectedVersion: batch.version, ...PROVIDER };
    const done = await Promise.all([releaseErpPaymentBatch(owner, batch.id, input), releaseErpPaymentBatch(controller, batch.id, input)]);
    expect(done.map((d) => d.replayed).sort()).toEqual([false, true]);
    expect(mockProvider.submitted).toHaveLength(1);
    expect(mockProvider.submitted[0]).toMatchObject({ environment: 'TEST', currency: 'EUR', lines: [{ amountMinor: 5000 }] });
    expect(await dispatchOf(batch.id)).toMatchObject([{ dispatchState: 'SENT', environment: 'TEST', messageRef: mockProvider.submitted[0].idempotencyKey }]);
    expect(await states(batch.id)).toEqual([['ACCEPTED', null]]);
});

test('a process that dies after sending leaves the batch waiting, then held, and asking settles it without sending again', async () => {
    const { batch } = await approved('Alfa EOOD', 'SYN REJECT Gama');
    mockCrash.onAction = 'ERP_PAYMENT_PROVIDER_ANSWERED';
    await expect(releaseErpPaymentBatch(await b.owner(), batch.id, { expectedVersion: batch.version, ...PROVIDER })).rejects.toThrow('simulated crash');
    expect([await dispatchOf(batch.id), await states(batch.id)]).toMatchObject([[{ dispatchState: 'SENDING' }], [['DISPATCHED', null], ['DISPATCHED', null]]]);

    // Releasing again is the same release, and an answer may still be coming.
    expect(await releaseErpPaymentBatch(await b.controller(), batch.id, { expectedVersion: batch.version, ...PROVIDER })).toMatchObject({ replayed: true });
    expect(await refreshErpPaymentStatus(await b.clerk(), batch.id)).toMatchObject({ asked: false });
    expect([mockProvider.submitted.length, mockProvider.asked]).toEqual([1, 0]);

    // Past its grace it is unknown, and somebody may ask.
    await prisma.$transaction([
        prisma.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`),
        prisma.$executeRawUnsafe(`UPDATE "ErpPaymentDispatch" SET "createdAt" = "createdAt" - interval '10 minutes' WHERE "batchId" = $1`, batch.id),
    ]);
    mockProvider.statusOf = () => ({ ok: false, failure: 'UNAVAILABLE' });
    expect(await refreshErpPaymentStatus(await b.clerk(), batch.id)).toMatchObject({ asked: true });
    expect([await dispatchOf(batch.id), await states(batch.id)]).toMatchObject([[{ dispatchState: 'UNKNOWN' }], [['UNKNOWN', 'NO_ANSWER'], ['UNKNOWN', 'NO_ANSWER']]]);
    expect((await linesOf(batch.id)).map((l) => l.holdOwnerUserId)).toEqual([w.user.owner, w.user.owner]);
    mockProvider.statusOf = null;
    await refreshErpPaymentStatus(await b.clerk(), batch.id);
    expect([await dispatchOf(batch.id), await states(batch.id)]).toMatchObject([[{ dispatchState: 'SENT' }], [['ACCEPTED', null], ['REJECTED', 'AC04']]]);
    expect(mockProvider.submitted).toHaveLength(1);
});

test('a batch accepted behind a timeout is held until asked, and holds what it pays', async () => {
    const { batch, items } = await released(PROVIDER, 'SYN TIMEOUT Alfa', 'Beta EOOD');
    expect([await dispatchOf(batch.id), await states(batch.id)]).toMatchObject([[{ dispatchState: 'UNKNOWN' }], [['UNKNOWN', 'NO_ANSWER'], ['UNKNOWN', 'NO_ANSWER']]]);
    expect(await reasonOf(b.approved([b.line(items[0].item, items[0].payee, '50.00')]))).toBe('ERP_PAYMENT_EXCEEDS');
    await refreshErpPaymentStatus(await b.clerk(), batch.id);
    expect([await dispatchOf(batch.id), await states(batch.id)]).toMatchObject([[{ dispatchState: 'SENT' }], [['ACCEPTED', null], ['ACCEPTED', null]]]);
    // Asked again, the same words change nothing.
    const versions = (await linesOf(batch.id)).map((l) => l.version);
    await refreshErpPaymentStatus(await b.clerk(), batch.id);
    expect((await linesOf(batch.id)).map((l) => l.version)).toEqual(versions);
    expect(await notices((await linesOf(batch.id))[0].id)).toHaveLength(1);
    expect(mockProvider.submitted).toHaveLength(1);
});

test('a provider that throws, answers in a shape ERP does not know, or knows no such batch settles nothing', async () => {
    mockProvider.submit = () => { throw new Error('socket'); };
    const threw = await released(PROVIDER, 'Alfa EOOD');
    expect(await states(threw.batch.id)).toEqual([['UNKNOWN', 'NO_ANSWER']]);
    mockProvider.submit = () => ({ ok: true, value: { known: true, batchRef: 'X', lines: [{ state: 'PAID' }] } });
    const odd = await released(PROVIDER, 'Alfa EOOD');
    expect(await states(odd.batch.id)).toEqual([['UNKNOWN', 'NO_ANSWER']]);
    mockProvider.statusOf = () => ({ ok: true, value: { known: false } });
    await refreshErpPaymentStatus(await b.clerk(), odd.batch.id);
    expect([await dispatchOf(odd.batch.id), await states(odd.batch.id)]).toMatchObject([[{ dispatchState: 'UNKNOWN' }], [['UNKNOWN', 'NO_ANSWER']]]);
    // A person who read it at the bank may end the hold; nothing else does.
    const [line] = await linesOf(odd.batch.id);
    expect(await say(line.id, 'REJECTED', { code: 'NEVER_RECEIVED' })).toMatchObject({ outcome: 'APPLIED', payment: { state: 'REJECTED', stateCode: 'NEVER_RECEIVED' } });
    // It had taken it after all: held again rather than paid again.
    mockProvider.statusOf = null;
    await refreshErpPaymentStatus(await b.clerk(), odd.batch.id);
    expect(await states(odd.batch.id)).toEqual([['UNKNOWN', 'CONFLICTING_NOTICES']]);
});

test('a batch the provider refuses whole took nothing: every payment may be made again', async () => {
    const { batch, items } = await released(PROVIDER, 'SYN REFUSE Alfa', 'Beta EOOD');
    expect([await dispatchOf(batch.id), await states(batch.id)]).toMatchObject([[{ dispatchState: 'REFUSED', refusalCode: 'BATCH_REFUSED' }], [['REJECTED', 'PROVIDER_REFUSED'], ['REJECTED', 'PROVIDER_REFUSED']]]);
    expect(await refreshErpPaymentStatus(await b.clerk(), batch.id)).toMatchObject({ asked: false });
    const [, second] = await linesOf(batch.id);
    const again = await b.approved([b.line(items[1].item, items[1].payee, '50.00', second.id)]);
    await releaseErpPaymentBatch(await b.owner(), again.id, { expectedVersion: again.version, ...PROVIDER });
    expect(await states(again.id)).toEqual([['ACCEPTED', null]]);
});

test('a notice said twice, with other content, or late changes nothing, and each is on record', async () => {
    const { batch } = await released(PROVIDER, 'Alfa EOOD', 'Beta EOOD');
    const [alfa, beta] = await linesOf(batch.id);
    const at = (minutes: number) => new Date((alfa.lastNoticeAt as Date).getTime() + minutes * 60_000).toISOString();
    const [first] = await notices(alfa.id);
    const tell = async (...lines: unknown[]) => { mockProvider.statusOf = () => answer(batch.id, lines); await refreshErpPaymentStatus(await b.clerk(), batch.id); };

    // The same key saying the opposite.
    await tell({ noticeId: first.noticeKey, endToEndRef: alfa.endToEndRef, state: 'REJECTED', code: 'AM04', at: at(5) });
    expect(await linesOf(batch.id)).toEqual([alfa, beta]);
    expect(await notices(alfa.id)).toHaveLength(1);
    expect((await audited('ERP_PAYMENT_NOTICE_REFUSED', alfa.id)).map((a) => (a.detailsJson as { reason: string }).reason)).toEqual(['KEY_REUSED']);
    // An older rejection arriving after the acceptance.
    await tell({ noticeId: 'LATE-1', endToEndRef: alfa.endToEndRef, state: 'REJECTED', code: 'AM04', at: at(-60) });
    expect(await linesOf(batch.id)).toEqual([alfa, beta]);
    expect((await notices(alfa.id)).map((x) => x.outcome)).toEqual(['APPLIED', 'STALE']);
    // A payment of no batch of ours.
    await tell({ noticeId: 'ODD-1', endToEndRef: 'P999-1-NOBODY', state: 'REJECTED', code: 'AM04', at: at(5) });
    expect((await audited('ERP_PAYMENT_NOTICE_REFUSED', batch.id)).map((a) => (a.detailsJson as { reason: string }).reason)).toEqual(['NO_SUCH_PAYMENT']);
    expect(await linesOf(batch.id)).toEqual([alfa, beta]);
    // A provider that says it settled has not moved our cash.
    await tell({ noticeId: 'SETTLED-1', endToEndRef: beta.endToEndRef, state: 'SETTLED', at: at(6) });
    expect((await linesOf(batch.id))[1]).toMatchObject({ lineState: 'ACCEPTED', stateCode: 'PROVIDER_SETTLED', settledMatchId: null });
    // A newer rejection does count.
    await tell({ noticeId: 'NEW-1', endToEndRef: alfa.endToEndRef, state: 'REJECTED', code: 'AM04', at: at(10) });
    expect((await linesOf(batch.id))[0]).toMatchObject({ lineState: 'REJECTED', stateCode: 'AM04' });
});

test('a rejected payment the bank then accepts is held, and the one prepared instead cannot leave', async () => {
    const { batch, items } = await released(FILE, 'Alfa EOOD');
    const [line] = await linesOf(batch.id);
    await say(line.id, 'REJECTED', { code: 'ACCOUNT_CLOSED' });
    const retry = await b.approved([b.line(items[0].item, items[0].payee, '50.00', line.id)]);
    expect(await say(line.id, 'ACCEPTED', { at: new Date(Date.now() + 1000) })).toMatchObject({ outcome: 'CONFLICT', payment: { state: 'UNKNOWN', stateCode: 'CONFLICTING_NOTICES', holdOwnerUserId: w.user.owner } });
    // The held payment takes the item's room again.
    expect(await reasonOf(releaseErpPaymentBatch(await b.owner(), retry.id, { expectedVersion: retry.version, ...PROVIDER }))).toBe('ERP_PAYMENT_EXCEEDS');
    expect([mockProvider.submitted.length, (await dispatchOf(retry.id)).length, await states(retry.id)]).toEqual([0, 0, [['PREPARED', null]]]);
    const held = await audited('ERP_PAYMENT_HELD', line.id);
    expect(held.map((a) => a.detailsJson)).toMatchObject([{ retryState: 'PREPARED', code: 'CONFLICTING_NOTICES' }]);
    // The bank never paid it after all: the retry may go.
    await say(line.id, 'REJECTED', { code: 'NEVER_RECEIVED', at: new Date(Date.now() + 2000) });
    await releaseErpPaymentBatch(await b.owner(), retry.id, { expectedVersion: retry.version, ...PROVIDER });
    expect(await states(retry.id)).toEqual([['ACCEPTED', null]]);
});

test('a person\'s notice is kept once, by its command, and only by somebody who did not release the batch', async () => {
    const { batch } = await released(FILE, 'Alfa EOOD');
    const [line] = await linesOf(batch.id);
    const [commandId, at] = [cmd(), new Date()];
    const first = await say(line.id, 'ACCEPTED', { commandId, at, expectedVersion: line.version });
    expect(first).toMatchObject({ replayed: false, outcome: 'APPLIED' });
    expect(await say(line.id, 'ACCEPTED', { commandId, at, expectedVersion: line.version })).toMatchObject({ replayed: true, outcome: 'APPLIED', payment: { version: first.payment.version } });
    expect(await reasonOf(say(line.id, 'REJECTED', { commandId, at, code: 'ACCOUNT_CLOSED', expectedVersion: line.version }))).toBe('ERP_PAYMENT_NOTICE_COMMAND_REUSED');
    expect(await reasonOf(say(line.id, 'REJECTED', { code: 'ACCOUNT_CLOSED', expectedVersion: line.version }))).toBe('ERP_STALE_VERSION');
    expect(await reasonOf(say(line.id, 'REJECTED', { code: 'ACCOUNT_CLOSED', at: new Date(Date.now() - 86_400_000) }))).toBe('ERP_PAYMENT_NOTICE_TOO_EARLY');
    expect(await reasonOf(say(line.id, 'REJECTED'))).toBe('ERP_FIELD_INVALID');

    const own = { expectedVersion: first.payment.version, state: 'REJECTED' as const, code: 'ACCOUNT_CLOSED', at: new Date().toISOString(), evidenceRef: 'X-1', commandId: cmd() };
    expect(await reasonOf(recordErpPaymentNotice(await b.owner(), line.id, own))).toBe('ERP_PAYMENT_SELF_APPROVAL');
    expect(await reasonOf(recordErpPaymentNotice(await w.ctxOf(w.T2, 'owner2'), line.id, own))).toBe('status-404');
    expect(await reasonOf(recordErpPaymentNotice({ ...(await b.clerk()), apiKeyId: 'k' }, line.id, own))).toBe('ERP_PERSON_REQUIRED');
    expect(await getErpPaymentInstruction(await b.clerk(), line.id)).toMatchObject({ payment: { state: 'ACCEPTED' }, notices: [{ source: 'PERSON', state: 'ACCEPTED', evidenceRef: 'BANK-MESSAGE-1', recordedByUserId: w.user.clerk }] });

    // What the provider speaks for is not a person's to decide, until it is held.
    const byProvider = await released(PROVIDER, 'Alfa EOOD');
    expect(await reasonOf(say((await linesOf(byProvider.batch.id))[0].id, 'REJECTED', { code: 'ACCOUNT_CLOSED' }))).toBe('ERP_PAYMENT_NOT_HELD');
});

test('only an approved batch, by somebody who did not prepare it, while releases are on', async () => {
    const { batch } = await approved('Alfa EOOD');
    const release = (ctx: RequestContext, more: object = {}) => reasonOf(releaseErpPaymentBatch(ctx, batch.id, { expectedVersion: batch.version, ...PROVIDER, ...more }));
    expect(await release(await b.owner(), { expectedVersion: batch.version + 1 })).toBe('ERP_STALE_VERSION');
    expect(await release(await b.owner(), { provider: null })).toBe('ERP_FIELD_INVALID');
    expect(await release(await b.owner(), { channel: 'BANK_FILE' })).toBe('ERP_FIELD_INVALID');
    expect(await release(await w.ctxOf(w.T2, 'owner2'))).toBe('status-404');
    expect(await release({ ...(await b.owner()), apiKeyId: 'k' })).toBe('ERP_PERSON_REQUIRED');
    expect(await release(await b.clerk())).not.toBe('resolved');
    expect(await reasonOf(refreshErpPaymentStatus(await b.clerk(), batch.id))).toBe('ERP_PAYMENT_NOT_RELEASED');
    expect(await reasonOf(exportErpPaymentFile(await b.clerk(), batch.id))).toBe('ERP_PAYMENT_NOT_RELEASED');
    mockBrake.release = false;
    expect(await release(await b.owner())).toBe('ERP_PAYMENT_RELEASE_PAUSED');
    mockBrake.release = true;
    // The controller holds every key and prepared this one.
    const own = (await createErpPaymentBatch(await b.controller(), b.bookId, {
        batchKind: 'SUPPLIER', bankAccountId: b.bankAccountId, executionDay: payDay(), lines: [b.line(await b.payable(`D-${++bills}`, '50.00'), await b.payee('Beta EOOD'), '50.00')], commandId: cmd(),
    })).batch;
    const s = (await submitErpPaymentBatch(await b.controller(), own.id, { expectedVersion: own.version })).batch;
    const a = (await decideErpPaymentBatch(await b.owner(), own.id, { expectedVersion: s.version, decision: 'APPROVE', contentHash: s.contentHash as string })).batch;
    expect(await reasonOf(releaseErpPaymentBatch(await b.controller(), own.id, { expectedVersion: a.version, ...PROVIDER }))).toBe('ERP_PAYMENT_SELF_APPROVAL');
    expect((await audited('AUTHZ_DENIED', own.id)).map((r) => r.detailsJson)).toMatchObject([{ reason: 'ERP_PAYMENT_SELF_APPROVAL' }]);
    expect([mockProvider.submitted.length, (await dispatchOf(batch.id)).length, (await dispatchOf(own.id)).length]).toEqual([0, 0, 0]);

    // While releases are off, a batch already sent is still asked about.
    await releaseErpPaymentBatch(await b.owner(), batch.id, { expectedVersion: batch.version, ...PROVIDER });
    mockBrake.release = false;
    expect(await refreshErpPaymentStatus(await b.clerk(), batch.id)).toMatchObject({ asked: true });
    expect(await releaseErpPaymentBatch(await b.owner(), batch.id, { expectedVersion: batch.version, ...PROVIDER })).toMatchObject({ replayed: true });
});

test('the bank file is a test file, the same bytes every time, and is refused once the rows behind it changed', async () => {
    const { batch } = await released(FILE, 'Алфа ЕООД');
    const file = await exportErpPaymentFile(await b.clerk(), batch.id);
    const [dispatch] = await dispatchOf(batch.id);
    expect(file.sha256).toBe(dispatch.fileSha256);
    expect(file.body).toContain((await linesOf(batch.id))[0].endToEndRef);
    // The company's own account is in no file while live payments are off.
    expect(file.body).not.toContain(IBAN_MAIN);
    expect(await exportErpPaymentFile(await b.clerk(), batch.id)).toEqual(file);
    expect(await reasonOf(exportErpPaymentFile(await w.ctxOf(w.T2, 'owner2'), batch.id))).toBe('status-404');
    const audit = JSON.stringify((await audited('ERP_PAYMENT_FILE_EXPORTED', batch.id)).map((a) => [a.details, a.detailsJson]));
    expect(audit).not.toMatch(/Алфа|BG\d\d/);

    await prisma.$transaction([
        prisma.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`),
        prisma.$executeRawUnsafe(`UPDATE "ErpPaymentInstruction" SET "amountMinor" = 4999 WHERE "batchId" = $1`, batch.id),
    ]);
    expect(await reasonOf(exportErpPaymentFile(await b.clerk(), batch.id))).toBe('ERP_PAYMENT_FILE_ALTERED');
    expect(await audited('ERP_PAYMENT_FILE_REFUSED', batch.id)).toHaveLength(1);

    const sent = await released(PROVIDER, 'Alfa EOOD');
    expect(await reasonOf(exportErpPaymentFile(await b.clerk(), sent.batch.id))).toBe('ERP_PAYMENT_NO_FILE');
    expect(await reasonOf(refreshErpPaymentStatus(await b.clerk(), batch.id))).toBe('ERP_PAYMENT_NO_PROVIDER');
});

test('a bank file is not given out again once the bank refused one of its payments, before and after that one is made again', async () => {
    const { batch, items } = await released(FILE, 'Alfa EOOD', 'Beta EOOD');
    const file = await exportErpPaymentFile(await b.clerk(), batch.id);
    const [alfa, beta] = await linesOf(batch.id);
    await say(alfa.id, 'ACCEPTED');
    expect(await exportErpPaymentFile(await b.clerk(), batch.id)).toEqual(file);

    await say(beta.id, 'REJECTED', { code: 'ACCOUNT_CLOSED' });
    const refused = async () => [await reasonOf(exportErpPaymentFile(await b.clerk(), batch.id)), (await readErpPaymentBatch(await b.clerk(), batch.id)).can.export];
    expect(await refused()).toEqual(['ERP_PAYMENT_FILE_OUT_OF_DATE', false]);
    const again = await b.approved([b.line(items[1].item, await b.payee('Beta EOOD new account'), '50.00', beta.id)]);
    await releaseErpPaymentBatch(await b.owner(), again.id, { expectedVersion: again.version, ...FILE });
    // The old file would pay the first account as well as the new one.
    expect(await refused()).toEqual(['ERP_PAYMENT_FILE_OUT_OF_DATE', false]);
    expect((await exportErpPaymentFile(await b.clerk(), again.id)).body).not.toContain(beta.endToEndRef);
    expect((await audited('ERP_PAYMENT_FILE_REFUSED', batch.id)).map((a) => a.detailsJson)).toMatchObject([{ reason: 'OUT_OF_DATE' }, { reason: 'OUT_OF_DATE' }]);
});

test('a tax payment leaves in no bank file, and a payroll one only by somebody who may read payroll', async () => {
    const kinds = [['TAX', 'TAX_AUTHORITY', '454'], ['PAYROLL', 'EMPLOYEE', '421']] as const;
    await grantRestricted(prisma, w.T1, w.user.owner, [...TREASURY_KEYS, 'erp.payroll_view']);
    await grantRestricted(prisma, w.T1, w.user.clerk, [...TREASURY_KEYS, 'erp.payroll_view']);
    const made: Record<string, { id: string; version: number }> = {};
    for (const [kind, payeeKind, code] of kinds) {
        const ledgerAccountId = (await createErpAccount(await b.clerk(), b.bookId, { code, label: `${kind} payable`, nature: 'CREDIT', kind: 'POSTING', effectiveFrom: '2026-01-01' })).id;
        const { payee } = await createErpPayee(await b.clerk(), b.bookId, { payeeKind, legalName: 'Synthetic payee', iban: payeeIban(), bic: PAY_BIC, commandId: cmd() });
        await decideErpPayee(await b.owner(), payee.id, { expectedVersion: 1, decision: 'VERIFY', verifyMethod: 'OFFICIAL_REGISTER', verifyEvidenceRef: 'REG-1' });
        const { obligation } = await createErpPaymentObligation(await b.clerk(), b.bookId, {
            obligationKind: kind, sourceKey: `${kind}/2026-11`, sourceRevision: 1, label: kind, payeeId: payee.id, ledgerAccountId, amount: '90.00', currency: 'EUR', dueDay: payDay(), commandId: cmd(),
        });
        await decideErpPaymentObligation(await b.owner(), obligation.id, { expectedVersion: 1, decision: 'APPROVE' });
        const draft = (await createErpPaymentBatch(await b.clerk(), b.bookId, {
            batchKind: kind, bankAccountId: b.bankAccountId, executionDay: payDay(), lines: [{ obligationId: obligation.id, payeeId: payee.id, amount: '90.00', remittance: kind }], commandId: cmd(),
        })).batch;
        const s = (await submitErpPaymentBatch(await b.clerk(), draft.id, { expectedVersion: draft.version })).batch;
        made[kind] = (await decideErpPaymentBatch(await b.owner(), draft.id, { expectedVersion: s.version, decision: 'APPROVE', contentHash: s.contentHash as string })).batch;
    }
    const { TAX, PAYROLL } = made;
    // The page offers only the ways the release takes, and only to whoever may release.
    const channels = async (who: 'owner' | 'clerk', id: string) => (await readErpPaymentBatch(await b[who](), id)).can.channels;
    expect([await channels('owner', TAX.id), await channels('owner', PAYROLL.id), await channels('clerk', PAYROLL.id)]).toEqual([['PROVIDER'], ['BANK_FILE', 'PROVIDER'], []]);
    expect(await reasonOf(releaseErpPaymentBatch(await b.owner(), TAX.id, { expectedVersion: TAX.version, ...FILE }))).toBe('ERP_PAYMENT_FILE_TAX_UNCONFIRMED');
    await releaseErpPaymentBatch(await b.owner(), TAX.id, { expectedVersion: TAX.version, ...PROVIDER });
    expect(await states(TAX.id)).toEqual([['ACCEPTED', null]]);

    // The controller holds the treasury key and not the payroll one.
    expect(await reasonOf(releaseErpPaymentBatch(await b.controller(), PAYROLL.id, { expectedVersion: PAYROLL.version, ...FILE }))).toBe('ERP_PAYROLL_VIEW_REQUIRED');
    await releaseErpPaymentBatch(await b.owner(), PAYROLL.id, { expectedVersion: PAYROLL.version, ...FILE });
    expect(await reasonOf(exportErpPaymentFile(await b.controller(), PAYROLL.id))).toBe('ERP_PAYROLL_VIEW_REQUIRED');
    expect(await reasonOf(getErpPaymentInstruction(await b.controller(), (await linesOf(PAYROLL.id))[0].id))).toBe('ERP_PAYROLL_VIEW_REQUIRED');
    expect((await exportErpPaymentFile(await b.clerk(), PAYROLL.id)).body).toContain('90.00');
    const can = async (who: 'clerk' | 'owner' | 'controller', id: string) => {
        const c = (await readErpPaymentBatch(await b[who](), id)).can;
        return [c.export, c.settle, c.refresh, c.channels];
    };
    // A file has nobody to ask; a provider gives no file; without the payroll key there is nothing to do.
    expect([await can('clerk', TAX.id), await can('clerk', PAYROLL.id), await can('controller', PAYROLL.id)]).toEqual([[false, true, true, []], [true, true, false, []], [false, false, false, []]]);
});

test('the routes: release, file, refresh, notices and settlement for a person, and none of them for an API key', async () => {
    const as = async (person: 'clerk' | 'owner' | 'reader', handler: unknown, method: string, url: string, params: Record<string, string>, body?: unknown) => {
        mockSession.ctx = await w.ctxOf(w.T1, person);
        try {
            return await callRoute(handler, method, w.T1, url, params, { body });
        } finally {
            mockSession.ctx = null;
        }
    };
    const { batch, items } = await approved('Alfa EOOD');
    const [ofBatch, url] = [{ batchId: batch.id }, 'erp/payment-batches/x'];
    const release = { expectedVersion: batch.version, ...FILE };
    expect((await as('owner', releaseRoute.POST, 'POST', `${url}/release`, ofBatch, { ...release, environment: 'LIVE' })).status).toBe(400);
    expect((await as('owner', releaseRoute.POST, 'POST', `${url}/release`, ofBatch, { ...release, channel: 'PROVIDER', provider: 'STRIPE' })).status).toBe(400);
    expect((await as('clerk', releaseRoute.POST, 'POST', `${url}/release`, ofBatch, release)).status).toBe(403);
    expect(await as('owner', releaseRoute.POST, 'POST', `${url}/release`, ofBatch, release)).toMatchObject({ status: 200, json: { replayed: false, batch: { status: 'RELEASED' } } });

    mockSession.ctx = await b.clerk();
    const file = await (fileRoute.GET as unknown as (req: Request, c: { params: Promise<object> }) => Promise<Response>)(
        new (jest.requireActual('next/server').NextRequest)(`http://localhost/api/t/${w.T1}/${url}/file`), { params: Promise.resolve({ tenantSlug: w.T1, ...ofBatch }) },
    );
    mockSession.ctx = null;
    const body = await file.text();
    expect([file.status, file.headers.get('content-type'), file.headers.get('cache-control')]).toEqual([200, 'application/xml; charset=utf-8', 'no-store']);
    expect(file.headers.get('content-disposition')).toMatch(/attachment.*TEST/);
    expect(body).toBe((await exportErpPaymentFile(await b.clerk(), batch.id)).body);
    expect(await as('clerk', refreshRoute.POST, 'POST', `${url}/refresh`, ofBatch, {})).toMatchObject({ status: 409 });

    const [line] = await linesOf(batch.id);
    const [ofLine, lineUrl] = [{ instructionId: line.id }, 'erp/payment-instructions/x'];
    const notice = { expectedVersion: line.version, state: 'ACCEPTED', at: new Date().toISOString(), evidenceRef: 'MSG-1', commandId: cmd() };
    expect((await as('clerk', noticesRoute.POST, 'POST', `${lineUrl}/notices`, ofLine, { ...notice, state: 'SETTLED' })).status).toBe(400);
    expect((await as('clerk', noticesRoute.POST, 'POST', `${lineUrl}/notices`, ofLine, { ...notice, outcome: 'APPLIED' })).status).toBe(400);
    expect(await as('clerk', noticesRoute.POST, 'POST', `${lineUrl}/notices`, ofLine, notice)).toMatchObject({ status: 201, json: { outcome: 'APPLIED', payment: { state: 'ACCEPTED' } } });
    expect(await as('clerk', noticesRoute.GET, 'GET', `${lineUrl}/notices`, ofLine)).toMatchObject({ status: 200, json: { notices: [{ evidenceRef: 'MSG-1' }] } });

    const match = await b.matched(await b.movedOut('50.00'), [{ openItemId: items[0].item, amount: '50.00' }]);
    const settled = (await linesOf(batch.id))[0];
    expect(settled).toMatchObject({ lineState: 'SETTLED', settledMatchId: match });
    expect(await as('clerk', settlementRoute.POST, 'POST', `${lineUrl}/settlement`, ofLine, { expectedVersion: settled.version - 1, matchId: match })).toMatchObject({ status: 200, json: { replayed: true } });
    expect(await reasonOf(linkErpPaymentSettlement(await b.clerk(), line.id, { expectedVersion: settled.version, matchId: 'nothing' }))).not.toBe('resolved');

    for (const [handler, method, at, params, sent] of [
        [releaseRoute.POST, 'POST', `${url}/release`, ofBatch, release], [refreshRoute.POST, 'POST', `${url}/refresh`, ofBatch, {}], [fileRoute.GET, 'GET', `${url}/file`, ofBatch, undefined],
        [noticesRoute.GET, 'GET', `${lineUrl}/notices`, ofLine, undefined], [noticesRoute.POST, 'POST', `${lineUrl}/notices`, ofLine, notice],
        [settlementRoute.POST, 'POST', `${lineUrl}/settlement`, ofLine, { expectedVersion: 1, matchId: match }],
    ] as const) {
        expect((await callRoute(handler, method, w.T1, at, params, { key, body: sent })).status).toBe(403);
        expect((await as('reader', handler, method, at, params, sent)).status).toBe(403);
    }
});
