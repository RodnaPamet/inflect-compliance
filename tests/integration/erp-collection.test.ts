/**
 * P31 — WHO OWES WHAT, AND REMINDERS A PERSON READS FIRST (Inflect Business),
 * against the real database with row-level security live.
 *
 * What the suite carries: the collection view ages receivables, names how
 * late each one is and what the law's interest and EUR 40 come to, and posts
 * neither; a payment counts from the day it reached the books; a half-year
 * without a rate has no figure until a person records one, and a recorded
 * rate never changes; a reminder goes only after a person read it and ticked
 * it, and one that no longer says what was read is not sent; ticking one
 * sends one; an API key, a reader, another workspace (`ErpLateInterestRate`
 * included) and a workspace without ERP reach nothing.
 */
import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { openErpAreas } from '../helpers/erp-cutover-fixture';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext } from '@/lib/db-context';
import { createErpBook, decideErpAccountingPolicy, draftErpAccountingPolicy, openErpFiscalPeriod } from '@/app-layer/usecases/erp/books';
import { createErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { bindErpSource, createErpIssuerRoute } from '@/app-layer/usecases/erp/routing';
import { addErpTaxRegistration, createErpCustomer } from '@/app-layer/usecases/erp/master-records';
import { issueErpSalesInvoice, issueErpSalesNote } from '@/app-layer/usecases/erp/sales-documents';
import { postErpSalesDocument } from '@/app-layer/usecases/erp/document-posting';
import { allocateErpOpenItems, raiseErpOpenItemDispute, resolveErpOpenItemDispute } from '@/app-layer/usecases/erp/open-items';
import { getErpCollection, getErpCollectionItem } from '@/app-layer/usecases/erp/collection';
import { previewErpDueReminders, sendErpDueReminders } from '@/app-layer/usecases/erp/due-reminders';
import { listErpLateInterestRates, recordErpLateInterestRate } from '@/app-layer/usecases/erp/late-interest-rates';
import { clearTestSink, testSinkMessages } from '@/lib/erp/reminder-sink';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const w = ledgerWorld(prisma, 'erpcoll');

let seq = 0;
const cmd = () => `co-${randomUUID().slice(0, 8)}-${++seq}`;
let bookId = '';
const SALES = { receivableAccount: '411', revenueAccount: '703', vatAccount: '4532' };
const DUE = '2026-04-30';

beforeAll(async () => {
    await w.setUp();
    const clerk = await w.ctxOf(w.T1, 'clerk');
    const owner = await w.ctxOf(w.T1, 'owner');
    const book = await createErpBook(clerk, { code: 'COLL', entityLabel: 'Synthetic Ltd', taxpayerId: '123456781', openingPeriod: '2026-01' });
    bookId = book.id;
    for (const p of ['2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07']) await openErpFiscalPeriod(clerk, bookId, { periodCode: p });
    const draft = await draftErpAccountingPolicy(clerk, bookId, {
        effectiveFrom: '2026-01-01', vatStatus: 'REGISTERED', documentSeries: [{ documentKind: 'INVOICE', prefix: '', nextNumber: 1 }],
    });
    await decideErpAccountingPolicy(owner, draft.id, { decision: 'APPROVE', contentHash: draft.contentHash });
    await openErpAreas(prisma, { tenantId: w.T1, bookId, ownerUserId: w.user.owner, controllerUserId: w.user.controller });
    await createErpIssuerRoute(owner, bookId, { issuer: 'NATIVE_ERP', effectiveFrom: '2026-01-01' });
    const acct = (code: string, nature: 'DEBIT' | 'CREDIT', extra: Record<string, unknown> = {}) =>
        createErpAccount(clerk, bookId, { code, label: `Account ${code}`, nature, kind: 'POSTING', effectiveFrom: '2026-01-01', ...extra });
    await acct('411', 'DEBIT', { controlKind: 'RECEIVABLE' });
    await acct('703', 'CREDIT');
    await acct('4532', 'CREDIT', { controlKind: 'VAT' });
});

afterAll(async () => {
    await w.tearDown([
        (q) => prisma.erpLateInterestRate.deleteMany(q),
        (q) => prisma.erpDueReminder.deleteMany(q),
        (q) => prisma.erpOpenItemDispute.deleteMany(q),
        (q) => prisma.erpAllocation.deleteMany(q),
        (q) => prisma.erpOpenItem.deleteMany(q),
        (q) => prisma.erpSourceEvent.deleteMany(q),
        (q) => prisma.erpJournalLine.deleteMany(q),
        (q) => prisma.erpJournal.deleteMany(q),
        (q) => prisma.erpSalesDocument.deleteMany({ where: { ...q.where, relatesToDocumentId: { not: null } } }),
        (q) => prisma.erpSalesDocument.deleteMany(q),
        (q) => prisma.erpRoutedSource.deleteMany(q),
        (q) => prisma.erpIssuerRoute.deleteMany(q),
        (q) => prisma.erpAccount.deleteMany(q),
    ]);
    await prisma.$disconnect();
});

beforeEach(() => clearTestSink());

async function customer(clerk: RequestContext, partyKind: 'COMPANY' | 'PERSON' = 'COMPANY') {
    const legalName = `Debtor ${++seq}`;
    const { id } = await createErpCustomer(clerk, { legalName, countryCode: 'BG', partyKind });
    if (partyKind === 'COMPANY') {
        await addErpTaxRegistration(clerk, { customerId: id }, { registrationKind: 'VAT', countryCode: 'BG', registrationNumber: `9${String(10000000 + seq)}`, validFrom: '2026-01-01' });
    }
    return { id, legalName };
}

/** A posted invoice of EUR 1,200.00 due on a day; its receivable. */
async function owed(clerk: RequestContext, customerId: string, dueDay = DUE, day = '2026-02-10') {
    const lines = [{ label: 'Service', netMinor: 100000, vatRateBp: 2000 }];
    const s = await bindErpSource(clerk, {
        bookId, eventId: `evt-${randomUUID()}`, sourceKind: 'NATIVE_ORDER', sourceRef: `SO-${++seq}`, sourceRevision: 1,
        contractVersion: 'erp-source/1', documentDay: day, currency: 'EUR', lines,
    });
    const doc = await issueErpSalesInvoice(clerk, { commandId: cmd(), routedSourceId: s.id, lines, customerId, issueDay: day, dueDay, paymentChannel: 'BANK_TRANSFER' });
    const posted = await postErpSalesDocument(clerk, doc.id, { ...SALES, expectedVersion: doc.version });
    const item = await prisma.erpOpenItem.findFirstOrThrow({ where: { journalId: posted.journals[0].journalId } });
    return { docId: doc.id, id: item.id, number: doc.documentNumber as string };
}

/** EUR 120.00 less: a credit note entered on one day and matched on another. */
async function reduce(clerk: RequestContext, from: { docId: string; id: string }, entered: string, matched: string) {
    const note = await issueErpSalesNote(clerk, from.docId, {
        commandId: cmd(), kind: 'CREDIT_NOTE', lines: [{ label: 'Less', netMinor: 10000, vatRateBp: 2000 }], noteReason: 'RETURN',
        taxPointDay: entered, issueDay: entered, paymentChannel: 'BANK_TRANSFER',
    });
    const posted = await postErpSalesDocument(clerk, note.id, { ...SALES, expectedVersion: note.version });
    const credit = await prisma.erpOpenItem.findFirstOrThrow({ where: { journalId: posted.journals[0].journalId } });
    await allocateErpOpenItems(clerk, bookId, { debitItemId: from.id, creditItemId: credit.id, amount: '120.00', allocationDay: matched, commandId: cmd() });
}

const dispute = (clerk: RequestContext, itemId: string) => raiseErpOpenItemDispute(clerk, itemId, { amount: '1200.00', disputeCode: 'NOT_DELIVERED', commandId: cmd() });
const readOf = async (ctx: RequestContext, itemId: string, input: { asOfDay: string; withLateCharges?: boolean }) =>
    (await previewErpDueReminders(ctx, bookId, input)).reminders.find((r) => r.openItemId === itemId);
const tick = (r: { openItemId: string; stage: string; reviewHash: string } | undefined) => {
    if (!r) throw new Error('nothing to tick');
    return { openItemId: r.openItemId, stage: r.stage, reviewHash: r.reviewHash };
};
const journals = () => prisma.erpJournal.count({ where: { tenantId: w.T1 } });

describe('who owes what', () => {
    test('each overdue receivable says how late it is, its dispute, and what the law lets a business claim; nothing is posted for it', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const buyer = await customer(clerk);
        const plain = await owed(clerk, buyer.id);
        const old = await owed(clerk, buyer.id, '2026-03-20');
        const contested = await owed(clerk, buyer.id);
        const later = await owed(clerk, buyer.id, '2026-09-30');
        await dispute(clerk, contested.id);
        const before = await journals();

        // 1,200.00 x 30 days x 10.15% / 360 = 10.15.
        const view = await getErpCollection(await w.ctxOf(w.T1, 'reader'), bookId, { asOfDay: '2026-05-30', customerId: buyer.id });
        expect(view.items.map((i) => i.id)).toEqual([old.id, ...[plain.id, contested.id].sort()]);
        expect(view.items.find((i) => i.id === plain.id)).toMatchObject({
            daysLate: 30, band: 'DAYS_1_30', owed: '1200.00', openDisputeId: null, lastReminder: null, charge: { outcome: 'CALCULATED', interest: '10.15', cost: '40.00' },
        });
        expect(view.items.find((i) => i.id === old.id)).toMatchObject({ daysLate: 71, band: 'DAYS_61_90' });
        expect(view.items.find((i) => i.id === contested.id)).toMatchObject({ disputed: '1200.00', openDisputeId: expect.any(String) });
        // One document names its dispute by the version that closes it; a reader is offered no dispute.
        const disputed = await getErpCollectionItem(clerk, contested.id, { asOfDay: '2026-05-30' });
        expect(disputed).toMatchObject({ dispute: { amount: '1200.00', code: 'NOT_DELIVERED', version: expect.any(Number) }, can: { dispute: true } });
        expect((await getErpCollectionItem(await w.ctxOf(w.T1, 'reader'), contested.id, { asOfDay: '2026-05-30' })).can).toEqual({ dispute: false });
        // What is disputed stands apart from the bands.
        expect(view.totals).toEqual([{
            currency: 'EUR', disputed: '1200.00', total: '4800.00',
            buckets: { NOT_DUE: '1200.00', DAYS_1_30: '1200.00', DAYS_31_60: '0.00', DAYS_61_90: '1200.00', OVER_90: '0.00', UNAPPLIED_CREDIT: '0.00' },
        }]);
        expect(view).toMatchObject({ overdueCount: 3, truncated: false, withoutDueDay: 0, halfYearsWithoutRate: [], can: { remind: false, recordRate: false } });
        expect(view.items.some((i) => i.id === later.id)).toBe(false);

        const band = await getErpCollection(clerk, bookId, { asOfDay: '2026-05-30', customerId: buyer.id, band: 'DAYS_61_90' });
        expect(band.items.map((i) => i.id)).toEqual([old.id]);
        expect(band.can).toEqual({ remind: true, recordRate: true });
        expect(await journals()).toBe(before);
        await resolveErpOpenItemDispute(clerk, disputed.dispute!.id, { expectedVersion: disputed.dispute!.version, resolutionCode: 'WITHDRAWN' });
        expect((await getErpCollectionItem(clerk, contested.id, { asOfDay: '2026-05-30' })).dispute).toBeNull();
        expect(await reasonOf(getErpCollection(clerk, bookId, { band: 'NOT_DUE' }))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(getErpCollection(clerk, bookId, { asOfDay: '2999-01-01' }))).toBe('ERP_FIELD_INVALID');
    });

    test('the interest is shown half-year by half-year, and a payment matched late counts from the day it reached the books', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const item = await owed(clerk, (await customer(clerk)).id);
        await reduce(clerk, item, '2026-06-15', '2026-07-20');
        const read = await getErpCollectionItem(clerk, item.id, { asOfDay: '2026-08-01' });
        expect(read).toMatchObject({ owed: '1080.00', amount: '1200.00', daysLate: 93, charge: { outcome: 'CALCULATED', interest: '30.11', cost: '40.00' } });
        expect(read.charge.segments).toEqual([
            {
                halfYear: '2026-01-01', fromDay: '2026-05-01', toDay: '2026-06-30', days: 61, mainRate: '2.15', yearlyRate: '10.15', source: expect.stringContaining('ecb.europa.eu'), amount: '20.13',
                parts: [{ fromDay: '2026-05-01', toDay: '2026-06-15', days: 46, owed: '1200.00' }, { fromDay: '2026-06-16', toDay: '2026-06-30', days: 15, owed: '1080.00' }],
            },
            {
                halfYear: '2026-07-01', fromDay: '2026-07-01', toDay: '2026-08-01', days: 32, mainRate: '2.40', yearlyRate: '10.40', source: expect.stringContaining('ecb.europa.eu'), amount: '9.98',
                parts: [{ fromDay: '2026-07-01', toDay: '2026-08-01', days: 32, owed: '1080.00' }],
            },
        ]);
    });

    test('a private person owes no interest between businesses', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const item = await owed(clerk, (await customer(clerk, 'PERSON')).id);
        expect((await getErpCollectionItem(clerk, item.id, { asOfDay: '2026-05-30' })).charge).toMatchObject({ outcome: 'NOT_A_BUSINESS', interest: null, cost: null, segments: [] });
    });
});

describe('reminders a person reads first', () => {
    test('a preview writes nothing, and ticking one of two sends that one', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const buyer = await customer(clerk);
        const [one, two] = [await owed(clerk, buyer.id), await owed(clerk, buyer.id)];
        const asOfDay = '2026-05-10';
        const a = await readOf(clerk, one.id, { asOfDay });
        expect(await readOf(clerk, two.id, { asOfDay })).toBeDefined();
        expect(a).toMatchObject({ stage: 'OVERDUE', owed: '1200.00', interest: null, cost: null, customer: { name: buyer.legalName } });
        expect(a?.text.bg.body).toContain(one.number);
        expect(a?.text.bg.body).not.toContain('309а');
        expect(await prisma.erpDueReminder.count({ where: { openItemId: { in: [one.id, two.id] } } })).toBe(0);

        const sent = await sendErpDueReminders(clerk, bookId, { asOfDay, reminders: [tick(a)] });
        expect(sent).toMatchObject({ written: 1, sent: 1, withdrawn: 0, results: [{ openItemId: one.id, outcome: 'SENT' }], channel: 'TEST_SINK' });
        const rows = await prisma.erpDueReminder.findMany({ where: { openItemId: { in: [one.id, two.id] } } });
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ openItemId: one.id, deliveryStatus: 'SENT', reviewedByUserId: w.user.clerk, reviewHash: a?.reviewHash, lateInterestMinor: null, collectionCostMinor: null });
        expect(testSinkMessages().map((m) => m.reminderId)).toEqual([rows[0].id]);

        // The same act again is the same reminder, and the other still waits for somebody.
        expect(await sendErpDueReminders(clerk, bookId, { asOfDay, reminders: [tick(a)] })).toMatchObject({ written: 0, sent: 0, results: [{ outcome: 'ALREADY_SENT' }] });
        expect(testSinkMessages()).toHaveLength(1);
        expect(await readOf(clerk, one.id, { asOfDay })).toBeUndefined();
        expect(await readOf(clerk, two.id, { asOfDay })).toBeDefined();
        // The trail names no customer and no document.
        const trail = await prisma.auditLog.findMany({ where: { tenantId: w.T1, action: 'ERP_DUE_REMINDERS_QUEUED' } });
        expect(trail.length).toBeGreaterThan(0);
        expect(JSON.stringify(trail)).not.toContain(buyer.legalName);
    });

    test('one whose amount, dispute or charges changed after it was read is not sent, and is read again', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const buyer = await customer(clerk);
        const [less, contested, charged] = [await owed(clerk, buyer.id), await owed(clerk, buyer.id), await owed(clerk, buyer.id)];
        const asOfDay = '2026-05-20';
        const read = [await readOf(clerk, less.id, { asOfDay }), await readOf(clerk, contested.id, { asOfDay }), await readOf(clerk, charged.id, { asOfDay })];
        await reduce(clerk, less, '2026-05-15', '2026-05-15');
        await dispute(clerk, contested.id);

        // The third is asked for with charges its reader never saw.
        const result = await sendErpDueReminders(clerk, bookId, { asOfDay, withLateCharges: true, reminders: read.map(tick) });
        expect(result.results.map((r) => r.outcome)).toEqual(['CHANGED', 'CHANGED', 'CHANGED']);
        expect(result).toMatchObject({ written: 0, sent: 0 });
        expect(testSinkMessages()).toEqual([]);
        expect(await prisma.erpDueReminder.count({ where: { openItemId: { in: [less.id, contested.id, charged.id] } } })).toBe(0);

        const again = await readOf(clerk, less.id, { asOfDay });
        expect(again).toMatchObject({ owed: '1080.00' });
        expect(await readOf(clerk, contested.id, { asOfDay })).toBeUndefined();
        expect(await sendErpDueReminders(clerk, bookId, { asOfDay, reminders: [tick(again)] })).toMatchObject({ written: 1, sent: 1 });
        expect(testSinkMessages()[0]).toMatchObject({ outstandingMinor: 108000 });
    });

    test('one read for an earlier day is left out when the amount changed since', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const item = await owed(clerk, (await customer(clerk)).id);
        const asOfDay = '2026-05-20';
        const read = await readOf(clerk, item.id, { asOfDay });
        await reduce(clerk, item, '2026-06-20', '2026-06-20');
        expect(await readOf(clerk, item.id, { asOfDay })).toBeUndefined();
        expect((await previewErpDueReminders(clerk, bookId, { asOfDay })).changedSince).toBeGreaterThan(0);
        expect((await sendErpDueReminders(clerk, bookId, { asOfDay, reminders: [tick(read)] })).results[0].outcome).toBe('CHANGED');
        expect(testSinkMessages()).toEqual([]);
    });

    test('the charges go in only when the person asked for them and the payment is late, and the row keeps what was asked', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const buyer = await customer(clerk);
        const item = await owed(clerk, buyer.id);
        const person = await owed(clerk, (await customer(clerk, 'PERSON')).id);
        const soon = await readOf(clerk, item.id, { asOfDay: '2026-04-28', withLateCharges: true });
        expect(soon).toMatchObject({ stage: 'DUE_SOON', interest: null, cost: null });
        const before = await journals();
        const late = await readOf(clerk, item.id, { asOfDay: '2026-05-30', withLateCharges: true });
        expect(late).toMatchObject({ stage: 'OVERDUE_30', interest: '10.15', cost: '40.00', chargesLeftOut: null });
        expect(late?.text.bg.body).toContain('чл. 309а');
        expect(late?.text.en.body).toContain('1,250.15');
        expect(await readOf(clerk, person.id, { asOfDay: '2026-05-30', withLateCharges: true })).toMatchObject({ interest: null, chargesLeftOut: 'NOT_A_BUSINESS' });
        await sendErpDueReminders(clerk, bookId, { asOfDay: '2026-05-30', withLateCharges: true, reminders: [tick(late)] });
        expect(await prisma.erpDueReminder.findFirstOrThrow({ where: { openItemId: item.id } })).toMatchObject({ outstandingMinor: 120000, lateInterestMinor: 1015, collectionCostMinor: 4000 });
        expect(testSinkMessages()).toEqual([expect.objectContaining({ lateInterestMinor: 1015, collectionCostMinor: 4000, reviewHash: late?.reviewHash })]);
        expect((await getErpCollectionItem(clerk, item.id, { asOfDay: '2026-05-30' })).reminders).toEqual([
            expect.objectContaining({ stage: 'OVERDUE_30', status: 'SENT', interest: '10.15', cost: '40.00', reviewedByUserId: w.user.clerk }),
        ]);
        // Asked for in a letter, posted nowhere.
        expect(await journals()).toBe(before);
    });

    test('one queued before reminders were read goes out only when somebody reads and ticks it', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const buyer = await customer(clerk);
        const item = await owed(clerk, buyer.id);
        const asOfDay = '2026-05-10';
        const old = await prisma.erpDueReminder.create({
            data: {
                tenantId: w.T1, bookId, openItemId: item.id, reminderStage: 'OVERDUE', dueDay: new Date(DUE), outstandingMinor: 120000, currency: 'EUR',
                customerId: buyer.id, channel: 'TEST_SINK', asOfDay: new Date(asOfDay), createdByUserId: w.user.clerk,
            },
        });
        expect(await sendErpDueReminders(clerk, bookId, { asOfDay, reminders: [] })).toMatchObject({ written: 0, sent: 0 });
        expect((await prisma.erpDueReminder.findUniqueOrThrow({ where: { id: old.id } })).deliveryStatus).toBe('QUEUED');
        const read = await readOf(clerk, item.id, { asOfDay, withLateCharges: true });
        expect(read).toMatchObject({ interest: null, chargesLeftOut: 'QUEUED_EARLIER' });
        expect(await sendErpDueReminders(clerk, bookId, { asOfDay, withLateCharges: true, reminders: [tick(read)] })).toMatchObject({ written: 0, sent: 1 });
        expect(testSinkMessages().map((m) => m.reminderId)).toEqual([old.id]);
    });

    test('a key, a reader, another workspace and a workspace without ERP send nothing', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const item = await owed(clerk, (await customer(clerk)).id);
        const asOfDay = '2026-05-10';
        const reminders = [tick(await readOf(clerk, item.id, { asOfDay }))];
        expect(await reasonOf(sendErpDueReminders({ ...clerk, apiKeyId: 'key-1' }, bookId, { asOfDay, reminders }))).toBe('ERP_PERSON_REQUIRED');
        expect(await reasonOf(sendErpDueReminders({ ...clerk, agentId: 'agent-1' }, bookId, { asOfDay, reminders }))).toBe('ERP_PERSON_REQUIRED');
        expect(await reasonOf(sendErpDueReminders(await w.ctxOf(w.T1, 'reader'), bookId, { asOfDay, reminders }))).toBe('ERP_ACCOUNTING_MANAGE_REQUIRED');
        const other = await w.ctxOf(w.T2, 'owner2');
        expect(await reasonOf(sendErpDueReminders(other, bookId, { asOfDay, reminders }))).toBe('status-404');
        expect(await reasonOf(previewErpDueReminders(other, bookId, { asOfDay }))).toBe('status-404');
        expect(await reasonOf(getErpCollection(other, bookId, {}))).toBe('status-404');
        expect(await reasonOf(getErpCollectionItem(other, item.id))).toBe('status-404');
        expect(await reasonOf(getErpCollection(await w.ctxOf(w.T3, 'owner3'), bookId, {}))).toMatch(/MODULE_NOT_GRANTED|MODULE_NOT_HELD/);
        expect((await previewErpDueReminders({ ...clerk, apiKeyId: 'key-1' }, bookId, { asOfDay })).can).toEqual({ send: false });
        expect(testSinkMessages()).toEqual([]);
        expect(await prisma.erpDueReminder.count({ where: { openItemId: item.id } })).toBe(0);
    });
});

describe('the rate of a later half-year', () => {
    const NOW = new Date('2027-07-15T09:00:00Z');
    const SOURCE = 'https://www.ecb.europa.eu/stats/policy_and_exchange_rates/key_ecb_interest_rates/html/index.en.html';
    const H2 = { fromDay: '2027-07-01', mainRate: '3.15', source: SOURCE };

    test('without one there is no figure; a person records it with its page, and a correction is a new revision', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const item = await owed(clerk, (await customer(clerk)).id, '2027-06-30', '2026-07-10');
        const missing = await getErpCollectionItem(clerk, item.id, { asOfDay: '2027-07-10' }, NOW);
        expect(missing.charge).toMatchObject({ outcome: 'RATE_MISSING', interest: null, missingHalfYears: ['2027-07-01'] });
        expect((await getErpCollection(clerk, bookId, {}, NOW)).halfYearsWithoutRate).toEqual(['2027-07-01']);
        expect((await previewErpDueReminders(clerk, bookId, { asOfDay: '2027-07-10', withLateCharges: true }, NOW)).reminders.find((r) => r.openItemId === item.id))
            .toMatchObject({ interest: null, cost: null, chargesLeftOut: 'RATE_MISSING' });

        const wrong = async (over: Partial<typeof H2>, now = NOW) => reasonOf(recordErpLateInterestRate(clerk, { ...H2, ...over }, now));
        expect(await wrong({ fromDay: '2027-07-02' })).toBe('ERP_FIELD_INVALID');
        expect(await wrong({ fromDay: '2028-01-01' })).toBe('ERP_FIELD_INVALID');
        expect(await wrong({ mainRate: '3,15' })).toBe('ERP_FIELD_INVALID');
        for (const source of ['https://ecb.europa.eu.example.test/', 'http://www.ecb.europa.eu/', 'https://notecb.europa.eu/', 'the bank']) expect(await wrong({ source })).toBe('ERP_FIELD_INVALID');
        expect(await wrong({ fromDay: '2027-01-01' })).toBe('ERP_LATE_RATE_KNOWN');
        expect(await reasonOf(recordErpLateInterestRate({ ...clerk, apiKeyId: 'key-1' }, H2, NOW))).toBe('ERP_PERSON_REQUIRED');
        expect(await reasonOf(recordErpLateInterestRate(await w.ctxOf(w.T1, 'reader'), H2, NOW))).toBe('ERP_ACCOUNTING_MANAGE_REQUIRED');

        expect(await recordErpLateInterestRate(clerk, H2, NOW)).toMatchObject({ revision: 1, unchanged: false });
        expect(await recordErpLateInterestRate(clerk, H2, NOW)).toMatchObject({ revision: 1, unchanged: true });
        // 1,200.00 x 10 days x 11.15% / 360 = 3.72.
        expect((await getErpCollectionItem(clerk, item.id, { asOfDay: '2027-07-10' }, NOW)).charge).toMatchObject({ outcome: 'CALCULATED', interest: '3.72', cost: '40.00' });
        // Two people correcting it at once leave two revisions, one after the other.
        const owner = await w.ctxOf(w.T1, 'owner');
        const both = await Promise.all([recordErpLateInterestRate(clerk, { ...H2, mainRate: '3.20' }, NOW), recordErpLateInterestRate(owner, { ...H2, mainRate: '3.25' }, NOW)]);
        expect(both.map((r) => r.revision).sort()).toEqual([2, 3]);
        const newest = both.find((r) => r.revision === 3);
        expect((await listErpLateInterestRates(clerk)).rates[0]).toMatchObject({ fromDay: '2027-07-01', mainRate: newest?.mainRate, revision: 3 });
        expect(await prisma.auditLog.count({ where: { tenantId: w.T1, action: 'ERP_LATE_INTEREST_RATE_RECORDED' } })).toBe(3);
    });

    test('a recorded rate never changes, and ErpLateInterestRate is the workspace\'s own', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        await recordErpLateInterestRate(clerk, { ...H2, mainRate: '3.40' }, NOW);
        const row = await prisma.erpLateInterestRate.findFirstOrThrow({ where: { tenantId: w.T1 }, orderBy: { revision: 'desc' } });
        await expect(prisma.erpLateInterestRate.update({ where: { id: row.id }, data: { mainRate: '1.00' } })).rejects.toThrow(/ERP_WRITTEN_ONCE/);

        const other = await w.ctxOf(w.T2, 'owner2');
        expect((await listErpLateInterestRates(other)).rates.map((r) => r.fromDay)).toEqual(['2027-01-01', '2026-07-01', '2026-01-01']);
        await runInTenantContext(other, async (db) => {
            expect(await db.erpLateInterestRate.findMany({ where: { tenantId: w.T1 } })).toEqual([]);
        });
        await expect(runInTenantContext(other, (db) => db.erpLateInterestRate.create({
            data: { tenantId: w.T1, fromDay: new Date('2027-07-01'), revision: row.revision + 1, mainRate: '0.10', rateSource: SOURCE, recordedByUserId: w.user.owner2 },
        }))).rejects.toThrow();
        await expect(runInTenantContext(clerk, (db) => db.erpLateInterestRate.deleteMany({ where: { id: row.id } }))).rejects.toThrow();
        expect(await prisma.erpLateInterestRate.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ mainRate: '3.40' });
        // Without ERP, the list is not there.
        expect(await reasonOf(listErpLateInterestRates(await w.ctxOf(w.T3, 'owner3')))).toMatch(/MODULE_NOT_GRANTED|MODULE_NOT_HELD/);
    });
});
