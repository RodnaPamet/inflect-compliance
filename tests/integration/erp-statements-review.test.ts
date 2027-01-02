/**
 * P18.3 review — the year's statements against the real database, asked the
 * questions the first suites did not: a company that started in the middle of
 * a year; a whole year closed, approved, reopened and corrected through the
 * product's own steps, with no trigger switched off; an opening and a closing
 * transfer that were taken back; remeasured cash; large sums; who may act; and
 * what a direct write is refused.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { approvedWorksheet, proofOf } from '../helpers/erp-year-end';
import { getErpActivityReport, recordErpActivityReportFiled } from '@/app-layer/usecases/erp/year-end/activity-reports';
import { closeCommand, closeLine, closeWorld, type CloseCompany } from '../helpers/erp-close';
import { command, line, sha, statementsFixture } from '../helpers/erp-statements-fixture';
import { closeErpFiscalPeriod, openErpFiscalPeriod } from '@/app-layer/usecases/erp/books';
import { draftErpJournal, importErpOpening, postErpJournal, reverseErpJournal } from '@/app-layer/usecases/erp/journals';
import { decideErpCloseAdjustment, proposeErpCloseAdjustment } from '@/app-layer/usecases/erp/close/adjustments';
import { freezeErpCloseRun, lockErpCloseRun } from '@/app-layer/usecases/erp/close/lock';
import { decideErpPeriodReopening, requestErpPeriodReopening } from '@/app-layer/usecases/erp/close/reopenings';
import { startErpCloseRun } from '@/app-layer/usecases/erp/close/runs';
import { approveErpStatements, getErpStatements, prepareErpStatements, submitErpStatements, withdrawErpStatements, type ErpStatementSetView } from '@/app-layer/usecases/erp/statements/sets';
import { getErpStatementLine, readErpStatementFile } from '@/app-layer/usecases/erp/statements/drilldown';
import { setErpStatementMapping } from '@/app-layer/usecases/erp/statements/mappings';
import { proposeErpReportingProfile } from '@/app-layer/usecases/erp/statements/profiles';
import { recordErpStatementSignature } from '@/app-layer/usecases/erp/statements/signatures';
import { getErpPublicationPackage, listErpPublicationPackages, prepareErpPublicationPackage, recordErpPublicationFiled, withdrawErpPublicationPackage } from '@/app-layer/usecases/erp/statements/publication';
import type { SignerRole } from '@/lib/erp/statements/profile';

let publicationActive = true;
jest.mock('@/lib/erp/statements/publication-brake', () => ({ get ERP_PUBLICATION_ACTIVE() { return publicationActive; } }));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erpfsr', { explicitT1: true });
const f = statementsFixture(prisma, w);
const cw = closeWorld(prisma, w);

beforeAll(() => w.setUp());
afterAll(async () => {
    await cw.tearDown();
    await prisma.$disconnect();
});

const prepare = (c: { owner: CloseCompany['owner']; bookId: string }, basis: 'FINAL' | 'PROVISIONAL' = 'FINAL', fiscalYear = 2026) =>
    prepareErpStatements(c.owner, c.bookId, { commandId: command(), fiscalYear, basis });
const failing = (s: ErpStatementSetView) => s.checks.filter((c) => !c.passes).map((c) => c.check);
const minorOf = (s: ErpStatementSetView, code: string) =>
    [...s.statements.balanceSheet, ...s.statements.incomeStatement, ...s.statements.cashFlow].find((l) => l.line === code)?.minor;
const equityOf = (s: ErpStatementSetView, row: string) => s.statements.equity.rows.find((r) => r.row === row)?.totalMinor;
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Sofia' }).format(new Date());
const months = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `2026-${String(from + i).padStart(2, '0')}`);

async function approve(c: CloseCompany) {
    const set = await prepare(c);
    expect(failing(set)).toEqual([]);
    await submitErpStatements(c.owner, c.bookId, set.id, { expectedVersion: 1 });
    return approveErpStatements(c.controller, c.bookId, set.id, { expectedVersion: 2 });
}

/** December closed the way people close it: the transfer proposed, approved, then every line signed. */
async function closeDecember(c: CloseCompany) {
    const run = await startErpCloseRun(c.owner, { bookId: c.bookId, periodCode: '2026-12', commandId: closeCommand() });
    const transfer = await proposeErpCloseAdjustment(c.owner, c.bookId, run.id, { adjustmentKind: 'CLOSING_TRANSFER', resultAccountCode: '123', evidenceReference: 'NOTE-1', commandId: closeCommand() });
    await decideErpCloseAdjustment(c.controller, c.bookId, transfer.id, { decision: 'APPROVE', expectedVersion: 1 });
    await c.signAll(run.id);
    const frozen = await freezeErpCloseRun(c.owner, c.bookId, run.id, { expectedVersion: 1 });
    await lockErpCloseRun(c.controller, c.bookId, run.id, { expectedVersion: frozen.version });
}

async function reopen(c: CloseCompany, periodCode: string) {
    const period = await c.period(periodCode);
    const asked = await requestErpPeriodReopening(c.owner, { bookId: c.bookId, periodCode, periodVersion: period.version, requestCode: 'ERROR_CORRECTION', evidenceReference: 'NOTE-2', commandId: closeCommand() });
    await decideErpPeriodReopening(c.controller, c.bookId, asked.id, { decision: 'APPROVE', expectedVersion: 1 });
}

const sign = (c: CloseCompany, set: { id: string; contentHash: string }, signerRole: SignerRole) => recordErpStatementSignature(c.owner, c.bookId, set.id, {
    signerRole, contentHash: set.contentHash, signedOn: today(), evidenceReference: `DMS-SIGN-${signerRole}`, evidenceSha256: sha(signerRole),
});
const publish = (c: CloseCompany, setId: string) => prepareErpPublicationPackage(c.owner, c.bookId, {
    commandId: command(), setId, route: 'ATTACHED' as const, adoption: { evidenceReference: 'DMS-ADOPT-1', sha256: sha('adoption'), adoptedOn: today() },
    representative: { evidenceReference: 'DMS-POWER-1', sha256: sha('power') },
    attachments: [{ component: 'NOTES', evidenceReference: 'DMS-NOTES-1', sha256: sha('notes') }, { component: 'ACTIVITY_REPORT', evidenceReference: 'DMS-REPORT-1', sha256: sha('report') }],
});

describe('a company that started in the middle of the year', () => {
    it('has a full year of statements without opening months it never kept', async () => {
        const c = await cw.company(months(10, 12));
        await f.profile(c);
        expect(failing(await prepare(c))).toEqual(['MONTHS']);
        await c.post('2026-10-05', [closeLine('501', 'DEBIT', '1000.00'), closeLine('101', 'CREDIT', '1000.00')]);
        await c.post('2026-12-05', [closeLine('501', 'DEBIT', '200.00'), closeLine('702', 'CREDIT', '200.00')]);
        await c.closeMonth('2026-10');
        const november = await c.period('2026-11');
        await closeErpFiscalPeriod(c.controller, november.id, { expectedVersion: november.version });
        const early = await prepare(c);
        expect(early.checks.find((x) => x.check === 'MONTHS')).toMatchObject({ passes: false, about: ['2026-12'] });
        await closeDecember(c);
        const set = await approve(c);
        expect(['BS.ASSETS', 'PL.RESULT', 'CF.C.2'].map((l) => minorOf(set, l))).toEqual(['120000', '20000', '100000']);
        // The year before its first month has no closed month at all, and no statements.
        await f.profile(c, { fiscalYear: 2025 });
        expect((await prepare(c, 'FINAL', 2025)).checks.find((x) => x.check === 'MONTHS')?.about).toHaveLength(12);
    });
});

describe('a whole year through the product\'s own steps', () => {
    it('is closed twelve times, approved, signed, reopened, corrected and signed again', async () => {
        const c = await cw.company(months(1, 12));
        await f.profile(c);
        await c.post('2026-01-03', [closeLine('501', 'DEBIT', '1000.00'), closeLine('101', 'CREDIT', '1000.00')]);
        for (const m of months(1, 12)) await c.post(`${m}-15`, [closeLine('501', 'DEBIT', '100.00'), closeLine('702', 'CREDIT', '100.00')]);
        await c.post('2026-12-31', [closeLine('602', 'DEBIT', '200.00'), closeLine('501', 'CREDIT', '200.00')]);
        for (const m of months(1, 11)) await c.closeMonth(m);
        expect((await prepare(c)).checks.find((x) => x.check === 'MONTHS')?.about).toEqual(['2026-12']);
        await closeDecember(c);

        const first = await approve(c);
        expect(['BS.ASSETS', 'BS.FUNDING', 'BS.C.VI', 'PL.RESULT', 'CF.CLOSING'].map((l) => minorOf(first, l))).toEqual(['200000', '200000', '100000', '100000', '200000']);
        expect(first.closeRunIds).toHaveLength(12);
        await sign(c, first, 'PREPARER');
        await sign(c, first, 'MANAGER');
        // In thousands: 1 of capital, 1 of sales, 2 of cash.
        const stated = { '05120': { now: '1' }, '15130': { now: '1' }, '03411': { now: '2' } };
        const sheet = await approvedWorksheet(c, stated);
        expect(sheet).toMatchObject({ reportStatus: 'APPROVED', setId: first.id, blockerCount: 0 });
        const pack = await publish(c, first.id);
        expect((await getErpPublicationPackage(c.owner, c.bookId, pack.id)).outdated).toBe(false);

        await reopen(c, '2026-12');
        expect(await getErpStatements(c.reader, c.bookId, first.id)).toMatchObject({ setStatus: 'APPROVED', integrity: 'VERIFIED', correctionRequiredAt: expect.anything() });
        // One closing entry is enough: the approved worksheet of the activity report goes back with the statements it rests on.
        expect(await getErpActivityReport(c.reader, c.bookId, sheet.id)).toMatchObject({ reportStatus: 'INVALIDATED', closedCode: 'STATEMENTS_TAKEN_BACK', integrity: 'VERIFIED' });
        expect(await reasonOf(recordErpActivityReportFiled(c.owner, c.bookId, sheet.id, { expectedVersion: sheet.version + 1, incomingNumber: 'SYN-1', filedOn: today(), proof: proofOf('DMS-NSI-1') }))).toBe('ERP_ACTIVITY_STATE');
        expect(await reasonOf(approvedWorksheet(c, stated))).toBe('ERP_ACTIVITY_STATEMENTS_MISSING');
        // Nothing made for the old figures may leave any more.
        expect(await getErpPublicationPackage(c.owner, c.bookId, pack.id)).toMatchObject({ integrity: 'VERIFIED', outdated: true });
        await withdrawErpPublicationPackage(c.owner, c.bookId, pack.id, { expectedVersion: 1, code: 'STATEMENTS_CORRECTED' });
        expect(await reasonOf(publish(c, first.id))).toBe('ERP_STATEMENTS_TO_CORRECT');

        await c.post('2026-12-20', [closeLine('601', 'DEBIT', '30.00'), closeLine('501', 'CREDIT', '30.00')]);
        await closeDecember(c);
        // A draft thrown away in between does not become what the correction is compared with.
        const thrown = await prepare(c);
        await withdrawErpStatements(c.owner, c.bookId, thrown.id, { expectedVersion: 1 });
        const second = await approve(c);
        expect(second.revision).toBe(thrown.revision + 1);
        expect(second.priorSetId).toBe(first.id);
        expect(await approvedWorksheet(c, stated)).toMatchObject({ reportStatus: 'APPROVED', setId: second.id, revision: 2 });
        expect(second.differences).toContainEqual({ line: 'PL.RESULT', priorMinor: '100000', minor: '97000', changeMinor: '-3000' });
        // The second transfer moved the difference only, and equity shows neither.
        expect([equityOf(second, 'RESULT'), equityOf(second, 'INCREASES'), equityOf(second, 'DECREASES')]).toEqual(['97000', '100000', '0']);

        // The corrected set carries no signature of the old one.
        expect(await reasonOf(publish(c, second.id))).toBe('ERP_PUBLICATION_UNSIGNED');
        expect(await reasonOf(sign(c, { id: second.id, contentHash: first.contentHash }, 'PREPARER'))).toBe('ERP_STALE_VERSION');
        await sign(c, second, 'PREPARER');
        await sign(c, second, 'MANAGER');
        expect((await publish(c, second.id)).packageNo).toBe(2);

        // The recovery drill: with publication stopped both issues stay, whole and readable.
        publicationActive = false;
        try {
            expect(await reasonOf(publish(c, second.id))).toBe('ERP_PUBLICATION_PAUSED');
            const kept = await getErpStatements(c.reader, c.bookId, first.id);
            expect(kept).toMatchObject({ setStatus: 'SUPERSEDED', contentHash: first.contentHash, integrity: 'VERIFIED' });
            expect(await getErpStatements(c.reader, c.bookId, second.id)).toMatchObject({ setStatus: 'APPROVED', integrity: 'VERIFIED' });
            const file = async (id: string) => (await readErpStatementFile(c.reader, c.bookId, id, 'json')).bytes.toString('utf8');
            expect(await file(first.id)).toContain(first.contentHash);
            expect(await file(second.id)).toContain(second.contentHash);
        } finally {
            publicationActive = true;
        }
    });
});

describe('entries that were taken back', () => {
    it('counts a reversed opening as no opening, and never as a movement of the year', async () => {
        const c = await f.company();
        const opening = await importErpOpening(c.owner, c.bookId, { entryDate: '2026-01-01', memo: 'Opening balances', lines: [line('503', 'DEBIT', '900.00'), line('101', 'CREDIT', '900.00')] });
        await postErpJournal(c.controller, opening.id, { expectedVersion: 1 });
        const undo = await reverseErpJournal(c.owner, opening.id, { commandId: command(), entryDate: '2026-01-02' });
        await postErpJournal(c.controller, undo.id, { expectedVersion: 1 });
        await c.post('2026-02-01', [line('503', 'DEBIT', '50.00'), line('101', 'CREDIT', '50.00')]);
        await f.closeYear(c);
        await f.profile(c);
        const set = await prepare(c);
        expect(failing(set)).toEqual([]);
        expect(['CF.OPENING', 'CF.C.2', 'CF.CLOSING'].map((l) => minorOf(set, l))).toEqual(['0', '5000', '5000']);
        expect(set.statements.cashFlow.find((l) => l.line === 'CF.C.2')).toMatchObject({ inMinor: '5000', outMinor: '0' });
        expect([equityOf(set, 'OPENING'), equityOf(set, 'INCREASES'), equityOf(set, 'DECREASES')]).toEqual(['0', '5000', '0']);
    });

    it('shows a closing transfer that was reversed and posted again once', async () => {
        const c = await f.companyYear();
        const transfer = await prisma.erpJournal.findFirstOrThrow({ where: { bookId: c.bookId, source: { is: { documentType: 'CLOSING_TRANSFER' } } }, select: { id: true } });
        const undo = await reverseErpJournal(c.owner, transfer.id, { commandId: command(), entryDate: '2026-12-31' });
        await postErpJournal(c.controller, undo.id, { expectedVersion: 1 });
        await f.transferResult(c, [
            line('702', 'DEBIT', '800.00'), line('602', 'CREDIT', '300.00'), line('603', 'CREDIT', '100.00'), line('609', 'CREDIT', '40.00'), line('123', 'CREDIT', '360.00'),
        ], 2);
        await f.closeYear(c);
        await f.profile(c);
        const set = await prepare(c);
        expect(failing(set)).toEqual([]);
        expect([equityOf(set, 'RESULT'), equityOf(set, 'INCREASES'), equityOf(set, 'DECREASES')]).toEqual(['36000', '100000', '0']);
    });
});

describe('figures', () => {
    it('shows cash remeasured at the closing rate as an exchange difference', async () => {
        const c = await cw.company(months(1, 12));
        await f.profile(c);
        await c.post('2026-12-05', [{ ...closeLine('503', 'DEBIT', '100.00'), currency: 'USD', rate: '0.9' }, closeLine('702', 'CREDIT', '90.00')], 'BANK');
        for (const m of months(1, 11)) { const p = await c.period(m); await closeErpFiscalPeriod(c.controller, p.id, { expectedVersion: p.version }); }
        const run = await startErpCloseRun(c.owner, { bookId: c.bookId, periodCode: '2026-12', commandId: closeCommand() });
        const entry = await proposeErpCloseAdjustment(c.owner, c.bookId, run.id, {
            adjustmentKind: 'FX_REMEASUREMENT', evidenceReference: 'RATE-1', commandId: closeCommand(),
            remeasurement: { rates: [{ currency: 'USD', rate: '0.95' }], valuation: { bank: '508' }, gain: '724', loss: '624' },
        });
        await decideErpCloseAdjustment(c.controller, c.bookId, entry.id, { decision: 'APPROVE', expectedVersion: 1 });
        const set = await prepare(c);
        expect(set.checks.find((x) => x.check === 'CASH')?.passes).toBe(true);
        expect(['CF.A.1', 'CF.A.4', 'CF.A.5', 'CF.CLOSING'].map((l) => minorOf(set, l))).toEqual(['9000', '0', '500', '9500']);
        // Its accounts add up to the line they are drilled from.
        const drilled = await getErpStatementLine(c.reader, c.bookId, set.id, 'CF.A.5');
        expect(drilled.line.accounts.map((a) => [a.code, a.minor])).toEqual([['724', '500']]);
    });

    it('adds sums far beyond what one entry may hold', async () => {
        const c = await f.company();
        for (let i = 0; i < 3; i += 1) await c.post(`2026-0${i + 1}-10`, [line('503', 'DEBIT', '20000000.00'), line('101', 'CREDIT', '20000000.00')]);
        await f.closeYear(c);
        await f.profile(c);
        const set = await prepare(c);
        expect(failing(set)).toEqual([]);
        expect(['BS.ASSETS', 'CF.CLOSING'].map((l) => minorOf(set, l))).toEqual(['6000000000', '6000000000']);
    });
});

describe('who acts, and what a direct write is refused', () => {
    it('is a person: a key and an agent read and never write', async () => {
        const c = await f.companyYear();
        await f.closeYear(c);
        await f.profile(c);
        const key = { ...c.owner, apiKeyId: 'key-1' } as CloseCompany['owner'];
        const agent = { ...c.owner, agentId: 'agent-1' } as CloseCompany['owner'];
        const set = await prepare(c);
        for (const who of [key, agent]) {
            await expect(prepareErpStatements(who, c.bookId, { commandId: command(), fiscalYear: 2026, basis: 'FINAL' })).rejects.toMatchObject({ status: 403 });
            await expect(submitErpStatements(who, c.bookId, set.id, { expectedVersion: 1 })).rejects.toMatchObject({ status: 403 });
            await expect(proposeErpReportingProfile(who, c.bookId, {} as Parameters<typeof proposeErpReportingProfile>[2])).rejects.toMatchObject({ status: 403 });
            await expect(setErpStatementMapping(who, c.bookId, { accountCode: '702', expectedRevision: 0, cashFlowLine: 'CF.A.8', equityColumn: null })).rejects.toMatchObject({ status: 403 });
            expect(Object.values((await getErpStatements(who, c.bookId, set.id)).can).some(Boolean)).toBe(false);
        }
    });

    it('keeps no typed reference of a filing in the audit trail', async () => {
        const c = await f.companyYear();
        await f.closeYear(c);
        await f.profile(c);
        const set = await f.approved(c);
        const cc = c as unknown as CloseCompany;
        await sign(cc, set, 'PREPARER');
        await sign(cc, set, 'MANAGER');
        const pack = await publish(cc, set.id);
        await recordErpPublicationFiled(c.owner, c.bookId, pack.id, { expectedVersion: 1, externalReference: '20270315-ПЕТРОВ', filedOn: today() });
        const rows = await prisma.auditLog.findMany({ where: { tenantId: w.T1, entityId: pack.id, action: 'ERP_PUBLICATION_PACKAGE_FILED' } });
        expect(rows).toHaveLength(1);
        expect(JSON.stringify(rows.map((r) => [r.details, r.detailsJson]))).not.toContain('ПЕТРОВ');
        expect((await getErpPublicationPackage(c.owner, c.bookId, pack.id)).externalReference).toBe('20270315-ПЕТРОВ');
    });

    it('writes a mapping once, in order, and never takes one back', async () => {
        const c = await f.company();
        const first = await setErpStatementMapping(c.owner, c.bookId, { accountCode: '702', expectedRevision: 0, cashFlowLine: 'CF.A.8', equityColumn: null });
        const row = (revision: number) => prisma.erpStatementMapping.create({ data: { tenantId: w.T1, bookId: c.bookId, accountCode: '702', revision, cashFlowLine: 'CF.A.1', createdByUserId: w.user.owner } });
        await expect(row(3)).rejects.toThrow('ERP_STATEMENT_MAPPING_REVISION');
        await expect(prisma.erpStatementMapping.updateMany({ where: { id: first.id }, data: { cashFlowLine: 'CF.A.1' } })).rejects.toThrow('ERP_STATEMENT_MAPPING_WRITTEN_ONCE');
        const grants = await prisma.$queryRaw<{ table_name: string }[]>`
            SELECT table_name FROM information_schema.role_table_grants
            WHERE grantee = 'app_user' AND privilege_type = 'DELETE'
              AND table_name IN ('ErpStatementMapping', 'ErpStatementSet', 'ErpStatementSignature', 'ErpStatementComparative', 'ErpReportingProfile', 'ErpPublicationPackage')`;
        expect(grants).toEqual([]);
    });

    it('refuses a set, a signature or a package that names another workspace\'s record', async () => {
        const c = await f.companyYear();
        await f.closeYear(c);
        await f.profile(c);
        const set = await f.approved(c);
        await expect(prisma.erpStatementSignature.create({
            data: { tenantId: w.T2, setId: set.id, signerRole: 'PREPARER', setContentHash: set.contentHash, signedOn: new Date(`${today()}T00:00:00Z`), evidenceReference: 'X-1', evidenceSha256: sha('x'), recordedByUserId: w.user.owner },
        })).rejects.toThrow();
        await expect(prisma.erpPublicationPackage.create({
            data: { tenantId: w.T2, bookId: c.bookId, fiscalYear: 2026, setId: set.id, packageNo: 1, manifestJson: {}, manifestHash: sha('m'), preparedByUserId: w.user.owner, commandId: command(), commandHash: sha('c') },
        })).rejects.toThrow();
        // A list cursor of another book is nobody's.
        expect((await listErpPublicationPackages(c.reader, c.bookId, { fiscalYear: 2026 })).items).toEqual([]);
    });
});
