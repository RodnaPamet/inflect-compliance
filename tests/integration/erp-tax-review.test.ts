/**
 * The hardening review of the VAT return, its registers and VIES (Inflect
 * Business P17.H), against the real database with row-level security live.
 * Every amount expected here is worked out by hand from the return's own
 * rules (ЗДДС, ППЗДДС прил. 10 and 12) and the plan, not read off the output.
 * Access, races and the database's own guards are in
 * erp-tax-review-access.test.ts. Synthetic companies and numbers only.
 */
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { taxWorld, type TaxBook, type TaxService } from '../helpers/erp-tax-fixture';
import { validateVatFiles, validateViesFile } from '@/lib/erp/vat/validate';
import { decodeCp1251 } from '@/lib/erp/vat/cp1251';
import { ERP_TAX_RULESETS, rulesetForPeriod, type ErpTaxRuleset } from '@/lib/erp/vat/ruleset';
import { decideErpTaxEntry, decideErpTaxSource, type ErpTaxManualInput } from '@/app-layer/usecases/erp/tax-entries';
import {
    getErpTaxBox, getErpTaxPackage, getErpTaxPacket, readErpTaxFile, submitErpTaxPackage, withdrawErpTaxPackage,
} from '@/app-layer/usecases/erp/tax-packages';
import { recordErpTaxProcessingDecision, recordErpTaxReceipt } from '@/app-layer/usecases/erp/tax-filings';
import { getErpTaxRules, recordErpTaxCoefficient } from '@/app-layer/usecases/erp/tax-rules';
import { listErpTaxSources } from '@/app-layer/usecases/erp/tax-sources';
import { addErpTaxRegistration, endErpTaxRegistration } from '@/app-layer/usecases/erp/master-records';

jest.mock('@/lib/storage/av-scan', () => {
    const actual = jest.requireActual('@/lib/storage/av-scan');
    return { ...actual, scanBuffer: async () => ({ status: 'CLEAN', engine: 'test', durationMs: 1 }) };
});

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erptaxr');
const t = taxWorld(prisma, w);

beforeAll(async () => { await w.setUp(); });
afterAll(async () => {
    await w.tearDown(t.tables());
    await prisma.$disconnect();
});

const VAT_KINDS = ['DEKLAR', 'PRODAGBI', 'POKUPKI'] as const;
/** The boxes the return adds up from documents; the rest are arithmetic on these. */
const SUMMED_BOXES = ['01', '20', '11', '21', '12', '22', '23', '13', '24', '14', '15', '16', '17', '18', '19', '30', '31', '41', '32', '42', '43'];

let docNo = 0;
type Over = Parameters<typeof t.classify>[4];

/** A typed line: a supply or purchase ERP holds no document for. */
function typed(
    code: string, taxCode: string, day: string, base: number, vat: number,
    over: Partial<ErpTaxManualInput> & { deduction?: 'FULL' | 'PARTIAL' | 'NONE' | null; evidence?: string[] } = {},
): NonNullable<Over> {
    const { deduction = null, evidence, ...manual } = over;
    return {
        sourceId: undefined, lines: undefined, subject: 'Синтетична доставка', supportRef: `Memo ${++docNo}`,
        ...(evidence ? { evidenceCodes: evidence } : {}), ...(taxCode === 'OUT_EU_SERVICE' ? { numberProofRef: 'VIES 1' } : {}),
        manual: {
            register: taxCode.startsWith('OUT') ? 'SALES' : 'PURCHASES', documentCode: code, documentNumber: String(9_000_000 + ++docNo).padStart(10, '0'),
            documentDay: day, taxPointDay: day, counterparty: { legalName: 'Партньор ООД', countryCode: 'BG', vatNumber: 'BG123456789' },
            lines: [{ taxCode, baseMinor: base, vatMinor: vat, deduction }], ...manual,
        },
    };
}
const manual = (book: TaxBook, over: NonNullable<Over>) => t.classify(book, 'MANUAL', '', '', over);
const GERMAN = { legalName: 'Buyer GmbH', countryCode: 'DE', vatNumber: 'DE123456788' };

type Draft = Awaited<ReturnType<typeof t.generate>>;
const blockers = (p: Draft) => p.findings.filter((f) => f.severity === 'BLOCKER').map((f) => f.code).sort();

async function bytesOf(packageId: string, kinds: readonly string[] = VAT_KINDS): Promise<Record<string, Buffer>> {
    const out: Record<string, Buffer> = {};
    for (const kind of kinds) out[kind] = (await readErpTaxFile(await t.as('controller'), packageId, kind)).bytes;
    return out;
}

/** НАП's answers, typed by the owner from the portal. */
async function receive(p: { id: string; version: number }, incomingNumber: string, now?: Date, commandId = t.cmd()) {
    return recordErpTaxReceipt(await t.as('owner'), p.id, {
        expectedVersion: p.version, incomingNumber, receivedAt: (now ?? new Date()).toISOString(), acquisition: 'PORTAL', commandId,
    }, now);
}
async function answer(p: { id: string; version: number }, outcome: 'ACCEPTED' | 'REJECTED', now?: Date, commandId = t.cmd()) {
    return recordErpTaxProcessingDecision(await t.as('owner'), p.id, {
        expectedVersion: p.version, outcome, decidedAt: (now ?? new Date()).toISOString(), acquisition: 'PORTAL', commandId,
        ...(outcome === 'REJECTED' ? { rejectionCodes: ['BOX_MISMATCH'] } : {}),
    }, now);
}
async function fileAccepted(book: TaxBook, service: TaxService, periodCode: string, deadline: string, preparedAt: Date, number: string) {
    const approved = await t.approved(book, service, periodCode, preparedAt);
    await t.handOff(book, service, periodCode, deadline);
    return answer(await receive(approved, number), 'ACCEPTED');
}

/** Everything a filed return is evidenced by, as the database holds it. */
async function evidenceOf(packageId: string) {
    const p = await prisma.erpTaxPackage.findUniqueOrThrow({ where: { id: packageId }, include: { files: { orderBy: { fileKind: 'asc' } }, events: { orderBy: { createdAt: 'asc' } } } });
    const entries = await prisma.erpTaxEntry.findMany({ where: { id: { in: p.entryIds } }, orderBy: { id: 'asc' } });
    return JSON.parse(JSON.stringify({ p, entries: entries.map(({ version: _v, updatedAt: _u, ...e }: Record<string, unknown>) => e) })) as unknown;
}

describe('a late note changes a filed return', () => {
    let book: TaxBook;
    let buyer = '';
    let sale: Awaited<ReturnType<typeof t.invoice>>;
    let filedId = '';
    let evidence: unknown;
    let filedBytes: Record<string, Buffer>;

    it('files €1,000+€200 of sales and €400+€80 of purchases as €120 to pay', async () => {
        book = await t.openTaxBook('LATE', '200000601', ['2026-10', '2026-11', '2026-12']);
        buyer = await t.customer('Купувач ООД', 'BG', '987654321');
        const seller = await t.supplier('Доставчик ЕООД', 'BG', '123456789');
        sale = await t.invoice(book, buyer, '2026-10-05', 100_000);
        await t.classify(book, 'SALES_DOCUMENT', sale.id, 'OUT_DOM_20');
        await t.classify(book, 'SUPPLIER_BILL', (await t.bill(book, seller, '0000008001', '2026-10-07', 40_000)).id, 'IN_DOM_20');
        const accepted = await fileAccepted(book, 'VAT_RETURN', '2026-10', '2026-11-16', new Date('2026-11-05T09:00:00Z'), '22001-LATE-1');
        expect(accepted.packageStatus).toBe('ACCEPTED');
        expect(accepted.boxes).toMatchObject({ '01': 100_000, '11': 100_000, '21': 20_000, '20': 20_000, '31': 40_000, '41': 8_000, '40': 8_000, '50': 12_000, '60': 0, '71': 12_000 });
        filedId = accepted.id;
        evidence = await evidenceOf(filedId);
        filedBytes = await bytesOf(filedId);

        // November is being prepared when the note arrives.
        await t.classify(book, 'SUPPLIER_BILL', (await t.bill(book, seller, '0000008002', '2026-11-04', 5_000)).id, 'IN_DOM_20');
        const reg = await prisma.erpTaxRegistration.findFirstOrThrow({ where: { customerId: buyer } });
        await endErpTaxRegistration(await t.as('clerk'), reg.id, '2026-10-31');
        await addErpTaxRegistration(await t.as('clerk'), { customerId: buyer }, { registrationKind: 'VAT', countryCode: 'BG', registrationNumber: '111111118', validFrom: '2026-11-01' });
    });

    it('holds the note for a second person, invalidates the affected draft and leaves the filed return as it was', async () => {
        const november = await t.generate(book, 'VAT_RETURN', '2026-11');
        expect(november.boxes).toMatchObject({ '40': 1_000, '50': 0, '60': 1_000 });
        const note = await t.creditNote(sale.id, '2026-10-30', 10_000);
        // Undecided, it already stops the draft that did not know it.
        expect((await getErpTaxPackage(await t.as('clerk'), november.id)).current).toBe(false);
        expect((await listErpTaxSources(await t.as('clerk'), { bookId: book.bookId, periodCode: '2026-11' })).rows.map((r) => r.sourceId)).toContain(note.id);

        const held = await t.classify(book, 'SALES_DOCUMENT', note.id, 'OUT_DOM_20');
        expect(held).toMatchObject({ entryStatus: 'HELD', holdCode: 'PERIOD_FILED', originPeriodCode: '2026-10', documentCode: '03' });
        expect(held.invalidated).toEqual([november.id]);
        expect((await prisma.erpTaxPackage.findUniqueOrThrow({ where: { id: november.id } })).packageStatus).toBe('INVALIDATED');
        // The note keeps the identity its invoice was issued with; the new number is for later supplies.
        expect(held.counterparty).toMatchObject({ legalName: 'Купувач ООД', vatNumber: 'BG987654321' });
        const original = await prisma.erpTaxEntry.findFirstOrThrow({ where: { sourceId: sale.id, entryStatus: 'INCLUDED' } });
        expect(held.originalEntryId).toBe(original.id);

        const waiting = await t.generate(book, 'VAT_RETURN', '2026-11');
        expect(blockers(waiting)).toContain('ENTRY_HELD');
        expect(await reasonOf(submitErpTaxPackage(await t.as('clerk'), waiting.id, { expectedVersion: waiting.version }))).toBe('ERP_TAX_PACKAGE_BLOCKED');
        const accept = { expectedVersion: held.version, outcome: 'ACCEPT' as const, correctionBasis: 'DISCOVERY_PERIOD' as const, periodCode: '2026-11' };
        expect(await reasonOf(decideErpTaxEntry(await t.as('clerk'), held.id, accept))).toBe('ERP_ACCOUNTING_APPROVE_REQUIRED');
        // The basis is the person's to state, never assumed.
        expect(await reasonOf(decideErpTaxEntry(await t.as('controller'), held.id, { expectedVersion: held.version, outcome: 'ACCEPT' }))).toBe('ERP_FIELD_INVALID');
        // The 16 November deadline has passed, so October is not simply replaced.
        expect(await reasonOf(decideErpTaxEntry(await t.as('controller'), held.id, { ...accept, correctionBasis: 'REPLACE_BEFORE_DEADLINE', periodCode: undefined }))).toBe('ERP_TAX_DEADLINE_PASSED');
        const decided = await decideErpTaxEntry(await t.as('controller'), held.id, accept);
        expect(decided).toMatchObject({ entryStatus: 'INCLUDED', periodCode: '2026-11', originPeriodCode: '2026-10', correctionBasis: 'DISCOVERY_PERIOD', decidedByUserId: w.user.controller });

        // −€20 of output tax and €10 of credit: €30 back, with no sale in the month to set the note against.
        const p = await t.generate(book, 'VAT_RETURN', '2026-11');
        expect(p.blockerCount).toBe(0);
        expect(p.boxes).toMatchObject({ '01': -10_000, '11': -10_000, '21': -2_000, '20': -2_000, '40': 1_000, '50': 0, '60': 3_000 });
        const prior = p.bridge.groups.find((g) => g.code === 'PRIOR_CORRECTION');
        expect(prior).toMatchObject({ ledgerMinor: 0, returnMinor: -2_000, differenceMinor: -2_000 });
        expect(prior?.items.map((i) => i.entryId)).toEqual([decided.id]);
        expect(await reasonOf(submitErpTaxPackage(await t.as('clerk'), p.id, { expectedVersion: p.version }))).toBe('ERP_TAX_DIFFERENCE_UNSIGNED');

        expect(await evidenceOf(filedId)).toEqual(evidence);
        expect(await bytesOf(filedId)).toEqual(filedBytes);
    });

    it('an amendment by written notice names the return it amends, and the first return stays accepted as filed', async () => {
        const note = await t.creditNote(sale.id, '2026-10-31', 5_000);
        const held = await t.classify(book, 'SALES_DOCUMENT', note.id, 'OUT_DOM_20');
        expect(held.entryStatus).toBe('HELD');
        await decideErpTaxEntry(await t.as('controller'), held.id, { expectedVersion: held.version, outcome: 'ACCEPT', correctionBasis: 'WRITTEN_NOTICE' });
        const p = await t.generate(book, 'VAT_RETURN', '2026-10');
        expect(p).toMatchObject({ revision: 2, amendsPackageId: filedId, amendmentBasis: 'WRITTEN_NOTICE', blockerCount: 0 });
        // The whole period again: €1,000 − €50 of sales. The other note stays November's.
        expect(p.boxes).toMatchObject({ '11': 95_000, '21': 19_000, '41': 8_000, '50': 11_000 });
        const approved = await t.approve(p);
        const filing = await prisma.erpFilingObligation.findFirstOrThrow({ where: { bookId: book.bookId, periodLabel: '2026-10' } });
        const accepted = await answer(await receive(approved, '22001-LATE-2'), 'ACCEPTED');
        expect(accepted).toMatchObject({ packageStatus: 'ACCEPTED', amendsPackageId: filedId });
        // The obligation was met by the first return and keeps its reference.
        expect(await prisma.erpFilingObligation.findUniqueOrThrow({ where: { id: filing.id } })).toMatchObject({ status: 'FILED', filingReference: '22001-LATE-1' });
        expect(await evidenceOf(filedId)).toEqual(evidence);
        expect(await bytesOf(filedId)).toEqual(filedBytes);
        expect((await getErpTaxPacket(await t.as('controller'), filedId)).packetHash).toBe((evidence as { p: { packetHash: string } }).p.packetHash);
    });
});

describe('НАП answers', () => {
    it('a receipt closes nothing, a rejection leaves the return owed, and a replacement can be prepared', async () => {
        const book = await t.openTaxBook('NAP', '200000602', ['2026-11']);
        const buyer = await t.customer('Втори купувач ООД', 'BG', '222222226');
        const sale = await t.invoice(book, buyer, '2026-11-06', 50_000);
        await t.classify(book, 'SALES_DOCUMENT', sale.id, 'OUT_DOM_20');
        const approved = await t.approved(book, 'VAT_RETURN', '2026-11');
        const filing = await t.handOff(book, 'VAT_RETURN', '2026-11', '2026-12-14');
        const money = async () => JSON.stringify([
            await prisma.erpOpenItem.findMany({ where: { tenantId: w.T1 }, orderBy: { id: 'asc' } }),
            await prisma.erpAllocation.count({ where: { tenantId: w.T1 } }), await prisma.erpJournal.count({ where: { tenantId: w.T1 } }),
        ]);
        const before = await money();
        const open = async () => (await prisma.erpFilingObligation.findUniqueOrThrow({ where: { id: filing.id } })).status;

        const receiptCommand = t.cmd();
        const received = await receive(approved, '22001-NAP-1', undefined, receiptCommand);
        expect(received.packageStatus).toBe('RECEIVED');
        expect(await open()).toBe('HANDED_OFF');
        expect(await reasonOf(t.generate(book, 'VAT_RETURN', '2026-11'))).toMatch(/^ERP_TAX_/);

        const at = new Date();
        const rejectCommand = t.cmd();
        const rejected = await answer(received, 'REJECTED', at, rejectCommand);
        expect(rejected.packageStatus).toBe('REJECTED');
        expect(await open()).toBe('HANDED_OFF');

        // The same notice again changes nothing; other content under its command is refused.
        const kept = await evidenceOf(approved.id);
        expect(await answer(received, 'REJECTED', at, rejectCommand)).toMatchObject({ replayed: true, packageStatus: 'REJECTED' });
        expect(await reasonOf(answer(received, 'ACCEPTED', at, rejectCommand))).toBe('ERP_COMMAND_REUSED');
        expect(await reasonOf(answer(rejected, 'ACCEPTED'))).toBe('ERP_TAX_PACKAGE_STATE');
        expect(await evidenceOf(approved.id)).toEqual(kept);

        const second = await t.generate(book, 'VAT_RETURN', '2026-11');
        expect(second).toMatchObject({ revision: 2, amendsPackageId: approved.id, amendmentBasis: 'REJECTED_BY_AUTHORITY' });
        const replacement = await t.approve(second);
        expect(await reasonOf(receive(replacement, '22001-NAP-1'))).toBe('ERP_TAX_INCOMING_NUMBER_USED');
        const done = await answer(await receive(replacement, '22001-NAP-2'), 'ACCEPTED');
        expect(done.packageStatus).toBe('ACCEPTED');
        expect(await prisma.erpFilingObligation.findUniqueOrThrow({ where: { id: filing.id } })).toMatchObject({ status: 'FILED', filingReference: '22001-NAP-2' });
        expect(await evidenceOf(approved.id)).toEqual(kept);
        // Nothing here pays, allocates or posts.
        expect(await money()).toBe(before);
    });
});

describe('periods worked by hand', () => {
    let book: TaxBook;
    let seller = '';
    beforeAll(async () => {
        book = await t.openTaxBook('CASE', '200000603', ['2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12']);
        seller = await t.supplier('Трети доставчик ООД', 'BG', '333333334');
    });

    it('a nil month owes a return and no VIES', async () => {
        const p = await t.generate(book, 'VAT_RETURN', '2026-06');
        expect(p.blockerCount).toBe(0);
        expect(p.findings.map((f) => f.code)).toContain('NIL_PERIOD');
        for (const [box, amount] of Object.entries(p.boxes)) if (box !== '33') expect([box, amount]).toEqual([box, 0]);
        expect(p.files.map((f) => [f.fileKind, f.recordCount])).toEqual([['DEKLAR', 1], ['POKUPKI', 0], ['PRODAGBI', 0]]);
        expect(await reasonOf(t.generate(book, 'VIES_RETURN', '2026-06'))).toBe('ERP_VIES_NOT_REQUIRED');
        expect((await t.approve(p)).packageStatus).toBe('APPROVED');
    });

    it('a service to a German business is listed in box 17 and in VIES, and a received one is taxed and credited', async () => {
        await manual(book, typed('01', 'OUT_EU_SERVICE', '2026-07-08', 250_000, 0, { counterparty: GERMAN, evidence: ['CONTRACT'] }));
        await manual(book, typed('09', 'IN_SERVICE_RC', '2026-07-09', 100_000, 20_000, {
            counterparty: { legalName: 'Consult SARL', countryCode: 'FR', vatNumber: 'FR12345678901' }, deduction: 'FULL', evidence: ['PROTOCOL'],
        }));
        const p = await t.generate(book, 'VAT_RETURN', '2026-07');
        expect(blockers(p)).toEqual([]);
        // The service is outside the taxable total (box 01 is boxes 11 to 16); the protocol is taxed and credited alike.
        expect(p.boxes).toMatchObject({ '01': 100_000, '12': 100_000, '22': 20_000, '20': 20_000, '17': 250_000, '31': 100_000, '41': 20_000, '40': 20_000, '50': 0, '60': 0 });
        const v = await t.generate(book, 'VIES_RETURN', '2026-07');
        expect(blockers(v)).toEqual([]);
        const { VIES } = await bytesOf(v.id, ['VIES']);
        const text = decodeCp1251(VIES);
        expect(text).toContain('DE123456788');
        expect(text).toContain('2500.00');
        expect(text).not.toContain('FR12345678901');
    });

    it('a partial deduction takes the year\'s coefficient once, on the month\'s total', async () => {
        const buyer = await t.customer('Четвърти купувач ООД', 'BG', '444444442');
        await t.classify(book, 'SALES_DOCUMENT', (await t.invoice(book, buyer, '2026-08-05', 100_000)).id, 'OUT_DOM_20');
        await t.classify(book, 'SUPPLIER_BILL', (await t.bill(book, seller, '0000006001', '2026-08-06', 10_000)).id, 'IN_DOM_20');
        const partial = { lines: [{ lineNo: 1, taxCode: 'IN_DOM_20', deduction: 'PARTIAL' as const }] };
        for (const n of ['0000006002', '0000006003']) await t.classify(book, 'SUPPLIER_BILL', (await t.bill(book, seller, n, '2026-08-07', 33_333)).id, 'IN_DOM_20', partial);
        expect(blockers(await t.generate(book, 'VAT_RETURN', '2026-08'))).toContain('COEFFICIENT_MISSING');
        await recordErpTaxCoefficient(await t.as('controller'), { bookId: book.bookId, taxYear: 2026, coefficientBp: 3500, calculationRef: 'Calc 2025' });
        await expect(getOpen(book, 'VAT_RETURN', '2026-08')).resolves.toMatchObject({ current: false });
        await dropOpen(book, 'VAT_RETURN', '2026-08');
        const p = await t.generate(book, 'VAT_RETURN', '2026-08');
        expect(blockers(p)).toEqual([]);
        // 2 × €66.67 = €133.34; × 0.35 = €46.669, so €46.67; + €20.00 = €66.67; €200.00 − €66.67.
        expect(p.boxes).toMatchObject({ '32': 66_666, '42': 13_334, '41': 2_000, '40': 6_667, '50': 13_333 });
        // The posted tax was €20 + €133.34; the €86.67 nobody may deduct is the bridge's to show.
        expect(p.bridge.differenceMinor).toBe(8_667);
        expect(p.bridge.needsSignoff).toEqual(['PARTIAL']);
    });

    it('stops by its reason: each unsupported case, a missing EU VAT number, an undecided document', async () => {
        const buyer = await t.customer('Пети купувач ООД', 'BG', '555555550');
        for (const code of ['TRIANGULATION', 'CALL_OFF_STOCK', 'CASH_ACCOUNTING', 'MARGIN_SCHEME', 'ONE_STOP_SHOP', 'DOMESTIC_REVERSE_CHARGE', 'PRIVATE_USE', 'BAD_DEBT', 'SPECIAL_SCHEME', 'OTHER']) {
            const sale = await t.invoice(book, buyer, '2026-05-04', 1_000);
            const e = await t.classify(book, 'SALES_DOCUMENT', sale.id, '', { decision: 'UNSUPPORTED', unsupportedCode: code, lines: undefined });
            expect(e).toMatchObject({ entryStatus: 'BLOCKED', blockCode: code });
        }
        const eu = await manual(book, typed('01', 'OUT_EU_SERVICE', '2026-05-05', 1_000, 0, { counterparty: { legalName: 'No Number GmbH', countryCode: 'DE' }, evidence: ['CONTRACT'] }));
        expect(eu).toMatchObject({ entryStatus: 'BLOCKED', blockCode: 'EU_VAT_NUMBER_MISSING' });
        const undecided = await t.invoice(book, buyer, '2026-05-06', 1_000);
        const p = await t.generate(book, 'VAT_RETURN', '2026-05');
        expect(blockers(p)).toEqual([...Array(11).fill('ENTRY_BLOCKED'), 'UNRESOLVED_SOURCE']);
        expect(p.findings.find((f) => f.code === 'UNRESOLVED_SOURCE')?.subject).toContain(undecided.id);
        expect(await reasonOf(submitErpTaxPackage(await t.as('clerk'), p.id, { expectedVersion: p.version }))).toBe('ERP_TAX_PACKAGE_BLOCKED');
    });

    it('never claims one supplier invoice twice, in the month or in a later one', async () => {
        const first = await t.bill(book, seller, '0000007700', '2026-09-03', 20_000);
        await t.classify(book, 'SUPPLIER_BILL', first.id, 'IN_DOM_20');
        expect(await reasonOf(t.bill(book, seller, '0000007700', '2026-09-03', 20_000))).toMatch(/ERP_BILL/);
        const again = (day: string, periodCode?: string) => ({
            ...typed('01', 'IN_DOM_20', day, 20_000, 4_000, {
                documentNumber: '0000007700', counterparty: { legalName: 'Трети доставчик ООД', countryCode: 'BG', vatNumber: 'BG333333334' }, deduction: 'FULL',
            }), ...(periodCode ? { periodCode } : {}),
        });
        const typedTwice = await manual(book, again('2026-09-03'));
        expect(blockers(await t.generate(book, 'VAT_RETURN', '2026-09'))).toEqual(['DUPLICATE_DOCUMENT']);
        // Moved into October, where a purchase may be claimed, it is still the same invoice.
        const moved = await manual(book, { ...again('2026-09-03', '2026-10'), sourceId: typedTwice.sourceId });
        expect(moved).toMatchObject({ entryStatus: 'INCLUDED', periodCode: '2026-10' });
        const october = await t.generate(book, 'VAT_RETURN', '2026-10');
        expect(blockers(october)).toEqual(['DUPLICATE_DOCUMENT']);
        // Left out by a second person, with its reason, the month is free of it.
        const out = await manual(book, { ...again('2026-09-03'), sourceId: typedTwice.sourceId, decision: 'EXCLUDE', exclusionCode: 'DUPLICATE' });
        expect(out).toMatchObject({ entryStatus: 'HELD', holdCode: 'EXCLUSION_REVIEW' });
        expect((await decideErpTaxEntry(await t.as('controller'), out.id, { expectedVersion: out.version, outcome: 'ACCEPT' })).entryStatus).toBe('EXCLUDED');
        expect(blockers(await t.generate(book, 'VAT_RETURN', '2026-10'))).toEqual([]);
    });

    it('annuls a document in a later month by its mirror, and lets it be reported once more after that', async () => {
        const annulled = await t.openTaxBook('ANNUL', '200000607', ['2026-01', '2026-02', '2026-03', '2026-04']);
        // Its own number and day, whichever month reports it.
        const typedAgain = (base: number, vat: number) => manual(annulled, typed('01', 'OUT_DOM_20', '2026-01-12', base, vat, { documentNumber: '0000008800' }));
        await typedAgain(50_000, 10_000);
        await fileAccepted(annulled, 'VAT_RETURN', '2026-01', '2026-02-16', new Date('2026-02-05T09:00:00Z'), '22001-ANNUL-1');
        const reportIn = async (periodCode: string, base: number, vat: number) => {
            const held = await typedAgain(base, vat);
            expect(held).toMatchObject({ entryStatus: 'HELD', holdCode: 'PERIOD_FILED' });
            const decided = await decideErpTaxEntry(await t.as('controller'), held.id, { expectedVersion: held.version, outcome: 'ACCEPT', correctionBasis: 'DISCOVERY_PERIOD', periodCode });
            expect(decided).toMatchObject({ entryStatus: 'INCLUDED', periodCode, originPeriodCode: '2026-01' });
            return t.generate(annulled, 'VAT_RETURN', periodCode);
        };
        const february = await reportIn('2026-02', -50_000, -10_000);
        expect(blockers(february)).toEqual([]);
        expect(february.boxes).toMatchObject({ '11': -50_000, '21': -10_000, '20': -10_000, '60': 10_000 });
        const march = await reportIn('2026-03', 50_000, 10_000);
        expect(blockers(march)).toEqual([]);
        expect(march.boxes).toMatchObject({ '11': 50_000, '20': 10_000, '50': 10_000 });
        // Once more, with nothing else annulled, is one too many.
        expect(blockers(await reportIn('2026-04', 50_000, 10_000))).toEqual(['DUPLICATE_DOCUMENT']);
    });

    it('credits no domestic tax charged by a supplier with no Bulgarian VAT number, typed or captured', async () => {
        const unregistered = { legalName: 'Нерегистриран ЕООД', countryCode: 'BG', companyNumber: '777777771' };
        const e = await manual(book, typed('01', 'IN_DOM_20', '2026-11-03', 10_000, 2_000, { counterparty: unregistered, deduction: 'FULL' }));
        expect(e).toMatchObject({ entryStatus: 'BLOCKED', blockCode: 'SUPPLIER_VAT_NUMBER_MISSING' });
        const nameless = await t.supplier('Нерегистриран доставчик ООД', 'BG', null);
        const b = await t.classify(book, 'SUPPLIER_BILL', (await t.bill(book, nameless, '0000007701', '2026-11-03', 10_000)).id, 'IN_DOM_20');
        expect(b).toMatchObject({ entryStatus: 'BLOCKED', blockCode: 'SUPPLIER_VAT_NUMBER_MISSING' });
    });

    it('December adjusts the year\'s partial credit', async () => {
        const p = await t.generate(book, 'VAT_RETURN', '2026-12');
        expect(blockers(p)).toContain('ANNUAL_ADJUSTMENT_MISSING');
        // The year's own coefficient turned out 0.40: €133.34 × 0.40 = €53.34 against €46.67 taken.
        await manual(book, typed('09', 'ADJ_ANNUAL_CREDIT', '2026-12-31', 0, 667, {
            counterparty: { legalName: 'Tax CASE OOD', countryCode: 'BG', vatNumber: 'BG200000603' }, evidence: ['ANNUAL_CALCULATION'], deduction: null,
        }));
        const done = await t.generate(book, 'VAT_RETURN', '2026-12');
        expect(blockers(done)).toEqual([]);
        expect(done.boxes).toMatchObject({ '43': 667, '40': 667, '50': 0, '60': 667 });
        // Signed and complete, it still waits for the month to end in Sofia.
        expect(await reasonOf(t.approve(done, new Date('2026-12-31T21:59:59Z')))).toBe('ERP_TAX_PERIOD_NOT_ENDED');
        const signed = (await getErpTaxPackage(await t.as('clerk'), done.id)).package;
        const approved = await t.approve({ ...done, version: signed.version, bridge: { ...done.bridge, needsSignoff: [] } }, new Date('2026-12-31T22:00:00Z'));
        expect(approved.packageStatus).toBe('APPROVED');
    });
});

/** The period's open draft, and withdrawing it. */
async function getOpen(book: TaxBook, service: TaxService, periodCode: string) {
    const row = await prisma.erpTaxPackage.findFirstOrThrow({ where: { bookId: book.bookId, taxService: service, periodCode, packageStatus: 'DRAFT' } });
    return getErpTaxPackage(await t.as('clerk'), row.id);
}
async function dropOpen(book: TaxBook, service: TaxService, periodCode: string) {
    const { package: p } = await getOpen(book, service, periodCode);
    return withdrawErpTaxPackage(await t.as('clerk'), p.id, { expectedVersion: p.version, code: 'SOURCE_CORRECTION' });
}

describe('every box, and the files', () => {
    let book: TaxBook;
    let p: Draft;
    let files: Record<string, Buffer>;
    const expected = { vatNumber: 'BG200000604', periodCode: '2026-09' };
    const check = (f: Record<string, Uint8Array>) => validateVatFiles(f as Parameters<typeof validateVatFiles>[0], expected).map((x) => x.code);

    beforeAll(async () => {
        book = await t.openTaxBook('BOXES', '200000604', ['2026-09']);
        await recordErpTaxCoefficient(await t.as('controller'), { bookId: book.bookId, taxYear: 2026, coefficientBp: 5000, calculationRef: 'Calc 2025' });
        const day = '2026-09-10';
        const greek = { legalName: 'Goods AE', countryCode: 'GR', vatNumber: 'EL123456783' };
        const swiss = { legalName: 'Export AG', countryCode: 'CH' };
        for (const line of [
            typed('01', 'OUT_DOM_20', day, 100_000, 20_000), typed('01', 'OUT_DOM_9', day, 10_000, 900), typed('01', 'OUT_EXEMPT', day, 3_000, 0),
            typed('01', 'OUT_ZERO_EXPORT', day, 5_000, 0, { counterparty: swiss, evidence: ['EXPORT_DECLARATION'] }),
            typed('01', 'OUT_ZERO_SPECIAL', day, 2_000, 0, { evidence: ['CONTRACT'] }),
            typed('01', 'OUT_EU_GOODS', day, 7_000, 0, { counterparty: greek, evidence: ['TRANSPORT'] }),
            typed('01', 'OUT_EU_SERVICE', day, 4_000, 0, { counterparty: GERMAN, evidence: ['CONTRACT'] }),
            typed('01', 'OUT_OUTSIDE_BG', day, 1_000, 0, { counterparty: swiss, evidence: ['CONTRACT'] }),
            typed('01', 'IN_DOM_20', day, 20_000, 4_000, { deduction: 'FULL' }), typed('01', 'IN_DOM_20', day, 10_000, 2_000, { deduction: 'PARTIAL' }),
            typed('01', 'IN_NO_VAT', day, 1_500, 0, { deduction: 'NONE' }),
            typed('09', 'IN_EU_GOODS_RC', day, 8_000, 1_600, { counterparty: greek, deduction: 'FULL', evidence: ['PROTOCOL'] }),
            typed('09', 'IN_SERVICE_RC', day, 6_000, 1_200, { counterparty: GERMAN, deduction: 'FULL', evidence: ['PROTOCOL'] }),
            typed('07', 'IN_IMPORT_20', day, 9_000, 1_800, { counterparty: swiss, deduction: 'FULL', evidence: ['CUSTOMS_DECLARATION'] }),
        ]) {
            const e = await manual(book, line);
            expect([line.manual?.lines[0].taxCode, e.entryStatus, e.blockCode]).toEqual([line.manual?.lines[0].taxCode, 'INCLUDED', null]);
        }
        p = await t.generate(book, 'VAT_RETURN', '2026-09');
        files = await bytesOf(p.id);
    });

    it('fills each box of the return as the form defines it', () => {
        expect(blockers(p)).toEqual([]);
        expect(p.boxes).toMatchObject({
            '11': 100_000, '21': 20_000, '12': 14_000, '22': 2_800, '23': 0, '13': 10_000, '24': 900, '14': 5_000, '15': 7_000, '16': 2_000, '17': 4_000, '18': 1_000, '19': 3_000,
            // 11 to 16, and 21 to 24.
            '01': 138_000, '20': 23_700,
            '30': 1_500, '31': 43_000, '41': 8_600, '32': 10_000, '42': 2_000, '43': 0,
            // €86.00 + €20.00 × 0.50; €237.00 − €96.00.
            '40': 9_600, '50': 14_100, '60': 0,
        });
    });

    it('shows, for every box, documents that add up to it', async () => {
        const reader = await t.as('reader');
        for (const box of SUMMED_BOXES) {
            const seen = await getErpTaxBox(reader, p.id, box);
            expect([box, seen.rows.reduce((sum, r) => sum + r.amountMinor, 0)]).toEqual([box, (p.boxes as unknown as Record<string, number>)[box]]);
            expect(seen.amountMinor).toBe((p.boxes as unknown as Record<string, number>)[box]);
        }
    });

    it('puts the same EU supplies in the VIES statement', async () => {
        const v = await t.generate(book, 'VIES_RETURN', '2026-09');
        expect(blockers(v)).toEqual([]);
        const { VIES } = await bytesOf(v.id, ['VIES']);
        const text = decodeCp1251(VIES);
        expect(text).toContain('EL123456783');
        expect(text).toContain('70.00');
        expect(text).toContain('40.00');
        expect(validateViesFile(VIES, expected)).toEqual([]);
        // A row whose amount no longer adds up to the statement's own total.
        const altered = Buffer.from(VIES.toString('latin1').replace('   70.00', '   71.00'), 'latin1');
        expect(altered.equals(VIES)).toBe(false);
        expect(validateViesFile(altered, expected).map((x) => x.code)).toContain('VIES_TOTAL');
        expect(validateViesFile(Buffer.from(VIES.toString('latin1').replace('EL123456783', 'XX123456783'), 'latin1'), expected).map((x) => x.code)).toContain('VIES_NUMBER_SHAPE');
    });

    it('refuses a malformed file by what is wrong with it', () => {
        expect(check(files)).toEqual([]);
        const swap = (kind: string, change: (text: string) => string) => {
            const changed = Buffer.from(change(files[kind].toString('latin1')), 'latin1');
            expect(changed.equals(files[kind])).toBe(false);
            return check({ ...files, [kind]: changed });
        };
        // UTF-8 in place of windows-1251.
        expect(check({ ...files, DEKLAR: Buffer.from(decodeCp1251(files.DEKLAR), 'utf8') })).toEqual(expect.arrayContaining([expect.stringMatching(/FILE_ENCODING|RECORD_LENGTH/)]));
        expect(swap('PRODAGBI', (s) => s.replace('\r\n', ' \r\n'))).toContain('RECORD_LENGTH');
        expect(swap('PRODAGBI', (s) => s.replace(/\r\n/g, '\n'))).toContain('FILE_LINE_ENDING');
        // A row gone: the declaration still counts it.
        expect(swap('POKUPKI', (s) => s.slice(s.indexOf('\r\n') + 2))).toContain('RECORD_COUNT');
        // One box a euro higher than its register.
        expect(swap('DEKLAR', (s) => s.replace('1380.00', '1381.00'))).toEqual(expect.arrayContaining(['BOX_MISMATCH']));
        expect(check({ DEKLAR: files.DEKLAR, PRODAGBI: files.PRODAGBI })).toContain('FILE_MISSING');
        expect(validateVatFiles(files as unknown as Parameters<typeof validateVatFiles>[0], { ...expected, periodCode: '2026-08' }).map((x) => x.code)).toContain('PERIOD_MISMATCH');
        expect(validateVatFiles(files as unknown as Parameters<typeof validateVatFiles>[0], { ...expected, vatNumber: 'BG200000603' }).map((x) => x.code)).toContain('FILER_NUMBER');
    });

    it('stops on a name windows-1251 cannot write, and never writes a stand-in for it', async () => {
        const e = await manual(book, typed('01', 'OUT_OUTSIDE_BG', '2026-09-11', 1_000, 0, { counterparty: { legalName: 'Zażółć Gęślą 東京', countryCode: 'CH' }, evidence: ['CONTRACT'] }));
        const bad = await t.generate(book, 'VAT_RETURN', '2026-09');
        expect(blockers(bad)).toEqual(['TEXT_NOT_ENCODABLE']);
        expect(bad.findings.find((f) => f.code === 'TEXT_NOT_ENCODABLE')?.subject).toContain(e.id);
        // No file, rather than one with a question mark in place of a name.
        expect(bad.files).toEqual([]);
        expect(await reasonOf(bytesOf(bad.id))).toBe('status-404');
        expect(await reasonOf(submitErpTaxPackage(await t.as('clerk'), bad.id, { expectedVersion: bad.version }))).toBe('ERP_TAX_PACKAGE_BLOCKED');
    });
});

describe('dates', () => {
    let book: TaxBook;
    beforeAll(async () => { book = await t.openTaxBook('DATES', '200000605', ['2025-12', ...Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, '0')}`)]); });

    it('reads December 2025 in leva, January 2026 in euro, and refuses a period no rules cover', async () => {
        const clerk = await t.as('clerk');
        const rules = async (periodCode: string) => getErpTaxRules(clerk, { bookId: book.bookId, periodCode });
        const [leva, euro] = [await t.generate(book, 'VAT_RETURN', '2025-12'), await t.generate(book, 'VAT_RETURN', '2026-01')];
        expect([leva.currency, euro.currency]).toEqual(['BGN', 'EUR']);
        for (const p of [leva, euro]) await withdrawErpTaxPackage(clerk, p.id, { expectedVersion: p.version, code: 'OTHER' });
        for (const outside of ['2025-11', '2028-01']) {
            expect(await reasonOf(rules(outside))).toBe('ERP_TAX_NO_RULES');
            expect(await reasonOf(t.generate(book, 'VAT_RETURN', outside))).toBe('ERP_TAX_NO_RULES');
        }
    });

    it('picks the rules in force in the period, not the ones in force when it is prepared', () => {
        const [current] = ERP_TAX_RULESETS;
        const earlier: ErpTaxRuleset = { ...current, version: 'TEST/1', periodsFrom: '2026-01', periodsTo: '2026-06' };
        const later: ErpTaxRuleset = { ...current, version: 'TEST/2', periodsFrom: '2026-07', periodsTo: '2026-12' };
        expect(['2025-12', '2026-06', '2026-07', '2027-01'].map((c) => rulesetForPeriod(c, [earlier, later])?.version ?? null)).toEqual([null, 'TEST/1', 'TEST/2', null]);
    });

    it('a levs return is not corrected in a euro month', async () => {
        await fileAccepted(book, 'VAT_RETURN', '2025-12', '2026-01-14', new Date('2026-01-05T09:00:00Z'), '22001-DATES-0');
        const late = await manual(book, typed('01', 'OUT_DOM_20', '2025-12-20', 1_000, 200));
        expect(late).toMatchObject({ entryStatus: 'HELD', holdCode: 'PERIOD_FILED', currency: 'BGN' });
        expect(await reasonOf(decideErpTaxEntry(await t.as('controller'), late.id, { expectedVersion: late.version, outcome: 'ACCEPT', correctionBasis: 'DISCOVERY_PERIOD', periodCode: '2026-01' })))
            .toBe('ERP_TAX_CORRECTION_CURRENCY');
        // Undecided, it would stop every later return, so it is declined here.
        await decideErpTaxEntry(await t.as('controller'), late.id, { expectedVersion: late.version, outcome: 'DECLINE' });
    });

    it('replaces a return until the last second of the last day in Sofia, and not one second later', async () => {
        const first = await fileAccepted(book, 'VAT_RETURN', '2026-10', '2026-11-16', new Date('2026-11-05T09:00:00Z'), '22001-DATES-1');
        const late = await manual(book, typed('01', 'OUT_DOM_20', '2026-10-20', 10_000, 2_000));
        expect(late.entryStatus).toBe('HELD');
        // 14 November 2026 is a Saturday, so the last day is Monday the 16th; Sofia is at UTC+2.
        const last = new Date('2026-11-16T21:59:59Z');
        const over = new Date('2026-11-16T22:00:00Z');
        const accept = { expectedVersion: late.version, outcome: 'ACCEPT' as const, correctionBasis: 'REPLACE_BEFORE_DEADLINE' as const };
        expect(await reasonOf(decideErpTaxEntry(await t.as('controller'), late.id, accept, over))).toBe('ERP_TAX_DEADLINE_PASSED');
        expect((await decideErpTaxEntry(await t.as('controller'), late.id, accept, last)).entryStatus).toBe('INCLUDED');
        const p = await t.generate(book, 'VAT_RETURN', '2026-10');
        expect(p).toMatchObject({ amendsPackageId: first.id, amendmentBasis: 'REPLACE_BEFORE_DEADLINE' });
        expect(p.boxes).toMatchObject({ '11': 10_000, '50': 2_000 });
        expect(await reasonOf(t.approve(p, over))).toBe('ERP_TAX_DEADLINE_PASSED');
        const now = await prisma.erpTaxPackage.findUniqueOrThrow({ where: { id: p.id } });
        const submitted = await submitErpTaxPackage(await t.as('clerk'), p.id, { expectedVersion: now.version }, last);
        expect(submitted.packageStatus).toBe('PENDING_APPROVAL');
    });

    it('a correction found after the deadline goes no further than the month it is found in', async () => {
        const late = await manual(book, typed('01', 'OUT_DOM_20', '2026-10-21', 10_000, 2_000));
        expect(late.entryStatus).toBe('HELD');
        const accept = (periodCode: string) => ({ expectedVersion: late.version, outcome: 'ACCEPT' as const, correctionBasis: 'DISCOVERY_PERIOD' as const, periodCode });
        const found = new Date('2026-11-30T22:00:00Z'); // 1 December in Sofia
        const justBefore = new Date('2026-11-30T21:59:59Z');
        const controller = await t.as('controller');
        expect(await reasonOf(decideErpTaxEntry(controller, late.id, accept('2026-10'), found))).toBe('ERP_TAX_DISCOVERY_PERIOD');
        expect(await reasonOf(decideErpTaxEntry(controller, late.id, accept('2026-12'), justBefore))).toBe('ERP_TAX_DISCOVERY_PERIOD');
        expect(await decideErpTaxEntry(controller, late.id, accept('2026-12'), found)).toMatchObject({ entryStatus: 'INCLUDED', periodCode: '2026-12' });
    });
});

describe('recovery', () => {
    it('withdraws a draft, corrects the mapping and regenerates, keeping every earlier file and answer', async () => {
        const book = await t.openTaxBook('RECOV', '200000606', ['2026-10', '2026-11']);
        const buyer = await t.customer('Шести купувач ООД', 'BG', '666666668');
        const october = await t.invoice(book, buyer, '2026-10-06', 20_000);
        await t.classify(book, 'SALES_DOCUMENT', october.id, 'OUT_DOM_20');
        const filed = await fileAccepted(book, 'VAT_RETURN', '2026-10', '2026-11-16', new Date('2026-11-05T09:00:00Z'), '22001-RECOV-1');
        const kept = await evidenceOf(filed.id);

        const sale = await t.invoice(book, buyer, '2026-11-06', 100_000);
        const wrong = await t.classify(book, 'SALES_DOCUMENT', sale.id, 'OUT_DOM_20', { subject: 'Грешен предмет' });
        const first = await t.generate(book, 'VAT_RETURN', '2026-11');
        const firstFiles = await bytesOf(first.id);
        await dropOpen(book, 'VAT_RETURN', '2026-11');
        // Nothing changed: the retry is the first attempt, byte for byte.
        const retry = await t.generate(book, 'VAT_RETURN', '2026-11');
        expect(retry.revision).toBe(2);
        expect(retry.files.map((f) => f.fileSha256)).toEqual(first.files.map((f) => f.fileSha256));
        expect([retry.manifestHash, retry.inputHash]).toEqual([first.manifestHash, first.inputHash]);
        expect(await bytesOf(retry.id)).toEqual(firstFiles);

        await dropOpen(book, 'VAT_RETURN', '2026-11');
        const right = await t.classify(book, 'SALES_DOCUMENT', sale.id, 'OUT_DOM_20', { subject: 'Верен предмет' });
        expect(right.supersedesEntryId).toBe(wrong.id);
        const recovered = await t.generate(book, 'VAT_RETURN', '2026-11');
        expect(recovered.boxes).toEqual(first.boxes);
        expect(recovered.files.find((f) => f.fileKind === 'PRODAGBI')?.fileSha256).not.toBe(first.files.find((f) => f.fileKind === 'PRODAGBI')?.fileSha256);
        expect((await t.approve(recovered)).packageStatus).toBe('APPROVED');
        expect(await bytesOf(first.id)).toEqual(firstFiles);
        expect(await evidenceOf(filed.id)).toEqual(kept);
        // An accepted return is only corrected through a reviewed correction.
        expect(await reasonOf(t.generate(book, 'VAT_RETURN', '2026-10'))).toBe('ERP_TAX_PERIOD_FILED');
        const redo = await decideErpTaxSource(await t.as('clerk'), {
            bookId: book.bookId, commandId: t.cmd(), sourceKind: 'SALES_DOCUMENT', sourceId: october.id, decision: 'INCLUDE', subject: 'Друг предмет', lines: [{ lineNo: 1, taxCode: 'OUT_DOM_20' }],
        });
        expect(redo).toMatchObject({ entryStatus: 'HELD', holdCode: 'PERIOD_FILED' });
        expect(await evidenceOf(filed.id)).toEqual(kept);
    });
});
