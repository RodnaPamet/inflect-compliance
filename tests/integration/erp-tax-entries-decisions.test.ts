/**
 * What a VAT decision refuses, blocks, holds and records (Inflect Business
 * P17): typed records, the self-charge protocol, voided and changed
 * documents, the period a document may be reported in, a second person's
 * answer, and each way a filed period is corrected. Against the real
 * database with row-level security live. Synthetic companies and numbers only.
 */
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { taxWorld, type TaxBook } from '../helpers/erp-tax-fixture';
import {
    decideErpTaxEntry, decideErpTaxSource, getErpTaxEntry, listErpTaxEntries, type ErpTaxEntryInput, type ErpTaxManualInput,
} from '@/app-layer/usecases/erp/tax-entries';
import { listErpTaxSources } from '@/app-layer/usecases/erp/tax-sources';
import { recordErpTaxProcessingDecision, recordErpTaxReceipt } from '@/app-layer/usecases/erp/tax-filings';
import { voidErpSalesDocument } from '@/app-layer/usecases/erp/sales-documents';
import { bindErpSource, createErpIssuerRoute } from '@/app-layer/usecases/erp/routing';
import { captureErpSupplierBill } from '@/app-layer/usecases/erp/supplier-bills';
import { addErpTaxRegistration, endErpTaxRegistration } from '@/app-layer/usecases/erp/master-records';

jest.mock('@/lib/storage/av-scan', () => {
    const actual = jest.requireActual('@/lib/storage/av-scan');
    return { ...actual, scanBuffer: async () => ({ status: 'CLEAN', engine: 'test', durationMs: 1 }) };
});

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erptaxe');
const t = taxWorld(prisma, w);

beforeAll(async () => { await w.setUp(); });
afterAll(async () => {
    await w.tearDown(t.tables());
    await prisma.$disconnect();
});

type Over = Partial<ErpTaxEntryInput>;
const GERMAN = { legalName: 'Buyer GmbH', countryCode: 'DE', vatNumber: 'DE123456788' };
let docNo = 0;

/** A typed record of a supply or a purchase ERP holds no document for. */
function typed(taxCode: string, day: string, baseMinor: number, vatMinor: number, over: Partial<ErpTaxManualInput> = {}, rest: Over = {}): Over {
    const sales = taxCode.startsWith('OUT');
    return {
        sourceId: undefined, lines: undefined, subject: 'Синтетична доставка', supportRef: `Memo ${++docNo}`,
        manual: {
            register: sales ? 'SALES' : 'PURCHASES', documentCode: '01', documentNumber: String(9_000_000 + ++docNo).padStart(10, '0'),
            documentDay: day, taxPointDay: day, counterparty: { legalName: 'Партньор ООД', countryCode: 'BG', vatNumber: 'BG123456789' },
            lines: [{ taxCode, baseMinor, vatMinor, deduction: sales ? null : 'FULL' }], ...over,
        },
        ...rest,
    };
}
const record = (book: TaxBook, over: Over) => t.classify(book, 'MANUAL', '', '', over);
const sale = (day: string, over: Partial<ErpTaxManualInput> = {}, rest: Over = {}) => typed('OUT_DOM_20', day, 10_000, 2_000, over, rest);

/** The refusal and the field it names, `resolved` when there was none. */
async function refusal(p: Promise<unknown>): Promise<string> {
    try {
        await p;
        return 'resolved';
    } catch (e) {
        const { reason, field } = (e as { details?: { reason?: string; field?: string } }).details ?? {};
        return field ? `${reason} ${field}` : String(reason);
    }
}
const stored = (id: string) => prisma.erpTaxEntry.findUniqueOrThrow({ where: { id } });
const entriesOf = (book: TaxBook) => prisma.erpTaxEntry.count({ where: { bookId: book.bookId } });

describe('typed records', () => {
    let book: TaxBook;
    beforeAll(async () => { book = await t.openTaxBook('TYPED', '200000801', ['2026-05', '2026-06', '2026-07']); });

    it('refuses a figure, a party or a reference it cannot keep, naming the field, and records nothing', async () => {
        const line = { taxCode: 'OUT_DOM_20', baseMinor: 10_000, vatMinor: 2_000, deduction: null };
        const party = { legalName: 'Партньор ООД', countryCode: 'BG', vatNumber: 'BG123456789' };
        const counterparty = (over: Partial<ErpTaxManualInput['counterparty']>) => sale('2026-06-10', { counterparty: { ...party, ...over } });
        const cases: [Over, string][] = [
            [{ ...sale('2026-06-10'), manual: undefined }, 'ERP_FIELD_INVALID documentDay'],
            [sale('2026-06-31'), 'ERP_FIELD_INVALID documentDay'],
            [sale('2026-06-10', { taxPointDay: '10.06.2026' }), 'ERP_FIELD_INVALID taxPointDay'],
            [sale('2026-06-10', { register: 'OTHER' as 'SALES' }), 'ERP_FIELD_INVALID register'],
            [sale('2026-06-10', { documentNumber: 'номер с интервал' }), 'ERP_FIELD_INVALID documentNumber'],
            [sale('2026-06-10', { lines: [] }), 'ERP_FIELD_INVALID lines'],
            [sale('2026-06-10', { lines: Array.from({ length: 51 }, () => line) }), 'ERP_FIELD_INVALID lines'],
            [sale('2026-06-10', { lines: [{ ...line, baseMinor: 100.5 }] }), 'ERP_FIELD_INVALID lines'],
            [sale('2026-06-10', { lines: [{ ...line, baseMinor: 2_000_000_001 }] }), 'ERP_FIELD_INVALID lines'],
            [counterparty({ legalName: '  ' }), 'ERP_FIELD_INVALID legalName'],
            [counterparty({ countryCode: 'bg' }), 'ERP_FIELD_INVALID countryCode'],
            [counterparty({ vatNumber: '123456789' }), 'ERP_FIELD_INVALID vatNumber'],
            [counterparty({ companyNumber: '12/34' }), 'ERP_FIELD_INVALID companyNumber'],
            [sale('2026-06-10', {}, { decision: 'UNSUPPORTED' }), 'ERP_FIELD_INVALID decision'],
            [sale('2026-06-10', {}, { subject: '发票' }), 'ERP_TAX_TEXT_NOT_ENCODABLE subject'],
            [sale('2026-06-10', {}, { supportRef: undefined }), 'ERP_FIELD_INVALID supportRef'],
            [sale('2026-06-10', {}, { supportRef: 'password: hunter' }), 'ERP_SECRET_REFUSED supportRef'],
            [sale('2026-06-10', {}, { evidenceCodes: ['HEARSAY'] }), 'ERP_FIELD_INVALID evidenceCodes'],
            [sale('2026-06-10', {}, { periodCode: '2026-6' }), 'ERP_FIELD_INVALID periodCode'],
        ];
        for (const [over, expected] of cases) expect(await refusal(record(book, over))).toBe(expected);
        expect(await entriesOf(book)).toBe(0);
    });

    it('names each line whose code does not fit, and needs rules for the period', async () => {
        const wrong = sale('2026-06-10', { lines: [
            { taxCode: 'OUT_DOM_20', baseMinor: 10_000, vatMinor: 2_000, deduction: null }, { taxCode: 'OUT_DOM_9', baseMinor: 10_000, vatMinor: 2_000, deduction: null },
        ] });
        await expect(record(book, wrong)).rejects.toMatchObject({
            details: { reason: 'ERP_TAX_CLASSIFICATION', problems: [{ lineNo: 2, problem: 'TAX_DOES_NOT_FOLLOW_RATE' }] },
        });
        expect(await refusal(record(book, sale('2025-11-10')))).toBe('ERP_TAX_NO_RULES');
        expect(await entriesOf(book)).toBe(0);
    });

    it('blocks a record that lacks its evidence or the VAT number its code stands on', async () => {
        const german = { counterparty: GERMAN };
        const noVat = { counterparty: { legalName: 'Частно лице', countryCode: 'BG', vatNumber: null, companyNumber: '12 3456' } };
        const importOf = (evidenceCodes?: string[]) => typed('IN_IMPORT_20', '2026-06-11', 50_000, 10_000, { documentCode: '07' }, { evidenceCodes });
        const cases: [Over, string | null][] = [
            [typed('OUT_ZERO_EXPORT', '2026-06-11', 30_000, 0), 'EVIDENCE_MISSING'],
            [importOf(['CONTRACT']), 'EVIDENCE_MISSING'],
            [importOf(['CUSTOMS_DECLARATION', 'NONE']), null],
            [typed('IN_DOM_20', '2026-06-11', 5_000, 1_000, noVat), 'SUPPLIER_VAT_NUMBER_MISSING'],
            [typed('OUT_EU_SERVICE', '2026-06-11', 7_000, 0, {}, { evidenceCodes: ['CONTRACT'] }), 'EU_VAT_NUMBER_MISSING'],
            [typed('OUT_EU_SERVICE', '2026-06-11', 7_000, 0, german, { evidenceCodes: ['CONTRACT'], numberProofRef: 'VIES 1' }), null],
            // The first thing missing is the one named.
            [typed('OUT_EU_SERVICE', '2026-06-11', 7_000, 0), 'EVIDENCE_MISSING'],
        ];
        for (const [over, blockCode] of cases) {
            const entry = await record(book, over);
            expect(entry).toMatchObject({ entryStatus: blockCode ? 'BLOCKED' : 'INCLUDED', blockCode, periodCode: '2026-06', originPeriodCode: '2026-06' });
        }
        const person = await prisma.erpTaxEntry.findFirstOrThrow({ where: { bookId: book.bookId, blockCode: 'SUPPLIER_VAT_NUMBER_MISSING' }, orderBy: { id: 'asc' } });
        expect(person.counterpartyJson).toEqual({ legalName: 'Частно лице', countryCode: 'BG', vatNumber: null, companyNumber: '123456' });
    });

    it('keeps output tax in its own period and lets an input move up to twelve months later', async () => {
        for (const [over, periodCode] of [
            [sale('2026-06-12'), '2026-07'], [sale('2026-06-12'), '2026-05'],
            [typed('IN_DOM_20', '2026-06-12', 5_000, 1_000), '2026-05'],
            [typed('IN_DOM_20', '2026-06-12', 5_000, 1_000, { documentCode: '03' }), '2026-07'],
        ] as [Over, string][]) {
            expect(await refusal(record(book, { ...over, periodCode }))).toBe('ERP_TAX_PERIOD_NOT_ALLOWED');
        }
        // A purchase belongs to its tax point's month, not its paper's.
        const claimed = await record(book, { ...typed('IN_DOM_20', '2026-06-12', 5_000, 1_000, { taxPointDay: '2026-05-31' }), periodCode: '2026-07' });
        expect(claimed).toMatchObject({ entryStatus: 'INCLUDED', originPeriodCode: '2026-05', periodCode: '2026-07' });
    });

    it('replaces a record in place, replays the same decision and leaves one out only with a second person', async () => {
        const input = { bookId: book.bookId, commandId: t.cmd(), sourceKind: 'MANUAL', decision: 'INCLUDE', ...sale('2026-06-20', {}, { subject: '' }) } as ErpTaxEntryInput;
        const clerk = await t.as('clerk');
        const first = await decideErpTaxSource(clerk, input);
        expect(first).toMatchObject({ replayed: false, subject: 'Стоки и услуги', entryStatus: 'INCLUDED' });
        expect(await decideErpTaxSource(clerk, input)).toMatchObject({ id: first.id, replayed: true });
        expect(await refusal(decideErpTaxSource(clerk, { ...input, subject: 'Друго' }))).toBe('ERP_COMMAND_REUSED');

        const again = { ...input, sourceId: first.sourceId, commandId: t.cmd() };
        expect(await decideErpTaxSource(clerk, again)).toMatchObject({ id: first.id, version: 1, replayed: true });
        const longSubject = { ...again, commandId: t.cmd(), subject: 'Дълго описание на извършена доставка на услуги' };
        const longer = await decideErpTaxSource(clerk, longSubject);
        expect(longer).toMatchObject({ replayed: false, supersedesEntryId: first.id, sourceId: first.sourceId });
        expect(longer.subject).toBe('Дълго описание на извършена до');
        expect(await stored(first.id)).toMatchObject({ entryStatus: 'SUPERSEDED', version: 2 });
        // The same record decided again is the decision that stands, whatever the command.
        expect(await decideErpTaxSource(clerk, { ...longSubject, commandId: t.cmd() })).toMatchObject({ id: longer.id, replayed: true });
        expect(await reasonOf(record(book, sale('2026-06-20', {}, { sourceId: `m-${'0'.repeat(24)}` })))).toBe('status-404');

        const out: Over = { sourceId: first.sourceId, lines: undefined, decision: 'EXCLUDE', exclusionCode: 'DUPLICATE', supportRef: 'Memo dup' };
        expect(await refusal(record(book, { ...out, exclusionCode: 'BECAUSE' }))).toBe('ERP_FIELD_INVALID exclusionCode');
        const held = await record(book, out);
        expect(held).toMatchObject({ entryStatus: 'HELD', holdCode: 'EXCLUSION_REVIEW', exclusionCode: 'DUPLICATE', lines: [], documentNumber: longer.documentNumber });
        expect((await stored(longer.id)).entryStatus).toBe('INCLUDED');
        expect(await refusal(record(book, { ...out, exclusionCode: 'OUTSIDE_SCOPE' }))).toBe('ERP_TAX_ENTRY_HELD');

        const controller = await t.as('controller');
        expect(await refusal(decideErpTaxEntry(controller, held.id, { expectedVersion: 7, outcome: 'ACCEPT' }))).toBe('ERP_STALE_VERSION');
        const decided = await decideErpTaxEntry(controller, held.id, { expectedVersion: 1, outcome: 'ACCEPT' });
        expect(decided).toMatchObject({ entryStatus: 'EXCLUDED', correctionBasis: null, decidedByUserId: w.user.controller, replayed: false });
        expect((await stored(longer.id)).entryStatus).toBe('SUPERSEDED');
        // The same answer again is the same answer; another answer, or another person's, is too late.
        expect(await decideErpTaxEntry(controller, held.id, { expectedVersion: 1, outcome: 'ACCEPT' })).toMatchObject({ id: held.id, version: decided.version, replayed: true });
        expect(await refusal(decideErpTaxEntry(controller, held.id, { expectedVersion: 1, outcome: 'DECLINE' }))).toBe('ERP_TAX_ENTRY_DECIDED');
        expect(await refusal(decideErpTaxEntry(await t.as('owner'), held.id, { expectedVersion: 1, outcome: 'ACCEPT' }))).toBe('ERP_TAX_ENTRY_DECIDED');
    });

    it('declining a record leaves the decision before it standing, and replays', async () => {
        const kept = await record(book, sale('2026-06-21'));
        const held = await record(book, { sourceId: kept.sourceId, lines: undefined, decision: 'EXCLUDE', exclusionCode: 'NOT_A_SUPPLY', supportRef: 'Memo no' });
        const controller = await t.as('controller');
        const no = { expectedVersion: held.version, outcome: 'DECLINE' as const };
        expect(await decideErpTaxEntry(controller, held.id, no)).toMatchObject({ entryStatus: 'SUPERSEDED', replayed: false });
        expect(await decideErpTaxEntry(controller, held.id, no)).toMatchObject({ entryStatus: 'SUPERSEDED', replayed: true });
        expect((await stored(kept.id)).entryStatus).toBe('INCLUDED');
        expect((await getErpTaxEntry(controller, kept.id)).history.map((e) => e.id)).toEqual([held.id]);
    });

    it('lists by period and status a page at a time, and answers 404 for what is not there', async () => {
        const reader = await t.as('reader');
        const seen: string[] = [];
        let cursor: string | undefined;
        for (let page = 0; page < 20; page++) {
            const list = await listErpTaxEntries(reader, { bookId: book.bookId, periodCode: '2026-06', status: 'BLOCKED', limit: 2, cursor });
            expect(list.rows.length).toBeLessThanOrEqual(2);
            seen.push(...list.rows.map((r) => r.id));
            if (!list.nextCursor) break;
            cursor = list.nextCursor;
        }
        const blocked = await prisma.erpTaxEntry.findMany({ where: { bookId: book.bookId, entryStatus: 'BLOCKED' }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true } });
        expect(blocked).toHaveLength(5);
        expect(seen).toEqual(blocked.map((r) => r.id));
        expect((await listErpTaxEntries(reader, { bookId: book.bookId, limit: 100 })).rows).toHaveLength(await entriesOf(book));
        expect(await refusal(listErpTaxEntries(reader, { bookId: book.bookId, status: 'LOST' }))).toBe('ERP_FIELD_INVALID status');
        expect(await refusal(listErpTaxEntries(reader, { bookId: book.bookId, periodCode: 'юни' }))).toBe('ERP_FIELD_INVALID periodCode');
        const unknown = randomUUID().replace(/-/g, '').slice(0, 24);
        for (const id of ['', unknown]) {
            expect(await reasonOf(getErpTaxEntry(reader, id))).toBe('status-404');
            expect(await reasonOf(listErpTaxEntries(reader, { bookId: id }))).toBe('status-404');
            for (const kind of ['SALES_DOCUMENT', 'SUPPLIER_BILL'] as const) expect(await reasonOf(t.classify(book, kind, id, 'OUT_DOM_20'))).toBe('status-404');
        }
    });
});

describe('documents of the book', () => {
    let book: TaxBook;
    beforeAll(async () => { book = await t.openTaxBook('DOCS', '200000802', ['2026-06', '2026-07', '2026-08']); });
    const rowsOf = async (periodCode: string) => (await listErpTaxSources(await t.as('clerk'), { bookId: book.bookId, periodCode }));

    it('reports a self-charged purchase under its protocol, in the protocol tax point\'s month', async () => {
        const id = (await t.bill(book, await t.supplier('Lieferant GmbH', 'DE', '123456788'), 'RE-77', '2026-06-10', 100_000, 0)).id;
        const rc = (over: Over) => t.classify(book, 'SUPPLIER_BILL', id, 'IN_EU_GOODS_RC', over);
        const protocol: Over = { protocolDay: '2026-07-03', protocolNumber: '42' };
        expect(await refusal(rc({}))).toBe('ERP_FIELD_INVALID protocolDay');
        expect(await refusal(rc({ ...protocol, protocolDay: '2026-06-09' }))).toBe('ERP_FIELD_INVALID protocolDay');
        expect(await refusal(rc({ ...protocol, taxPointDay: 'юли' }))).toBe('ERP_FIELD_INVALID taxPointDay');
        for (const protocolNumber of [undefined, 'A-1', '12345678901']) expect(await refusal(rc({ ...protocol, protocolNumber }))).toBe('ERP_FIELD_INVALID protocolNumber');
        expect(await refusal(rc({ ...protocol, lines: [] }))).toBe('ERP_FIELD_INVALID lines');
        expect(await refusal(rc({ ...protocol, lines: [{ lineNo: 1, taxCode: 'IN_EU_GOODS_RC', deduction: null }] }))).toBe('ERP_TAX_CLASSIFICATION');

        const june = await rc(protocol);
        expect(june).toMatchObject({ entryStatus: 'INCLUDED', documentCode: '09', documentNumber: '0000000042', supportRef: '0000000042', evidenceCodes: ['PROTOCOL'], periodCode: '2026-06' });
        expect(june.lines).toEqual([{ taxCode: 'IN_EU_GOODS_RC', baseMinor: 100_000, vatMinor: 20_000, deduction: 'FULL' }]);
        const july = await rc({ ...protocol, taxPointDay: '2026-07-01', periodCode: '2026-07', supportRef: 'CMR 5', evidenceCodes: ['TRANSPORT'] });
        expect(july).toMatchObject({
            supersedesEntryId: june.id, originPeriodCode: '2026-07', periodCode: '2026-07', documentDay: '2026-07-03', taxPointDay: '2026-07-01',
            supportRef: 'CMR 5', evidenceCodes: ['PROTOCOL', 'TRANSPORT'],
        });
        // A protocol is not a tax credit to spread over the next months.
        expect(await refusal(rc({ ...protocol, periodCode: '2026-07' }))).toBe('ERP_TAX_PERIOD_NOT_ALLOWED');
    });

    it('reads each party by the registration it held on the day', async () => {
        const greek = await t.bill(book, await t.supplier('Hellas Parts AE', 'GR', '123456783'), 'GR-9', '2026-06-11', 40_000, 0);
        const person = await t.invoice(book, await t.customer('Частен купувач', 'BG', null), '2026-06-12', 10_000);
        const clerk = await t.as('clerk');
        const supplierId = await t.supplier('Бивш регистриран ООД', 'BG', '333333334');
        const { registration } = await addErpTaxRegistration(clerk, { supplierId }, { registrationKind: 'COMPANY', countryCode: 'BG', registrationNumber: '333333334', validFrom: '2025-01-01' });
        const vat = await prisma.erpTaxRegistration.findFirstOrThrow({ where: { supplierId, registrationKind: 'VAT' }, orderBy: { id: 'asc' } });
        await endErpTaxRegistration(clerk, vat.id, '2026-06-15');
        const before = await t.bill(book, supplierId, '0000000101', '2026-06-15', 5_000);
        const after = await t.bill(book, supplierId, '0000000102', '2026-06-16', 5_000);
        const { rows } = await rowsOf('2026-06');
        const party = (id: string) => rows.find((r) => r.sourceId === id)?.counterparty;
        expect(party(greek.id)?.vatNumber).toBe('EL123456783');
        expect(party(person.id)).toMatchObject({ legalName: 'Частен купувач', vatNumber: null, companyNumber: null });
        expect(party(before.id)).toMatchObject({ vatNumber: 'BG333333334', companyNumber: registration.registrationNumber });
        expect(party(after.id)).toMatchObject({ vatNumber: null, companyNumber: registration.registrationNumber });
        expect(await t.classify(book, 'SUPPLIER_BILL', before.id, 'IN_DOM_20')).toMatchObject({ entryStatus: 'INCLUDED', blockCode: null });
        expect(await t.classify(book, 'SUPPLIER_BILL', after.id, 'IN_DOM_20')).toMatchObject({ entryStatus: 'BLOCKED', blockCode: 'SUPPLIER_VAT_NUMBER_MISSING' });
    });

    it('lists a voided number at zero whatever its lines were, and asks again when a decided document is voided', async () => {
        const buyer = await t.customer('Купувач ООД', 'BG', '987654321');
        const undecided = await t.invoice(book, buyer, '2026-07-10', 10_000, 2000, { post: false });
        const decided = await t.invoice(book, buyer, '2026-07-11', 20_000, 2000, { post: false });
        const first = await t.classify(book, 'SALES_DOCUMENT', decided.id, 'OUT_DOM_20');
        const clerk = await t.as('clerk');
        for (const doc of [undecided, decided]) {
            expect((await voidErpSalesDocument(clerk, doc.id, { expectedVersion: doc.version, voidCode: 'ISSUED_IN_ERROR' })).status).toBe('VOIDED');
        }
        const why = async () => Object.fromEntries((await rowsOf('2026-07')).rows.map((r) => [r.sourceId, r.unresolved]));
        expect(await why()).toEqual({ [undecided.id]: 'NO_DECISION', [decided.id]: 'SOURCE_CHANGED' });

        const leaveOut: Over = { decision: 'EXCLUDE', exclusionCode: 'NOT_A_SUPPLY', supportRef: 'Memo void' };
        expect(await refusal(t.classify(book, 'SALES_DOCUMENT', decided.id, 'OUT_DOM_20', leaveOut))).toBe('ERP_TAX_VOIDED_IS_LISTED');
        for (const doc of [undecided, decided]) {
            const entry = await t.classify(book, 'SALES_DOCUMENT', doc.id, 'OUT_DOM_20');
            expect(entry.lines).toEqual([{ taxCode: 'OUT_VOIDED', baseMinor: 0, vatMinor: 0, deduction: null }]);
            expect(entry).toMatchObject({ entryStatus: 'INCLUDED', documentNumber: doc.documentNumber });
        }
        expect((await stored(first.id)).entryStatus).toBe('SUPERSEDED');
        expect(await why()).toEqual({ [undecided.id]: null, [decided.id]: null });
    });

    it('counts each document once by the decision about it, and names what stands outside the return', async () => {
        const buyer = await t.customer('Втори купувач ООД', 'BG', '222222226');
        const [included, blocked, held, open] = [
            await t.invoice(book, buyer, '2026-08-03', 10_000), await t.invoice(book, buyer, '2026-08-04', 10_000),
            await t.invoice(book, buyer, '2026-08-05', 10_000), await t.invoice(book, buyer, '2026-08-06', 10_000),
        ];
        await t.classify(book, 'SALES_DOCUMENT', included.id, 'OUT_DOM_20');
        const stop: Over = { decision: 'UNSUPPORTED', unsupportedCode: 'MARGIN_SCHEME' };
        expect(await refusal(t.classify(book, 'SALES_DOCUMENT', blocked.id, '', { ...stop, unsupportedCode: 'ODD' }))).toBe('ERP_FIELD_INVALID unsupportedCode');
        const refused = await t.classify(book, 'SALES_DOCUMENT', blocked.id, '', stop);
        expect(refused).toMatchObject({ entryStatus: 'BLOCKED', blockCode: 'MARGIN_SCHEME' });
        const waiting = await t.classify(book, 'SALES_DOCUMENT', held.id, '', { decision: 'EXCLUDE', exclusionCode: 'REPORTED_ELSEWHERE', supportRef: 'Memo 8' });
        const list = await rowsOf('2026-08');
        expect(list.counts).toEqual({ total: 4, unresolved: 2, included: 1, excluded: 0, blocked: 1, held: 1 });
        const row = (id: string) => list.rows.find((r) => r.sourceId === id);
        expect(row(held.id)).toMatchObject({ entry: null, heldEntryId: waiting.id, unresolved: 'NO_DECISION' });
        expect(row(open.id)).toMatchObject({ entry: null, heldEntryId: null, suggestions: ['OUT_DOM_20'] });
        await decideErpTaxEntry(await t.as('controller'), waiting.id, { expectedVersion: 1, outcome: 'ACCEPT' });
        expect((await rowsOf('2026-08')).counts).toEqual({ total: 4, unresolved: 1, included: 1, excluded: 1, blocked: 1, held: 0 });

        const owner = await t.as('owner');
        await createErpIssuerRoute(owner, book.bookId, { issuer: 'EXTERNAL_HANDOFF', effectiveFrom: '2026-08-20' });
        const clerk = await t.as('clerk');
        const elsewhere = await bindErpSource(clerk, {
            bookId: book.bookId, eventId: `evt-${randomUUID()}`, sourceKind: 'NATIVE_ORDER', sourceRef: 'SO-OUT-1', sourceRevision: 1, contractVersion: 'erp-source/1',
            documentDay: '2026-08-21', currency: 'EUR', lines: [{ label: 'Услуга', netMinor: 10_000, vatRateBp: 2000 }],
        });
        // A buyer abroad: ERP holds the sale and gives it no number.
        const heldSale = await t.invoice(book, await t.customer('Käufer GmbH', 'DE', null), '2026-08-19', 40_000, 0, { post: false });
        expect(heldSale).toMatchObject({ status: 'HELD', documentNumber: null });
        const captured = await captureErpSupplierBill(clerk, {
            bookId: book.bookId, supplierId: await t.supplier('Четвърти доставчик ООД', 'BG', '444444442'), commandId: t.cmd(), mimeType: 'text/plain', bytes: Buffer.from(`NUMBER: 9 @9900\n${randomUUID()}`, 'utf8'),
        });
        expect(await reasonOf(t.classify(book, 'SUPPLIER_BILL', captured.bill.id, 'IN_DOM_20'))).toBe('status-404');
        expect(await reasonOf(t.classify(book, 'SALES_DOCUMENT', heldSale.id, 'OUT_DOM_20'))).toBe('status-404');
        const draft = await t.generate(book, 'VAT_RETURN', '2026-08');
        // The document nobody decided and the one the rules do not cover hold the return; a sale issued elsewhere does not.
        const about = (severity: string) => draft.findings.filter((f) => f.severity === severity).map((f) => `${f.code} ${f.subject}`);
        expect(about('BLOCKER')).toEqual(expect.arrayContaining([`UNRESOLVED_SOURCE ${open.id}`, `ENTRY_BLOCKED ${refused.id}`]));
        expect(about('WARNING')).toEqual(expect.arrayContaining([`SALE_ISSUED_ELSEWHERE ${elsewhere.id}`, `SALE_HELD ${heldSale.id}`]));
        expect(draft.findings.some((f) => f.severity === 'BLOCKER' && [elsewhere.id, heldSale.id].includes(f.subject ?? ''))).toBe(false);
    });
});

describe('correcting a filed period', () => {
    let book: TaxBook;
    let buyer = '';
    let reported: Awaited<ReturnType<typeof record>>;
    let pkg: { id: string; version: number };
    beforeAll(async () => {
        book = await t.openTaxBook('FILED', '200000803', ['2026-11', '2026-12']);
        buyer = await t.customer('Пети купувач ООД', 'BG', '555555550');
        reported = await record(book, sale('2026-11-05'));
        pkg = await t.approved(book, 'VAT_RETURN', '2026-11');
    });
    const accept = async (entry: { id: string; version: number }, correctionBasis?: string, periodCode?: string, now?: Date) =>
        decideErpTaxEntry(await t.as('controller'), entry.id, { expectedVersion: entry.version, outcome: 'ACCEPT', correctionBasis, periodCode }, now);

    it('moves only a document the return missed, and only to a later period that has begun', async () => {
        const missed = await record(book, sale('2026-11-06'));
        expect(missed).toMatchObject({ entryStatus: 'HELD', holdCode: 'PERIOD_FILED', periodCode: '2026-11' });
        expect(await refusal(accept(missed))).toBe('ERP_FIELD_INVALID correctionBasis');
        const december = new Date('2026-12-31T21:30:00Z');
        for (const target of ['2026-10', '2026-11', '2027-01']) expect(await refusal(accept(missed, 'DISCOVERY_PERIOD', target, december))).toBe('ERP_TAX_DISCOVERY_PERIOD');
        expect(await refusal(accept(missed, 'DISCOVERY_PERIOD'))).toBe('ERP_FIELD_INVALID periodCode');
        expect(await stored(missed.id)).toMatchObject({ entryStatus: 'HELD', version: 1, decidedByUserId: null });
        expect(await accept(missed, 'DISCOVERY_PERIOD', '2026-12')).toMatchObject({ entryStatus: 'INCLUDED', originPeriodCode: '2026-11', periodCode: '2026-12', correctionBasis: 'DISCOVERY_PERIOD' });
    });

    it('never takes a reported document out of its period, nor a left-out one, by moving it', async () => {
        const changed = await record(book, { ...sale('2026-11-05', { lines: [{ taxCode: 'OUT_DOM_20', baseMinor: 9_000, vatMinor: 1_800, deduction: null }] }), sourceId: reported.sourceId });
        expect(changed).toMatchObject({ entryStatus: 'HELD', holdCode: 'PERIOD_FILED', supersedesEntryId: reported.id });
        expect(await refusal(accept(changed, 'DISCOVERY_PERIOD', '2026-12'))).toBe('ERP_TAX_ALREADY_REPORTED');
        const doc = await t.invoice(book, buyer, '2026-11-20', 10_000);
        const leftOut = await t.classify(book, 'SALES_DOCUMENT', doc.id, '', { decision: 'EXCLUDE', exclusionCode: 'OUTSIDE_SCOPE', supportRef: 'Memo out' });
        expect(leftOut).toMatchObject({ entryStatus: 'HELD', holdCode: 'PERIOD_FILED', exclusionCode: 'OUTSIDE_SCOPE' });
        expect(await refusal(accept(leftOut, 'DISCOVERY_PERIOD', '2026-12'))).toBe('ERP_TAX_ALREADY_REPORTED');
        expect((await listErpTaxSources(await t.as('clerk'), { bookId: book.bookId, periodCode: '2026-12' })).rows).toEqual([expect.objectContaining({ sourceId: doc.id, heldEntryId: leftOut.id })]);

        // The answer follows where the period's package stands.
        const inTime = new Date('2026-12-10T09:00:00Z');
        for (const basis of ['REPLACE_BEFORE_DEADLINE', 'WRITTEN_NOTICE']) expect(await refusal(accept(changed, basis, undefined, inTime))).toBe('ERP_TAX_PACKAGE_WITHDRAW_FIRST');
        await t.handOff(book, 'VAT_RETURN', '2026-11', '2026-12-14');
        const owner = await t.as('owner');
        const at = new Date().toISOString();
        const received = await recordErpTaxReceipt(owner, pkg.id, { expectedVersion: pkg.version, incomingNumber: '22001-DEC-1', receivedAt: at, acquisition: 'PORTAL', commandId: t.cmd() });
        expect(await refusal(accept(changed, 'WRITTEN_NOTICE'))).toBe('ERP_TAX_PACKAGE_UNDECIDED');
        await recordErpTaxProcessingDecision(owner, pkg.id, { expectedVersion: received.version, outcome: 'ACCEPTED', decidedAt: at, acquisition: 'PORTAL', commandId: t.cmd() });

        // 14 December is the last day in Sofia, where it is already the 15th at 22:30 UTC.
        expect(await refusal(accept(changed, 'REPLACE_BEFORE_DEADLINE', undefined, new Date('2026-12-14T22:30:00Z')))).toBe('ERP_TAX_DEADLINE_PASSED');
        expect((await stored(reported.id)).entryStatus).toBe('INCLUDED');
        expect(await accept(changed, 'REPLACE_BEFORE_DEADLINE', undefined, new Date('2026-12-14T21:30:00Z'))).toMatchObject({ entryStatus: 'INCLUDED', periodCode: '2026-11', correctionBasis: 'REPLACE_BEFORE_DEADLINE' });
        expect((await stored(reported.id)).entryStatus).toBe('SUPERSEDED');
        expect(await accept(leftOut, 'WRITTEN_NOTICE')).toMatchObject({ entryStatus: 'EXCLUDED', periodCode: '2026-11', correctionBasis: 'WRITTEN_NOTICE' });
    });

    it('accepts neither a case the rules do not cover nor a document that changed while it waited', async () => {
        const doc = await t.invoice(book, buyer, '2026-11-21', 10_000, 2000, { post: false });
        const stopped = await t.classify(book, 'SALES_DOCUMENT', doc.id, '', { decision: 'UNSUPPORTED', unsupportedCode: 'OTHER' });
        expect(stopped).toMatchObject({ entryStatus: 'HELD', holdCode: 'PERIOD_FILED', blockCode: 'OTHER' });
        await expect(accept(stopped, 'WRITTEN_NOTICE')).rejects.toMatchObject({ details: { reason: 'ERP_TAX_ENTRY_BLOCKED', blockCode: 'OTHER' } });
        const controller = await t.as('controller');
        await decideErpTaxEntry(controller, stopped.id, { expectedVersion: 1, outcome: 'DECLINE' });
        expect(await refusal(accept(stopped, 'WRITTEN_NOTICE'))).toBe('ERP_TAX_ENTRY_DECIDED');

        const waiting = await t.classify(book, 'SALES_DOCUMENT', doc.id, 'OUT_DOM_20');
        // No return reports it yet, so it can still be voided.
        await voidErpSalesDocument(await t.as('clerk'), doc.id, { expectedVersion: doc.version, voidCode: 'DUPLICATE' });
        expect(await refusal(accept(waiting, 'WRITTEN_NOTICE'))).toBe('ERP_TAX_SOURCE_CHANGED');
        expect(await stored(waiting.id)).toMatchObject({ entryStatus: 'HELD', version: 1 });
    });

    it('does not carry a December 2025 correction in leva into a 2026 return in euro', async () => {
        const leva = await t.openTaxBook('LEVA', '200000804', ['2025-12', '2026-01', '2026-02']);
        await record(leva, sale('2025-12-10'));
        await t.approved(leva, 'VAT_RETURN', '2025-12');
        const missed = await record(leva, typed('IN_DOM_20', '2025-12-11', 5_000, 1_000));
        expect(missed).toMatchObject({ entryStatus: 'HELD', currency: 'BGN' });
        expect(await refusal(accept(missed, 'DISCOVERY_PERIOD', '2026-02'))).toBe('ERP_TAX_CORRECTION_CURRENCY');
        expect(await stored(missed.id)).toMatchObject({ entryStatus: 'HELD', periodCode: '2025-12' });
    });
});
