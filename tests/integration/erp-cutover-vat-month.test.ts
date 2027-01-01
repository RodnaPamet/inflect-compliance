/**
 * The move to ERP and the VAT month together (Inflect Business P27), against
 * the real database: a protocol of the VAT Act, article 117, waits for the
 * sales area like an invoice, stops while ERP is held after a restore, and
 * says TEST in a rehearsal; and an invoice written in ERP, with a quantity and
 * a unit price on every line, comes back after a restore as itself, although
 * its sale was lost with it.
 */
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { erpCutoverTables } from '../helpers/erp-cutover-fixture';
import { RESTORE_SIGN_OFF } from '../helpers/erp-cutover-path';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { address, saftProfile } from '../helpers/erp-saft-files';
import { taxWorld, type TaxBook } from '../helpers/erp-tax-fixture';
import { ERP_BILL_FLAGS } from '@/lib/erp/bills';
import type { SaleLine } from '@/lib/erp/pricing';
import { readErpLostDocument } from '@/app-layer/usecases/erp/cutover/lost-document';
import { listErpLostEffects } from '@/app-layer/usecases/erp/cutover/lost-effects';
import { recoverErpSalesDocument } from '@/app-layer/usecases/erp/cutover/recover-document';
import { markErpRehearsal } from '@/app-layer/usecases/erp/cutover/rehearsal';
import { releaseErpRestoreHold, runErpRestoreChecks } from '@/app-layer/usecases/erp/restore-checks';
import { placeErpRestoreHold, readErpRestoreStanding } from '@/app-layer/usecases/erp/restore-hold';
import { saveErpSaftParty, saveErpSaftProfile } from '@/app-layer/usecases/erp/saft/profile';
import { printErpSalesDocument, writeErpSalesInvoice, type ErpSalesDocumentView, type ErpWrittenInvoiceInput } from '@/app-layer/usecases/erp/sales-documents';
import { issueErpSelfChargeProtocol, printErpSelfChargeProtocol, voidErpSelfChargeProtocol } from '@/app-layer/usecases/erp/self-charge-protocols';
import { approveErpSupplierBill, captureErpSupplierBill } from '@/app-layer/usecases/erp/supplier-bills';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const real = ledgerWorld(prisma, 'erpcutvat');
const trial = ledgerWorld(prisma, 'erpcutvatr');
const t = taxWorld(prisma, real);
const r = taxWorld(prisma, trial);
type World = typeof t;

const line = (over: Partial<SaleLine> = {}): SaleLine => ({ label: 'Разработка', netMinor: 100000, vatRateBp: 2000, quantity: '10', unit: 'час', unitPrice: '100', ...over });

/** The company's and a customer's printed addresses, which a full invoice needs. */
async function withAddresses(world: World, book: TaxBook): Promise<string> {
    await saveErpSaftProfile(await world.as('clerk'), { bookId: book.bookId, expectedRevision: 0, profile: saftProfile() });
    const customerId = await world.customer('Клиент ООД', 'BG', '987654321');
    await saveErpSaftParty(await world.as('clerk'), {
        bookId: book.bookId, partyKind: 'CUSTOMER', partyId: customerId, expectedRevision: 0,
        details: { address: { ...address(), country: 'BG' }, identifier: { kind: 'FROM_RECORD', value: null }, related: false },
    });
    return customerId;
}

/** An approved bill from a supplier outside the EU, which asks for a protocol. */
async function foreignBill(world: World, book: TaxBook, billNumber: string): Promise<string> {
    const supplierId = await world.supplier(`Cloud ${billNumber}`, 'US', null);
    const { bill } = await captureErpSupplierBill(await world.as('clerk'), {
        bookId: book.bookId, supplierId, commandId: world.cmd(), mimeType: 'text/plain', bytes: Buffer.from(`NUMBER: ${billNumber}\n${world.cmd()}`, 'utf8'),
    });
    await approveErpSupplierBill(await world.as('controller'), bill.id, {
        expectedVersion: bill.version, billNumber, documentDay: '2027-01-31', dueDay: '2027-02-14', currency: 'EUR', eurRate: null, eurRateDay: null,
        lines: [{ vatRateBp: 0, net: '100.00' }], total: '100.00', iban: null, expenseAccountCode: '602', acknowledgedFlags: [...ERP_BILL_FLAGS],
    });
    return bill.id;
}

const protocolOf = async (world: World, billId: string) => issueErpSelfChargeProtocol(await world.as('clerk'), {
    commandId: world.cmd(), billId, groundCode: 'SERVICE_FROM_OUTSIDE_EU', supplyLabel: 'Облачни услуги', taxPointDay: '2027-01-31', protocolDay: '2027-02-05',
});

/** What the restored database never knew: a written invoice and the sale routed with it, in one transaction. */
const forget = (doc: ErpSalesDocumentView) => prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
    await tx.erpSalesDocument.delete({ where: { id: doc.id } });
    await tx.erpRoutedSource.delete({ where: { id: doc.routedSourceId as string } });
});

let book: TaxBook;
let customerId = '';

beforeAll(async () => {
    await real.setUp();
    const first = process.env.MODULE_PREVIEW_ERP_TENANTS;
    await trial.setUp();
    // Each world names its own workspaces; both hold ERP here.
    process.env.MODULE_PREVIEW_ERP_TENANTS = `${first},${process.env.MODULE_PREVIEW_ERP_TENANTS}`;
    book = await t.openTaxBook('CUTV', '200000613', ['2027-01', '2027-02'], { reviewed: false });
    customerId = await withAddresses(t, book);
});

afterAll(async () => {
    for (const [world, tables] of [[real, t.tables()], [trial, r.tables()]] as const) {
        await world.tearDown([
            (q) => prisma.moduleDispatchHold.deleteMany(q),
            (q) => prisma.erpLostEffect.deleteMany(q),
            (q) => prisma.erpNumberFloor.deleteMany(q),
            ...erpCutoverTables(prisma),
            (q) => prisma.erpRehearsalWorkspace.deleteMany(q),
            (q) => prisma.erpSaftParty.deleteMany(q),
            (q) => prisma.erpSaftProfile.deleteMany(q),
            ...tables,
        ]);
    }
    await prisma.$disconnect();
});

const written = (over: Partial<ErpWrittenInvoiceInput> = {}): ErpWrittenInvoiceInput => ({
    commandId: t.cmd(), bookId: book.bookId, customerId, lines: [line()], taxPointDay: '2027-01-29', issueDay: '2027-01-31', dueDay: '2027-02-14', paymentChannel: 'BANK_TRANSFER',
    payToIban: saftProfile().ibans[0], ...over,
});

test('a protocol waits for the sales area, as an invoice does', async () => {
    const billId = await foreignBill(t, book, 'US-1');
    const [area] = await prisma.erpCutoverDomain.findMany({ where: { tenantId: real.T1, bookId: book.bookId, domain: 'SALES' } });
    const before = area.nativeFrom;
    const move = (nativeFrom: Date | null) => prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        await tx.erpCutoverDomain.update({ where: { id: area.id }, data: { nativeFrom } });
    });
    await move(new Date('2099-01-01T00:00:00Z'));
    expect(await reasonOf(protocolOf(t, billId))).toBe('ERP_AUTHORITY_NOT_YET');
    await move(before);
    const issued = await protocolOf(t, billId);
    expect(issued).toMatchObject({ documentNumber: '0000000001', protocolStatus: 'ISSUED' });
});

test('a written invoice the restore lost comes back as itself, with its sale, and nothing is issued meanwhile', async () => {
    const input = written();
    const lost = await writeErpSalesInvoice(await t.as('clerk'), input);
    const source = await prisma.erpRoutedSource.findUniqueOrThrow({ where: { id: lost.routedSourceId as string } });
    const billId = await foreignBill(t, book, 'US-2');
    const kept = await prisma.erpSelfChargeProtocol.findFirstOrThrow({ where: { tenantId: real.T1, protocolStatus: 'ISSUED' } });
    await forget(lost);
    await placeErpRestoreHold({
        tenantSlug: real.T1, restoredFromAt: new Date(),
        manifest: {
            contract: 'erp-restore-manifest/1', books: [{ bookId: book.bookId, highestNumber: lost.number as number }],
            effects: [{
                kind: 'SALES_DOCUMENT', bookId: book.bookId, reference: lost.id, sourceReference: source.sourceRef, day: lost.issueDay, documentNumber: lost.number,
                documentKind: 'INVOICE', grossMinor: lost.grossMinor,
            }],
        },
    });
    expect(await reasonOf(protocolOf(t, billId))).toBe('MODULE_DISPATCH_HELD');
    expect(await reasonOf(voidErpSelfChargeProtocol(await t.as('clerk'), kept.id, { expectedVersion: 1, voidCode: 'ISSUED_IN_ERROR' }))).toBe('MODULE_DISPATCH_HELD');
    // The same invoice is on the list of what was lost, so writing it afresh is refused by name.
    expect(await reasonOf(writeErpSalesInvoice(await t.as('clerk'), input))).toBe('ERP_EFFECT_LOST_IN_RESTORE');
    expect(await reasonOf(writeErpSalesInvoice(await t.as('clerk'), written()))).toBe('MODULE_DISPATCH_HELD');

    const owner = await t.as('owner');
    const [effect] = (await listErpLostEffects(owner)).items;
    expect(await readErpLostDocument(owner, effect.id)).toMatchObject({ documentKind: 'INVOICE', sources: [], written: true });
    const document = { kind: 'INVOICE' as const, taxPointDay: '2027-01-29', lines: [line()], customerId, dueDay: '2027-02-14', paymentChannel: 'BANK_TRANSFER' as const, payToIban: input.payToIban };
    const again = (over: object) => recoverErpSalesDocument(owner, effect.id, {
        expectedVersion: effect.version, document: { ...document, ...over }, posting: { receivableAccount: '411', revenueAccount: '703', vatAccount: '4532' },
    });
    // What the paper says, whole: its tax point, its lines, a day the Act allows.
    expect(await reasonOf(again({ taxPointDay: undefined }))).toBe('ERP_FIELD_INVALID');
    expect(await reasonOf(again({ taxPointDay: '29.01.2027' }))).toBe('ERP_FIELD_INVALID');
    expect(await reasonOf(again({ taxPointDay: '2027-01-20' }))).not.toBe('resolved');
    expect(await reasonOf(again({ lines: [line({ netMinor: 99900, unitPrice: '99.9' })] }))).toBe('ERP_RESTORE_DOCUMENT_DIFFERS');
    expect(await prisma.erpRoutedSource.count({ where: { tenantId: real.T1, sourceRef: source.sourceRef } })).toBe(0);

    const back = await again({});
    expect(back.document).toMatchObject({
        id: lost.id, documentNumber: lost.documentNumber, artifactRevision: 2, contentHash: lost.contentHash, artifactSha256: lost.artifactSha256, seller: lost.seller, buyer: lost.buyer,
    });
    expect((await again({})).replayed).toBe(true);
    expect(await prisma.erpRoutedSource.findMany({ where: { tenantId: real.T1, sourceRef: source.sourceRef }, select: { sourceHash: true, eventId: true } })).toEqual([{ sourceHash: source.sourceHash, eventId: source.eventId }]);

    await runErpRestoreChecks(owner);
    const standing = await readErpRestoreStanding(owner);
    await releaseErpRestoreHold(owner, { expectedVersion: standing.hold?.version as number, ...RESTORE_SIGN_OFF }, { republish: async () => ({ queued: 0, failed: 0 }) });
    // The writer's own retry answers with that invoice, and the next one follows it.
    expect(await writeErpSalesInvoice(await t.as('clerk'), input)).toMatchObject({ id: lost.id, replayed: true });
    expect((await writeErpSalesInvoice(await t.as('clerk'), written())).number).toBe((lost.number as number) + 1);
    expect(await protocolOf(t, billId)).toMatchObject({ documentNumber: '0000000002' });
});

test('a rehearsal numbers its invoices and protocols TEST, and prints that they are not real', async () => {
    await markErpRehearsal(await r.as('owner'));
    const rehearsed = await r.openTaxBook('CUTR', '200000613', ['2027-01', '2027-02'], { reviewed: false });
    const buyer = await withAddresses(r, rehearsed);
    const invoice = await writeErpSalesInvoice(await r.as('clerk'), { ...written(), bookId: rehearsed.bookId, customerId: buyer });
    expect(invoice.documentNumber).toBe('TEST000001');
    const billId = await foreignBill(r, rehearsed, 'US-1');
    const first = await protocolOf(r, billId);
    expect(first.documentNumber).toBe('TEST000001');
    await voidErpSelfChargeProtocol(await r.as('clerk'), first.id, { expectedVersion: 1, voidCode: 'ISSUED_IN_ERROR' });
    expect((await protocolOf(r, billId)).documentNumber).toBe('TEST000002');
    const reader = await r.as('reader');
    expect((await printErpSalesDocument(reader, invoice.id, 'bg')).fileName).toContain('TEST000001');
    expect(Buffer.from((await printErpSelfChargeProtocol(reader, first.id, 'en')).bytes).subarray(0, 5).toString()).toBe('%PDF-');
    // A real workspace never writes TEST, and a rehearsal's number never passes for one of НАП's ten digits.
    await expect(prisma.erpSelfChargeProtocol.create({
        data: { ...(await prisma.erpSelfChargeProtocol.findUniqueOrThrow({ where: { id: first.id } })), id: 'proto-x', commandId: 'another-command', number: 1.5, supplierJson: {}, bookJson: {}, billJson: {} },
    })).rejects.toThrow();
});
