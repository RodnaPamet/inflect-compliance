/**
 * Reopening a closed month (Inflect Business P18.2) against the real database:
 * a second person decides, only the latest closed month opens, and what was
 * frozen, approved or filed from the first close stays as it was.
 */
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { closeCommand, closeLine, closeWorld, type CloseCompany } from '../helpers/erp-close';
import { taxWorld, type TaxBook } from '../helpers/erp-tax-fixture';
import {
    decideErpPeriodReopening, listErpPeriodReopenings, requestErpPeriodReopening, withdrawErpPeriodReopening,
} from '@/app-layer/usecases/erp/close/reopenings';
import { freezeErpCloseRun, getErpCloseSnapshot, lockErpCloseRun } from '@/app-layer/usecases/erp/close/lock';
import { getErpCloseRun, startErpCloseRun } from '@/app-layer/usecases/erp/close/runs';
import { closeErpFiscalPeriod } from '@/app-layer/usecases/erp/books';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erpclreo', { explicitT1: true });
const cw = closeWorld(prisma, w);
const tax = taxWorld(prisma, w);

const request = async (c: CloseCompany, periodCode: string, over: Partial<Parameters<typeof requestErpPeriodReopening>[1]> = {}) =>
    requestErpPeriodReopening(c.owner, {
        bookId: c.bookId, periodCode, periodVersion: (await c.period(periodCode)).version, requestCode: 'ERROR_CORRECTION', evidenceReference: 'MEMO-7', commandId: closeCommand(), ...over,
    });
const approve = (c: CloseCompany, id: string, expectedVersion = 1) => decideErpPeriodReopening(c.controller, c.bookId, id, { decision: 'APPROVE', expectedVersion });
const refused = (p: Promise<unknown>) => p.then(() => 'accepted', (e: Error) => e.message.match(/ERP_[A-Z_]+/g)?.pop());

beforeAll(async () => w.setUp());
afterAll(async () => {
    await cw.tearDown(tax.tables());
    await prisma.$disconnect();
});

describe('asking to reopen a month', () => {
    let c: CloseCompany;
    beforeAll(async () => {
        c = await cw.company(['2026-01', '2026-02', '2026-03']);
        await c.post('2026-01-10', [closeLine('501', 'DEBIT', '500.00'), closeLine('702', 'CREDIT', '500.00')]);
        await c.closeMonth('2026-01');
        await c.closeMonth('2026-02');
    });

    it('takes the latest closed month at the version the person read', async () => {
        expect(await reasonOf(request(c, '2026-01'))).toBe('ERP_PERIOD_LATER_CLOSED');
        expect(await reasonOf(request(c, '2026-03'))).toBe('ERP_PERIOD_NOT_CLOSED');
        expect(await reasonOf(request(c, '2026-02', { periodVersion: 1 }))).toBe('ERP_STALE_VERSION');
        expect(await reasonOf(request(c, '2026-02', { requestCode: 'BECAUSE' as never }))).toBe('ERP_FIELD_INVALID');
        await expect(requestErpPeriodReopening(c.reader, { bookId: c.bookId, periodCode: '2026-02', periodVersion: 2, requestCode: 'LATE_DOCUMENT', evidenceReference: 'X', commandId: closeCommand() })).rejects.toMatchObject({ status: 403 });
    });

    it('is one request at a time, replayed for the same command', async () => {
        const commandId = closeCommand();
        const first = await request(c, '2026-02', { commandId });
        expect(first).toMatchObject({ reopeningStatus: 'REQUESTED', replayed: false, effects: null });
        expect(await request(c, '2026-02', { commandId })).toMatchObject({ id: first.id, replayed: true });
        expect(await reasonOf(request(c, '2026-02', { commandId, evidenceReference: 'MEMO-8' }))).toBe('ERP_COMMAND_REUSED');
        expect(await reasonOf(request(c, '2026-02'))).toBe('ERP_REOPENING_WAITING');
        expect(await reasonOf(withdrawErpPeriodReopening(c.controller, c.bookId, first.id, { expectedVersion: 1 }))).toBe('ERP_REOPENING_NOT_REQUESTER');
        expect(await reasonOf(decideErpPeriodReopening(c.owner, c.bookId, first.id, { decision: 'APPROVE', expectedVersion: 1 }))).toBe('ERP_REOPENING_SELF_APPROVAL');
        expect((await withdrawErpPeriodReopening(c.owner, c.bookId, first.id, { expectedVersion: 1 })).reopeningStatus).toBe('WITHDRAWN');
        expect(await reasonOf(approve(c, first.id, 2))).toBe('ERP_REOPENING_STATE');
        const second = await request(c, '2026-02');
        const answer = await decideErpPeriodReopening(c.controller, c.bookId, second.id, { decision: 'REJECT', rejectionCode: 'CORRECT_IN_OPEN_MONTH', expectedVersion: 1 });
        expect([answer.reopeningStatus, answer.closedCode, (await c.period('2026-02')).status]).toEqual(['REJECTED', 'CORRECT_IN_OPEN_MONTH', 'CLOSED']);
        expect((await listErpPeriodReopenings(c.reader, c.bookId, { periodCode: '2026-02' })).reopenings).toHaveLength(2);
        const denials = await prisma.auditLog.count({ where: { tenantId: w.T1, action: 'AUTHZ_DENIED', entityId: first.id } });
        expect(denials).toBeGreaterThan(0);
    });

    it('is not found from another book or workspace', async () => {
        const other = await cw.company(['2026-01']);
        const row = await request(c, '2026-02');
        expect(await reasonOf(approve(other, row.id))).toBe('status-404');
        const stranger = await w.ctxOf(w.T2, 'owner2');
        expect(await reasonOf(decideErpPeriodReopening(stranger, c.bookId, row.id, { decision: 'APPROVE', expectedVersion: 1 }))).toBe('status-404');
        await withdrawErpPeriodReopening(c.owner, c.bookId, row.id, { expectedVersion: 1 });
    });

    it('cannot be stepped round by writing the month', async () => {
        const { id, version } = await c.period('2026-02');
        const open = { status: 'OPEN' as const, closedAt: null, closedByUserId: null, version: version + 1 };
        expect(await refused(prisma.erpFiscalPeriod.update({ where: { id }, data: open }))).toBe('ERP_PERIOD_NEEDS_REOPENING');
        const run = await prisma.erpCloseRun.findFirstOrThrow({ where: { periodId: id } });
        expect(await refused(prisma.erpCloseRun.update({ where: { id: run.id }, data: { closeStatus: 'REOPENED', closedCode: 'ERROR_CORRECTION', closedAt: new Date(), closedByUserId: w.user.owner, version: run.version + 1 } }))).toBe('ERP_CLOSE_RUN_REOPENING');
    });
});

describe('an approved reopening', () => {
    let c: CloseCompany;
    let first = '';
    beforeAll(async () => {
        c = await cw.company(['2026-01', '2026-02']);
        await c.post('2026-01-10', [closeLine('501', 'DEBIT', '500.00'), closeLine('702', 'CREDIT', '500.00')]);
        first = await c.closeMonth('2026-01');
    });

    it('opens the month once, and keeps the first close as it was', async () => {
        const before = await getErpCloseSnapshot(c.reader, c.bookId, first, 1);
        const row = await request(c, '2026-01');
        const both = await Promise.all([approve(c, row.id), approve(c, row.id)]);
        expect(both.map((b) => b.replayed).sort()).toEqual([false, true]);
        expect(both[0].effects).toEqual({ packagesInvalidated: [], packagesToCorrect: [], statementsInvalidated: [], statementsToCorrect: [], filesToCheck: [] });
        expect(await c.period('2026-01')).toMatchObject({ status: 'OPEN', version: 3 });
        expect(await getErpCloseRun(c.reader, c.bookId, first)).toMatchObject({ closeStatus: 'REOPENED', closedCode: 'ERROR_CORRECTION' });
        expect(await getErpCloseSnapshot(c.reader, c.bookId, first, 1)).toEqual(before);
        const actions = await prisma.auditLog.findMany({ where: { tenantId: w.T1, entityId: row.id, action: { startsWith: 'ERP_PERIOD_REOPEN' } }, orderBy: { createdAt: 'asc' }, select: { action: true } });
        expect(actions.map((a) => a.action)).toEqual(['ERP_PERIOD_REOPENING_REQUESTED', 'ERP_PERIOD_REOPENED']);
    });

    it('is closed again as a second revision, with what changed since the first', async () => {
        expect(await reasonOf(closeErpFiscalPeriod(c.owner, (await c.period('2026-01')).id, { expectedVersion: 3 }))).toBe('ERP_PERIOD_NEEDS_CLOSE_RUN');
        await c.post('2026-01-20', [closeLine('602', 'DEBIT', '70.00'), closeLine('501', 'CREDIT', '70.00')]);
        const again = await startErpCloseRun(c.owner, { bookId: c.bookId, periodCode: '2026-01', commandId: closeCommand() });
        expect(again).toMatchObject({ revision: 2, supersedesRunId: first });
        await c.signAll(again.id);
        const frozen = await freezeErpCloseRun(c.owner, c.bookId, again.id, { expectedVersion: 1 });
        const { differences } = await getErpCloseSnapshot(c.owner, c.bookId, again.id, 1);
        expect(differences).toEqual(expect.arrayContaining([
            { kind: 'ACCOUNT', accountCode: '501', currency: 'EUR', fromMinor: '50000', toMinor: '43000' },
            { kind: 'ACCOUNT', accountCode: '602', currency: 'EUR', fromMinor: '0', toMinor: '7000' },
        ]));
        await lockErpCloseRun(c.controller, c.bookId, again.id, { expectedVersion: frozen.version });
        expect(await prisma.erpCloseRun.findMany({ where: { bookId: c.bookId }, orderBy: { revision: 'asc' }, select: { revision: true, closeStatus: true } }))
            .toEqual([{ revision: 1, closeStatus: 'REOPENED' }, { revision: 2, closeStatus: 'LOCKED' }]);
    });
});

describe('a month registered for VAT', () => {
    let c: CloseCompany;
    let book: TaxBook;
    beforeAll(async () => {
        book = await tax.openTaxBook('VTC', '204000117', ['2026-06', '2026-07']);
        c = await cw.companyOf(book.bookId);
        for (const [code, statementLine] of [['411', 'BS.B.II.1'], ['703', 'PL.1'], ['4532', 'BS.E.8.3'], ['4531', 'BS.B.II.4'], ['401', 'BS.E.4'], ['602', 'PL.11']]) {
            await prisma.erpAccount.updateMany({ where: { bookId: c.bookId, code }, data: { statementLine, version: { increment: 1 } } });
        }
        const buyer = await tax.customer('Buyer OOD', 'BG', 'BG203000112');
        const invoice = await tax.invoice(book, buyer, '2026-06-15', 100_000);
        const run = await startErpCloseRun(c.owner, { bookId: c.bookId, periodCode: '2026-06', commandId: closeCommand() });
        const codes = async () => ((await getErpCloseRun(c.owner, c.bookId, run.id)).items.find((i) => i.itemCode === 'VAT')?.reading as { blockers: Array<{ code: string }> }).blockers.map((b) => b.code);
        expect(await codes()).toEqual(['VAT_UNDECIDED', 'VAT_RETURN_MISSING']);
        await tax.classify(book, 'SALES_DOCUMENT', invoice.id, 'OUT_DOM_20');
        const abroad = {
            register: 'SALES' as const, documentCode: '01', documentNumber: '0000009001', documentDay: '2026-06-09', taxPointDay: '2026-06-09',
            counterparty: { legalName: 'Buyer GmbH', countryCode: 'DE', vatNumber: 'DE123456788' }, lines: [{ taxCode: 'OUT_EU_SERVICE', baseMinor: 100000, vatMinor: 0, deduction: null }],
        };
        await tax.classify(book, 'MANUAL', '', 'OUT_EU_SERVICE', {
            sourceId: undefined, lines: undefined, subject: 'Консултация', manual: abroad, supportRef: 'Contract 9', evidenceCodes: ['CONTRACT'], numberProofRef: 'VIES 1',
        });
        const draft = await tax.generate(book, 'VAT_RETURN', '2026-06');
        expect(await codes()).toEqual(['VAT_RETURN_NOT_APPROVED']);
        await tax.approve(draft);
        expect(await codes()).toEqual([]);
        await c.signAll(run.id);
        const frozen = await freezeErpCloseRun(c.owner, c.bookId, run.id, { expectedVersion: 1 });
        await lockErpCloseRun(c.controller, c.bookId, run.id, { expectedVersion: frozen.version });
    });

    it('keeps its approved return and says it has to be corrected', async () => {
        const filed = await prisma.erpTaxPackage.findFirstOrThrow({ where: { bookId: c.bookId, packageStatus: 'APPROVED' } });
        const draft = await tax.generate(book, 'VIES_RETURN', '2026-06');
        const { effects } = await approve(c, (await request(c, '2026-06', { requestCode: 'TAX_CORRECTION' })).id);
        expect(effects).toMatchObject({ packagesInvalidated: [draft.id], packagesToCorrect: [{ id: filed.id, taxService: 'VAT_RETURN', packageStatus: 'APPROVED' }] });
        expect(await prisma.erpTaxPackage.findUniqueOrThrow({ where: { id: filed.id } })).toEqual(filed);
        expect(await prisma.erpTaxPackage.findUniqueOrThrow({ where: { id: draft.id } })).toMatchObject({ packageStatus: 'INVALIDATED' });
    });
});
