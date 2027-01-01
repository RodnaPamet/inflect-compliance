/**
 * P27.2 — ONE PARALLEL MONTH AND ITS CERTIFICATE (Inflect Business), against
 * the real database with row-level security live.
 *
 * The former system's side is worked out by hand below and never read from
 * ERP, so a reader that answered zeros, or its own question, fails here. The
 * month is a real one: sales, a credit note, a purchase, money at the bank, an
 * approved VAT return and a locked close. Only then is it signed off, by
 * somebody who prepared none of it, and carried by value to another workspace.
 */
import { NextRequest } from 'next/server';
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { closeWorld, type CloseCompany } from '../helpers/erp-close';
import { taxWorld, type TaxBook } from '../helpers/erp-tax-fixture';
import { bankTables, cmd, grantRestricted, IBAN_MAIN, importLines, MAPPING } from '../helpers/erp-bank-fixture';
import type { RequestContext } from '@/app-layer/types';
import { createErpBook } from '@/app-layer/usecases/erp/books';
import { createErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { proposeErpBankMatch } from '@/app-layer/usecases/erp/bank-matches';
import { approveErpBankMatch } from '@/app-layer/usecases/erp/bank-match-posting';
import { createErpBankAccount, createErpBankProfile } from '@/app-layer/usecases/erp/bank-accounts';
import { setErpCloseApproverSetting } from '@/app-layer/usecases/erp/close/approver';
import { markErpRehearsal, readErpRehearsal } from '@/app-layer/usecases/erp/cutover/rehearsal';
import { abandonErpParallelRun, getErpParallelRun, listErpParallelRuns, openErpParallelRun } from '@/app-layer/usecases/erp/cutover/parallel-runs';
import { explainErpParallelVariance, recordErpParallelCheck } from '@/app-layer/usecases/erp/cutover/parallel-checks';
import {
    getErpParallelCertificate, listErpParallelCertificates, readErpParallelStandingInTx, signOffErpParallelRun, takeErpParallelCertificate,
} from '@/app-layer/usecases/erp/cutover/parallel-certificate';
import { parallelLineCodes, type ParallelCheckKind } from '@/lib/erp/cutover/parallel';
import { runInTenantContext } from '@/lib/db-context';

/** The person a request is signed in as. */
let mockSignedIn: { userId: string; email: string } | null = null;
jest.mock('@/lib/auth', () => {
    const actual = jest.requireActual('@/lib/auth');
    return { ...actual, getSessionOrThrow: async () => mockSignedIn ?? actual.getSessionOrThrow() };
});
jest.mock('@/lib/storage/av-scan', () => ({ ...jest.requireActual('@/lib/storage/av-scan'), scanBuffer: async () => ({ status: 'CLEAN', engine: 'test', durationMs: 1 }) }));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erpcutpar', { explicitT1: true });
const cw = closeWorld(prisma, w);
const t = taxWorld(prisma, w);

const MONTH = '2026-02';
const TAXPAYER = '204000117';
const MARCH = new Date('2026-03-05T09:00:00Z');
const STATEMENT_LINES: ReadonlyArray<readonly [string, string]> = [
    ['411', 'BS.B.II.1'], ['703', 'PL.1'], ['4532', 'BS.E.8.3'], ['4531', 'BS.B.II.4'], ['401', 'BS.E.4'], ['602', 'PL.11'], ['503', 'BS.B.IV.2'], ['101', 'BS.C.I'],
];

let book: TaxBook;
let c: CloseCompany;
let customerId = '';
let bank: { bankAccountId: string; profileId: string };
let runId = '';

type Figures = Record<string, string>;
/** Every line of a check, the ones not named a zero, as a person would write them. */
const stated = (kind: ParallelCheckKind, figures: Figures) =>
    Object.entries({ ...Object.fromEntries(parallelLineCodes(kind).map((code) => [code, '0'])), ...figures }).map(([lineCode, figure]) => ({ lineCode, figure }));

/**
 * The month by hand: an invoice of 1000.00 and a credit note of 100.00, both
 * at 20%, a bill of 400.00 at 20%, and 5000.00 of capital paid into the bank.
 */
const FORMER: Partial<Record<ParallelCheckKind, Figures>> = {
    SALES: { 'INVOICE.COUNT': '1', 'INVOICE.NET': '1000.00', 'INVOICE.VAT': '200.00', 'INVOICE.GROSS': '1200.00', 'CREDIT_NOTE.COUNT': '1', 'CREDIT_NOTE.NET': '100.00', 'CREDIT_NOTE.VAT': '20.00', 'CREDIT_NOTE.GROSS': '120.00' },
    PURCHASES: { 'BILL.COUNT': '1', 'BILL.NET': '400.00', 'BILL.VAT': '80.00', 'BILL.GROSS': '480.00' },
    TRIAL_BALANCE: {
        'TURNOVER.DEBIT': '6800.00', 'TURNOVER.CREDIT': '6800.00', '411': '1080.00', '703': '-900.00', '4532': '-180.00', '602': '400.00', '4531': '80.00', '401': '-480.00', '503': '5000.00', '101': '-5000.00',
    },
    VAT: { 'BOX.01': '900.00', 'BOX.20': '180.00', 'BOX.11': '900.00', 'BOX.21': '180.00', 'BOX.31': '400.00', 'BOX.41': '80.00', 'BOX.40': '80.00', 'BOX.50': '100.00', 'BOX.71': '100.00' },
    BANK: { '503': '5000.00' },
    CLOSE: { 'CLOSING.DEBIT': '6560.00', 'CLOSING.CREDIT': '6560.00', RESULT_BEFORE_TAX: '500.00' },
};
const check = async (kind: ParallelCheckKind, change: Figures = {}, who: RequestContext | null = null) =>
    recordErpParallelCheck(who ?? (await t.as('clerk')), runId, { checkKind: kind, former: stated(kind, { ...FORMER[kind], ...change }), evidenceReference: `FORMER-${kind}` });
const detail = async () => getErpParallelRun(await t.as('reader'), runId);
const signOff = async (who: 'controller' | 'owner' | 'clerk' = 'controller') => signOffErpParallelRun(await t.as(who), runId, { expectedVersion: (await detail()).run.version });
/** The refusal and what it names. */
const refusal = (p: Promise<unknown>) => p.then(() => 'accepted' as const, (e: { status?: number; details?: Record<string, unknown> }) => ({ status: e.status, ...e.details }));
const auditOf = (tenantId: string, action: string) => prisma.auditLog.findMany({ where: { tenantId, action }, select: { detailsJson: true, details: true, entityId: true } });

beforeAll(async () => { await w.setUp(); });
afterAll(async () => {
    const gone = [
        (q) => prisma.erpParallelVariance.deleteMany(q), (q) => prisma.erpParallelCheck.deleteMany(q), (q) => prisma.erpParallelCertificate.deleteMany(q), (q) => prisma.erpParallelRun.deleteMany(q),
        (q) => prisma.erpRehearsalWorkspace.deleteMany(q),
        ...bankTables(prisma).slice(0, 11), ...t.tables(),
    ] as Parameters<typeof cw.tearDown>[0];
    await cw.tearDown(gone);
    await prisma.$disconnect();
});

describe('a rehearsal workspace', () => {
    it('is marked by its owner in person, before the first book, once', async () => {
        const owner = await t.as('owner');
        expect(await readErpRehearsal(owner)).toMatchObject({ rehearsal: false, can: { mark: true } });
        expect((await readErpRehearsal(await t.as('clerk'))).can.mark).toBe(false);
        // An owner whose own role lost the approval key is offered nothing the command would refuse.
        const unkeyed = { ...owner, appPermissions: { ...owner.appPermissions, erp_accounting: { ...owner.appPermissions.erp_accounting, accounting_approve: false } } };
        expect((await readErpRehearsal(unkeyed)).can.mark).toBe(false);
        await expect(markErpRehearsal(unkeyed)).rejects.toMatchObject({ status: 403 });
        await expect(markErpRehearsal(await t.as('clerk'))).rejects.toMatchObject({ status: 403 });
        for (const over of [{ apiKeyId: 'key-1' }, { agentId: 'agent-1' }]) await expect(markErpRehearsal({ ...owner, ...over })).rejects.toMatchObject({ status: 403 });
        expect(await prisma.erpRehearsalWorkspace.count({ where: { tenantId: w.T1 } })).toBe(0);
        // Two clicks at once mark it once.
        const both = await Promise.all([markErpRehearsal(owner), markErpRehearsal(owner)]);
        expect(both.map((m) => m.replayed).sort()).toEqual([false, true]);
        expect(await readErpRehearsal(owner)).toMatchObject({ rehearsal: true, markedByUserId: w.user.owner, can: { mark: false } });
        expect(await auditOf(w.T1, 'ERP_REHEARSAL_MARKED')).toHaveLength(1);
    });

    it('is not made from a workspace that has a book, by the product or by hand', async () => {
        const live = await t.as('owner2');
        const other = await createErpBook(live, { code: 'OTHER', entityLabel: 'Another EOOD', taxpayerId: '204000118', openingPeriod: MONTH });
        expect(await readErpRehearsal(live)).toMatchObject({ rehearsal: false, can: { mark: false } });
        expect(await reasonOf(markErpRehearsal(live))).toBe('ERP_REHEARSAL_HAS_BOOKS');
        await expect(prisma.erpRehearsalWorkspace.create({ data: { tenantId: w.T2, markedByUserId: w.user.owner2 } })).rejects.toThrow('ERP_REHEARSAL_HAS_BOOKS');
        // The live workspace runs no month beside another system, and takes a certificate instead.
        expect(await listErpParallelRuns(live, { bookId: other.id })).toMatchObject({ rehearsal: false, runs: [], can: { open: false } });
        expect(await listErpParallelCertificates(live, { bookId: other.id })).toMatchObject({ rehearsal: false, certificates: [], can: { take: true } });
        expect(await reasonOf(openErpParallelRun(live, { bookId: other.id, periodCode: MONTH, formerSystemLabel: 'Former', commandId: cmd() }))).toBe('ERP_PARALLEL_NEEDS_REHEARSAL');
    });
});

describe('the month', () => {
    beforeAll(async () => {
        book = await t.openTaxBook('PAR', TAXPAYER, [MONTH, '2026-03']);
        c = await cw.companyOf(book.bookId);
        await createErpAccount(c.clerk, book.bookId, { code: '503', label: 'Bank', nature: 'DEBIT', kind: 'POSTING', effectiveFrom: `${MONTH}-01`, controlKind: 'BANK' });
        await createErpAccount(c.clerk, book.bookId, { code: '101', label: 'Capital', nature: 'CREDIT', kind: 'POSTING', effectiveFrom: `${MONTH}-01` });
        for (const [code, statementLine] of STATEMENT_LINES) await prisma.erpAccount.updateMany({ where: { bookId: book.bookId, code }, data: { statementLine, version: { increment: 1 } } });
        for (const who of ['owner', 'controller', 'clerk'] as const) await grantRestricted(prisma, w.T1, w.user[who], ['erp.bank_view']);
        c = await cw.companyOf(book.bookId);
        customerId = await t.customer('Buyer OOD', 'BG', 'BG203000112');
    });

    it('is opened once per book, and the same command answers the same', async () => {
        const input = { bookId: book.bookId, periodCode: MONTH, formerSystemLabel: 'Former ledger', commandId: cmd() };
        await expect(openErpParallelRun(c.reader, input)).rejects.toMatchObject({ status: 403 });
        const [a, b] = await Promise.all([openErpParallelRun(c.clerk, input), openErpParallelRun(c.clerk, input)]);
        expect(a.id).toBe(b.id);
        expect([a.replayed, b.replayed].sort()).toEqual([false, true]);
        expect(await reasonOf(openErpParallelRun(c.clerk, { ...input, periodCode: '2026-03' }))).toBe('ERP_COMMAND_REUSED');
        expect(await reasonOf(openErpParallelRun(c.owner, { ...input, commandId: cmd() }))).toBe('ERP_PARALLEL_RUN_EXISTS');
        expect(await reasonOf(openErpParallelRun(c.clerk, { ...input, periodCode: '2026-09', commandId: cmd() }))).toBe('status-404');
        runId = a.id;
        // Nobody is employed and there is no warehouse; the company has a VAT number.
        const scope = ['SALES', 'PURCHASES', 'TRIAL_BALANCE', 'VAT', 'BANK', 'CLOSE'];
        expect(await detail()).toMatchObject({ scope, checks: [], monthLocked: false, needsAnother: false, can: { record: [], explain: [], abandon: false, signOff: false } });
        expect(await getErpParallelRun(c.clerk, runId)).toMatchObject({ can: { record: scope, explain: scope, abandon: true, signOff: false } });
        expect((await getErpParallelRun({ ...c.clerk, apiKeyId: 'key-1' }, runId)).can).toMatchObject({ record: [], abandon: false });
        // Without the bank key the bank is not compared, and a difference in it is still explained.
        const noBank = await getErpParallelRun({ ...c.clerk, appPermissions: { ...c.clerk.appPermissions, erp: { ...c.clerk.appPermissions.erp, bank_view: false } } }, runId);
        expect([noBank.can.record, noBank.can.explain]).toEqual([scope.filter((k) => k !== 'BANK'), scope]);
        expect((await listErpParallelRuns(c.clerk, { bookId: book.bookId })).can.open).toBe(true);
        expect((await listErpParallelRuns(c.reader, { bookId: book.bookId })).can.open).toBe(false);
        expect(await listErpParallelCertificates(c.clerk, { bookId: book.bookId })).toMatchObject({ rehearsal: true, can: { take: false } });
    });

    it('is given up with a reason, and another can begin', async () => {
        const second = await openErpParallelRun(c.clerk, { bookId: book.bookId, periodCode: '2026-03', formerSystemLabel: 'Former ledger', commandId: cmd() });
        expect(await reasonOf(abandonErpParallelRun(c.clerk, second.id, { expectedVersion: 7, abandonCode: 'WRONG_MONTH' }))).toBe('ERP_STALE_VERSION');
        await expect(abandonErpParallelRun(c.clerk, second.id, { expectedVersion: 1, abandonCode: 'BORED' as 'WRONG_MONTH' })).rejects.toMatchObject({ status: 400 });
        await abandonErpParallelRun(c.clerk, second.id, { expectedVersion: 1, abandonCode: 'WRONG_MONTH' });
        expect(await reasonOf(recordErpParallelCheck(c.clerk, second.id, { checkKind: 'SALES', former: stated('SALES', { 'INVOICE.COUNT': '1' }), evidenceReference: 'X' }))).toBe('ERP_PARALLEL_RUN_FINISHED');
        await openErpParallelRun(c.clerk, { bookId: book.bookId, periodCode: '2026-03', formerSystemLabel: 'Former ledger', commandId: cmd() });
        expect((await listErpParallelRuns(c.reader, { bookId: book.bookId })).runs.map((r) => [r.periodCode, r.runStatus]).sort()).toEqual([['2026-02', 'OPEN'], ['2026-03', 'ABANDONED'], ['2026-03', 'OPEN']]);
    });

    it('takes nothing for a match that was not compared', async () => {
        const record = (former: Array<{ lineCode: string; figure: string }>, checkKind: ParallelCheckKind = 'SALES') => refusal(recordErpParallelCheck(c.clerk, runId, { checkKind, former, evidenceReference: 'X' }));
        // The month is still empty in ERP, and the former side says nothing or zeros: that is no comparison.
        expect(await record([])).toMatchObject({ reason: 'ERP_PARALLEL_NO_FORMER_FIGURES' });
        expect(await record(stated('SALES', {}))).toMatchObject({ reason: 'ERP_PARALLEL_NO_FORMER_FIGURES' });
        expect(await record([{ lineCode: '411', figure: '0.00' }, ...stated('TRIAL_BALANCE', {})], 'TRIAL_BALANCE')).toMatchObject({ reason: 'ERP_PARALLEL_NO_FORMER_FIGURES' });
        expect(await record(stated('SALES', { 'INVOICE.NET': '10.00' }).slice(1))).toMatchObject({ reason: 'ERP_PARALLEL_LINE_MISSING', lineCodes: ['INVOICE.COUNT'] });
        expect(await record(stated('SALES', { 'INVOICE.NOTHING': '10.00' }))).toMatchObject({ reason: 'ERP_PARALLEL_LINE_UNKNOWN' });
        expect(await record([...stated('SALES', { 'INVOICE.NET': '10.00' }), { lineCode: 'INVOICE.NET', figure: '10.00' }])).toMatchObject({ reason: 'ERP_PARALLEL_LINE_TWICE' });
        expect(await record(stated('SALES', { 'INVOICE.NET': '1,000.00' }))).toMatchObject({ reason: 'ERP_PARALLEL_FIGURE_INVALID' });
        expect(await record(stated('STOCK', { '302': '1.00' }), 'STOCK')).toMatchObject({ reason: 'ERP_PARALLEL_NOT_IN_SCOPE' });
        // An area ERP is not finished with says what it waits for.
        expect(await record(stated('VAT', FORMER.VAT as Figures), 'VAT')).toMatchObject({ reason: 'ERP_PARALLEL_ERP_NOT_READY', waits: 'VAT_NOT_APPROVED' });
        expect(await record(stated('BANK', { '503': '5000.00' }), 'BANK')).toMatchObject({ waits: 'BANK_ACCOUNT_MISSING' });
        expect(await record(stated('CLOSE', FORMER.CLOSE as Figures), 'CLOSE')).toMatchObject({ waits: 'MONTH_NOT_LOCKED' });
        expect(await prisma.erpParallelCheck.count({ where: { runId } })).toBe(0);
    });

    it('takes a month with no sales where ERP has none either, and not once ERP has one', async () => {
        const none = (checkKind: ParallelCheckKind, figures: Figures = {}) => recordErpParallelCheck(c.clerk, runId, { checkKind, former: stated(checkKind, figures), evidenceReference: 'EMPTY-JOURNAL', statedNone: true });
        for (const kind of ['SALES', 'PURCHASES'] as const) expect(await none(kind)).toMatchObject({ checkResult: 'MATCHES', variances: [], replayed: false });
        expect(await none('SALES')).toMatchObject({ replayed: true });
        expect(await refusal(none('TRIAL_BALANCE', { '411': '0' }))).toMatchObject({ reason: 'ERP_PARALLEL_NOT_NONE' });
        const kept = await prisma.erpParallelCheck.findFirstOrThrow({ where: { runId, checkKind: 'SALES' } });
        expect([kept.formerFiguresJson, kept.evidenceReference]).toMatchObject([{ statedNone: true }, 'EMPTY-JOURNAL']);
        const sale = await t.invoice(book, customerId, '2026-02-10', 100_000);
        await t.classify(book, 'SALES_DOCUMENT', sale.id, 'OUT_DOM_20');
        expect(await refusal(none('SALES'))).toMatchObject({ reason: 'ERP_PARALLEL_ERP_NOT_NONE' });
    });

    it('shows every line that differs, and the same figures again are the same revision', async () => {
        const sale = await prisma.erpSalesDocument.findFirstOrThrow({ where: { bookId: book.bookId } });
        const before = await check('SALES');
        // The credit note is not in ERP yet: its four lines differ and nothing else.
        expect(before).toMatchObject({ revision: 2, checkResult: 'DIFFERS', linesCompared: 13, replayed: false });
        expect(before.variances.map((v) => [v.lineCode, v.formerAmount, v.erpAmount, v.differenceAmount, v.varianceStatus])).toEqual([
            ['CREDIT_NOTE.COUNT', '1', '0', '-1', 'OPEN'], ['CREDIT_NOTE.GROSS', '12000', '0', '-12000', 'OPEN'], ['CREDIT_NOTE.NET', '10000', '0', '-10000', 'OPEN'], ['CREDIT_NOTE.VAT', '2000', '0', '-2000', 'OPEN'],
        ]);
        expect(await check('SALES')).toMatchObject({ id: before.id, revision: 2, replayed: true });

        const note = await t.creditNote(sale.id, '2026-02-20', 10_000);
        await t.classify(book, 'SALES_DOCUMENT', note.id, 'OUT_DOM_20');
        // The same former side against records that moved is a new revision.
        expect(await check('SALES')).toMatchObject({ revision: 3, checkResult: 'MATCHES', linesCompared: 13, variances: [], replayed: false });
        const open = before.variances[0];
        expect(await reasonOf(explainErpParallelVariance(c.clerk, open.id, { causeCode: 'TIMING', evidenceReference: 'X', expectedVersion: 1 }))).toBe('ERP_PARALLEL_CHECK_REPLACED');
    });

    it('compares each area with figures worked out by hand', async () => {
        const supplierId = await t.supplier('Seller OOD', 'BG', 'BG203000113');
        const bill = await t.bill(book, supplierId, 'B-1', '2026-02-12', 40_000);
        await t.classify(book, 'SUPPLIER_BILL', bill.id, 'IN_DOM_20');
        const account = await createErpBankAccount(c.clerk, book.bookId, { label: 'Main account', identifierKind: 'IBAN', identifier: IBAN_MAIN, currency: 'EUR', ledgerAccountCode: '503' });
        const profile = await createErpBankProfile(c.clerk, book.bookId, { label: 'Synthetic bank', mapping: MAPPING });
        bank = { bankAccountId: account.id, profileId: profile.id };
        expect(await refusal(check('BANK'))).toMatchObject({ waits: 'BANK_STATEMENT_MISSING', refs: ['503'] });
        await importLines(c.clerk, bank, { from: '2026-02-01', to: '2026-02-28', opening: '0.00', closing: '5000.00', lines: [{ day: '2026-02-03', amount: '5000,00', id: 'CAP1' }] });
        // The capital paid in is in the books through its bank line, so the close reads the bank from the statement.
        const paidIn = await prisma.erpBankMovement.findFirstOrThrow({ where: { bookId: book.bookId, externalTransactionId: 'CAP1' } });
        const { match } = await proposeErpBankMatch(c.clerk, book.bookId, { commandId: cmd(), movements: [{ movementId: paidIn.id }], targets: [{ kind: 'OTHER', accountCode: '101', amount: '5000.00' }] });
        await grantRestricted(prisma, w.T1, w.user.owner, ['erp.bank_view']);
        await approveErpBankMatch(await t.as('owner'), match.id, { expectedVersion: match.version });
        expect(await check('PURCHASES')).toMatchObject({ checkResult: 'MATCHES', linesCompared: 4 });
        expect(await check('TRIAL_BALANCE')).toMatchObject({ checkResult: 'MATCHES', linesCompared: 10 });

        await t.approved(book, 'VAT_RETURN', MONTH, MARCH);
        expect(await check('VAT')).toMatchObject({ checkResult: 'MATCHES', linesCompared: 30, variances: [] });

        expect(await check('BANK')).toMatchObject({ checkResult: 'MATCHES', linesCompared: 1 });
        // Without the restricted key there is no look at the bank.
        await grantRestricted(prisma, w.T1, w.user.clerk, []);
        await expect(check('BANK')).rejects.toMatchObject({ status: 403 });
        await grantRestricted(prisma, w.T1, w.user.clerk, ['erp.bank_view']);
    });

    it('is not signed off while an area is missing or a difference is open', async () => {
        expect(await refusal(signOff())).toMatchObject({ reason: 'ERP_PARALLEL_INCOMPLETE', checkKinds: ['CLOSE'] });
        await c.closeMonth(MONTH);
        expect(await check('CLOSE')).toMatchObject({ checkResult: 'MATCHES', linesCompared: 3 });

        // A cent and a lost sale in the former ledger.
        const off = await check('TRIAL_BALANCE', { '602': '400.01', '703': '-850.00' });
        expect(off.variances.map((v) => [v.lineCode, v.differenceAmount])).toEqual([['602', '-1'], ['703', '-5000']]);
        expect(await refusal(signOff())).toMatchObject({ reason: 'ERP_PARALLEL_UNEXPLAINED', checkKinds: ['TRIAL_BALANCE'] });
        const [cent, sale] = off.variances;
        const explain = (id: string, causeCode: string, expectedVersion = 1) => explainErpParallelVariance(c.clerk, id, { causeCode, evidenceReference: 'MEMO-7', expectedVersion });
        expect(await reasonOf(explain(sale.id, 'ROUNDING'))).toBe('ERP_PARALLEL_NOT_ROUNDING');
        await expect(explain(sale.id, 'WHATEVER')).rejects.toMatchObject({ status: 400 });
        expect(await reasonOf(explain(cent.id, 'ROUNDING', 5))).toBe('ERP_STALE_VERSION');
        // A difference is explained in its own month.
        expect(await reasonOf(explainErpParallelVariance(c.clerk, cent.id, { causeCode: 'ROUNDING', evidenceReference: 'MEMO-7', expectedVersion: 1, runId: 'another-month' }))).toBe('status-404');
        await explain(cent.id, 'ROUNDING');
        expect(await explain(cent.id, 'ROUNDING')).toMatchObject({ replayed: true });
        expect(await reasonOf(explain(cent.id, 'TIMING', 2))).toBe('ERP_PARALLEL_ALREADY_EXPLAINED');
        expect(await refusal(signOff())).toMatchObject({ reason: 'ERP_PARALLEL_UNEXPLAINED' });
        await explain(sale.id, 'FORMER_SYSTEM_ERROR');
        expect((await detail()).gaps).toMatchObject({ missing: [], unexplained: [] });
        // Offered to whoever prepared none of it, and to nobody who only reads.
        expect(await getErpParallelRun(c.controller, runId)).toMatchObject({ monthLocked: true, needsAnother: false, signsAlone: false, can: { signOff: true } });
        expect(await detail()).toMatchObject({ monthLocked: true, can: { signOff: false } });
    });

    it('is signed off only by somebody who prepared none of it', async () => {
        await expect(signOff('clerk')).rejects.toMatchObject({ status: 403 });
        // The controller records one check, so the controller has prepared it too.
        await check('PURCHASES', {}, c.controller);
        await check('PURCHASES', { 'BILL.NET': '400.02' }, c.controller).then((r) => expect(r.checkResult).toBe('DIFFERS'));
        await check('PURCHASES');
        expect(await getErpParallelRun(c.controller, runId)).toMatchObject({ needsAnother: true, can: { signOff: false } });
        expect(await reasonOf(signOff('controller'))).toBe('ERP_PARALLEL_SELF_SIGNOFF');
        const denied = await prisma.auditLog.findMany({ where: { tenantId: w.T1, action: 'AUTHZ_DENIED', entityId: runId } });
        expect(JSON.stringify(denied.map((d) => d.detailsJson))).toContain('ERP_PARALLEL_SELF_SIGNOFF');
        expect((await detail()).run).toMatchObject({ runStatus: 'OPEN', approvedAlone: false });
    });

    it('names the checks whose records moved since', async () => {
        await prisma.$transaction(async (tx) => {
            await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
            await tx.erpSalesDocument.updateMany({ where: { bookId: book.bookId, kind: 'CREDIT_NOTE' }, data: { netMinor: { increment: 1 }, vatMinor: { decrement: 1 } } });
        });
        expect(await refusal(signOff('owner'))).toMatchObject({ reason: 'ERP_PARALLEL_CHECK_STALE', checkKinds: ['SALES'] });
        await prisma.$transaction(async (tx) => {
            await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
            await tx.erpSalesDocument.updateMany({ where: { bookId: book.bookId, kind: 'CREDIT_NOTE' }, data: { netMinor: { decrement: 1 }, vatMinor: { increment: 1 } } });
        });
    });

    it('gives a certificate of codes, counts and hashes', async () => {
        const version = (await detail()).run.version;
        const [a, b] = await Promise.all([1, 2].map(() => signOffErpParallelRun(c.owner, runId, { expectedVersion: version })));
        expect([a.replayed, b.replayed].sort()).toEqual([false, true]);
        expect(a.certificateHash).toBe(b.certificateHash);
        expect(a.run).toMatchObject({ runStatus: 'SIGNED_OFF', signedOffByUserId: w.user.owner, approvedAlone: false });
        expect(a.certificate).toMatchObject({
            contract: 'inflect-erp-parallel/1', periodCode: MONTH, scope: ['SALES', 'PURCHASES', 'TRIAL_BALANCE', 'VAT', 'BANK', 'CLOSE'], notInScope: ['PAYROLL', 'PAYROLL_SECOND', 'PAYROLL_CORRECTION', 'STOCK'], closeRevision: 1, approvedAlone: false,
        });
        expect(a.certificate.checks.map((k) => [k.checkKind, k.checkResult, k.linesCompared])).toEqual([
            ['SALES', 'MATCHES', 13], ['PURCHASES', 'MATCHES', 4], ['TRIAL_BALANCE', 'DIFFERS', 10], ['VAT', 'MATCHES', 30], ['BANK', 'MATCHES', 1], ['CLOSE', 'MATCHES', 3],
        ]);
        expect(a.certificate.checks[2].causes).toEqual({ FORMER_SYSTEM_ERROR: 1, ROUNDING: 1 });
        expect(await getErpParallelRun(c.owner, runId)).toMatchObject({ can: { record: [], explain: [], abandon: false, signOff: false } });
        const text = JSON.stringify(a.certificate);
        for (const kept of [TAXPAYER, 'Former ledger', 'MEMO-7', w.user.owner, w.user.clerk, '5000.00', '500000']) expect(text).not.toContain(kept);
        expect(await getErpParallelCertificate(c.reader, runId)).toEqual({ certificate: a.certificate, certificateHash: a.certificateHash, seal: a.seal });
        expect(await reasonOf(check('SALES'))).toBe('ERP_PARALLEL_RUN_FINISHED');
        expect(await reasonOf(abandonErpParallelRun(c.clerk, runId, { expectedVersion: version + 1, abandonCode: 'WRONG_MONTH' }))).toBe('ERP_PARALLEL_RUN_FINISHED');
        for (const action of ['ERP_PARALLEL_RUN_OPENED', 'ERP_PARALLEL_RUN_ABANDONED', 'ERP_PARALLEL_CHECK_RECORDED', 'ERP_PARALLEL_DIFFERENCE_EXPLAINED', 'ERP_PARALLEL_RUN_SIGNED_OFF']) {
            const rows = await auditOf(w.T1, action);
            expect(rows.length).toBeGreaterThan(0);
            for (const typed of ['Former ledger', 'MEMO-7', 'FORMER-']) expect(JSON.stringify(rows)).not.toContain(typed);
        }
        await expect(prisma.erpParallelRun.update({ where: { id: runId }, data: { certificateHash: 'f'.repeat(64), version: { increment: 1 } } })).rejects.toThrow();
        await expect(prisma.erpParallelCheck.updateMany({ where: { runId }, data: { checkResult: 'MATCHES' } })).rejects.toThrow();
    });
});

describe('the live workspace', () => {
    let live: RequestContext;
    let same = '';
    beforeAll(async () => {
        live = await t.as('owner2');
        same = (await createErpBook(live, { code: 'LIVE', entityLabel: 'Synthetic OOD', taxpayerId: TAXPAYER, openingPeriod: '2026-04' })).id;
    });
    const standing = (bookId: string) => runInTenantContext(live, (db) => readErpParallelStandingInTx(db, w.T2, bookId));

    it('takes the same company\'s certificate unchanged, once', async () => {
        const sealed = await getErpParallelCertificate(c.reader, runId);
        const take = (over: Partial<typeof sealed> = {}, bookId = same, who = live) => takeErpParallelCertificate(who, bookId, { ...sealed, ...over });
        expect(await standing(same)).toEqual([]);
        // Changed anywhere, or sealed by nobody, it is no certificate.
        expect(await reasonOf(take({ certificate: { ...sealed.certificate, periodCode: '2026-03' } }))).toBe('ERP_PARALLEL_CERTIFICATE_INVALID');
        expect(await reasonOf(take({ seal: 'a'.repeat(64) }))).toBe('ERP_PARALLEL_CERTIFICATE_INVALID');
        expect(await reasonOf(take({ seal: sealed.certificateHash }))).toBe('ERP_PARALLEL_CERTIFICATE_INVALID');
        expect(await reasonOf(take({ certificate: { ...sealed.certificate, extra: 1 } as unknown as typeof sealed.certificate }))).toBe('ERP_PARALLEL_CERTIFICATE_INVALID');
        const other = await prisma.erpBook.findFirstOrThrow({ where: { tenantId: w.T2, code: 'OTHER' } });
        expect(await reasonOf(take({}, other.id))).toBe('ERP_PARALLEL_OTHER_COMPANY');
        expect(await reasonOf(take({}, book.bookId, c.clerk))).toBe('ERP_PARALLEL_LIVE_ONLY');
        expect(await reasonOf(take({}, book.bookId))).toBe('status-404');
        await expect(take({}, same, { ...live, apiKeyId: 'key-1' })).rejects.toMatchObject({ status: 403 });

        // As it arrives from a file: the members in another order.
        const [x, y] = await Promise.all([take({ certificate: JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(sealed.certificate).reverse()))) }), take()]);
        expect(x.id).toBe(y.id);
        expect([x.replayed, y.replayed].sort()).toEqual([false, true]);
        expect(await standing(same)).toEqual([expect.objectContaining({ certificateId: x.id, periodCode: MONTH, certificateHash: sealed.certificateHash, scope: sealed.certificate.scope, approvedAlone: false })]);
        expect(await standing(other.id)).toEqual([]);
        expect((await listErpParallelCertificates(live, { bookId: same })).certificates).toHaveLength(1);
        expect(await auditOf(w.T2, 'ERP_PARALLEL_CERTIFICATE_TAKEN')).toHaveLength(1);
    });

    it('does not count a stored certificate whose seal does not hold', async () => {
        const row = await prisma.erpParallelCertificate.findFirstOrThrow({ where: { tenantId: w.T2 } });
        await expect(prisma.erpParallelCertificate.update({ where: { id: row.id }, data: { certificateSeal: 'b'.repeat(64) } })).rejects.toThrow();
        const seal = (certificateSeal: string) => prisma.$transaction(async (tx) => {
            await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
            await tx.erpParallelCertificate.update({ where: { id: row.id }, data: { certificateSeal } });
        });
        await seal('b'.repeat(64));
        expect(await standing(same)).toEqual([]);
        await seal(row.certificateSeal);
        expect(await standing(same)).toHaveLength(1);
    });

    it('leaves one workspace as a file and arrives in the other as it is', async () => {
        const as = (who: 'reader' | 'owner2') => { mockSignedIn = { userId: w.user[who], email: `${who}@example.test` }; };
        const { GET } = await import('@/app/api/t/[tenantSlug]/erp/parallel-runs/[runId]/certificate/route');
        const { POST } = await import('@/app/api/t/[tenantSlug]/erp/books/[bookId]/parallel-certificates/route');
        try {
            as('reader');
            const file = await GET(new NextRequest(`http://localhost/api/t/${w.T1}/erp/parallel-runs/${runId}/certificate`), { params: Promise.resolve({ tenantSlug: w.T1, runId }) });
            expect(file.status).toBe(200);
            expect(file.headers.get('content-disposition')).toContain(`trial-month-${MONTH}.json`);
            expect(file.headers.get('cache-control')).toBe('private, no-store');
            as('owner2');
            const req = new NextRequest(`http://localhost/api/t/${w.T2}/erp/books/${same}/parallel-certificates`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: await file.text() });
            const taken = await POST(req, { params: Promise.resolve({ tenantSlug: w.T2, bookId: same }) });
            expect([taken.status, ((await taken.json()) as { replayed: boolean }).replayed]).toEqual([200, true]);
        } finally {
            mockSignedIn = null;
        }
    });
});

it('one person signs what they prepared only where the owner turned that on', async () => {
    const march = (await listErpParallelRuns(c.reader, { bookId: book.bookId })).runs.find((r) => r.runStatus === 'OPEN');
    expect(march).toBeDefined();
    const alone = () => signOffErpParallelRun(c.owner, march!.id, { expectedVersion: 1 });
    await recordErpParallelCheck(c.owner, march!.id, { checkKind: 'SALES', former: stated('SALES', { 'INVOICE.COUNT': '1' }), evidenceReference: 'X' });
    expect(await reasonOf(alone())).toBe('ERP_PARALLEL_SELF_SIGNOFF');
    await setErpCloseApproverSetting(c.owner, { bookId: book.bookId, secondApprover: false, expectedRevision: 0 });
    // Past the two people rule, the month still has to be complete.
    expect(await getErpParallelRun(c.owner, march!.id)).toMatchObject({ needsAnother: false, signsAlone: true, can: { signOff: false } });
    expect(await reasonOf(alone())).toBe('ERP_PARALLEL_INCOMPLETE');
});
