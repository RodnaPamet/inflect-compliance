/**
 * P18.H — ONE YEAR FROM THE FIRST PURCHASE TO THE FILED STATEMENTS (Inflect
 * Business), against the real database, in a workspace that holds ERP and
 * nothing else. Assets, tax, the period close and the statements are used
 * together through the product's own commands, and every figure is worked by
 * hand below. No trigger is put aside anywhere in this suite.
 *
 * The year 2026 (EUR). January: 10,000.00 capital paid into the bank; a
 * machine bought for 1,200.00 and 240.00 VAT, in service the same month, so
 * its twelve charges of 100.00 run from February to January 2027. March: a
 * sale of 5,000.00 and 1,000.00 VAT, paid in cash; the machine paid for.
 * June: services of 500.00 and 100.00 VAT, paid. December: stock bought for
 * 2,000.00 in cash, wages of 1,000.00 owed, an accrual of 300.00 for services
 * not yet billed; then, late, 800.00 of the stock used and wages corrected by
 * 150.00. Before the two arrive the result is 2,100.00; after them 1,150.00,
 * the tax 115.00 and the year's result 1,035.00. Assets: bank 10,000.00, cash
 * 1,960.00, stock 1,200.00, input VAT 340.00, the machine 100.00, in all
 * 13,600.00. Owed: VAT 1,000.00, wages 1,150.00, the accrual 300.00, the tax
 * 115.00, in all 2,565.00. Equity 11,035.00.
 */
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { closeCommand, closeLine, closeWorld, type CloseCompany } from '../helpers/erp-close';
import { assetWorld, type AssetBook } from '../helpers/erp-assets-fixture';
import { sha, statementsFixture } from '../helpers/erp-statements-fixture';
import { createErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { draftErpJournal, postErpSourceEvent, reverseErpJournal } from '@/app-layer/usecases/erp/journals';
import { bindErpSource, reviewErpRoutedSource } from '@/app-layer/usecases/erp/routing';
import { postErpSupplierBill } from '@/app-layer/usecases/erp/document-posting';
import { withdrawErpTaxPackage } from '@/app-layer/usecases/erp/tax-packages';
import { issueErpSalesInvoice, issueErpSalesNote } from '@/app-layer/usecases/erp/sales-documents';
import { proposeErpAssetEvent } from '@/app-layer/usecases/erp/assets/events';
import { prepareErpDepreciation } from '@/app-layer/usecases/erp/assets/depreciation';
import { getErpAssetRollForward } from '@/app-layer/usecases/erp/assets/reads';
import { decideErpCloseAdjustment, postDueErpCloseReversals, proposeErpCloseAdjustment } from '@/app-layer/usecases/erp/close/adjustments';
import { decideErpCloseImport, importErpCloseBalances } from '@/app-layer/usecases/erp/close/imports';
import { freezeErpCloseRun, getErpCloseSnapshot, lockErpCloseRun } from '@/app-layer/usecases/erp/close/lock';
import { decideErpPeriodReopening, requestErpPeriodReopening } from '@/app-layer/usecases/erp/close/reopenings';
import { getErpCloseRun, signErpCloseItem, startErpCloseRun } from '@/app-layer/usecases/erp/close/runs';
import { approveErpStatements, getErpStatements, prepareErpStatements, submitErpStatements, type ErpStatementSetView } from '@/app-layer/usecases/erp/statements/sets';
import { recordErpStatementSignature } from '@/app-layer/usecases/erp/statements/signatures';
import { getErpPublicationPackage, prepareErpPublicationPackage, recordErpPublicationFiled } from '@/app-layer/usecases/erp/statements/publication';
import type { SignerRole } from '@/lib/erp/statements/profile';

/** The publication brake, held by the recovery drill. */
let publicationActive = true;
jest.mock('@/lib/erp/statements/publication-brake', () => ({ get ERP_PUBLICATION_ACTIVE() { return publicationActive; } }));
jest.mock('@/lib/storage/av-scan', () => ({
    ...jest.requireActual('@/lib/storage/av-scan'),
    scanBuffer: jest.fn(async () => ({ status: 'CLEAN' })),
}));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erppr', { explicitT1: true });
const cw = closeWorld(prisma, w);
const a = assetWorld(prisma, w);
const f = statementsFixture(prisma, w);
const { t } = a;

const monthsOf = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `2026-${String(from + i).padStart(2, '0')}`);
const DECEMBER = '2026-12';
const D = (code: string, amount: string, over: Record<string, string> = {}) => ({ ...closeLine(code, 'DEBIT', amount), ...over });
const C = (code: string, amount: string, over: Record<string, string> = {}) => ({ ...closeLine(code, 'CREDIT', amount), ...over });
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Sofia' }).format(new Date());

/** The accounts the company adds to the asset book's, with their statement lines. */
const MORE: ReadonlyArray<readonly [string, 'DEBIT' | 'CREDIT', string, ('BANK' | 'INVENTORY' | 'PAYROLL')?]> = [
    ['501', 'DEBIT', 'BS.B.IV.1'], ['503', 'DEBIT', 'BS.B.IV.2', 'BANK'], ['302', 'DEBIT', 'BS.B.I.1', 'INVENTORY'], ['421', 'CREDIT', 'BS.E.8.1', 'PAYROLL'], ['498', 'CREDIT', 'BS.E.8.4'],
    ['452', 'CREDIT', 'BS.E.8.3'], ['101', 'CREDIT', 'BS.C.I'], ['123', 'CREDIT', 'BS.C.VI'], ['601', 'DEBIT', 'PL.10'], ['604', 'DEBIT', 'PL.12'], ['695', 'DEBIT', 'PL.17'],
];
const LINES: ReadonlyArray<readonly [string, string]> = [
    ['411', 'BS.B.II.1'], ['703', 'PL.1'], ['4532', 'BS.E.8.3'], ['4531', 'BS.B.II.4'], ['401', 'BS.E.4'], ['602', 'PL.11'], ['204', 'BS.A.II.2'], ['2414', 'BS.A.II.2'], ['603', 'PL.14'],
];

let c: CloseCompany;
let book: AssetBook;
let assetId = '';
let sale: { id: string };
/** The journal of December's wages: a posting of a month that is closed later. */
let wages = '';
/** A sale of December that was routed and never issued. */
let routed: { id: string };
/** December's first close and what was made from it. */
let decemberRun = '';
let first: ErpStatementSetView;
let packageId = '';

const minorOf = (s: ErpStatementSetView, code: string) =>
    [...s.statements.balanceSheet, ...s.statements.incomeStatement, ...s.statements.cashFlow].find((l) => l.line === code)?.minor;
const read = (s: ErpStatementSetView, codes: string[]) => Object.fromEntries(codes.map((code) => [code, minorOf(s, code)]));
const failing = (s: ErpStatementSetView) => s.checks.filter((k) => !k.passes).map((k) => k.check);

/** An outside balance, brought in by one person and approved by another. */
async function deliver(periodCode: string, sourceCode: 'BANK' | 'INVENTORY' | 'PAYROLL', accountCode: string, balance: string, pending: Array<{ pendingCode: 'STOCK_COST' | 'PAYROLL_CORRECTION'; reference: string }> = []) {
    const end = new Date(Date.UTC(Number(periodCode.slice(0, 4)), Number(periodCode.slice(5)), 0)).toISOString().slice(0, 10);
    const row = await importErpCloseBalances(c.owner, {
        bookId: c.bookId, periodCode, sourceCode, asOfDay: end, balances: [{ accountCode, balance }], pending, evidenceReference: `${sourceCode}-${periodCode}`, commandId: closeCommand(),
    });
    return decideErpCloseImport(c.controller, c.bookId, row.id, { decision: 'APPROVE', expectedVersion: 1 });
}
/** The month's VAT return, approved on the 5th of the next month. */
const vatReturn = (periodCode: string) => {
    const [y, m] = periodCode.split('-').map(Number);
    return t.approved(book, 'VAT_RETURN', periodCode, new Date(Date.UTC(y, m, 5, 9)));
};
async function adjust(runId: string, input: Omit<Parameters<typeof proposeErpCloseAdjustment>[3], 'commandId' | 'evidenceReference'>) {
    const p = await proposeErpCloseAdjustment(c.owner, c.bookId, runId, { ...input, evidenceReference: 'NOTE-1', commandId: closeCommand() });
    return decideErpCloseAdjustment(c.controller, c.bookId, p.id, { decision: 'APPROVE', expectedVersion: 1 });
}
const lock = async (runId: string) => lockErpCloseRun(c.controller, c.bookId, runId, { expectedVersion: (await getErpCloseRun(c.owner, c.bookId, runId)).version });
const holds = (e: unknown) => (e as { details: { reason: string; holds: Array<{ itemCode: string }> } }).details;
const prepare = (basis: 'FINAL' | 'PROVISIONAL') => prepareErpStatements(c.owner, c.bookId, { commandId: closeCommand(), fiscalYear: 2026, basis });
async function approveSet() {
    const set = await prepare('FINAL');
    expect(failing(set)).toEqual([]);
    const sent = await submitErpStatements(c.owner, c.bookId, set.id, { expectedVersion: 1 });
    expect(await reasonOf(approveErpStatements(c.owner, c.bookId, set.id, { expectedVersion: sent.version }))).toBe('ERP_STATEMENTS_SELF_APPROVAL');
    return approveErpStatements(c.controller, c.bookId, set.id, { expectedVersion: sent.version });
}
const sign = (set: { id: string; contentHash: string }, signerRole: SignerRole) => recordErpStatementSignature(c.owner, c.bookId, set.id, {
    signerRole, contentHash: set.contentHash, signedOn: today(), evidenceReference: `DMS-SIGN-${signerRole}`, evidenceSha256: sha(signerRole),
});
const publish = (setId: string) => prepareErpPublicationPackage(c.owner, c.bookId, {
    commandId: closeCommand(), setId, route: 'ATTACHED' as const, adoption: { evidenceReference: 'DMS-ADOPT-1', sha256: sha('adoption'), adoptedOn: today() },
    representative: { evidenceReference: 'DMS-POWER-1', sha256: sha('power') },
    attachments: [{ component: 'NOTES', evidenceReference: 'DMS-NOTES-1', sha256: sha('notes') }, { component: 'ACTIVITY_REPORT', evidenceReference: 'DMS-REPORT-1', sha256: sha('report') }],
});
/** Everything posted in a month, so a refused posting is seen to have left nothing. */
async function postedIn(periodCode: string) {
    const rows = await prisma.erpJournal.findMany({ where: { bookId: c.bookId, period: { periodCode } }, orderBy: { id: 'asc' }, select: { id: true, status: true, version: true, totalMinor: true } });
    return JSON.stringify(rows);
}
/** The trial balance at a day, by hand from the posted lines: account to a debit-positive amount. */
async function trialBalance(through: string) {
    const lines = await prisma.erpJournalLine.findMany({
        where: { bookId: c.bookId, journal: { status: 'POSTED', entryDate: { lte: new Date(`${through}T00:00:00Z`) } } }, select: { debitMinor: true, creditMinor: true, account: { select: { code: true } } },
    });
    const sums: Record<string, number> = {};
    for (const l of lines) sums[l.account.code] = (sums[l.account.code] ?? 0) + l.debitMinor - l.creditMinor;
    return Object.fromEntries(Object.entries(sums).filter(([, v]) => v !== 0));
}

beforeAll(async () => {
    await w.setUp();
    book = await a.openAssetBook('YEAR', '204000121', [...monthsOf(1, 12), '2027-01']);
    await t.approveRules(book, '2026-01');
    c = await cw.companyOf(book.bookId);
    for (const [code, nature, statementLine, controlKind] of MORE) {
        await createErpAccount(c.owner, book.bookId, { code, label: `Account ${code}`, nature, kind: 'POSTING', effectiveFrom: '2026-01-01', statementLine, controlKind });
    }
    for (const [code, statementLine] of LINES) await prisma.erpAccount.updateMany({ where: { bookId: book.bookId, code }, data: { statementLine, version: { increment: 1 } } });
    await f.profile(c);
});
afterAll(async () => {
    await cw.tearDown(a.tables());
    await prisma.$disconnect();
});

describe('a year of an ERP-only company', () => {
    it('runs in a workspace that holds ERP and nothing else', async () => {
        const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: w.T1 }, select: { organization: { select: { modulePolicy: true, id: true } } } });
        expect(tenant.organization?.modulePolicy).toBe('EXPLICIT');
        const grants = await prisma.organizationModuleGrant.findMany({ where: { organizationId: tenant.organization?.id }, select: { module: true } });
        expect(grants).toEqual([{ module: 'ERP' }]);
        expect(c.owner.heldModules).toEqual(['ERP']);
    });

    it('closes eleven months, each on its own bank balance, charge and return', async () => {
        await c.post('2026-01-05', [D('503', '10000.00'), C('101', '10000.00')], 'BANK');
        const purchase = await a.bill(book, '2026-01-05', 120_000);
        assetId = (await a.approved(book, a.draftOf(book, purchase.id, '2026-01-05', 120_000))).id;
        await t.classify(book, 'SUPPLIER_BILL', purchase.id, 'IN_DOM_20');
        const buyer = await t.customer('Buyer YEAR OOD', 'BG', 'BG203000121');
        sale = await t.invoice(book, buyer, '2026-03-10', 500_000);
        await t.classify(book, 'SALES_DOCUMENT', sale.id, 'OUT_DOM_20');
        await c.post('2026-03-20', [D('501', '6000.00'), C('411', '6000.00', { customerId: buyer })], 'RECEIVABLE');
        await c.post('2026-03-21', [D('401', '1440.00', { supplierId: book.supplierId }), C('501', '1440.00')], 'PAYABLE');
        const services = await a.bill(book, '2026-06-10', 50_000);
        await t.classify(book, 'SUPPLIER_BILL', services.id, 'IN_DOM_20');
        await c.post('2026-06-12', [D('401', '600.00', { supplierId: book.supplierId }), C('501', '600.00')], 'PAYABLE');

        for (const m of monthsOf(1, 11)) {
            await a.charge(book, m);
            await deliver(m, 'BANK', '503', '10000.00');
            await vatReturn(m);
            await c.closeMonth(m);
        }
        const states = await prisma.erpFiscalPeriod.findMany({ where: { bookId: c.bookId }, orderBy: { startsOn: 'asc' }, select: { status: true } });
        expect(states.map((p) => p.status)).toEqual([...Array(11).fill('CLOSED'), 'OPEN', 'OPEN']);
        // Ten charges of 100.00: the month of service carries none.
        expect(await a.balance(book, '603', '2026-11-30')).toBe(100_000);
    });

    it('does not lock a year on figures two late sources change', async () => {
        await c.post('2026-12-04', [D('302', '2000.00'), C('501', '2000.00')], 'INVENTORY');
        wages = await c.post('2026-12-20', [D('604', '1000.00'), C('421', '1000.00')], 'PAYROLL');
        routed = await bindErpSource(c.clerk, {
            bookId: c.bookId, eventId: `evt-${randomUUID()}`, sourceKind: 'NATIVE_ORDER', sourceRef: 'SO-LATE', sourceRevision: 1, contractVersion: 'erp-source/1',
            documentDay: '2026-12-22', currency: 'EUR', lines: [{ label: 'Late', netMinor: 10_000, vatRateBp: 2000 }],
        });
        await a.charge(book, DECEMBER);
        await deliver(DECEMBER, 'BANK', '503', '10000.00');
        await deliver(DECEMBER, 'INVENTORY', '302', '2000.00', [{ pendingCode: 'STOCK_COST', reference: 'COGS-12' }]);
        await deliver(DECEMBER, 'PAYROLL', '421', '-1000.00', [{ pendingCode: 'PAYROLL_CORRECTION', reference: 'PAY-12-A' }]);
        await vatReturn(DECEMBER);
        const run = await startErpCloseRun(c.owner, { bookId: c.bookId, periodCode: DECEMBER, commandId: closeCommand() });
        decemberRun = run.id;
        await adjust(run.id, { adjustmentKind: 'ACCRUAL', reversesOn: '2027-01-01', lines: [closeLine('602', 'DEBIT', '300.00'), closeLine('498', 'CREDIT', '300.00')] });

        // Frozen with both missing, statements drafted, and nobody can lock.
        await freezeErpCloseRun(c.owner, c.bookId, run.id, { expectedVersion: (await getErpCloseRun(c.owner, c.bookId, run.id)).version });
        const before = await getErpCloseSnapshot(c.owner, c.bookId, run.id, 1);
        expect(before.frozen.resultBeforeTaxMinor).toBe('210000');
        const draft = await prepare('PROVISIONAL');
        const early = holds(await lock(run.id).catch((e: unknown) => e));
        expect(early.reason).toBe('ERP_CLOSE_NOT_CURRENT');
        expect(early.holds.map((h) => h.itemCode)).toEqual(expect.arrayContaining(['INVENTORY', 'PAYROLL']));

        // The two arrive after the draft statements were calculated.
        await c.post('2026-12-31', [D('601', '800.00'), C('302', '800.00')], 'INVENTORY');
        await c.post('2026-12-31', [D('604', '150.00'), C('421', '150.00')], 'PAYROLL');
        const late = await lock(run.id).catch((e: unknown) => e);
        expect(late).toMatchObject({ details: { reason: 'ERP_CLOSE_NOT_CURRENT', frozenMoved: true } });
        expect(await getErpStatements(c.reader, c.bookId, draft.id)).toMatchObject({ setStatus: 'INVALIDATED', closedCode: 'SOURCE_CHANGED', integrity: 'VERIFIED' });
        await deliver(DECEMBER, 'INVENTORY', '302', '1200.00');
        expect(holds(await lock(run.id).catch((e: unknown) => e)).holds.map((h) => h.itemCode)).toContain('PAYROLL');
        // A payroll that says something else than the ledger holds the year as well.
        await deliver(DECEMBER, 'PAYROLL', '421', '-1149.99');
        const differs = (await getErpCloseRun(c.owner, c.bookId, run.id)).items.find((i) => i.itemCode === 'PAYROLL');
        expect((differs?.reading as { figures: Array<{ differenceMinor: string }> }).figures.map((x) => x.differenceMinor)).toEqual(['-1']);
        expect(holds(await lock(run.id).catch((e: unknown) => e)).holds.map((h) => h.itemCode)).toContain('PAYROLL');
        await deliver(DECEMBER, 'PAYROLL', '421', '-1150.00');

        await adjust(run.id, { adjustmentKind: 'CORPORATE_TAX', lines: [closeLine('695', 'DEBIT', '115.00'), closeLine('452', 'CREDIT', '115.00')] });
        await adjust(run.id, { adjustmentKind: 'CLOSING_TRANSFER', resultAccountCode: '123' });
        await c.signAll(run.id);
        const frozen = await freezeErpCloseRun(c.owner, c.bookId, run.id, { expectedVersion: (await getErpCloseRun(c.owner, c.bookId, run.id)).version });
        const after = await getErpCloseSnapshot(c.owner, c.bookId, run.id, frozen.snapshotNo ?? 0);
        expect(after.frozen.resultBeforeTaxMinor).toBe('115000');
        expect(after.differences).toEqual(expect.arrayContaining([
            { kind: 'ACCOUNT', accountCode: '302', currency: 'EUR', fromMinor: '200000', toMinor: '120000' },
            { kind: 'ACCOUNT', accountCode: '421', currency: 'EUR', fromMinor: '-100000', toMinor: '-115000' },
        ]));
        expect(await getErpCloseSnapshot(c.owner, c.bookId, run.id, 1)).toEqual(before);

        // The second person locks, once, and the same request answers the same again.
        expect(await reasonOf(lockErpCloseRun(c.owner, c.bookId, run.id, { expectedVersion: frozen.version }))).toBe('ERP_CLOSE_SELF_APPROVAL');
        const locked = await lockErpCloseRun(c.controller, c.bookId, run.id, { expectedVersion: frozen.version });
        const posted = await postedIn(DECEMBER);
        const again = await lockErpCloseRun(c.controller, c.bookId, run.id, { expectedVersion: frozen.version });
        expect(again).toMatchObject({ id: locked.id, version: locked.version, replayed: true });
        expect(await postedIn(DECEMBER)).toBe(posted);
        expect(await prisma.auditLog.count({ where: { tenantId: w.T1, entityId: run.id, action: 'ERP_CLOSE_LOCKED' } })).toBe(1);
    });

    it('states the year as it was worked by hand', async () => {
        expect(await trialBalance('2026-12-31')).toEqual({
            '503': 1_000_000, '501': 196_000, '302': 120_000, '4531': 34_000, '4532': -100_000, '204': 120_000, '2414': -110_000, '421': -115_000, '498': -30_000, '452': -11_500,
            '101': -1_000_000, '123': -103_500,
        });
        first = await approveSet();
        expect(read(first, ['BS.ASSETS', 'BS.FUNDING', 'BS.C', 'BS.C.VI', 'PL.RESULT', 'CF.OPENING', 'CF.CLOSING'])).toEqual({
            'BS.ASSETS': '1360000', 'BS.FUNDING': '1360000', 'BS.C': '1103500', 'BS.C.VI': '103500', 'PL.RESULT': '103500', 'CF.OPENING': '0', 'CF.CLOSING': '1196000',
        });
        expect(read(first, ['PL.1', 'PL.10', 'PL.11', 'PL.12', 'PL.14', 'PL.17'])).toEqual({
            'PL.1': '500000', 'PL.10': '80000', 'PL.11': '80000', 'PL.12': '115000', 'PL.14': '110000', 'PL.17': '11500',
        });
        // Equity moves from nothing to what the balance sheet says, by the capital and the result.
        expect(first.statements.equity.rows.map((r) => [r.row, r.totalMinor])).toEqual(expect.arrayContaining([['OPENING', '0'], ['RESULT', '103500'], ['CLOSING', '1103500']]));
        // The register agrees with the two asset accounts: 1,200.00 less eleven charges.
        expect(await getErpAssetRollForward(c.reader, c.bookId, { fromPeriod: '2026-01', toPeriod: DECEMBER })).toMatchObject({
            agrees: true, rows: [{ costAccount: '204', openingCostMinor: '0', additionsMinor: '120000', closingCostMinor: '120000', chargedMinor: '110000', closingAccumulatedMinor: '110000' }],
        });
        expect(first.closeRunIds).toHaveLength(12);
    });
});

describe('a month that is locked', () => {
    const DAY = '2026-12-31';
    const entry = (entryDate: string) => ({ entryDate, lines: [closeLine('602', 'DEBIT', '10.00'), closeLine('501', 'CREDIT', '10.00')] });
    const event = (entryDate: string) => {
        const eventId = `late-${randomUUID()}`;
        return postErpSourceEvent(c.owner, c.bookId, { eventId, sourceSystem: 'TEST', documentType: 'ENTRY', sourceId: eventId, revision: 1, effectType: 'POST', ...entry(entryDate) });
    };

    it('takes no posting by any route, and stays as it was', async () => {
        const [before, months] = [await postedIn(DECEMBER), await trialBalance('2099-12-31')];
        const clerk = await t.as('clerk');
        const note = (day: string) => issueErpSalesNote(clerk, sale.id, {
            commandId: a.cmd(), kind: 'CREDIT_NOTE', lines: [{ label: 'Услуга', netMinor: 1000, vatRateBp: 2000 }], noteReason: 'PRICE_CHANGE', taxPointDay: day, issueDay: day, paymentChannel: 'BANK_TRANSFER',
        });
        const attempts: Record<string, () => Promise<unknown>> = {
            journal: () => draftErpJournal(clerk, c.bookId, { commandId: a.cmd(), ...entry(DAY) }),
            'journal of an earlier month': () => draftErpJournal(clerk, c.bookId, { commandId: a.cmd(), ...entry('2026-06-30') }),
            event: () => event(DAY),
            'event of an earlier month': () => event('2026-01-31'),
            reversal: () => reverseErpJournal(clerk, wages, { commandId: a.cmd(), entryDate: DAY }),
            'routed source': () => bindErpSource(clerk, {
                bookId: c.bookId, eventId: `evt-${randomUUID()}`, sourceKind: 'NATIVE_ORDER', sourceRef: 'SO-LOCKED', sourceRevision: 1, contractVersion: 'erp-source/1',
                documentDay: DAY, currency: 'EUR', lines: [{ label: 'Late', netMinor: 10_000, vatRateBp: 2000 }],
            }),
            'invoice of a source routed before the lock': async () => issueErpSalesInvoice(clerk, {
                commandId: a.cmd(), routedSourceId: routed.id, lines: [{ label: 'Late', netMinor: 10_000, vatRateBp: 2000 }], customerId: (await prisma.erpCustomer.findFirstOrThrow({ where: { tenantId: w.T1, legalName: 'Buyer YEAR OOD' } })).id,
                issueDay: '2026-12-22', dueDay: '2027-01-31', paymentChannel: 'BANK_TRANSFER',
            }),
            'credit note': () => note(DAY),
            depreciation: () => prepareErpDepreciation(clerk, c.bookId, { commandId: a.cmd(), periodCode: DECEMBER }),
            impairment: () => a.propose(book, assetId, DAY, { kind: 'IMPAIRMENT', components: [{ componentNo: 1, amountMinor: 1000 }] }),
            disposal: () => a.propose(book, assetId, DAY, { kind: 'DISPOSAL', proceedsMinor: 0 }),
            adjustment: () => proposeErpCloseAdjustment(c.owner, c.bookId, decemberRun, {
                adjustmentKind: 'ACCRUAL', reversesOn: '2027-01-01', lines: [closeLine('602', 'DEBIT', '1.00'), closeLine('498', 'CREDIT', '1.00')], evidenceReference: 'X', commandId: closeCommand(),
            }),
            'outside balance': () => deliver(DECEMBER, 'BANK', '503', '1.00'),
            'signature on the checklist': () => signErpCloseItem(c.owner, c.bookId, decemberRun, 'BANK', { expectedVersion: 2 }),
        };
        const outcomes: Record<string, string> = {};
        for (const [name, run] of Object.entries(attempts)) outcomes[name] = await reasonOf(run());
        // A late source is taken in and held for a person; it issues and posts nothing.
        expect(await prisma.erpRoutedSource.findFirstOrThrow({ where: { bookId: c.bookId, sourceRef: 'SO-LOCKED' }, select: { status: true, holdCode: true } })).toEqual({ status: 'HELD_FOR_REVIEW', holdCode: 'LATE_PRIOR_PERIOD' });
        expect(outcomes).toEqual({
            ...Object.fromEntries(Object.keys(attempts).map((name) => [name, 'ERP_PERIOD_CLOSED'])), 'routed source': 'resolved', adjustment: 'ERP_CLOSE_RUN_FINISHED', 'signature on the checklist': 'ERP_CLOSE_RUN_FINISHED',
        });
        expect([await postedIn(DECEMBER), await trialBalance('2099-12-31')]).toEqual([before, months]);
    });

    it('refuses the same posting written past the product', async () => {
        const period = await c.period(DECEMBER);
        const row = await prisma.erpJournal.findUniqueOrThrow({ where: { id: wages } });
        const copy = { ...row, id: `raw-${randomUUID()}`, commandKey: `raw:${randomUUID()}`, periodId: period.id, version: 1, number: null, status: 'DRAFT' as const, postedAt: null, postedByUserId: null, approvedByUserId: null };
        await expect(prisma.erpJournal.create({ data: copy as never })).rejects.toThrow(/ERP_PERIOD_CLOSED/);
    });
});

describe('a filed year with an error in it', () => {
    /** A supplier's bill of 200.00 and 40.00 VAT, dated in December and found after the year was filed. */
    let bill: { id: string; version: number };
    let second: ErpStatementSetView;

    it('is signed, published and filed as approved', async () => {
        expect(await reasonOf(publish(first.id))).toBe('ERP_PUBLICATION_UNSIGNED');
        for (const role of ['PREPARER', 'MANAGER'] as const) await sign(first, role);
        const pack = await publish(first.id);
        packageId = pack.id;
        expect(await recordErpPublicationFiled(c.owner, c.bookId, packageId, { expectedVersion: 1, externalReference: '20270315100000', filedOn: today() })).toMatchObject({ packageStatus: 'FILED' });
        expect(await getErpPublicationPackage(c.owner, c.bookId, packageId)).toMatchObject({ outdated: false, integrity: 'VERIFIED' });
    });

    it('takes a late bill only after two people reopened the month', async () => {
        const made = await a.bill(book, '2026-12-10', 20_000, { post: false });
        bill = made;
        const post = async () => postErpSupplierBill(await t.as('clerk'), made.id, { payableAccount: '401', vatAccount: '4531', expectedVersion: made.version });
        expect(await reasonOf(post())).toBe('ERP_PERIOD_CLOSED');

        const vat = await prisma.erpTaxPackage.findFirstOrThrow({ where: { bookId: c.bookId, periodCode: DECEMBER, taxService: 'VAT_RETURN', packageStatus: 'APPROVED' }, select: { id: true, manifestHash: true } });
        const asked = await requestErpPeriodReopening(c.owner, {
            bookId: c.bookId, periodCode: DECEMBER, periodVersion: (await c.period(DECEMBER)).version, requestCode: 'ERROR_CORRECTION', evidenceReference: 'MEMO-LATE-BILL', commandId: closeCommand(),
        });
        expect(await reasonOf(post())).toBe('ERP_PERIOD_CLOSED');
        const decide = (who: typeof c.owner) => decideErpPeriodReopening(who, c.bookId, asked.id, { decision: 'APPROVE', expectedVersion: 1 });
        expect(await reasonOf(decide(c.owner))).toBe('ERP_REOPENING_SELF_APPROVAL');
        expect((await c.period(DECEMBER)).status).toBe('CLOSED');
        const { effects } = await decide(c.controller);
        expect(effects).toEqual({ packagesInvalidated: [], packagesToCorrect: [{ id: vat.id, taxService: 'VAT_RETURN', packageStatus: 'APPROVED' }], statementsInvalidated: [], statementsToCorrect: [first.id], filesToCheck: [] });
        const trail = await prisma.auditLog.findMany({ where: { tenantId: w.T1, entityId: asked.id, action: { notIn: ['CREATE', 'UPDATE'] } }, orderBy: { createdAt: 'asc' }, select: { action: true, userId: true } });
        expect(trail).toEqual([
            { action: 'ERP_PERIOD_REOPENING_REQUESTED', userId: w.user.owner }, { action: 'AUTHZ_DENIED', userId: w.user.owner }, { action: 'ERP_PERIOD_REOPENED', userId: w.user.controller },
        ]);

        // The approved set, its signatures and the filed package stay, marked as needing a correction.
        expect(await getErpStatements(c.reader, c.bookId, first.id)).toMatchObject({ setStatus: 'APPROVED', contentHash: first.contentHash, integrity: 'VERIFIED', correctionRequiredAt: expect.any(Date) });
        expect(await getErpPublicationPackage(c.owner, c.bookId, packageId)).toMatchObject({ packageStatus: 'FILED', outdated: true, integrity: 'VERIFIED' });
        // With the month open the year is not final: a new set is a draft nobody can send.
        const early = await prepare('FINAL');
        expect(failing(early)).toEqual(['MONTHS']);
        expect(await reasonOf(submitErpStatements(c.owner, c.bookId, early.id, { expectedVersion: 1 }))).toBe('ERP_STATEMENTS_BLOCKED');
        await post();
        expect(await prisma.erpTaxPackage.findUniqueOrThrow({ where: { id: vat.id }, select: { manifestHash: true } })).toEqual({ manifestHash: vat.manifestHash });
    });

    it('is closed again on a new return, and the corrected statements stand beside the filed ones', async () => {
        const run = await startErpCloseRun(c.owner, { bookId: c.bookId, periodCode: DECEMBER, commandId: closeCommand() });
        expect(run).toMatchObject({ revision: 2, supersedesRunId: decemberRun });
        // The approved return was never sent. An approver withdraws it, and the month waits for the new one.
        const old = await prisma.erpTaxPackage.findFirstOrThrow({ where: { bookId: c.bookId, periodCode: DECEMBER, taxService: 'VAT_RETURN', packageStatus: 'APPROVED' }, select: { id: true, version: true } });
        expect(await reasonOf(vatReturn(DECEMBER))).toBe('ERP_TAX_PACKAGE_OPEN');
        await withdrawErpTaxPackage(c.controller, old.id, { expectedVersion: old.version, code: 'SOURCE_CORRECTION' });
        await t.classify(book, 'SUPPLIER_BILL', bill.id, 'IN_DOM_20');
        const vatLine = async () => (await getErpCloseRun(c.owner, c.bookId, run.id)).items.find((i) => i.itemCode === 'VAT')?.reading as { agrees: boolean; blockers: Array<{ code: string }> };
        expect(await vatLine()).toMatchObject({ agrees: false, blockers: [{ code: 'VAT_RETURN_MISSING' }] });
        await vatReturn(DECEMBER);
        expect(await vatLine()).toMatchObject({ agrees: true, blockers: [] });
        // 200.00 less result, so 20.00 less tax: the year's result is 855.00.
        await adjust(run.id, { adjustmentKind: 'CORPORATE_TAX', lines: [closeLine('452', 'DEBIT', '20.00'), closeLine('695', 'CREDIT', '20.00')] });
        await adjust(run.id, { adjustmentKind: 'CLOSING_TRANSFER', resultAccountCode: '123' });
        // The sale that arrived while the month was locked holds it until somebody else decides about it.
        const waiting = await prisma.erpRoutedSource.findFirstOrThrow({ where: { bookId: c.bookId, sourceRef: 'SO-LOCKED' }, select: { id: true, version: true } });
        const unposted = (await getErpCloseRun(c.owner, c.bookId, run.id)).items.find((i) => i.itemCode === 'UNPOSTED');
        expect(unposted?.reading).toMatchObject({ agrees: false, blockers: [{ code: 'SOURCE_HELD', ref: 'LATE_PRIOR_PERIOD', count: 1 }] });
        await reviewErpRoutedSource(c.controller, waiting.id, { decision: 'VOIDED', expectedVersion: waiting.version });
        await c.signAll(run.id);
        const frozen = await freezeErpCloseRun(c.owner, c.bookId, run.id, { expectedVersion: (await getErpCloseRun(c.owner, c.bookId, run.id)).version });
        await lockErpCloseRun(c.controller, c.bookId, run.id, { expectedVersion: frozen.version });

        second = await approveSet();
        expect(read(second, ['BS.ASSETS', 'BS.FUNDING', 'BS.C', 'BS.C.VI', 'PL.RESULT', 'PL.11', 'PL.17', 'CF.CLOSING'])).toEqual({
            'BS.ASSETS': '1364000', 'BS.FUNDING': '1364000', 'BS.C': '1085500', 'BS.C.VI': '85500', 'PL.RESULT': '85500', 'PL.11': '100000', 'PL.17': '9500', 'CF.CLOSING': '1196000',
        });
        // Compared with the filed set it replaces, not with the draft made while the month was open.
        expect([second.revision, second.priorSetId]).toEqual([first.revision + 2, first.id]);
        const kept = await getErpStatements(c.reader, c.bookId, first.id);
        expect(kept).toMatchObject({ setStatus: 'SUPERSEDED', contentHash: first.contentHash, integrity: 'VERIFIED' });
        expect(kept.statements).toEqual(first.statements);
        expect(second.differences).toEqual(expect.arrayContaining([
            { line: 'PL.RESULT', priorMinor: '103500', minor: '85500', changeMinor: '-18000' }, { line: 'BS.ASSETS', priorMinor: '1360000', minor: '1364000', changeMinor: '4000' },
        ]));
    });

    it('is published again only when publication runs, on signatures of its own', async () => {
        expect(await reasonOf(publish(second.id))).toBe('ERP_PUBLICATION_UNSIGNED');
        for (const role of ['PREPARER', 'MANAGER'] as const) await sign(second, role);
        publicationActive = false;
        try {
            expect(await reasonOf(publish(second.id))).toBe('ERP_PUBLICATION_PAUSED');
            // Stopped, everything already approved is still there to read and to give out.
            for (const [set, status] of [[first, 'SUPERSEDED'], [second, 'APPROVED']] as const) {
                expect(await getErpStatements(c.reader, c.bookId, set.id)).toMatchObject({ setStatus: status, integrity: 'VERIFIED' });
            }
            expect(await getErpPublicationPackage(c.owner, c.bookId, packageId)).toMatchObject({ packageStatus: 'FILED', externalReference: '20270315100000' });
        } finally {
            publicationActive = true;
        }
        expect(await reasonOf(publish(first.id))).toBe('ERP_STATEMENTS_NOT_FINAL');
        expect(await publish(second.id)).toMatchObject({ packageNo: 2, packageStatus: 'PREPARED' });
        expect(await getErpPublicationPackage(c.owner, c.bookId, packageId)).toMatchObject({ packageStatus: 'FILED', integrity: 'VERIFIED' });
    });
});

describe('the first month of the next year', () => {
    it('takes the accrual back once and ends the machine at nothing', async () => {
        const once = await postDueErpCloseReversals(c.owner, c.bookId, { periodCode: '2027-01' });
        expect(once.awaiting).toEqual([]);
        expect(once.reversed).toHaveLength(1);
        expect((await postDueErpCloseReversals(c.owner, c.bookId, { periodCode: '2027-01' })).reversed).toEqual([]);
        expect(await a.balance(book, '498', '2027-01-31')).toBe(0);

        await a.charge(book, '2027-01');
        const roll = await getErpAssetRollForward(c.reader, c.bookId, { fromPeriod: '2026-01', toPeriod: '2027-01' });
        expect(roll).toMatchObject({ agrees: true, rows: [{ closingCostMinor: '120000', chargedMinor: '120000', closingAccumulatedMinor: '120000' }] });
        expect(await a.balance(book, '2414', '2027-01-31')).toBe(-120_000);
        const charges = await prisma.erpDepreciationLine.findMany({ where: { tenantId: w.T1, assetId, schedulePurpose: 'BOOK' }, select: { amountMinor: true } });
        expect(charges.map((x) => x.amountMinor)).toEqual(Array(12).fill(10_000));
        expect(await reasonOf(prepareErpDepreciation(c.clerk, c.bookId, { commandId: a.cmd(), periodCode: '2027-01' }))).not.toBe('resolved');
        // The year before is as it was closed.
        expect((await trialBalance('2026-12-31'))['498']).toBe(-30_000);
    });
});
