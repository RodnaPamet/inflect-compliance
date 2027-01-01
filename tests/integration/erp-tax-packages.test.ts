/**
 * VAT and VIES packages (Inflect Business P17) against the real database with
 * row-level security live. The release gate first: €80 output tax and €30
 * deductible input tax give €50 to pay, a domestic-only month has no VIES
 * rows, every box traces to its documents and an undecided document stops
 * the approval.
 */
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { taxWorld, type TaxBook } from '../helpers/erp-tax-fixture';
import { runInTenantContext } from '@/lib/db-context';
import { BRIDGE_SIGNOFF_CODES } from '@/lib/erp/vat/bridge';
import { sha256Hex } from '@/lib/erp/vat/hash';
import { decideErpTaxEntry, decideErpTaxSource, getErpTaxEntry, listErpTaxEntries } from '@/app-layer/usecases/erp/tax-entries';
import {
    approveErpTaxPackage, getErpTaxBox, getErpTaxPackage, getErpTaxPacket, listErpTaxPackages, readErpTaxFile, returnErpTaxPackage,
    signErpTaxDifference, submitErpTaxPackage, withdrawErpTaxPackage,
} from '@/app-layer/usecases/erp/tax-packages';
import { recordErpTaxProcessingDecision, recordErpTaxReceipt } from '@/app-layer/usecases/erp/tax-filings';
import { getErpTaxFiler, getErpTaxRules, listErpTaxCoefficients, recordErpTaxCoefficient } from '@/app-layer/usecases/erp/tax-rules';
import { listErpTaxSources } from '@/app-layer/usecases/erp/tax-sources';
import { FROZEN_PACKAGE_STATUSES } from '@/app-layer/usecases/erp/tax-support';
import { recordErpFilingOutcome } from '@/app-layer/usecases/erp/filings';

jest.mock('@/lib/storage/av-scan', () => {
    const actual = jest.requireActual('@/lib/storage/av-scan');
    return { ...actual, scanBuffer: async () => ({ status: 'CLEAN', engine: 'test', durationMs: 1 }) };
});

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erptax');
const t = taxWorld(prisma, w);

const PERIODS = ['2026-06', '2026-07', '2026-08', '2026-09'];
let book: TaxBook;
let domestic = '';
let seller = '';

beforeAll(async () => {
    await w.setUp();
    book = await t.openTaxBook('TAX', '200000501', PERIODS);
    domestic = await t.customer('Купувач ООД', 'BG', '987654321');
    seller = await t.supplier('Доставчик ЕООД', 'BG', '123456789');
});

afterAll(async () => {
    await w.tearDown(t.tables());
    await prisma.$disconnect();
});

const fileText = async (packageId: string, kind: string) => {
    const file = await readErpTaxFile(await t.as('controller'), packageId, kind);
    expect(sha256Hex(file.bytes)).toBe(file.sha256);
    return file;
};

describe('the release gate', () => {
    it('€80 output and €30 deductible input tax give €50 to pay, and a domestic month has no VIES rows', async () => {
        const sale = await t.invoice(book, domestic, '2026-06-10', 40000);
        const purchase = await t.bill(book, seller, '0000007001', '2026-06-12', 15000);

        // Nobody has decided the documents: the return can be prepared and not sent on.
        const early = await t.generate(book, 'VAT_RETURN', '2026-06');
        expect(early.blockerCount).toBeGreaterThan(0);
        expect(early.findings.filter((f) => f.severity === 'BLOCKER').map((f) => f.subject)).toEqual(expect.arrayContaining([expect.stringContaining(sale.id)]));
        expect(await reasonOf(submitErpTaxPackage(await t.as('clerk'), early.id, { expectedVersion: early.version }))).toBe('ERP_TAX_PACKAGE_BLOCKED');

        const decided = await t.classify(book, 'SALES_DOCUMENT', sale.id, 'OUT_DOM_20');
        expect(decided).toMatchObject({ entryStatus: 'INCLUDED', periodCode: '2026-06' });
        expect(decided.invalidated).toEqual([early.id]);
        await t.classify(book, 'SUPPLIER_BILL', purchase.id, 'IN_DOM_20');
        const sources = await listErpTaxSources(await t.as('reader'), { bookId: book.bookId, periodCode: '2026-06' });
        expect(sources.counts).toMatchObject({ total: 2, unresolved: 0, included: 2 });
        expect(sources.can.classify).toBe(false);

        const p = await t.generate(book, 'VAT_RETURN', '2026-06');
        expect(p.blockerCount).toBe(0);
        expect(p.boxes).toMatchObject({ '11': 40000, '21': 8000, '20': 8000, '31': 15000, '41': 3000, '40': 3000, '50': 5000, '60': 0 });
        expect(p.bridge.differenceMinor).toBe(0);
        expect(p.bridge.needsSignoff).toEqual([]);
        const box = await getErpTaxBox(await t.as('reader'), p.id, '21');
        expect(box.rows.map((r) => [r.entryId, r.amountMinor])).toEqual([[decided.id, 8000]]);

        expect(await reasonOf(t.generate(book, 'VIES_RETURN', '2026-06'))).toBe('ERP_VIES_NOT_REQUIRED');
    });

    it('is approved by somebody who did not prepare it, and the files keep their bytes', async () => {
        const [p] = (await listErpTaxPackages(await t.as('clerk'), { bookId: book.bookId, service: 'VAT_RETURN', periodCode: '2026-06', status: 'DRAFT' })).rows;
        const submitted = await submitErpTaxPackage(await t.as('clerk'), p.id, { expectedVersion: p.version });
        expect(submitted.packageStatus).toBe('PENDING_APPROVAL');
        expect(await reasonOf(approveErpTaxPackage(await t.as('clerk'), p.id, { expectedVersion: submitted.version }))).toBe('ERP_ACCOUNTING_APPROVE_REQUIRED');
        const approved = await approveErpTaxPackage(await t.as('controller'), p.id, { expectedVersion: submitted.version });
        expect(approved).toMatchObject({ packageStatus: 'APPROVED', approvedByUserId: w.user.controller });
        expect(approved.packetHash).toMatch(/^[0-9a-f]{64}$/);
        for (const kind of ['DEKLAR', 'PRODAGBI', 'POKUPKI']) await fileText(p.id, kind);
        const packet = await getErpTaxPacket(await t.as('controller'), p.id);
        expect(packet).toMatchObject({ contract: 'inflect-erp-vat-packet/1', packetHash: approved.packetHash });
        // The stored bytes and the approval are the database's to keep, for every writer.
        await expect(prisma.erpTaxPackageFile.updateMany({ where: { packageId: p.id }, data: { fileSha256: 'f'.repeat(64) } })).rejects.toThrow(/ERP_TAX/);
        await expect(prisma.erpTaxPackage.update({ where: { id: p.id }, data: { manifestHash: 'f'.repeat(64) } })).rejects.toThrow(/ERP_TAX/);
        await expect(runInTenantContext(await t.as('owner'), (db) => db.erpTaxPackage.deleteMany({ where: { id: p.id } }))).rejects.toThrow(/permission denied/);
        const raw = await prisma.$queryRaw<{ taxFileBase64: string }[]>`SELECT "taxFileBase64" FROM "ErpTaxPackageFile" WHERE "packageId" = ${p.id}`;
        expect(raw.every((r) => /^v[12]:/.test(r.taxFileBase64))).toBe(true);
    });

    it('an incoming number closes nothing; the processing decision does', async () => {
        const [p] = (await listErpTaxPackages(await t.as('clerk'), { bookId: book.bookId, service: 'VAT_RETURN', periodCode: '2026-06', status: 'APPROVED' })).rows;
        const owner = await t.as('owner');
        const receipt = { incomingNumber: '22001-2026-06', receivedAt: new Date().toISOString(), acquisition: 'PORTAL' as const };
        expect(await reasonOf(recordErpTaxReceipt(owner, p.id, { ...receipt, expectedVersion: p.version, commandId: t.cmd() }))).toBe('ERP_TAX_FILING_NOT_HANDED_OFF');
        // The page offers the hand-off first, and НАП's answers only after it.
        expect((await getErpTaxPackage(owner, p.id)).can).toMatchObject({ handOff: true, recordReceipt: false, recordDecision: false });
        const filing = await t.handOff(book, 'VAT_RETURN', '2026-06', '2026-07-14');
        expect(filing.status).toBe('HANDED_OFF');
        expect(await getErpTaxPackage(owner, p.id)).toMatchObject({
            filing: { id: filing.id, status: 'HANDED_OFF', version: filing.version }, can: { handOff: false, recordReceipt: true, recordDecision: true },
        });
        expect((await getErpTaxPackage(await t.as('reader'), p.id)).can).toMatchObject({ handOff: false, recordReceipt: false });
        const commandId = t.cmd();
        const received = await recordErpTaxReceipt(owner, p.id, { ...receipt, expectedVersion: p.version, commandId });
        expect(received.packageStatus).toBe('RECEIVED');
        expect(await recordErpTaxReceipt(owner, p.id, { ...receipt, expectedVersion: p.version, commandId })).toMatchObject({ replayed: true });
        expect((await prisma.erpFilingObligation.findUniqueOrThrow({ where: { id: filing.id } })).status).toBe('HANDED_OFF');
        expect(await reasonOf(recordErpFilingOutcome(owner, filing.id, { outcome: 'FILED', filingReference: '22001-2026-06', filedOn: '2026-07-10', expectedVersion: filing.version })))
            .toBe('ERP_FILING_NEEDS_PROCESSING_DECISION');
        // The database holds the same against every writer.
        await expect(prisma.erpFilingObligation.update({
            where: { id: filing.id }, data: { status: 'FILED', filingReference: '22001-2026-06', filedOn: new Date('2026-07-10'), version: filing.version + 1 },
        })).rejects.toThrow(/ERP_FILING/);
        const accepted = await recordErpTaxProcessingDecision(owner, p.id, {
            expectedVersion: received.version, outcome: 'ACCEPTED', decidedAt: new Date().toISOString(), acquisition: 'PORTAL', commandId: t.cmd(),
        } as Parameters<typeof recordErpTaxProcessingDecision>[2]);
        expect(accepted.packageStatus).toBe('ACCEPTED');
        expect(await prisma.erpFilingObligation.findUniqueOrThrow({ where: { id: filing.id } })).toMatchObject({ status: 'FILED', filingReference: '22001-2026-06' });
        // An accepted period is not prepared again until a correction is decided.
        expect(await reasonOf(t.generate(book, 'VAT_RETURN', '2026-06'))).toBe('ERP_TAX_PERIOD_FILED');
    });
});

describe('decisions about documents', () => {
    it('blocks an unsupported case by reason, and leaves a document out only when a second person agrees', async () => {
        const sale = await t.invoice(book, domestic, '2026-07-06', 10000);
        const odd = await t.invoice(book, domestic, '2026-07-07', 20000);
        await t.classify(book, 'SALES_DOCUMENT', sale.id, 'OUT_DOM_20');
        const blocked = await t.classify(book, 'SALES_DOCUMENT', odd.id, 'OUT_DOM_20', { decision: 'UNSUPPORTED', unsupportedCode: 'MARGIN_SCHEME', lines: undefined });
        expect(blocked).toMatchObject({ entryStatus: 'BLOCKED', blockCode: 'MARGIN_SCHEME' });
        const p = await t.generate(book, 'VAT_RETURN', '2026-07');
        expect(p.blockerCount).toBeGreaterThan(0);

        const out = await t.classify(book, 'SALES_DOCUMENT', odd.id, 'OUT_DOM_20', { decision: 'EXCLUDE', exclusionCode: 'DUPLICATE', supportRef: 'Memo 4', lines: undefined });
        expect(out).toMatchObject({ entryStatus: 'HELD', holdCode: 'EXCLUSION_REVIEW' });
        expect(await reasonOf(decideErpTaxEntry(await t.as('clerk'), out.id, { expectedVersion: out.version, outcome: 'ACCEPT' }))).toBe('ERP_ACCOUNTING_APPROVE_REQUIRED');
        const declined = await decideErpTaxEntry(await t.as('controller'), out.id, { expectedVersion: out.version, outcome: 'DECLINE' });
        expect(declined.entryStatus).toBe('SUPERSEDED');
        const fixed = await t.classify(book, 'SALES_DOCUMENT', odd.id, 'OUT_DOM_20');
        expect(fixed.entryStatus).toBe('INCLUDED');
        const seen = await getErpTaxEntry(await t.as('reader'), fixed.id);
        expect(seen.history.map((h) => h.entryStatus).sort()).toEqual(['SUPERSEDED', 'SUPERSEDED']);
        expect(seen.can).toEqual({ replace: false, decide: false });
    });

    it('nobody accepts their own exclusion, the owner included', async () => {
        const doc = await t.invoice(book, domestic, '2026-08-03', 5000);
        const owner = await t.as('owner');
        const held = await decideErpTaxSource(owner, {
            bookId: book.bookId, commandId: t.cmd(), sourceKind: 'SALES_DOCUMENT', sourceId: doc.id, decision: 'EXCLUDE', exclusionCode: 'DUPLICATE', supportRef: 'Memo 5',
        });
        expect(await reasonOf(decideErpTaxEntry(owner, held.id, { expectedVersion: held.version, outcome: 'ACCEPT' }))).toBe('ERP_TAX_SELF_DECISION');
        const accepted = await decideErpTaxEntry(await t.as('controller'), held.id, { expectedVersion: held.version, outcome: 'ACCEPT' });
        expect(accepted.entryStatus).toBe('EXCLUDED');
    });

    it('one command is one decision, and a code that does not fit the lines is refused', async () => {
        const doc = await t.invoice(book, domestic, '2026-08-04', 6000);
        const clerk = await t.as('clerk');
        const input = {
            bookId: book.bookId, commandId: t.cmd(), sourceKind: 'SALES_DOCUMENT' as const, sourceId: doc.id, decision: 'INCLUDE' as const,
            lines: [{ lineNo: 1, taxCode: 'OUT_DOM_20' }],
        };
        expect(await reasonOf(decideErpTaxSource(clerk, { ...input, commandId: t.cmd(), lines: [{ lineNo: 1, taxCode: 'OUT_DOM_9' }] }))).toBe('ERP_TAX_CLASSIFICATION');
        const [a, b] = await Promise.all([decideErpTaxSource(clerk, input), decideErpTaxSource(clerk, input)]);
        expect(a.id).toBe(b.id);
        expect([a.replayed, b.replayed].filter(Boolean)).toHaveLength(1);
        expect(await reasonOf(decideErpTaxSource(clerk, { ...input, subject: 'Друго' }))).toBe('ERP_COMMAND_REUSED');
    });
});

describe('VIES', () => {
    it('carries a qualifying supply to an EU VAT number, and the sale itself has no Bulgarian VAT', async () => {
        // ERP does not issue a cross-border invoice itself, so the supply arrives as a typed line.
        const line = {
            register: 'SALES' as const, documentCode: '01', documentNumber: '0000009001', documentDay: '2026-09-09', taxPointDay: '2026-09-09',
            counterparty: { legalName: 'Buyer GmbH', countryCode: 'DE', vatNumber: 'DE123456788' }, lines: [{ taxCode: 'OUT_EU_SERVICE', baseMinor: 100000, vatMinor: 0, deduction: null }],
        };
        const typed = { sourceId: undefined, lines: undefined, subject: 'Консултация', manual: line, supportRef: 'Contract 9' };
        const unproved = await t.classify(book, 'MANUAL', '', 'OUT_EU_SERVICE', typed);
        expect(unproved).toMatchObject({ entryStatus: 'BLOCKED', blockCode: 'EVIDENCE_MISSING' });
        const e = await t.classify(book, 'MANUAL', '', 'OUT_EU_SERVICE', { ...typed, sourceId: unproved.sourceId, evidenceCodes: ['CONTRACT'], numberProofRef: 'VIES 1' });
        expect(e.entryStatus).toBe('INCLUDED');
        const vies = await t.generate(book, 'VIES_RETURN', '2026-09');
        expect(vies.blockerCount).toBe(0);
        expect((await fileText(vies.id, 'VIES')).bytes.toString('latin1')).toContain('DE123456788');
        expect(await reasonOf(withdrawErpTaxPackage(await t.as('reader'), vies.id, { expectedVersion: vies.version, code: 'WRONG_PERIOD' }))).toBe('ERP_ACCOUNTING_MANAGE_REQUIRED');
    });
});

describe('the bridge and the way back', () => {
    it('an unposted sale needs a signed difference; a return goes back and a withdrawal keeps the bytes', async () => {
        const other = await t.openTaxBook('BRG', '200000502', ['2026-06']);
        const doc = await t.invoice(other, domestic, '2026-06-15', 30000, 2000, { post: false });
        await t.classify(other, 'SALES_DOCUMENT', doc.id, 'OUT_DOM_20');
        const p = await t.generate(other, 'VAT_RETURN', '2026-06');
        expect(p.bridge.needsSignoff.length).toBeGreaterThan(0);
        expect(await reasonOf(submitErpTaxPackage(await t.as('clerk'), p.id, { expectedVersion: p.version }))).toBe('ERP_TAX_DIFFERENCE_UNSIGNED');
        const [code] = p.bridge.needsSignoff;
        const group = p.bridge.groups.find((g) => g.code === code);
        const signoff = { groupCode: code, signoffCode: BRIDGE_SIGNOFF_CODES[code][0], explanation: 'Posted in the next month.', expectedVersion: p.version };
        expect(await reasonOf(signErpTaxDifference(await t.as('clerk'), p.id, { ...signoff, differenceMinor: 1 }))).toBe('ERP_TAX_DIFFERENCE_CHANGED');
        const approved = await t.approve(p);
        expect(approved.packageStatus).toBe('APPROVED');
        expect(group?.differenceMinor).not.toBe(0);
        const withdrawn = await withdrawErpTaxPackage(await t.as('controller'), approved.id, { expectedVersion: approved.version, code: 'SOURCE_CORRECTION' });
        expect(withdrawn).toMatchObject({ packageStatus: 'WITHDRAWN', manifestHash: approved.manifestHash });
        await fileText(approved.id, 'DEKLAR');

        const again = await t.generate(other, 'VAT_RETURN', '2026-06');
        expect(again.manifestHash).toBe(approved.manifestHash);
        expect(await reasonOf(returnErpTaxPackage(await t.as('controller'), again.id, { expectedVersion: again.version }))).toBe('ERP_TAX_PACKAGE_STATE');
    });
});

describe('the yearly coefficient, the filer and the rules', () => {
    it('are read by who may, and a coefficient is a second person\'s record', async () => {
        const controller = await t.as('controller');
        expect(await reasonOf(recordErpTaxCoefficient(await t.as('clerk'), { bookId: book.bookId, taxYear: 2026, coefficientBp: 4000, calculationRef: 'Calc 1' })))
            .toBe('ERP_ACCOUNTING_APPROVE_REQUIRED');
        const first = await recordErpTaxCoefficient(controller, { bookId: book.bookId, taxYear: 2026, coefficientBp: 4000, calculationRef: 'Calc 1' });
        expect(await recordErpTaxCoefficient(controller, { bookId: book.bookId, taxYear: 2026, coefficientBp: 4000, calculationRef: 'Calc 1' })).toMatchObject({ id: first.id, replayed: true });
        expect((await listErpTaxCoefficients(await t.as('reader'), { bookId: book.bookId })).rows).toHaveLength(1);
        expect((await getErpTaxRules(await t.as('reader'), { bookId: book.bookId, periodCode: '2026-06' })).version).toMatch(/^BG-VAT\//);
        expect(await reasonOf(getErpTaxRules(await t.as('reader'), { bookId: book.bookId, periodCode: '2024-06' }))).toBe('ERP_TAX_NO_RULES');
        expect(await reasonOf(getErpTaxFiler(await t.as('reader'), { bookId: book.bookId }))).not.toBe('resolved');
        const raw = await prisma.$queryRaw<{ taxFilerJson: string }[]>`SELECT "taxFilerJson" FROM "ErpTaxFilerProfile" WHERE "bookId" = ${book.bookId}`;
        expect(raw[0].taxFilerJson).toMatch(/^v[12]:/);
        expect(FROZEN_PACKAGE_STATUSES).toContain('APPROVED');
    });
});

describe('workspaces', () => {
    it('another workspace reads none of it, through the usecase or the row policy', async () => {
        const owner2 = await t.as('owner2');
        const [p] = (await listErpTaxPackages(await t.as('owner'), { bookId: book.bookId })).rows;
        expect(p).toBeDefined();
        expect(await reasonOf(getErpTaxPackage(owner2, p.id))).toBe('status-404');
        expect(await reasonOf(readErpTaxFile(owner2, p.id, 'DEKLAR'))).toBe('status-404');
        expect(await reasonOf(listErpTaxEntries(owner2, { bookId: book.bookId }))).toBe('status-404');
        const counts = await runInTenantContext(owner2, async (db) => [
            await db.erpTaxEntry.count(), await db.erpTaxPackage.count(), await db.erpTaxPackageFile.count(), await db.erpTaxPackageEvent.count(),
            await db.erpTaxBridgeSignoff.count(), await db.erpTaxCoefficient.count(), await db.erpTaxFilerProfile.count(), await db.erpTaxRulesetReview.count(),
        ]);
        expect(counts).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
        await expect(runInTenantContext(owner2, (db) => db.erpTaxCoefficient.create({
            data: { tenantId: w.T1, bookId: book.bookId, taxYear: 2027, revision: 1, coefficientBp: 100, calculationRef: 'X', recordedByUserId: w.user.owner2 },
        }))).rejects.toThrow(/row-level security/);
    });

    it('a workspace without ERP is refused before anything is read', async () => {
        const owner3 = await w.ctxOf(w.T3, 'owner3');
        expect(await reasonOf(listErpTaxPackages(owner3, { bookId: book.bookId }))).toBe('MODULE_NOT_GRANTED');
    });
});
