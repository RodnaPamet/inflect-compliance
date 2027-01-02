/**
 * The refusals and replays of the VAT package's own commands (Inflect Business
 * P17) against the real database: what a period needs before it is prepared,
 * how a difference is signed, when a package stops being current, how it is
 * withdrawn, what НАП's answers may say, and the rules, the coefficient and
 * the filer behind it. Each case names the refusal or the stored result.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { FILER, taxWorld, type TaxBook } from '../helpers/erp-tax-fixture';
import { createErpBook, decideErpAccountingPolicy, draftErpAccountingPolicy, openErpFiscalPeriod } from '@/app-layer/usecases/erp/books';
import { createErpFiling, recordErpFilingOutcome } from '@/app-layer/usecases/erp/filings';
import { importErpOpening, postErpJournal, reverseErpJournal } from '@/app-layer/usecases/erp/journals';
import {
    getErpTaxBox, getErpTaxPackage, getErpTaxPacket, listErpTaxPackages, readErpTaxFile, returnErpTaxPackage,
    signErpTaxDifference, submitErpTaxPackage, withdrawErpTaxPackage,
} from '@/app-layer/usecases/erp/tax-packages';
import { recordErpTaxProcessingDecision, recordErpTaxReceipt } from '@/app-layer/usecases/erp/tax-filings';
import {
    getErpTaxFiler, getErpTaxRules, recordErpTaxCoefficient, reviewErpTaxRules, saveErpTaxFiler, type ErpTaxFilerInput,
} from '@/app-layer/usecases/erp/tax-rules';

let mockPackagesActive = true;
jest.mock('@/lib/erp/tax-brake', () => Object.defineProperty(
    { ...jest.requireActual('@/lib/erp/tax-brake') }, 'ERP_TAX_PACKAGES_ACTIVE', { enumerable: true, get: () => mockPackagesActive },
));
jest.mock('@/lib/storage/av-scan', () => {
    const actual = jest.requireActual('@/lib/storage/av-scan');
    return { ...actual, scanBuffer: async () => ({ status: 'CLEAN', engine: 'test', durationMs: 1 }) };
});

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erptaxd');
const t = taxWorld(prisma, w);

/** The field an `ERP_FIELD_INVALID` names, or the reason of any other refusal. */
async function fieldOf(p: Promise<unknown>): Promise<string> {
    try {
        await p;
    } catch (err) {
        const { details } = err as { details?: { reason?: string; field?: string } };
        return details?.reason === 'ERP_FIELD_INVALID' ? `${details.field}` : `${details?.reason}`;
    }
    return 'resolved';
}

async function policy(bookId: string, effectiveFrom: string, vatStatus: 'REGISTERED' | 'NOT_REGISTERED') {
    const draft = await draftErpAccountingPolicy(await t.as('clerk'), bookId, {
        effectiveFrom, vatStatus, documentSeries: [{ documentKind: 'INVOICE', prefix: '', nextNumber: 1 }],
    });
    await decideErpAccountingPolicy(await t.as('owner'), draft.id, { decision: 'APPROVE', contentHash: draft.contentHash });
}

const statusOf = async (id: string) => (await prisma.erpTaxPackage.findUniqueOrThrow({ where: { id }, select: { packageStatus: true, version: true } }));

beforeAll(async () => { await w.setUp(); });
afterEach(() => { mockPackagesActive = true; });
afterAll(async () => {
    await w.tearDown(t.tables());
    await prisma.$disconnect();
});

describe('What a period needs before it is prepared', () => {
    it('names the period, the registration and the filer that are missing', async () => {
        const clerk = await t.as('clerk');
        const { id: bookId } = await createErpBook(clerk, { code: 'NEED', entityLabel: 'Need OOD', taxpayerId: '200000701', vatNumber: 'BG200000701', openingPeriod: '2026-09' });
        for (const p of ['2026-10', '2026-11']) await openErpFiscalPeriod(clerk, bookId, { periodCode: p });
        const book: TaxBook = { bookId, taxpayerId: '200000701' };
        const prepare = (period: string) => reasonOf(t.generate(book, 'VAT_RETURN', period));

        expect(await prepare('2026-12')).toBe('ERP_TAX_PERIOD_MISSING');
        expect(await prepare('2026-09')).toBe('ERP_TAX_NOT_REGISTERED');
        await policy(bookId, '2026-09-01', 'NOT_REGISTERED');
        expect(await prepare('2026-09')).toBe('ERP_TAX_NOT_REGISTERED');
        await policy(bookId, '2026-10-15', 'REGISTERED');
        expect(await prepare('2026-10')).toBe('ERP_TAX_PARTIAL_REGISTRATION');
        expect(await prepare('2026-11')).toBe('ERP_TAX_FILER_MISSING');

        // An unregistered month needs no return; a month registered in part does.
        const owner = await t.as('owner');
        const early = await createErpFiling(owner, { bookId, service: 'VAT_RETURN', periodLabel: '2026-09', deadline: '2026-10-14' });
        expect(await recordErpFilingOutcome(owner, early.id, { outcome: 'NOT_REQUIRED', expectedVersion: early.version })).toMatchObject({ status: 'NOT_REQUIRED' });
        const due = await createErpFiling(owner, { bookId, service: 'VAT_RETURN', periodLabel: '2026-10', deadline: '2026-11-14' });
        expect(await reasonOf(recordErpFilingOutcome(owner, due.id, { outcome: 'NOT_REQUIRED', expectedVersion: due.version }))).toBe('ERP_FILING_REQUIRED');
        expect(await prisma.erpTaxPackage.count({ where: { bookId } })).toBe(0);
    });

    it('checks the settlement before it stores it', async () => {
        const book = await t.openTaxBook('SETL', '200000702', ['2026-10']);
        const settle = (settlement: { offsetMinor?: number; refundRoute?: string }) => t.generate(book, 'VAT_RETURN', '2026-10', { settlement });
        for (const offsetMinor of [-1, 1.5, 2_000_000_001]) expect(await fieldOf(settle({ offsetMinor }))).toBe('offsetMinor');
        expect(await fieldOf(settle({ refundRoute: '83' }))).toBe('refundRoute');
        const routed = await settle({ refundRoute: '81' });
        expect(routed.settlement).toEqual({ offsetMinor: 0, refundRoute: '81' });
        await withdrawErpTaxPackage(await t.as('clerk'), routed.id, { expectedVersion: routed.version, code: 'OTHER' });
        expect((await settle({ offsetMinor: 0 })).settlement).toEqual({ offsetMinor: 0, refundRoute: '80' });
    });

    it('answers a repeated command, refuses a changed one, and pauses only new work', async () => {
        const book = await t.openTaxBook('CMDS', '200000703', ['2026-09', '2026-10']);
        const clerk = await t.as('clerk');
        const commandId = t.cmd();
        const first = await t.generate(book, 'VAT_RETURN', '2026-09', { commandId });
        expect(await reasonOf(t.generate(book, 'VAT_RETURN', '2026-10', { commandId }))).toBe('ERP_COMMAND_REUSED');

        mockPackagesActive = false;
        expect(await t.generate(book, 'VAT_RETURN', '2026-09', { commandId })).toMatchObject({ id: first.id, replayed: true });
        expect(await reasonOf(t.generate(book, 'VAT_RETURN', '2026-10'))).toBe('ERP_TAX_PACKAGES_PAUSED');
        expect(await reasonOf(submitErpTaxPackage(clerk, first.id, { expectedVersion: first.version }))).toBe('ERP_TAX_PACKAGES_PAUSED');
        expect(await getErpTaxPackage(clerk, first.id)).toMatchObject({ current: true, can: { submit: false } });
        expect((await listErpTaxPackages(clerk, { bookId: book.bookId })).can).toEqual({ prepare: false });
        expect(await statusOf(first.id)).toEqual({ packageStatus: 'DRAFT', version: first.version });
    });
});

describe('The differences between the ledger and the return', () => {
    it('gives a reversal to its document, an opening to the ledger, and asks a person to explain both', async () => {
        const book = await t.openTaxBook('DIFF', '200000704', ['2026-10', '2026-11']);
        const clerk = await t.as('clerk');
        const controller = await t.as('controller');
        const opening = await importErpOpening(clerk, book.bookId, {
            entryDate: '2026-10-01',
            lines: [
                { accountCode: '4532', side: 'CREDIT', amount: '100.00' }, { accountCode: '4531', side: 'DEBIT', amount: '30.00' },
                { accountCode: '602', side: 'DEBIT', amount: '70.00' },
            ],
        });
        await postErpJournal(controller, opening.id, { expectedVersion: opening.version });
        const buyer = await t.customer('Reversed OOD', 'BG', '987654321');
        const sale = await t.invoice(book, buyer, '2026-10-05', 100_000);
        await t.classify(book, 'SALES_DOCUMENT', sale.id, 'OUT_DOM_20');
        const seller = await t.supplier('Reversed supplier OOD', 'BG', '123456789');
        const bill = await t.bill(book, seller, '0000009101', '2026-10-06', 10_000);
        await t.classify(book, 'SUPPLIER_BILL', bill.id, 'IN_DOM_20');
        for (const sourceId of [sale.id, bill.id]) {
            const { journalId } = await prisma.erpSourceEvent.findFirstOrThrow({ where: { tenantId: w.T1, sourceId }, orderBy: { id: 'asc' }, select: { journalId: true } });
            const reversal = await reverseErpJournal(clerk, journalId, { commandId: t.cmd(), entryDate: '2026-10-20' });
            await postErpJournal(controller, reversal.id, { expectedVersion: reversal.version });
        }

        const draft = await t.generate(book, 'VAT_RETURN', '2026-10');
        const group = (code: string) => draft.bridge.groups.find((g) => g.code === code);
        expect(group('LEDGER_ONLY')).toMatchObject({ ledgerMinor: 7_000, returnMinor: 0, differenceMinor: -7_000 });
        expect(group('UNEXPLAINED')).toMatchObject({ ledgerMinor: 0, returnMinor: 18_000, differenceMinor: 18_000 });
        expect(draft.bridge.needsSignoff).toEqual(['LEDGER_ONLY', 'UNEXPLAINED']);

        const sign = (over: Partial<Parameters<typeof signErpTaxDifference>[2]> = {}, ctx = clerk) => signErpTaxDifference(ctx, draft.id, {
            groupCode: 'UNEXPLAINED', differenceMinor: 18_000, signoffCode: 'REVIEWED_WITH_EXPLANATION', explanation: 'Reversed after the invoice was sent.',
            expectedVersion: draft.version, ...over,
        });
        expect(await fieldOf(sign({ groupCode: 'MATCHED' }))).toBe('groupCode');
        expect(await fieldOf(sign({ groupCode: 'TIMING' }))).toBe('groupCode');
        expect(await fieldOf(sign({ signoffCode: 'SETTLEMENT' }))).toBe('signoffCode');
        expect(await fieldOf(sign({ explanation: undefined }))).toBe('explanation');
        expect(await fieldOf(sign({ explanation: 'too short' }))).toBe('explanation');
        expect(await reasonOf(sign({ differenceMinor: 1 }))).toBe('ERP_TAX_DIFFERENCE_CHANGED');
        expect(await reasonOf(sign({ expectedVersion: draft.version + 1 }))).toBe('ERP_STALE_VERSION');
        expect(await reasonOf(submitErpTaxPackage(clerk, draft.id, { expectedVersion: draft.version }))).toBe('ERP_TAX_DIFFERENCE_UNSIGNED');

        expect(await sign()).toMatchObject({ replayed: false });
        expect(await sign()).toMatchObject({ replayed: true });
        expect(await reasonOf(sign({ explanation: 'Another explanation of it.' }))).toBe('ERP_TAX_DIFFERENCE_SIGNED');
        expect(await reasonOf(sign({}, controller))).toBe('ERP_TAX_DIFFERENCE_SIGNED');
        expect(await prisma.erpTaxBridgeSignoff.findMany({ where: { packageId: draft.id }, orderBy: { id: 'asc' }, select: { groupCode: true, differenceMinor: true, signedByUserId: true } }))
            .toEqual([{ groupCode: 'UNEXPLAINED', differenceMinor: 18_000, signedByUserId: w.user.clerk }]);

        const withdrawn = await withdrawErpTaxPackage(clerk, draft.id, { expectedVersion: draft.version, code: 'SOURCE_CORRECTION' });
        const late = sign({ groupCode: 'LEDGER_ONLY', differenceMinor: -7_000, signoffCode: 'OPENING_BALANCE', expectedVersion: withdrawn.version });
        expect(await reasonOf(late)).toBe('ERP_TAX_PACKAGE_STATE');
    });
});

describe('Submission and approval', () => {
    it('stops on another version, on rules nobody approved, and on a posting made since', async () => {
        const book = await t.openTaxBook('ADVN', '200000705', ['2026-10'], { reviewed: false });
        const clerk = await t.as('clerk');
        const draft = await t.generate(book, 'VAT_RETURN', '2026-10');
        const submit = (expectedVersion = draft.version) => reasonOf(submitErpTaxPackage(clerk, draft.id, { expectedVersion }));
        expect(await submit(draft.version + 3)).toBe('ERP_STALE_VERSION');
        expect(await submit()).toBe('ERP_TAX_RULESET_NOT_APPROVED');
        const rules = await getErpTaxRules(clerk, { bookId: book.bookId, periodCode: '2026-10' });
        await t.approveRules(book, '2026-10');
        await reviewErpTaxRules(await t.as('controller'), { bookId: book.bookId, periodCode: '2026-10', rulesetHash: rules.hash, reviewOutcome: 'REFUSED', opinionRef: 'Synthetic opinion 2' });
        expect(await submit()).toBe('ERP_TAX_RULESET_NOT_APPROVED');
        await t.approveRules(book, '2026-10');

        await t.invoice(book, await t.customer('Late OOD', 'BG', '222222226'), '2026-10-09', 5_000);
        expect((await getErpTaxPackage(clerk, draft.id)).current).toBe(false);
        expect(await submit()).toBe('ERP_TAX_PACKAGE_SOURCE_CHANGED');
        expect(await statusOf(draft.id)).toEqual({ packageStatus: 'INVALIDATED', version: draft.version + 1 });
        expect(await submit(draft.version + 1)).toBe('ERP_TAX_PACKAGE_STATE');
    });

    it('shows a draft as out of date once its period can no longer be read', async () => {
        const book = await t.openTaxBook('GONE', '200000706', ['2026-10']);
        const clerk = await t.as('clerk');
        const draft = await t.generate(book, 'VAT_RETURN', '2026-10');
        await policy(book.bookId, '2026-10-10', 'NOT_REGISTERED');
        expect(await getErpTaxPackage(clerk, draft.id)).toMatchObject({ current: false, can: { submit: false, withdraw: true } });
        expect(await reasonOf(submitErpTaxPackage(clerk, draft.id, { expectedVersion: draft.version }))).toBe('ERP_TAX_PARTIAL_REGISTRATION');
        expect((await statusOf(draft.id)).packageStatus).toBe('DRAFT');
    });

    it('repeats a return and a withdrawal for the same person, version and reason only', async () => {
        const book = await t.openTaxBook('CLOS', '200000707', ['2026-09', '2026-10']);
        const clerk = await t.as('clerk');
        const controller = await t.as('controller');
        const draft = await t.generate(book, 'VAT_RETURN', '2026-09');
        const at = { expectedVersion: draft.version };
        expect(await reasonOf(returnErpTaxPackage(controller, draft.id, at))).toBe('ERP_TAX_PACKAGE_STATE');
        expect(await fieldOf(withdrawErpTaxPackage(clerk, draft.id, { ...at, code: 'RETURNED' }))).toBe('code');
        const submitted = await submitErpTaxPackage(clerk, draft.id, at);
        expect(await submitErpTaxPackage(clerk, draft.id, at)).toMatchObject({ id: draft.id, version: submitted.version, replayed: true });
        const back = { expectedVersion: submitted.version };
        expect(await returnErpTaxPackage(controller, draft.id, back)).toMatchObject({ packageStatus: 'WITHDRAWN', closedCode: 'RETURNED', replayed: false });
        expect(await returnErpTaxPackage(controller, draft.id, back)).toMatchObject({ closedByUserId: w.user.controller, replayed: true });
        expect(await reasonOf(returnErpTaxPackage(await t.as('owner'), draft.id, back))).toBe('ERP_STALE_VERSION');
        expect(await reasonOf(withdrawErpTaxPackage(controller, draft.id, { ...back, code: 'OTHER' }))).toBe('ERP_STALE_VERSION');
        expect(await reasonOf(withdrawErpTaxPackage(clerk, draft.id, { expectedVersion: submitted.version + 1, code: 'OTHER' }))).toBe('ERP_TAX_PACKAGE_STATE');
    });

    it('withdraws a package handed to the portal only when nothing was sent', async () => {
        const book = await t.openTaxBook('HAND', '200000708', ['2026-10']);
        const clerk = await t.as('clerk');
        const controller = await t.as('controller');
        const owner = await t.as('owner');
        const pack = await t.approved(book, 'VAT_RETURN', '2026-10');
        const filing = await createErpFiling(owner, { bookId: book.bookId, service: 'VAT_RETURN', periodLabel: '2026-10', deadline: '2026-11-14' });
        // An approved return is never written off as not due.
        expect(await reasonOf(recordErpFilingOutcome(owner, filing.id, { outcome: 'NOT_REQUIRED', expectedVersion: filing.version }))).toBe('ERP_FILING_REQUIRED');
        expect((await getErpTaxPackage(owner, pack.id)).can).toMatchObject({ handOff: true, recordReceipt: false, withdraw: true });
        expect(await t.handOff(book, 'VAT_RETURN', '2026-10', '2026-11-14')).toMatchObject({ id: filing.id, status: 'HANDED_OFF' });
        expect((await getErpTaxPackage(owner, pack.id)).can).toMatchObject({ handOff: false, recordReceipt: true, recordDecision: true });

        const at = { expectedVersion: pack.version };
        expect(await reasonOf(withdrawErpTaxPackage(clerk, pack.id, { ...at, code: 'NOT_SUBMITTED' }))).toBe('ERP_ACCOUNTING_APPROVE_REQUIRED');
        expect(await reasonOf(withdrawErpTaxPackage(controller, pack.id, { ...at, code: 'OTHER' }))).toBe('ERP_TAX_MAYBE_SUBMITTED');
        expect((await statusOf(pack.id)).packageStatus).toBe('APPROVED');
        expect(await withdrawErpTaxPackage(controller, pack.id, { ...at, code: 'NOT_SUBMITTED' })).toMatchObject({ packageStatus: 'WITHDRAWN', closedCode: 'NOT_SUBMITTED' });
    });
});

describe('Reading packages', () => {
    it('pages the list, and answers 404 for what the package does not hold', async () => {
        const book = await t.openTaxBook('LIST', '200000709', ['2026-09', '2026-10', '2026-11']);
        const clerk = await t.as('clerk');
        const made: string[] = [];
        for (const period of ['2026-09', '2026-10', '2026-11']) made.unshift((await t.generate(book, 'VAT_RETURN', period)).id);
        const read = (over: Partial<Parameters<typeof listErpTaxPackages>[1]>) => listErpTaxPackages(clerk, { bookId: book.bookId, ...over });
        const first = await read({ limit: 2 });
        expect(first).toMatchObject({ rows: [{ id: made[0], periodCode: '2026-11' }, { id: made[1] }], nextCursor: made[1], can: { prepare: true } });
        expect(await read({ limit: 2, cursor: made[1] })).toMatchObject({ rows: [{ id: made[2], periodCode: '2026-09' }], nextCursor: null });
        expect((await read({ cursor: 'x'.repeat(65) })).rows).toHaveLength(3);
        expect((await read({ periodCode: '2026-10', status: 'DRAFT', service: 'VAT_RETURN' })).rows.map((r) => r.id)).toEqual([made[1]]);
        expect((await read({ status: 'APPROVED' })).rows).toEqual([]);
        expect((await listErpTaxPackages(await t.as('reader'), { bookId: book.bookId })).can).toEqual({ prepare: false });

        expect(await reasonOf(getErpTaxPackage(clerk, 'x'.repeat(65)))).toBe('status-404');
        expect(await reasonOf(getErpTaxPackage(clerk, 'absent-package'))).toBe('status-404');
        expect(await reasonOf(readErpTaxFile(clerk, made[0], 'VIES'))).toBe('status-404');
        expect(await fieldOf(readErpTaxFile(clerk, made[0], 'OTHER'))).toBe('fileKind');
        expect(await reasonOf(getErpTaxPacket(clerk, made[0]))).toBe('ERP_TAX_PACKAGE_STATE');
        expect(await fieldOf(getErpTaxBox(clerk, made[0], '99'))).toBe('box');
        expect(await getErpTaxBox(clerk, made[0], '21')).toEqual({ box: '21', amountMinor: 0, rows: [] });
    });
});

describe('Whether a VIES statement is due', () => {
    it('holds an undecided document, needs a statement for an EU service, and none outside the rules', async () => {
        const book = await t.openTaxBook('VIES', '200000710', ['2026-09', '2026-10', '2026-11']);
        const owner = await t.as('owner');
        const notRequired = async (periodLabel: string, deadline: string) => {
            const filing = await createErpFiling(owner, { bookId: book.bookId, service: 'VIES_RETURN', periodLabel, deadline });
            return recordErpFilingOutcome(owner, filing.id, { outcome: 'NOT_REQUIRED', expectedVersion: filing.version });
        };
        const sale = await t.invoice(book, await t.customer('Undecided OOD', 'BG', '111111118'), '2026-09-08', 7_000);
        const held = await t.generate(book, 'VIES_RETURN', '2026-09');
        expect(held.blockerCount).toBeGreaterThan(0);
        expect(await reasonOf(submitErpTaxPackage(await t.as('clerk'), held.id, { expectedVersion: held.version }))).toBe('ERP_TAX_PACKAGE_BLOCKED');
        expect(await reasonOf(notRequired('2026-09', '2026-10-14'))).toBe('ERP_FILING_REQUIRED');
        await t.classify(book, 'SALES_DOCUMENT', sale.id, 'OUT_DOM_20');
        expect(await notRequired('2026-09', '2026-10-14')).toMatchObject({ status: 'NOT_REQUIRED' });

        await t.classify(book, 'MANUAL', '', '', {
            sourceId: undefined, lines: undefined, subject: 'Консултация', supportRef: 'Contract 9', evidenceCodes: ['CONTRACT'], numberProofRef: 'VIES 1',
            manual: {
                register: 'SALES', documentCode: '01', documentNumber: '0000009001', documentDay: '2026-10-07', taxPointDay: '2026-10-07',
                counterparty: { legalName: 'Buyer GmbH', countryCode: 'DE', vatNumber: 'DE123456788' },
                lines: [{ taxCode: 'OUT_EU_SERVICE', baseMinor: 100_000, vatMinor: 0, deduction: null }],
            },
        });
        expect(await reasonOf(notRequired('2026-10', '2026-11-14'))).toBe('ERP_FILING_REQUIRED');
        expect(await t.generate(book, 'VIES_RETURN', '2026-10')).toMatchObject({ blockerCount: 0, packageStatus: 'DRAFT' });
        expect(await reasonOf(t.generate(book, 'VIES_RETURN', '2026-11'))).toBe('ERP_VIES_NOT_REQUIRED');
        expect(await notRequired('2028-01', '2028-02-14')).toMatchObject({ status: 'NOT_REQUIRED' });
    });
});

describe('НАП\'s answers', () => {
    it('takes a receipt and a rejection only as they can have happened', async () => {
        const book = await t.openTaxBook('ANSW', '200000711', ['2026-10']);
        const owner = await t.as('owner');
        const pack = await t.approved(book, 'VAT_RETURN', '2026-10');
        await t.handOff(book, 'VAT_RETURN', '2026-10', '2026-11-14');
        const approvedAt = pack.approvedAt as Date;
        const after = (ms: number) => new Date(approvedAt.getTime() + ms).toISOString();
        const now = new Date(approvedAt.getTime() + 3 * 3_600_000);
        const notice = 'a'.repeat(64);
        const receive = (over: Partial<Parameters<typeof recordErpTaxReceipt>[2]> = {}) => recordErpTaxReceipt(owner, pack.id, {
            expectedVersion: pack.version, incomingNumber: `IN-${w.T1}`, receivedAt: after(3_600_000), acquisition: 'PORTAL', noticeSha256: notice, commandId: t.cmd(), ...over,
        }, now);
        expect(await fieldOf(receive({ receivedAt: 'yesterday' }))).toBe('occurredAt');
        expect(await fieldOf(receive({ noticeSha256: 'ABC' }))).toBe('noticeSha256');
        expect(await fieldOf(receive({ acquisition: 'PHONE' }))).toBe('acquisition');
        expect(await reasonOf(receive({ receivedAt: after(-1_000) }))).toBe('ERP_TAX_EVENT_TIME');
        expect(await reasonOf(receive({ receivedAt: after(24 * 3_600_000) }))).toBe('ERP_TAX_EVENT_TIME');
        expect(await reasonOf(receive({ expectedVersion: pack.version + 1 }))).toBe('ERP_STALE_VERSION');
        const received = await receive();
        expect(received).toMatchObject({ packageStatus: 'RECEIVED', incomingNumber: `IN-${w.T1}`, replayed: false });
        expect(await reasonOf(receive())).toBe('ERP_TAX_PACKAGE_STATE');

        const decide = (over: Partial<Parameters<typeof recordErpTaxProcessingDecision>[2]> = {}) => recordErpTaxProcessingDecision(owner, pack.id, {
            expectedVersion: received.version, outcome: 'REJECTED', decidedAt: after(2 * 3_600_000), acquisition: 'EMAIL_NOTICE', rejectionCodes: ['E-12', 'E-07', 'E-12'],
            correctionDueDay: '2026-12-31', commandId: t.cmd(), ...over,
        }, now);
        expect(await fieldOf(decide({ rejectionCodes: undefined }))).toBe('rejectionCodes');
        expect(await fieldOf(decide({ outcome: 'ACCEPTED' }))).toBe('rejectionCodes');
        expect(await fieldOf(decide({ outcome: 'ACCEPTED', rejectionCodes: [] }))).toBe('correctionDueDay');
        expect(await fieldOf(decide({ correctionDueDay: '2026-13-01' }))).toBe('correctionDueDay');
        expect(await reasonOf(decide({ expectedVersion: pack.version }))).toBe('ERP_STALE_VERSION');
        expect(await reasonOf(decide({ decidedAt: after(60_000) }))).toBe('ERP_TAX_EVENT_TIME');
        expect(await decide()).toMatchObject({ packageStatus: 'REJECTED', replayed: false });

        const events = await prisma.erpTaxPackageEvent.findMany({
            where: { packageId: pack.id }, orderBy: { occurredAt: 'asc' }, select: { eventKind: true, noticeSha256: true, rejectionCodes: true, correctionDueDay: true },
        });
        expect(events).toEqual([
            { eventKind: 'RECEIPT', noticeSha256: notice, rejectionCodes: [], correctionDueDay: null },
            { eventKind: 'REJECTED', noticeSha256: null, rejectionCodes: ['E-07', 'E-12'], correctionDueDay: new Date('2026-12-31T00:00:00.000Z') },
        ]);
        // A rejection leaves the filing open, and the next package amends the rejected one.
        expect(await prisma.erpFilingObligation.findFirstOrThrow({ where: { bookId: book.bookId }, orderBy: { id: 'asc' }, select: { status: true } })).toEqual({ status: 'HANDED_OFF' });
        expect(await t.generate(book, 'VAT_RETURN', '2026-10')).toMatchObject({ revision: 2, amendsPackageId: pack.id, amendmentBasis: 'REJECTED_BY_AUTHORITY' });
    });
});

describe('The rules, the coefficient and the filer', () => {
    it('records an opinion on the exact rules once, and another one as a new row', async () => {
        const book = await t.openTaxBook('RULE', '200000712', ['2026-10'], { reviewed: false });
        const controller = await t.as('controller');
        const rules = await getErpTaxRules(controller, { bookId: book.bookId, periodCode: '2026-10' });
        expect(rules).toMatchObject({ approved: false, reviews: [], can: { review: true } });
        const review = (over: Partial<Parameters<typeof reviewErpTaxRules>[1]> = {}, ctx = controller) => reviewErpTaxRules(ctx, {
            bookId: book.bookId, periodCode: '2026-10', rulesetHash: rules.hash, reviewOutcome: 'APPROVED', opinionRef: 'Opinion 7', ...over,
        });
        expect(await reasonOf(review({ rulesetHash: '0'.repeat(64) }))).toBe('ERP_TAX_RULES_CHANGED');
        const first = await review();
        expect(first).toMatchObject({ reviewOutcome: 'APPROVED', replayed: false });
        expect(await review()).toMatchObject({ id: first.id, replayed: true });
        expect(await review({}, await t.as('owner'))).toMatchObject({ reviewedByUserId: w.user.owner, replayed: false });
        expect(await review({ opinionRef: 'Opinion 8' })).toMatchObject({ replayed: false });
        expect(await review({ opinionRef: 'Opinion 8', reviewOutcome: 'REFUSED' })).toMatchObject({ replayed: false });
        const after = await getErpTaxRules(controller, { bookId: book.bookId, periodCode: '2026-10' });
        expect(after.approved).toBe(false);
        expect(after.reviews).toHaveLength(4);
    });

    it('keeps a year\'s coefficient by revision', async () => {
        const book = await t.openTaxBook('COEF', '200000713', ['2026-10'], { reviewed: false });
        const controller = await t.as('controller');
        const record = (over: Partial<Parameters<typeof recordErpTaxCoefficient>[1]> = {}) => recordErpTaxCoefficient(controller, {
            bookId: book.bookId, taxYear: 2026, coefficientBp: 4000, calculationRef: 'Sheet 1', ...over,
        });
        for (const taxYear of [2024, 2101, 2026.5]) expect(await fieldOf(record({ taxYear }))).toBe('taxYear');
        for (const coefficientBp of [-100, 4050, 10_100, 0.5]) expect(await fieldOf(record({ coefficientBp }))).toBe('coefficientBp');
        expect(await record()).toMatchObject({ revision: 1, coefficientBp: 4000, replayed: false });
        expect(await record()).toMatchObject({ revision: 1, replayed: true });
        expect(await record({ calculationRef: 'Sheet 2' })).toMatchObject({ revision: 2, coefficientBp: 4000, replayed: false });
        expect(await record({ taxYear: 2025 })).toMatchObject({ revision: 1, replayed: false });
        expect(await prisma.erpTaxCoefficient.count({ where: { bookId: book.bookId } })).toBe(3);
    });

    it('takes a filer the files can carry, one revision at a time', async () => {
        const clerk = await t.as('clerk');
        const bare = await createErpBook(clerk, { code: 'BARE', entityLabel: 'Bare OOD', taxpayerId: '200000714', openingPeriod: '2026-10' });
        expect(await reasonOf(saveErpTaxFiler(clerk, { bookId: bare.id, expectedRevision: 0, filer: FILER }))).toBe('ERP_TAX_BOOK_VAT_NUMBER');

        const { id: bookId } = await createErpBook(clerk, { code: 'FILR', entityLabel: 'Filer OOD', taxpayerId: '200000715', vatNumber: 'BG200000715', openingPeriod: '2026-10' });
        expect(await getErpTaxFiler(clerk, { bookId })).toEqual({ bookVatNumber: 'BG200000715', filer: null, can: { edit: true } });
        const save = (over: Partial<Record<keyof ErpTaxFilerInput, unknown>> = {}, expectedRevision = 0) =>
            saveErpTaxFiler(clerk, { bookId, expectedRevision, filer: { ...FILER, ...over } as ErpTaxFilerInput });
        for (const submitterId of ['123456789', 1234567890]) expect(await fieldOf(save({ submitterId }))).toBe('submitterId');
        for (const submitterPostcode of ['10000', 1000]) expect(await fieldOf(save({ submitterPostcode }))).toBe('submitterPostcode');
        for (const legalName of ['   ', 7, 'x'.repeat(151)]) expect(await fieldOf(save({ legalName }))).toBe('legalName');
        expect(await reasonOf(save({ submitterCity: '北京' }))).toBe('ERP_TAX_TEXT_NOT_ENCODABLE');
        expect(await fieldOf(save({ submitterCapacity: 'X' }))).toBe('submitterCapacity');

        expect(await reasonOf(save({}, 1))).toBe('ERP_STALE_VERSION');
        expect(await save()).toMatchObject({ revision: 1, submitterIdEnding: '0000', replayed: false });
        expect(await save()).toMatchObject({ revision: 1, replayed: true });
        await expect(save({ submitterCity: 'Пловдив' })).rejects.toMatchObject({ details: { reason: 'ERP_STALE_VERSION', revision: 1 } });
        const second = await save({ submitterCity: 'Пловдив' }, 1);
        expect(second).toMatchObject({ revision: 2, submitterCity: 'Пловдив' });
        expect(second).not.toHaveProperty('submitterId');

        // A book that takes another VAT number needs its filer saved again.
        await policy(bookId, '2026-10-01', 'REGISTERED');
        await prisma.erpBook.update({ where: { id: bookId }, data: { vatNumber: 'BG200000716' } });
        expect(await reasonOf(t.generate({ bookId, taxpayerId: '200000715' }, 'VAT_RETURN', '2026-10'))).toBe('ERP_TAX_FILER_OUTDATED');
    });
});
