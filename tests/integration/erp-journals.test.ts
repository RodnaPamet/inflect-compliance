/**
 * P15.2a — POSTING BALANCED JOURNALS (Inflect Business), against the real
 * database with row-level security live.
 *
 * What the part carries: a manual journal is drafted, posted once and never
 * changed; an unbalanced, over-precise or dimension-less draft is refused;
 * a manual journal never touches a control account; a restricted journal is
 * posted only by a second person who may approve; a reversal is linked and
 * restricted, once; a source document posts once per business key whatever
 * event id carries it, refuses changed content and writes its open items; a
 * posting and a period close never both win; another workspace sees nothing.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { lockPeriodForTest } from '../helpers/erp-close';
import { createErpBook, openErpFiscalPeriod } from '@/app-layer/usecases/erp/books';
import { createErpAccount, createErpDimensionValue, updateErpAccount, updateErpDimensionValue } from '@/app-layer/usecases/erp/ledger-accounts';
import { createErpCustomer } from '@/app-layer/usecases/erp/master-records';
import {
    discardErpJournal,
    draftErpJournal,
    getErpJournal,
    importErpOpening,
    listErpJournals,
    postErpJournal,
    postErpSourceEvent,
    reverseErpJournal,
} from '@/app-layer/usecases/erp/journals';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const w = ledgerWorld(prisma, 'erpjr');

beforeAll(() => w.setUp());
afterAll(async () => {
    await w.tearDown([
        (q) => prisma.erpOpenItem.deleteMany(q),
        (q) => prisma.erpSourceEvent.deleteMany(q),
        (q) => prisma.erpJournalLine.deleteMany(q),
        (q) => prisma.erpJournal.deleteMany(q),
        (q) => prisma.erpDimensionValue.deleteMany(q),
        (q) => prisma.erpAccount.deleteMany(q),
    ]);
    await prisma.$disconnect();
});

let seq = 0;
const cmd = () => `cmd-${Date.now()}-${++seq}`;

/** A book with cash, bank, receivables, payables, revenue, a restricted account and a dimension-bound one. */
async function chart(ctx: RequestContext, code: string, taxpayerId: string) {
    const book = await createErpBook(ctx, { code, entityLabel: `Journal Test ${code} AD`, taxpayerId, openingPeriod: '2026-01' });
    const acct = (c: string, nature: 'DEBIT' | 'CREDIT', extra: Record<string, unknown> = {}) =>
        createErpAccount(ctx, book.id, { code: c, label: `Account ${c}`, nature, kind: 'POSTING', effectiveFrom: '2026-01-01', ...extra });
    await acct('501', 'DEBIT');
    await acct('503', 'DEBIT', { controlKind: 'BANK' });
    await acct('411', 'DEBIT', { controlKind: 'RECEIVABLE' });
    await acct('401', 'CREDIT', { controlKind: 'PAYABLE' });
    await acct('702', 'CREDIT');
    await acct('101', 'CREDIT', { restricted: true });
    await acct('602', 'DEBIT', { requiredDimensions: ['PROJECT'] });
    await createErpDimensionValue(ctx, book.id, { dimension: 'PROJECT', code: 'P1', label: 'Project one' });
    return book;
}

const line = (accountCode: string, side: 'DEBIT' | 'CREDIT', amount: string, extra: Record<string, unknown> = {}) =>
    ({ accountCode, side, amount, ...extra });

describe('ERP journals (P15.2a)', () => {
    it('drafts, posts once and replays a manual journal; refuses unbalanced, over-precise and dimension-less drafts', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const book = await chart(clerk, 'JR1', '200000001');
        const command = cmd();
        const content = { commandId: command, entryDate: '2026-01-10', memo: 'Cash sale', lines: [line('501', 'DEBIT', '120.50'), line('702', 'CREDIT', '120.50')] };
        const draft = await draftErpJournal(clerk, book.id, content);
        expect(draft).toEqual(expect.objectContaining({ status: 'DRAFT', kind: 'MANUAL', total: '120.50', currency: 'EUR', restricted: false, replayed: false, number: null }));
        expect(draft.source).toEqual(expect.objectContaining({ sourceSystem: 'MANUAL', documentType: 'JOURNAL', sourceId: draft.id }));
        expect((await draftErpJournal(clerk, book.id, content)).id).toBe(draft.id);
        expect(await reasonOf(draftErpJournal(clerk, book.id, { ...content, memo: 'Other' }))).toBe('ERP_JOURNAL_COMMAND_REUSED');

        const posted = await postErpJournal(clerk, draft.id, { expectedVersion: 1 });
        expect(posted).toEqual(expect.objectContaining({ status: 'POSTED', number: 1, version: 2, replayed: false }));
        expect((await postErpJournal(clerk, draft.id, { expectedVersion: 1 })).replayed).toBe(true);
        expect(await reasonOf(discardErpJournal(clerk, draft.id, { expectedVersion: 2 }))).toBe('ERP_JOURNAL_NOT_DRAFT');

        expect(await reasonOf(draftErpJournal(clerk, book.id, { commandId: cmd(), entryDate: '2026-01-11', lines: [line('501', 'DEBIT', '100.00'), line('702', 'CREDIT', '99.99')] })))
            .toBe('ERP_JOURNAL_UNBALANCED');
        expect(await reasonOf(draftErpJournal(clerk, book.id, { commandId: cmd(), entryDate: '2026-01-11', lines: [line('501', 'DEBIT', '1.005'), line('702', 'CREDIT', '1.005')] })))
            .toBe('ERP_AMOUNT_PRECISION');
        expect(await reasonOf(draftErpJournal(clerk, book.id, { commandId: cmd(), entryDate: '2026-01-11', lines: [line('602', 'DEBIT', '10.00'), line('501', 'CREDIT', '10.00')] })))
            .toBe('ERP_DIMENSION_REQUIRED');
        expect(await reasonOf(draftErpJournal(clerk, book.id, { commandId: cmd(), entryDate: '2026-01-11', lines: [line('602', 'DEBIT', '10.00', { project: 'NOPE' }), line('501', 'CREDIT', '10.00')] })))
            .toBe('ERP_DIMENSION_INVALID');
        expect(await reasonOf(draftErpJournal(clerk, book.id, { commandId: cmd(), entryDate: '2026-01-11', lines: [line('999', 'DEBIT', '10.00'), line('501', 'CREDIT', '10.00')] })))
            .toBe('ERP_ACCOUNT_UNKNOWN');
        expect(await reasonOf(draftErpJournal(clerk, book.id, { commandId: cmd(), entryDate: '2026-02-01', lines: [line('501', 'DEBIT', '10.00'), line('702', 'CREDIT', '10.00')] })))
            .toBe('ERP_PERIOD_NOT_OPEN');

        // A dimension value switched off is no longer offered to new lines.
        const withProject = await draftErpJournal(clerk, book.id, { commandId: cmd(), entryDate: '2026-01-12', lines: [line('602', 'DEBIT', '10.00', { project: 'p1' }), line('501', 'CREDIT', '10.00')] });
        expect(withProject.lines[0]).toEqual(expect.objectContaining({ project: 'P1', debit: '10.00' }));
        const p1 = await prisma.erpDimensionValue.findFirstOrThrow({ where: { bookId: book.id, code: 'P1' } });
        await updateErpDimensionValue(clerk, p1.id, { expectedVersion: p1.version, active: false });
        expect(await reasonOf(draftErpJournal(clerk, book.id, { commandId: cmd(), entryDate: '2026-01-12', lines: [line('602', 'DEBIT', '10.00', { project: 'P1' }), line('501', 'CREDIT', '10.00')] })))
            .toBe('ERP_DIMENSION_INVALID');
        const discarded = await discardErpJournal(clerk, withProject.id, { expectedVersion: 1 });
        expect(discarded).toEqual(expect.objectContaining({ status: 'DISCARDED', number: null }));

        // A line in another currency carries its amount, currency and rate.
        const fx = await draftErpJournal(clerk, book.id, {
            commandId: cmd(), entryDate: '2026-01-13',
            lines: [line('501', 'DEBIT', '100.00', { currency: 'USD', rate: '0.92345' }), line('702', 'CREDIT', '92.35')],
        });
        expect(fx.lines[0]).toEqual(expect.objectContaining({ debit: '92.35', amount: '100.00', currency: 'USD', rate: '0.92345' }));
        expect(await reasonOf(draftErpJournal(clerk, book.id, { commandId: cmd(), entryDate: '2026-01-13', lines: [line('501', 'DEBIT', '100.00', { currency: 'USD' }), line('702', 'CREDIT', '100.00')] })))
            .toBe('ERP_FIELD_INVALID');
    });

    it('keeps posted journals, their lines and sources unchangeable in the database', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const book = await chart(clerk, 'JR2', '200000002');
        const draft = await draftErpJournal(clerk, book.id, { commandId: cmd(), entryDate: '2026-01-05', lines: [line('501', 'DEBIT', '5.00'), line('702', 'CREDIT', '5.00')] });
        await postErpJournal(clerk, draft.id, { expectedVersion: 1 });
        await expect(prisma.erpJournal.update({ where: { id: draft.id }, data: { memo: 'rewritten', version: 3 } })).rejects.toThrow(/ERP_JOURNAL_FIXED/);
        await expect(prisma.erpJournalLine.updateMany({ where: { journalId: draft.id }, data: { debitMinor: 1 } })).rejects.toThrow(/ERP_JOURNAL_LINE_FIXED/);
        await expect(prisma.erpSourceEvent.updateMany({ where: { journalId: draft.id }, data: { revision: 2 } })).rejects.toThrow(/ERP_SOURCE_EVENT_FIXED/);
        await expect(prisma.erpJournalLine.create({
            data: { tenantId: w.T1, bookId: book.id, journalId: draft.id, lineNo: 9, accountId: draft.lines[0].accountId, debitMinor: 1, amountMinor: 1, lineCurrency: 'EUR', rate: '1' },
        })).rejects.toThrow(/ERP_JOURNAL_LINE_FIXED/);

        // A draft whose lines do not add up never posts, whoever writes it.
        const raw = await prisma.erpJournal.create({
            data: {
                tenantId: w.T1, bookId: book.id, periodId: (await prisma.erpFiscalPeriod.findFirstOrThrow({ where: { bookId: book.id } })).id,
                kind: 'MANUAL', entryDate: new Date('2026-01-06T00:00:00Z'), documentDate: new Date('2026-01-06T00:00:00Z'), currency: 'EUR',
                totalMinor: 100, lineCount: 2, commandKey: 'raw-1', commandHash: 'a'.repeat(64),
            },
        });
        await prisma.erpJournalLine.createMany({
            data: [
                { tenantId: w.T1, bookId: book.id, journalId: raw.id, lineNo: 1, accountId: draft.lines[0].accountId, debitMinor: 100, amountMinor: 100, lineCurrency: 'EUR', rate: '1' },
                { tenantId: w.T1, bookId: book.id, journalId: raw.id, lineNo: 2, accountId: draft.lines[1].accountId, creditMinor: 99, amountMinor: 99, lineCurrency: 'EUR', rate: '1' },
            ],
        });
        await prisma.erpSourceEvent.create({
            data: { tenantId: w.T1, bookId: book.id, journalId: raw.id, eventId: 'raw-1', sourceSystem: 'MANUAL', documentType: 'JOURNAL', sourceId: raw.id, revision: 1, effectType: 'ENTRY', payloadHash: 'a'.repeat(64) },
        });
        await expect(prisma.erpJournal.update({ where: { id: raw.id }, data: { status: 'POSTED', number: 99, postedAt: new Date(), version: 2 } }))
            .rejects.toThrow(/ERP_JOURNAL_UNBALANCED/);
    });

    it('protects control accounts from manual journals and posts restricted journals by a second approving person', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const owner = await w.ctxOf(w.T1, 'owner');
        const controller = await w.ctxOf(w.T1, 'controller');
        const customer = await createErpCustomer(clerk, { legalName: 'Journal Customer OOD', countryCode: 'BG' });
        const book = await chart(clerk, 'JR3', '200000003');
        expect(await reasonOf(draftErpJournal(clerk, book.id, {
            commandId: cmd(), entryDate: '2026-01-07', lines: [line('411', 'DEBIT', '10.00', { customerId: customer.id }), line('702', 'CREDIT', '10.00')],
        }))).toBe('ERP_CONTROL_ACCOUNT_PROTECTED');
        expect(await reasonOf(draftErpJournal(clerk, book.id, { commandId: cmd(), entryDate: '2026-01-07', lines: [line('503', 'DEBIT', '10.00'), line('501', 'CREDIT', '10.00')] })))
            .toBe('ERP_CONTROL_ACCOUNT_PROTECTED');

        const restricted = await draftErpJournal(owner, book.id, { commandId: cmd(), entryDate: '2026-01-08', lines: [line('501', 'DEBIT', '1000.00'), line('101', 'CREDIT', '1000.00')] });
        expect(restricted.restricted).toBe(true);
        expect(await reasonOf(postErpJournal(clerk, restricted.id, { expectedVersion: 1 }))).toBe('ERP_ACCOUNTING_APPROVE_REQUIRED');
        expect(await reasonOf(postErpJournal(owner, restricted.id, { expectedVersion: 1 }))).toBe('ERP_JOURNAL_SELF_APPROVAL');
        const posted = await postErpJournal(controller, restricted.id, { expectedVersion: 1 });
        expect(posted).toEqual(expect.objectContaining({ status: 'POSTED', approvedByUserId: w.user.controller, draftedByUserId: w.user.owner }));
    });

    it('reverses a posted journal once, linked and restricted, and corrects it', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const owner = await w.ctxOf(w.T1, 'owner');
        const book = await chart(clerk, 'JR4', '200000004');
        await openErpFiscalPeriod(clerk, book.id, { periodCode: '2026-02' });
        const j = await draftErpJournal(clerk, book.id, { commandId: cmd(), entryDate: '2026-01-20', lines: [line('501', 'DEBIT', '40.00'), line('702', 'CREDIT', '40.00')] });
        await postErpJournal(clerk, j.id, { expectedVersion: 1 });

        expect(await reasonOf(reverseErpJournal(clerk, j.id, { commandId: cmd(), entryDate: '2026-01-19' }))).toBe('ERP_JOURNAL_REVERSAL_INVALID');
        const first = await reverseErpJournal(clerk, j.id, { commandId: cmd(), entryDate: '2026-02-01' });
        expect(first).toEqual(expect.objectContaining({ kind: 'REVERSAL', restricted: true, reversesJournalId: j.id, periodCode: '2026-02' }));
        expect(first.lines.map((l) => [l.accountCode, l.debit, l.credit])).toEqual([['501', '0.00', '40.00'], ['702', '40.00', '0.00']]);
        expect(await reasonOf(reverseErpJournal(clerk, j.id, { commandId: cmd(), entryDate: '2026-02-01' }))).toBe('ERP_JOURNAL_ALREADY_REVERSED');
        await discardErpJournal(clerk, first.id, { expectedVersion: 1 });
        const second = await reverseErpJournal(clerk, j.id, { commandId: cmd(), entryDate: '2026-02-02' });
        expect(second.source).toEqual(expect.objectContaining({ sourceSystem: 'REVERSAL', revision: 2 }));
        expect(await reasonOf(postErpJournal(clerk, second.id, { expectedVersion: 1 }))).toBe('ERP_ACCOUNTING_APPROVE_REQUIRED');
        await postErpJournal(owner, second.id, { expectedVersion: 1 });
        expect((await getErpJournal(clerk, j.id)).reversal).toEqual(expect.objectContaining({ id: second.id, status: 'POSTED' }));
        expect(await reasonOf(reverseErpJournal(clerk, second.id, { commandId: cmd(), entryDate: '2026-02-03' }))).toBe('ERP_JOURNAL_REVERSAL_INVALID');

        const correction = await draftErpJournal(clerk, book.id, {
            commandId: cmd(), entryDate: '2026-02-03', correctsJournalId: j.id, lines: [line('501', 'DEBIT', '44.00'), line('702', 'CREDIT', '44.00')],
        });
        expect(correction.correctsJournalId).toBe(j.id);
        const other = await draftErpJournal(clerk, book.id, { commandId: cmd(), entryDate: '2026-02-03', lines: [line('501', 'DEBIT', '1.00'), line('702', 'CREDIT', '1.00')] });
        expect(await reasonOf(draftErpJournal(clerk, book.id, {
            commandId: cmd(), entryDate: '2026-02-03', correctsJournalId: other.id, lines: [line('501', 'DEBIT', '1.00'), line('702', 'CREDIT', '1.00')],
        }))).toBe('ERP_JOURNAL_CORRECTION_INVALID');
    });

    it('posts a source document once per business key, refuses changed content and writes its open items', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const customer = await createErpCustomer(clerk, { legalName: 'Source Customer EOOD', countryCode: 'BG' });
        const book = await chart(clerk, 'JR5', '200000005');
        const invoice = {
            eventId: 'evt-inv-1', sourceSystem: 'SALES', documentType: 'INVOICE', sourceId: 'INV-0001', revision: 1, effectType: 'REVENUE',
            subledger: 'RECEIVABLE' as const, entryDate: '2026-01-15',
            lines: [line('411', 'DEBIT', '240.00', { customerId: customer.id, documentRef: 'INV-0001' }), line('702', 'CREDIT', '240.00')],
        };
        const posted = await postErpSourceEvent(clerk, book.id, invoice);
        expect(posted).toEqual(expect.objectContaining({ status: 'POSTED', kind: 'SOURCE', replayed: false, duplicate: false }));
        const items = await prisma.erpOpenItem.findMany({ where: { journalId: posted.id } });
        expect(items).toEqual([expect.objectContaining({ counterpartyKind: 'CUSTOMER', customerId: customer.id, signedMinor: 24000, documentRef: 'INV-0001' })]);

        expect(await postErpSourceEvent(clerk, book.id, invoice)).toEqual(expect.objectContaining({ id: posted.id, replayed: true, duplicate: false }));
        expect(await postErpSourceEvent(clerk, book.id, { ...invoice, eventId: 'evt-inv-1-redelivered' }))
            .toEqual(expect.objectContaining({ id: posted.id, replayed: true, duplicate: true }));
        const changed = { ...invoice, lines: [line('411', 'DEBIT', '250.00', { customerId: customer.id }), line('702', 'CREDIT', '250.00')] };
        expect(await reasonOf(postErpSourceEvent(clerk, book.id, changed))).toBe('ERP_SOURCE_PAYLOAD_CHANGED');
        expect(await reasonOf(postErpSourceEvent(clerk, book.id, { ...changed, eventId: 'evt-inv-1-b' }))).toBe('ERP_SOURCE_PAYLOAD_CHANGED');
        expect(await prisma.erpJournal.count({ where: { bookId: book.id, kind: 'SOURCE' } })).toBe(1);

        // A new revision waits until the earlier one is reversed (P15.H): a
        // revised document is never in the books twice. Another subledger's
        // control account is refused.
        expect(await reasonOf(postErpSourceEvent(clerk, book.id, { ...changed, eventId: 'evt-inv-1-r2', revision: 2 }))).toBe('ERP_SOURCE_EARLIER_REVISION_LIVE');
        expect(await reasonOf(postErpSourceEvent(clerk, book.id, { ...invoice, eventId: 'evt-x', sourceId: 'INV-0002', subledger: 'PAYABLE' })))
            .toBe('ERP_CONTROL_ACCOUNT_PROTECTED');
        expect(await reasonOf(postErpSourceEvent(clerk, book.id, { ...invoice, eventId: 'evt-y', sourceId: 'INV-0003', lines: [line('411', 'DEBIT', '1.00'), line('702', 'CREDIT', '1.00')] })))
            .toBe('ERP_PARTY_MISMATCH');
        expect(await reasonOf(postErpSourceEvent(clerk, book.id, { ...invoice, eventId: 'evt-z', sourceSystem: 'MANUAL' }))).toBe('ERP_SOURCE_RESERVED');
        const reader = await w.ctxOf(w.T1, 'reader');
        expect(await reasonOf(postErpSourceEvent(reader, book.id, { ...invoice, eventId: 'evt-r' }))).toBe('ERP_ACCOUNTING_MANAGE_REQUIRED');
        const listed = await listErpJournals(reader, book.id, { kind: 'SOURCE' });
        expect(listed.items).toHaveLength(1);
    });

    it('lets a posting and a period close never both win', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const owner = await w.ctxOf(w.T1, 'owner');
        const book = await chart(clerk, 'JR6', '200000006');
        const period = await prisma.erpFiscalPeriod.findFirstOrThrow({ where: { bookId: book.id, periodCode: '2026-01' } });
        const drafts = [];
        for (let i = 0; i < 3; i++) {
            drafts.push(await draftErpJournal(clerk, book.id, { commandId: cmd(), entryDate: '2026-01-25', lines: [line('501', 'DEBIT', '3.00'), line('702', 'CREDIT', '3.00')] }));
        }
        const results = await Promise.allSettled([
            postErpJournal(clerk, drafts[0].id, { expectedVersion: 1 }),
            lockPeriodForTest(prisma, period.id, owner.userId as string),
            postErpJournal(clerk, drafts[1].id, { expectedVersion: 1 }),
        ]);
        expect(results[1].status).toBe('fulfilled');
        const closedAt = (await prisma.erpFiscalPeriod.findUniqueOrThrow({ where: { id: period.id } })).closedAt as Date;
        for (const [i, r] of [[0, results[0]], [1, results[2]]] as const) {
            const j = await prisma.erpJournal.findUniqueOrThrow({ where: { id: drafts[i].id } });
            if (r.status === 'fulfilled') expect(j.postedAt!.getTime()).toBeLessThanOrEqual(closedAt.getTime());
            else {
                expect(await reasonOf(Promise.reject(r.reason))).toBe('ERP_PERIOD_CLOSED');
                expect(j.status).toBe('DRAFT');
            }
        }
        expect(await reasonOf(postErpJournal(clerk, drafts[2].id, { expectedVersion: 1 }))).toBe('ERP_PERIOD_CLOSED');
    });

    it('shows another workspace nothing and a workspace without ERP nothing', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const book = await chart(clerk, 'JR7', '200000007');
        const j = await draftErpJournal(clerk, book.id, { commandId: cmd(), entryDate: '2026-01-02', lines: [line('501', 'DEBIT', '2.00'), line('702', 'CREDIT', '2.00')] });
        expect(await reasonOf(getErpJournal(await w.ctxOf(w.T2, 'owner2'), j.id))).toBe('status-404');
        expect(await reasonOf(listErpJournals(await w.ctxOf(w.T2, 'owner2'), book.id))).toBe('status-404');
        expect(await reasonOf(getErpJournal(await w.ctxOf(w.T3, 'owner3'), j.id))).toBe('MODULE_NOT_GRANTED');
    });

    it('refuses every ledger write by an API key or an agent: keeping the books is a person\'s act', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const book = await chart(clerk, 'JR8', '200000008');
        const j = await draftErpJournal(clerk, book.id, { commandId: cmd(), entryDate: '2026-01-02', lines: [line('501', 'DEBIT', '3.00'), line('702', 'CREDIT', '3.00')] });
        const owner = await w.ctxOf(w.T1, 'owner');
        const accountId = (await prisma.erpAccount.findFirstOrThrow({ where: { tenantId: w.T1, bookId: book.id, code: '501' } })).id;
        const valueId = (await prisma.erpDimensionValue.findFirstOrThrow({ where: { tenantId: w.T1, bookId: book.id } })).id;
        // A `*` key resolves to ADMIN and holds every accounting key; an agent may hold them too.
        for (const machine of [{ ...owner, apiKeyId: 'key-erp-star' }, { ...owner, agentId: 'agent-erp' }] as RequestContext[]) {
            const writes: Promise<unknown>[] = [
                draftErpJournal(machine, book.id, { commandId: cmd(), entryDate: '2026-01-02', lines: [line('501', 'DEBIT', '1.00'), line('702', 'CREDIT', '1.00')] }),
                postErpJournal(machine, j.id, { expectedVersion: j.version }),
                discardErpJournal(machine, j.id, { expectedVersion: j.version }),
                reverseErpJournal(machine, j.id, { commandId: cmd(), entryDate: '2026-01-03' }),
                importErpOpening(machine, book.id, { entryDate: '2026-01-01', lines: [line('501', 'DEBIT', '1.00'), line('101', 'CREDIT', '1.00')] }),
                createErpAccount(machine, book.id, { code: '502', label: 'Account 502', nature: 'DEBIT', kind: 'POSTING', effectiveFrom: '2026-01-01' }),
                updateErpAccount(machine, accountId, { expectedVersion: 1, label: 'Renamed' }),
                createErpDimensionValue(machine, book.id, { dimension: 'PROJECT', code: 'P9', label: 'Project nine' }),
                updateErpDimensionValue(machine, valueId, { expectedVersion: 1, label: 'Renamed' }),
            ];
            for (const write of writes) expect(await reasonOf(write)).toBe('ERP_PERSON_REQUIRED');
        }
        // Nothing moved: the draft is still the draft, no account or value was added.
        expect((await getErpJournal(owner, j.id)).status).toBe('DRAFT');
        expect(await prisma.erpAccount.count({ where: { tenantId: w.T1, bookId: book.id, code: '502' } })).toBe(0);
        expect(await prisma.erpJournal.count({ where: { tenantId: w.T1, bookId: book.id, kind: 'OPENING' } })).toBe(0);
    });
});
