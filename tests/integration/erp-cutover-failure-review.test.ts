/**
 * P27.H — THE REVIEW OF FAILURES AFTER THE CHANGE-OVER (Inflect Business),
 * against the real database with row-level security live. Written by somebody
 * who did not build P27, to find how it breaks.
 *
 * For each of the five areas, on a book whose area is ERP's: the act stops
 * between leaving the company and being written down, one command is sent
 * twice, and two people act at once. Each time there is one document, one
 * settlement, one filing or one movement, whoever has to find out is named
 * with a day, the area cannot go back to the former system, and at the end
 * nothing is unexplained.
 *
 * Each area's own suites prove its races and crashes in more depth and are not
 * repeated: `erp-documents-review` (invoices), `erp-payment-dispatch` and
 * `erp-treasury-review` (payments), `erp-filing-attempts` and
 * `erp-filing-review-*` (filings), `erp-payroll-review`, `erp-payroll-runs`
 * and `erp-declarations` (payroll), `erp-stock-review` and
 * `erp-stock-costing-steps` (stock), and `erp-cutover-races` for P27's own
 * commands. What none of them says is what P27 adds: the one list of effects
 * nobody confirmed, and the area that stays.
 *
 * НАП, the bank and the payment provider are stand-ins inside this process:
 * the product ships with every hand-off switched off (U12, U17), which
 * `erp-cutover-drills` and `erp-filing-attempts` prove with the real brakes.
 */
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

process.env.STORAGE_PROVIDER = 'local';
process.env.FILE_STORAGE_ROOT = mkdtempSync(join(tmpdir(), 'inflect-cutover-failure-'));

import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { costingWorld, sofiaToday, type CostingWorld } from '../helpers/erp-costing-fixture';
import { erpCutoverTables, openErpAreas } from '../helpers/erp-cutover-fixture';
import { CUTOVER_NOW, SALES_ACCOUNTS, cutoverPath, eraseWorkspaceRows, issuingBook, saleOf, sourceOf, type CutoverPath } from '../helpers/erp-cutover-path';
import { payrollBrakes } from '../helpers/erp-declaration-brakes';
import { filingWorld } from '../helpers/erp-filing-fixture';
import { openFilingShop, sha, type FilingShop } from '../helpers/erp-declaration-review';
import { filingDesk, stand } from '../helpers/erp-filing-stand-in';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { payeeIban, paymentBook, paymentTables, type PaymentBook } from '../helpers/erp-payment-fixture';
import { stockCommand } from '../helpers/erp-stock-fixture';
import { taxWorld } from '../helpers/erp-tax-fixture';
import type { RequestContext } from '@/app-layer/types';
import { createErpBook } from '@/app-layer/usecases/erp/books';
import { getErpStockReconciliation } from '@/app-layer/usecases/erp/costing/reconciliation';
import { activateErpArea, returnErpArea } from '@/app-layer/usecases/erp/cutover/activation';
import { watchUnconfirmedErpEffects } from '@/app-layer/usecases/erp/cutover/effect-watch';
import { listUnsettledErpEffects } from '@/app-layer/usecases/erp/cutover/unsettled-effects';
import { postErpSalesDocument } from '@/app-layer/usecases/erp/document-posting';
import { recordErpFilingDecision, recordErpFilingNotSent, recordErpFilingReceipt } from '@/app-layer/usecases/erp/filing/attempt-outcomes';
import { changeErpFilingAttemptOwner, handOffErpFilingAttempt, prepareErpFilingAttempt } from '@/app-layer/usecases/erp/filing/attempts';
import type { FilingTransport } from '@/app-layer/usecases/erp/filing/transport';
import { revokeNapAuthority } from '@/app-layer/usecases/erp/filings';
import { handOffAttempts, prepareDeclarationAttempts } from '@/app-layer/usecases/erp/hr/declarations/attempts';
import { recordAttemptStep } from '@/app-layer/usecases/erp/hr/declarations/steps';
import { registerSalaryPayments } from '@/app-layer/usecases/erp/hr/payroll/instruction-payments';
import { approveErpPayRun, submitErpPayRun } from '@/app-layer/usecases/erp/hr/payroll/run-decisions';
import { postErpPayRun } from '@/app-layer/usecases/erp/hr/payroll/run-posting';
import { refreshErpPaymentStatus, releaseErpPaymentBatch } from '@/app-layer/usecases/erp/payment-dispatch';
import { dispatchErpSalesOrder, reserveErpSalesOrder } from '@/app-layer/usecases/erp/sales-order-stock';
import { issueErpSalesInvoice } from '@/app-layer/usecases/erp/sales-documents';
import { getErpStockConservation } from '@/app-layer/usecases/erp/stock-recovery';
import type { ErpArea } from '@/lib/erp/cutover/areas';
import { ATTEMPT_ANSWER_GRACE_MS } from '@/lib/erp/filing/attempt-rules';
import type { ErpPacketService } from '@/lib/erp/filing/contract';
import type { PaymentRequest } from '@/lib/erp/payment-provider/contract';

/** The process dies just before the row that would say what it did. */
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
jest.mock('@/app-layer/jobs/queue', () => ({ enqueue: jest.fn(async () => undefined) }));
/** The synthetic provider, with a counter on what it was asked to pay. */
const mockSubmitted: PaymentRequest[] = [];
jest.mock('@/lib/erp/payment-provider/resolve', () => {
    const { syntheticPaymentProvider: real } = jest.requireActual('@/lib/erp/payment-provider/synthetic');
    return {
        paymentProviderFor: () => ({
            ...real,
            submit: async (r: PaymentRequest) => { mockSubmitted.push(r); return real.submit(r); },
            statusOf: (r: PaymentRequest) => real.statusOf(r),
        }),
    };
});
/** НАП's channel, when there is one: how often it was asked, and what it does. */
const channel = { asked: 0, send: null as FilingTransport['send'] | null };
jest.mock('@/app-layer/usecases/erp/filing/services', () => ({ packetServiceOf: jest.requireActual('../helpers/erp-filing-stand-in').packetServiceOf }));
jest.mock('@/lib/erp/filing/brake', () => jest.requireActual('../helpers/erp-filing-stand-in').brake(jest.requireActual('@/lib/erp/filing/brake')));
jest.mock('@/app-layer/usecases/erp/filing/transport', () => ({ approvedTransportFor: (service: ErpPacketService) => (channel.send ? { service, send: channel.send } : null) }));
jest.mock('@/lib/erp/declarations/brakes', () => jest.requireActual('../helpers/erp-declaration-brakes').mockedBrakes());
jest.mock('@/lib/erp/hr/brakes', () => ({ ERP_EMPLOYMENT_HANDOFF_ACTIVE: true, ERP_TIME_APPROVAL_ACTIVE: true }));
jest.mock('@/lib/erp/payroll/brakes', () => ({ ...jest.requireActual('@/lib/erp/payroll/brakes'), ERP_PAYROLL_PAYOUT_ACTIVE: true }));
jest.mock('@/lib/storage/av-scan', () => {
    const actual = jest.requireActual('@/lib/storage/av-scan');
    return { __esModule: true, ...actual, scanBuffer: async () => ({ status: 'CLEAN' as const }) };
});

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(400_000);

afterAll(async () => {
    await prisma.$disconnect();
    rmSync(process.env.FILE_STORAGE_ROOT as string, { recursive: true, force: true });
});
beforeEach(() => {
    mockCrash.onAction = null;
    mockSubmitted.length = 0;
    Object.assign(stand, { dispatch: true, source: 'b'.repeat(64), steps: 1 });
    Object.assign(channel, { asked: 0, send: null });
    Object.assign(payrollBrakes, { dispatch: true, prepare: true });
});

/** Everything nobody confirmed yet, as the one list tells it to somebody who may see all of it. */
async function unexplained(ctx: RequestContext, bookId: string, now?: Date) {
    const read = await listUnsettledErpEffects(ctx, { bookId }, now);
    expect([read.withheld.count, read.truncated]).toEqual([0, false]);
    return read.effects;
}
/** ERP has done something outside the company in this area, so it is not given back. */
async function expectStays(ctx: RequestContext, bookId: string, area: ErpArea) {
    const mine = await prisma.erpCutoverDomain.findFirstOrThrow({ where: { bookId, domain: area }, select: { cutover: { select: { id: true, version: true } } } });
    expect(await reasonOf(returnErpArea(ctx, mine.cutover.id, { area, returnedCode: 'FIGURES_WRONG', expectedVersion: mine.cutover.version }))).toBe('ERP_CUTOVER_LIVE_EFFECTS');
}
/** The attempt's rows say it happened longer ago, as if the day had gone by. */
const aged = (table: string, column: string, id: string, by: string) => prisma.$transaction([
    prisma.$executeRawUnsafe('SET LOCAL session_replication_role = replica'),
    prisma.$executeRawUnsafe(`UPDATE "${table}" SET "${column}" = "${column}" - $1::interval WHERE "id" = $2`, by, id),
]);
const outcomes = (settled: PromiseSettledResult<{ replayed?: boolean }>[]) => settled.map((r) => (r.status === 'rejected'
    ? (r.reason as { details?: { reason?: string } }).details?.reason ?? String(r.reason)
    : r.value.replayed ? 'replayed' : 'done')).sort();

describe('SALES: invoices', () => {
    let p: CutoverPath;
    let bookId = '';
    let customerId = '';
    const documents = () => prisma.erpSalesDocument.findMany({ where: { tenantId: p.w.T1, bookId }, orderBy: { number: 'asc' }, select: { id: true, number: true, version: true } });

    beforeAll(async () => {
        p = await cutoverPath(prisma, 'erpfailsal');
        // The area was changed over by the commands people use, and continues the former system's numbers.
        const made = await p.signed({ areas: ['SALES'] }, await (async () => { const id = await p.book(); await p.prove(id); customerId = (await issuingBook(p, id, { nextNumber: 121 })).customerId; return id; })());
        bookId = made.bookId;
        await activateErpArea(p.owner, made.id, { area: 'SALES', expectedVersion: await p.version(made.id) }, CUTOVER_NOW);
    });
    afterAll(async () => {
        await eraseWorkspaceRows(prisma, p.w.tenants);
        await p.tearDown();
    });

    test('an invoice interrupted, sent twice and issued by two people at once is one invoice, with no number lost', async () => {
        const [clerk, owner] = [await p.w.ctxOf(p.w.T1, 'clerk'), await p.w.ctxOf(p.w.T1, 'owner')];
        // It dies before the commit: no invoice and no number. The same command then takes that number.
        const first = saleOf((await sourceOf(clerk, bookId, 'order-1')).id, customerId);
        mockCrash.onAction = 'ERP_SALES_DOCUMENT_ISSUED';
        await expect(issueErpSalesInvoice(clerk, first)).rejects.toThrow('simulated crash');
        expect(await documents()).toEqual([]);
        const twice = await Promise.allSettled([issueErpSalesInvoice(clerk, first), issueErpSalesInvoice(clerk, first)]);
        expect(outcomes(twice)).toEqual(['done', 'replayed']);

        // Two people issue the next sale, each with a command of their own.
        const source = (await sourceOf(clerk, bookId, 'order-2')).id;
        const both = await Promise.allSettled([issueErpSalesInvoice(clerk, saleOf(source, customerId)), issueErpSalesInvoice(owner, saleOf(source, customerId))]);
        expect(both.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
        expect((await documents()).map((d) => d.number)).toEqual([121, 122]);

        // Its posting dies too, and the two people who find that out post it once.
        const [invoice] = await documents();
        const post = (by: RequestContext) => postErpSalesDocument(by, invoice.id, { ...SALES_ACCOUNTS, expectedVersion: invoice.version });
        mockCrash.onAction = 'ERP_SALES_DOCUMENT_POSTED';
        await expect(post(clerk)).rejects.toThrow('simulated crash');
        await Promise.all([post(clerk), post(owner)]);
        expect(await prisma.erpJournal.count({ where: { tenantId: p.w.T1, bookId } })).toBe(1);
        expect(await prisma.erpOpenItem.count({ where: { tenantId: p.w.T1, bookId } })).toBe(1);

        await expectStays(owner, bookId, 'SALES');
        expect(await unexplained(owner, bookId)).toEqual([]);
    });
});

describe('PAYMENTS: a batch at the provider', () => {
    const w = ledgerWorld(prisma, 'erpfailpay');
    let b: PaymentBook;
    const PROVIDER = { channel: 'PROVIDER' as const, provider: 'SYNTHETIC' as const };

    beforeAll(async () => {
        await w.setUp();
        b = await paymentBook(prisma, w);
    });
    afterAll(() => w.tearDown([...paymentTables(prisma), ...erpCutoverTables(prisma)]));

    test('money that left before its answer was written is asked about and never sent again, and settles once', async () => {
        const [owner, controller, clerk] = [await b.owner(), await b.controller(), await b.clerk()];
        const item = await b.payable('PAY-1', '50.00');
        const payee = await b.payee('Alfa EOOD');
        const batch = await b.approved([b.line(item, payee, '50.00')]);
        const input = { expectedVersion: batch.version, ...PROVIDER };
        mockCrash.onAction = 'ERP_PAYMENT_PROVIDER_ANSWERED';
        await expect(releaseErpPaymentBatch(owner, batch.id, input)).rejects.toThrow('simulated crash');
        expect(mockSubmitted).toHaveLength(1);
        const { id: dispatchId } = await prisma.erpPaymentDispatch.findFirstOrThrow({ where: { batchId: batch.id }, select: { id: true } });

        // Past its grace the list names it, with who released it and the day it was for.
        await aged('ErpPaymentDispatch', 'createdAt', dispatchId, '10 minutes');
        const open = await unexplained(owner, b.bookId);
        expect(open).toMatchObject([{ kind: 'PAYMENT_DISPATCH', subjectId: batch.id, state: 'UNKNOWN', ownerUserId: w.user.owner }]);
        expect(open[0].dueOn).not.toBeNull();

        // Two people press release again, one of them twice; the bill cannot be paid by another batch.
        const again = await Promise.all([releaseErpPaymentBatch(owner, batch.id, input), releaseErpPaymentBatch(owner, batch.id, input), releaseErpPaymentBatch(controller, batch.id, input)]);
        expect(again.map((r) => r.replayed)).toEqual([true, true, true]);
        expect(await reasonOf(b.approved([b.line(item, payee, '50.00')]))).toBe('ERP_PAYMENT_EXCEEDS');
        expect(mockSubmitted).toHaveLength(1);

        // Both ask the provider at once. It says what happened, and the statement settles it once.
        await Promise.all([refreshErpPaymentStatus(clerk, batch.id), refreshErpPaymentStatus(controller, batch.id)]);
        expect(await prisma.erpPaymentInstruction.findMany({ where: { batchId: batch.id }, select: { lineState: true } })).toEqual([{ lineState: 'ACCEPTED' }]);
        expect(await unexplained(owner, b.bookId)).toEqual([]);
        await b.matched(await b.movedOut('50.00', 'PAY-1'), [{ openItemId: item, amount: '50.00' }]);
        expect(await b.owed(item)).toBe('0.00');
        expect(mockSubmitted).toHaveLength(1);
        await expectStays(owner, b.bookId, 'PAYMENTS');
        expect(await unexplained(owner, b.bookId)).toEqual([]);
    });
});

describe('PAYROLL: a declaration, a pay run and what it pays', () => {
    let s: FilingShop;
    const ibans = Object.fromEntries(['Синтетичен Тест Алфа', 'Синтетичен Тест Браво', 'Синтетичен Тест Чарли'].map((name) => [name, { iban: payeeIban() }]));
    beforeAll(async () => {
        s = await openFilingShop(prisma, 'cut-fail-pay', Object.keys(ibans), ibans);
        for (const { iban } of Object.values(ibans)) await s.w.payee('EMPLOYEE', iban);
    });
    afterAll(() => s.close());

    test('a declaration filed at the portal and never written down is on the list until somebody says what the portal shows', async () => {
        const { clerk, releaser, bookId } = s.w;
        const d = await s.approved(await s.prepare());
        const ready = await s.ready(d.id);
        const both = Object.values(ready);
        // Its own click is lost with the process, then made twice at once.
        const command = `cmd-${sha('handoff').slice(0, 24)}`;
        mockCrash.onAction = 'ERP_DECLARATION_ATTEMPT_HANDED_OFF';
        await expect(s.handOff(both, command)).rejects.toThrow('simulated crash');
        expect(await prisma.erpDeclarationAttempt.count({ where: { declarationId: d.id, attemptStatus: { not: 'READY' } } })).toBe(0);
        const off = () => handOffAttempts(clerk, { attempts: both.map((a) => ({ attemptId: a.id, expectedVersion: a.version })), commandId: command });
        expect(outcomes(await Promise.allSettled([off(), off()]))).toEqual(['done', 'replayed']);
        const handed = await prisma.erpDeclarationAttempt.findMany({ where: { declarationId: d.id }, orderBy: { attemptService: 'asc' }, select: { id: true, version: true, attemptService: true } });
        expect(handed).toHaveLength(2);

        // The person filed both and the receipt was lost. A day later both are named, with a day and an owner.
        for (const a of handed) await aged('ErpDeclarationAttempt', 'dispatchedAt', a.id, '25 hours');
        const open = await unexplained(releaser, bookId);
        expect(open.map((e) => [e.kind, e.state, e.ownerUserId, e.dueOn])).toEqual(handed.map(() => ['DECLARATION_ATTEMPT', 'UNKNOWN', clerk.userId, '2026-08-25']));
        // Nobody files it again meanwhile, whoever asks.
        const refile = (by: RequestContext) => reasonOf(prepareDeclarationAttempts(by, { declarationId: d.id, authorityId: s.authorityId, ownerUserId: clerk.userId as string, commandId: `cmd-${sha(String(by.userId)).slice(0, 24)}` }));
        expect(await Promise.all([refile(clerk), refile(releaser)])).toEqual(['ERP_DECLARATION_ATTEMPT_OPEN', 'ERP_DECLARATION_ATTEMPT_OPEN']);
        await expectStays(releaser, bookId, 'PAYROLL');

        // The portal shows a number for each. Two people write the first one down at once, and it is there once.
        const receipt = (by: RequestContext, a: { id: string; version: number; attemptService: string }) => recordAttemptStep(by, a.id, {
            step: 'RECEIPT', expectedVersion: a.version, incomingNumber: `900-${a.attemptService}`, receivedAt: new Date().toISOString(), acquisition: 'PORTAL', commandId: `cmd-${sha(`${by.userId}${a.id}`).slice(0, 24)}`,
        });
        const told = outcomes(await Promise.allSettled([receipt(clerk, handed[0]), receipt(releaser, handed[0])]));
        expect(told.filter((x) => x === 'done')).toHaveLength(1);
        expect(['ERP_STALE_VERSION', 'ERP_DECLARATION_ATTEMPT_STATE', 'replayed']).toEqual(expect.arrayContaining(told.filter((x) => x !== 'done')));
        await receipt(clerk, handed[1]);
        expect(await prisma.erpDeclarationAttemptEvent.count({ where: { attemptId: { in: handed.map((a) => a.id) }, eventKind: 'RECEIPT' } })).toBe(2);
        expect(await prisma.erpDeclarationAttempt.count({ where: { declarationId: d.id } })).toBe(2);
        expect(await unexplained(releaser, bookId)).toEqual([]);
    });

    test('a run approved, posted and paid while the process dies between the steps is one run, one entry and one payment each', async () => {
        const { shop, clerk, approver, releaser, bookId, tenantId } = s.w;
        await shop.work(s.people, '2026-08');
        await shop.approveMonth('2026-08');
        const run = await shop.prepare('2026-08');
        const sent = await submitErpPayRun(clerk, run.id, { expectedVersion: run.version });
        const { resultsHash } = await prisma.erpPayRun.findUniqueOrThrow({ where: { id: run.id }, select: { resultsHash: true } });
        const approve = () => approveErpPayRun(approver, run.id, { expectedVersion: sent.version, resultsHash, acknowledgeSmallGroup: true, acknowledgeIsolated: true });
        const ordersOf = () => prisma.erpSalaryInstruction.count({ where: { runId: run.id } });
        mockCrash.onAction = 'ERP_PAY_RUN_APPROVED';
        await expect(approve()).rejects.toThrow('simulated crash');
        expect(await ordersOf()).toBe(0);
        expect(outcomes(await Promise.allSettled([approve(), approve()]))).toEqual(['done', 'replayed']);
        expect(await ordersOf()).toBe(3);

        const journals = () => prisma.erpJournal.count({ where: { tenantId, bookId } });
        const before = await journals();
        mockCrash.onAction = 'ERP_PAY_RUN_POSTED';
        await expect(postErpPayRun(clerk, run.id)).rejects.toThrow('simulated crash');
        await Promise.all([postErpPayRun(clerk, run.id), postErpPayRun(approver, run.id)]);
        expect(await journals()).toBe(before + 1);

        // Two people hand the salaries to payments, one of them twice.
        const command = `cmd-${sha('salaries').slice(0, 24)}`;
        await Promise.all([registerSalaryPayments(clerk, run.id, { commandId: command }), registerSalaryPayments(clerk, run.id, { commandId: command }), registerSalaryPayments(releaser, run.id, { commandId: `${command}-2` })]);
        const owed = await prisma.erpPaymentObligation.groupBy({ by: ['sourceKey'], where: { tenantId, obligationSource: 'SALARY_INSTRUCTION' }, _count: true });
        expect(owed.map((o) => o._count)).toEqual([1, 1, 1]);
        expect(await unexplained(releaser, bookId)).toEqual([]);
    });
});

describe('STOCK: goods sent out', () => {
    const world = ledgerWorld(prisma, 'erpfailstk', { explicitT1: true });
    let c: CostingWorld;
    beforeAll(async () => {
        await world.setUp();
        c = await costingWorld(prisma, world);
        await c.policy();
    });
    afterAll(() => c?.tearDown());

    test('a dispatch interrupted, sent twice and made by two people at once is one movement, valued once', async () => {
        const w = await c.warehouse();
        const item = await c.stock.item();
        await c.received(w, item.id, '10', '60');
        const order = await c.salesOrder(w.id, [{ itemId: item.id, quantity: '4', unitPrice: '100', vatRateBp: 2000 }]);
        await reserveErpSalesOrder(c.clerk, order.id, { commandId: stockCommand() });
        const command = { commandId: stockCommand() };
        const sent = () => prisma.erpStockMovement.count({ where: { tenantId: world.T1, warehouseId: w.id, kind: 'DISPATCH' } });
        mockCrash.onAction = 'ERP_STOCK_MOVEMENT_POSTED';
        await expect(dispatchErpSalesOrder(c.clerk, order.id, command)).rejects.toThrow('simulated crash');
        expect([await sent(), await c.stock.balance(w.id, item.id)]).toEqual([0, '10/4']);

        const answers = outcomes(await Promise.allSettled([dispatchErpSalesOrder(c.clerk, order.id, command), dispatchErpSalesOrder(c.clerk, order.id, command)]));
        expect(answers).toEqual(['done', 'replayed']);
        expect(await reasonOf(dispatchErpSalesOrder(c.owner, order.id, { commandId: stockCommand() }))).toBe('ERP_SALES_ORDER_NOTHING_RESERVED');
        // The next order is sent by two people at once.
        const next = await c.salesOrder(w.id, [{ itemId: item.id, quantity: '3', unitPrice: '100', vatRateBp: 2000 }]);
        await reserveErpSalesOrder(c.clerk, next.id, { commandId: stockCommand() });
        const two = outcomes(await Promise.allSettled([dispatchErpSalesOrder(c.clerk, next.id, { commandId: stockCommand() }), dispatchErpSalesOrder(c.owner, next.id, { commandId: stockCommand() })]));
        expect(two).toEqual(['ERP_SALES_ORDER_NOTHING_RESERVED', 'done']);
        expect([await sent(), await c.stock.balance(w.id, item.id)]).toEqual([2, '3/0']);

        // Two runs of the costing at once value what is there once: 7 of 10 at 60.
        await Promise.allSettled([c.run(), c.run()]);
        await c.run();
        expect(await c.worth(w, item.id)).toMatch(/^3(\.0+)?\/18000$/);
        expect(await c.effects(item.id)).toHaveLength(3);
        expect((await c.ledger())['7041']).toBe(42_000);
        expect((await getErpStockConservation(c.clerk, { itemId: item.id })).items[0]).toMatchObject({ state: 'CONSERVED' });
        const month = await getErpStockReconciliation(c.owner, c.bookId, { periodCode: sofiaToday().slice(0, 7) });
        expect(month.warehouses.map((x) => [x.warehouseCode, x.closing.quantity])).toEqual([[w.code, '3']]);
        expect([month.items, month.waiting]).toEqual([[], []]);
        await expectStays(c.owner, c.bookId, 'STOCK');
        expect(await unexplained(c.owner, c.bookId)).toEqual([]);
    });
});

describe('FILINGS: a deadline rehearsal with НАП not answering', () => {
    const w = ledgerWorld(prisma, 'erpfailnap');
    const t = taxWorld(prisma, w);
    const f = filingWorld(prisma, w, t);
    const desk = filingDesk(prisma, w, t, f, 'FR');
    const NOTICE = 'd'.repeat(64);
    beforeAll(() => w.setUp());
    afterAll(async () => {
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe('SET LOCAL session_replication_role = replica');
            for (const table of ['TaskReminder', 'TaskLink', 'Task', 'TaskKeySequence']) await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE "tenantId" = ANY($1)`, w.tenants);
        });
        await w.tearDown([...f.tables(), ...erpCutoverTables(prisma)]);
    });
    const overdueTasks = () => prisma.task.findMany({ where: { tenantId: w.T1, sourceModule: 'ERP', title: { startsWith: 'Overdue' } }, select: { assigneeUserId: true } });

    async function company(code: string, taxpayerId: string) {
        const { id: bookId } = await createErpBook(await t.as('clerk'), { code, entityLabel: 'Synthetic OOD', taxpayerId, openingPeriod: '2026-01' });
        if ((await prisma.erpCutoverDomain.count({ where: { bookId } })) === 0) {
            await openErpAreas(prisma, { tenantId: w.T1, bookId, ownerUserId: w.user.owner, controllerUserId: w.user.controller });
        }
        await f.approveScope(bookId, 'SAF_T');
        await f.approveRules(bookId, 'SAF_T', '2026-01');
        const packet = await f.approved(bookId, 'SAF_T', '2026-01');
        return { bookId, taxpayerId, packetId: packet.id, authorityId: await desk.authorityFor(taxpayerId, ['SAF_T']) };
    }

    test('the channel times out, the signer loses authority and another operator tries: nothing is filed twice, and the backup settles it', async () => {
        const [owner, controller] = [await t.as('owner'), await t.as('controller')];
        const r = await company('NAP1', '204000401');
        channel.send = async () => { channel.asked += 1; throw new Error('ETIMEDOUT'); };
        const first = await prepareErpFilingAttempt(owner, { packetId: r.packetId, authorityId: r.authorityId, ownerUserId: w.user.owner, commandId: t.cmd() });
        const command = { expectedVersion: 1, commandId: t.cmd() };
        const clicks = await Promise.allSettled([handOffErpFilingAttempt(owner, first.id, command), handOffErpFilingAttempt(owner, first.id, command), handOffErpFilingAttempt(controller, first.id, { expectedVersion: 1, commandId: t.cmd() })]);
        expect(clicks.filter((x) => x.status === 'fulfilled' && !x.value.replayed)).toHaveLength(1);
        expect(channel.asked).toBe(1);

        // On the last day the list names it: which filing, whose, and by when.
        const deadline = (await desk.filingOf(r.bookId)).deadline;
        const at = (days: number) => new Date(deadline.getTime() + days * 86_400_000 + 9 * 3_600_000);
        const [open, ...more] = await unexplained(owner, r.bookId, at(0));
        expect(more).toEqual([]);
        expect(open).toMatchObject({ kind: 'FILING_ATTEMPT', id: first.id, state: 'UNKNOWN', ownerUserId: w.user.owner, dueOn: deadline.toISOString().slice(0, 10), overdue: false });
        await watchUnconfirmedErpEffects(w.T1, at(0));
        expect(await overdueTasks()).toEqual([]);

        // The signer's authority ends, and another operator tries the same filing: the API again, and the portal.
        const authority = await prisma.erpNapAuthority.findFirstOrThrow({ where: { id: r.authorityId } });
        await revokeNapAuthority(owner, r.authorityId, { revocationCode: 'MANDATE_ENDED', expectedVersion: authority.version });
        const second = await desk.authorityFor(r.taxpayerId, ['SAF_T']);
        const again = () => prepareErpFilingAttempt(controller, { packetId: r.packetId, authorityId: second, ownerUserId: w.user.controller, commandId: t.cmd() });
        expect(await reasonOf(again())).toBe('ERP_FILING_ATTEMPT_OPEN');
        channel.send = null;
        expect(await reasonOf(again())).toBe('ERP_FILING_ATTEMPT_OPEN');
        expect(await prisma.erpFilingAttempt.count({ where: { bookId: r.bookId } })).toBe(1);

        // The day passes with nobody knowing. The controller is told once, however often the watch looks.
        expect((await unexplained(owner, r.bookId, at(1)))[0]).toMatchObject({ id: first.id, overdue: true });
        await watchUnconfirmedErpEffects(w.T1, at(1));
        await watchUnconfirmedErpEffects(w.T1, at(2));
        expect(await overdueTasks()).toEqual([{ assigneeUserId: w.user.controller }]);

        // The named backup takes it over and writes down what the portal shows, with the proof. Then it is filed once more.
        const { version } = await prisma.erpFilingAttempt.findUniqueOrThrow({ where: { id: first.id }, select: { version: true } });
        const taken = await changeErpFilingAttemptOwner(controller, first.id, { expectedVersion: version, ownerUserId: w.user.controller, commandId: t.cmd() });
        expect((await unexplained(owner, r.bookId, at(2)))[0]).toMatchObject({ ownerUserId: w.user.controller });
        await recordErpFilingNotSent(controller, first.id, { expectedVersion: taken.version, code: 'NOT_IN_PORTAL', evidenceSha256: NOTICE, commandId: t.cmd() });
        expect(await unexplained(owner, r.bookId, at(2))).toEqual([]);
        const portal = await again();
        const handed = await handOffErpFilingAttempt(controller, portal.id, { expectedVersion: 1, commandId: t.cmd() });
        const got = await recordErpFilingReceipt(controller, handed.id, { expectedVersion: handed.version, incomingNumber: '1600-8001', receivedAt: new Date().toISOString(), acquisition: 'PORTAL', commandId: t.cmd() });
        await recordErpFilingDecision(controller, got.id, { expectedVersion: got.version, outcome: 'ACCEPTED', decidedAt: new Date().toISOString(), acquisition: 'PORTAL', noticeSha256: NOTICE, commandId: t.cmd() });
        expect((await desk.filingOf(r.bookId)).status).toBe('FILED');
        expect(await prisma.erpFilingAttempt.findMany({ where: { bookId: r.bookId }, orderBy: { attemptNo: 'asc' }, select: { attemptStatus: true } })).toEqual([{ attemptStatus: 'NOT_SENT' }, { attemptStatus: 'ACCEPTED' }]);
        expect(await unexplained(owner, r.bookId, at(3))).toEqual([]);
        await expectStays(owner, r.bookId, 'FILINGS');
    });

    test('a file НАП took while the process died is not filed again: the day after, the list asks somebody to look', async () => {
        const [owner, controller] = [await t.as('owner'), await t.as('controller')];
        const r = await company('NAP2', '204000402');
        // НАП takes the file; what it answered dies with the process.
        channel.send = async () => { channel.asked += 1; mockCrash.onAction = 'ERP_FILING_ATTEMPT_UNCERTAIN'; return { sent: true, incomingNumber: '1600-9001' }; };
        const prepared = await prepareErpFilingAttempt(owner, { packetId: r.packetId, authorityId: r.authorityId, ownerUserId: w.user.owner, commandId: t.cmd() });
        const command = { expectedVersion: 1, commandId: t.cmd() };
        await expect(handOffErpFilingAttempt(owner, prepared.id, command)).rejects.toThrow('simulated crash');
        expect(await handOffErpFilingAttempt(owner, prepared.id, command)).toMatchObject({ replayed: true });
        expect(channel.asked).toBe(1);
        const soon = new Date();
        expect(await unexplained(owner, r.bookId, soon)).toEqual([]);
        const later = new Date(soon.getTime() + ATTEMPT_ANSWER_GRACE_MS + 60_000);
        expect(await unexplained(owner, r.bookId, later)).toMatchObject([{ kind: 'FILING_ATTEMPT', id: prepared.id, state: 'UNKNOWN', ownerUserId: w.user.owner }]);
        expect(await reasonOf(prepareErpFilingAttempt(controller, { packetId: r.packetId, authorityId: r.authorityId, ownerUserId: w.user.controller, commandId: t.cmd() }))).toBe('ERP_FILING_ATTEMPT_OPEN');

        // Two people find the number in the portal, and one of them writes it down.
        const { version } = await prisma.erpFilingAttempt.findUniqueOrThrow({ where: { id: prepared.id }, select: { version: true } });
        const note = (by: RequestContext) => recordErpFilingReceipt(by, prepared.id, { expectedVersion: version, incomingNumber: '1600-9001', receivedAt: new Date().toISOString(), acquisition: 'PORTAL', commandId: t.cmd() });
        const told = outcomes(await Promise.allSettled([note(owner), note(controller)]));
        expect(told.filter((x) => x === 'done')).toHaveLength(1);
        expect(await prisma.erpFilingAttempt.findMany({ where: { bookId: r.bookId }, select: { attemptStatus: true, incomingNumber: true } })).toEqual([{ attemptStatus: 'RECEIVED', incomingNumber: '1600-9001' }]);
        expect(await unexplained(owner, r.bookId, later)).toEqual([]);
    });
});
