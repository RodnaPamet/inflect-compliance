/**
 * P16.2 — SUPPLIER BILL CAPTURE AND REVIEW (Inflect Business), against the
 * real database with row-level security live and the local storage provider.
 *
 * What the part carries: a supplier document is scanned, hashed, stored and
 * read by the synthetic OCR provider; the same file again is the same bill,
 * with the repeat kept as evidence; a differently scanned copy of the same
 * bill is a new bill flagged as a duplicate number even though the file
 * hashes differ, and at most one bill per supplier and number is approved; a
 * misread total and a misread or changed bank account need a person's
 * acknowledgement and correction; approval is a second person's; an infected
 * or unscanned file is never kept; the stored original is served only while
 * it checks out; the brakes stop intake and an external OCR provider; the
 * database refuses what the usecases refuse; another workspace sees nothing
 * and a workspace without ERP reaches nothing.
 */
import { createHash, randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { runInTenantContext } from '@/lib/db-context';
import { claimUnheldFiles } from '@/app-layer/services/stored-file-release';
import type { RequestContext } from '@/app-layer/types';
import { createErpBook } from '@/app-layer/usecases/erp/books';
import { createErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { addErpTaxRegistration, createErpSupplier } from '@/app-layer/usecases/erp/master-records';
import {
    approveErpSupplierBill,
    captureErpSupplierBill,
    getErpSupplierBill,
    listErpSupplierBills,
    readErpSupplierBillFile,
    rejectErpSupplierBill,
} from '@/app-layer/usecases/erp/supplier-bills';

// A scanner that refuses every file: a bill taken at all shows nobody asked it.
jest.mock('@/lib/storage/av-scan', () => {
    const actual = jest.requireActual('@/lib/storage/av-scan');
    return {
        ...actual,
        scanBuffer: async () => ({ status: 'INFECTED', engine: 'test', durationMs: 1, threat: 'Test.Sig' }),
    };
});

const brakes = { intake: true, external: false };
jest.mock('@/lib/erp/bill-intake-brake', () => ({
    get ERP_BILL_INTAKE_ACTIVE() {
        return brakes.intake;
    },
    get ERP_EXTERNAL_OCR_ACTIVE() {
        return brakes.external;
    },
}));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const w = ledgerWorld(prisma, 'erpb');

// Built at run time so no literal account number sits in the source.
function validIban(country: string, bban: string): string {
    const moved = `${bban}${country}00`;
    let rest = 0;
    for (const ch of moved) {
        const digits = /[A-Z]/.test(ch) ? String(ch.charCodeAt(0) - 55) : ch;
        for (const d of digits) rest = (rest * 10 + Number(d)) % 97;
    }
    return `${country}${String(98 - rest).padStart(2, '0')}${bban}`;
}
const IBAN_A = validIban('BG', 'BNBG96611020345678');
const IBAN_B = validIban('BG', 'UNCR70001520483951');

let seq = 0;
const cmd = () => `bill-${randomUUID().slice(0, 8)}-${++seq}`;

function document(over: Record<string, string | null> = {}, extra = ''): Uint8Array {
    const f: Record<string, string | null> = {
        SUPPLIER_VAT: 'BG123456789 @9800',
        NUMBER: '0000001234 @9900',
        DATE: '2026-02-10 @9700',
        DUE: '2026-03-12 @9500',
        CURRENCY: 'EUR @9900',
        TOTAL_NET: '100.00',
        TOTAL_VAT: '20.00',
        TOTAL: '120.00 @9600',
        IBAN: `${IBAN_A} @9300`,
        ...over,
    };
    const body = Object.entries(f).filter(([, v]) => v !== null).map(([k, v]) => `${k}: ${v}`).join('\n');
    return Buffer.from(`${body}\nLINE: 2000 100.00 @9400\n${extra}`, 'utf8');
}

const approval = (over: Record<string, unknown> = {}) => ({
    expectedVersion: 1, billNumber: '0000001234', documentDay: '2026-02-10', dueDay: '2026-03-12', currency: 'EUR',
    lines: [{ vatRateBp: 2000, net: '100.00' }], total: '120.00', iban: IBAN_A, expenseAccountCode: '602', acknowledgedFlags: [] as string[],
    ...over,
});

let bookId = '';
let supplierId = '';
let otherSupplierId = '';

async function capture(ctx: RequestContext, bytes: Uint8Array, over: { supplierId?: string; mimeType?: string; commandId?: string } = {}) {
    const r = await captureErpSupplierBill(ctx, { bookId, supplierId: over.supplierId ?? supplierId, commandId: over.commandId ?? cmd(), mimeType: over.mimeType ?? 'text/plain', bytes });
    return { ...r.bill, replayed: r.replayed, sameFile: r.sameFile };
}

beforeAll(async () => {
    await w.setUp();
    const clerk = await w.ctxOf(w.T1, 'clerk');
    const book = await createErpBook(clerk, { code: 'BILLS', entityLabel: 'Synthetic Ltd', taxpayerId: '123456780', openingPeriod: '2026-01' });
    bookId = book.id;
    await createErpAccount(clerk, bookId, { code: '602', label: 'Services bought', nature: 'DEBIT', kind: 'POSTING', effectiveFrom: '2026-01-01' });
    await createErpAccount(clerk, bookId, { code: '401', label: 'Suppliers', nature: 'CREDIT', kind: 'POSTING', effectiveFrom: '2026-01-01', controlKind: 'PAYABLE' });
    supplierId = (await createErpSupplier(clerk, { legalName: 'Seller EOOD', countryCode: 'BG' })).id;
    await addErpTaxRegistration(clerk, { supplierId }, { registrationKind: 'VAT', countryCode: 'BG', registrationNumber: '123456789', validFrom: '2026-01-01' });
    otherSupplierId = (await createErpSupplier(clerk, { legalName: 'Other Seller EOOD', countryCode: 'BG' })).id;
});

afterAll(async () => {
    await w.tearDown([
        (q) => prisma.erpSupplierBill.deleteMany(q),
        (q) => prisma.fileRecord.deleteMany(q),
    ]);
    await prisma.$disconnect();
});

beforeEach(() => {
    brakes.intake = true;
    brakes.external = false;
});

describe('ERP supplier bills', () => {
    test('a bill imported twice is one payable: the same file replays, another scan is flagged and refused', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const controller = await w.ctxOf(w.T1, 'controller');
        const bytes = document();
        const first = await capture(clerk, bytes);
        expect(first).toMatchObject({ status: 'CAPTURED', version: 1, captureFlags: [], replayed: false, sameFile: false, ocrProvider: 'SYNTHETIC/1' });
        expect('commandHash' in first).toBe(false);
        // The bank account is kept only as its last four characters.
        const raw = await prisma.erpSupplierBill.findUniqueOrThrow({ where: { id: first.id } });
        expect(JSON.stringify(raw)).not.toContain(IBAN_A);
        expect(first.reading).toMatchObject({ ibanTail: { value: IBAN_A.slice(-4) }, ibanValid: true });

        // The same file again, under a new command and by another person, is the same bill.
        const again = await capture(controller, bytes);
        expect(again).toMatchObject({ id: first.id, replayed: true, sameFile: true });
        const seen = await prisma.auditLog.count({ where: { tenantId: w.T1, action: 'ERP_SUPPLIER_BILL_SEEN_AGAIN', entityId: first.id } });
        expect(seen).toBe(1);
        // The same command with the same file replays; with another file it is refused.
        const sameCommand = cmd();
        const third = await capture(clerk, document({ NUMBER: 'X-1 @9900' }), { commandId: sameCommand });
        expect(await capture(clerk, document({ NUMBER: 'X-1 @9900' }), { commandId: sameCommand })).toMatchObject({ id: third.id, replayed: true });
        expect(await reasonOf(capture(clerk, document({ NUMBER: 'X-2 @9900' }), { commandId: sameCommand }))).toBe('ERP_BILL_COMMAND_REUSED');

        // A differently scanned copy of the same bill: other bytes, the same number folded.
        const rescan = await capture(clerk, document({ NUMBER: '1234 @9900' }, 'NOTE: scanned again'));
        expect(rescan.id).not.toBe(first.id);
        expect(rescan.fileSha256).not.toBe(first.fileSha256);
        expect(rescan.captureFlags).toEqual(['DUPLICATE_NUMBER']);
        expect(rescan.duplicateOfBillId).toBe(first.id);

        // While another copy is pending, approving either one acknowledges the duplicate.
        await expect(approveErpSupplierBill(controller, first.id, approval()))
            .rejects.toMatchObject({ details: { reason: 'ERP_BILL_FLAGS_UNACKNOWLEDGED', flags: ['DUPLICATE_NUMBER'] } });
        const approved = await approveErpSupplierBill(controller, first.id, approval({ acknowledgedFlags: ['DUPLICATE_NUMBER'] }));
        expect(approved).toMatchObject({ status: 'APPROVED', version: 2, grossMinor: 12000, netMinor: 10000, vatMinor: 2000, payeeIbanTail: IBAN_A.slice(-4), correctedFields: [], reviewFlags: ['DUPLICATE_NUMBER'] });
        expect(await reasonOf(approveErpSupplierBill(controller, rescan.id, approval({ acknowledgedFlags: ['DUPLICATE_NUMBER'] })))).toBe('ERP_BILL_DUPLICATE');
        const rejected = await rejectErpSupplierBill(clerk, rescan.id, { expectedVersion: 1, rejectCode: 'DUPLICATE' });
        expect(rejected).toMatchObject({ status: 'REJECTED', rejectCode: 'DUPLICATE' });
        // The duplicate's evidence is kept: both bills, the original's repeat and the rejection.
        const payables = await prisma.erpSupplierBill.count({ where: { tenantId: w.T1, supplierId, billNumberKey: '1234', status: 'APPROVED' } });
        expect(payables).toBe(1);
        expect(await prisma.erpSupplierBill.count({ where: { tenantId: w.T1, supplierId, id: { in: [first.id, rescan.id] } } })).toBe(2);
        expect(await reasonOf(rejectErpSupplierBill(clerk, rescan.id, { expectedVersion: 2, rejectCode: 'OTHER' }))).toBe('ERP_BILL_STATE');
    });

    test('a bill holds its original, so deleting another record on that file keeps the bytes', async () => {
        const bill = await capture(await w.ctxOf(w.T1, 'clerk'), document({ NUMBER: 'HF-1 @9900' }));
        const { fileRecordId } = await prisma.erpSupplierBill.findUniqueOrThrow({ where: { id: bill.id }, select: { fileRecordId: true } });
        const claim = await prisma.$transaction((tx) => claimUnheldFiles(tx as never, { tenantId: w.T1, fileRecordIds: [fileRecordId] }));
        expect(claim).toEqual({ claimed: [], held: 1 });
        expect((await prisma.fileRecord.findUniqueOrThrow({ where: { id: fileRecordId } })).status).toBe('STORED');
    });

    test('approval is a second person\'s, names the version read and a posting account', async () => {
        const owner = await w.ctxOf(w.T1, 'owner');
        const controller = await w.ctxOf(w.T1, 'controller');
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const bill = await capture(owner, document({ NUMBER: 'SP-1 @9900' }));
        expect(await reasonOf(approveErpSupplierBill(owner, bill.id, approval({ billNumber: 'SP-1' })))).toBe('ERP_BILL_SECOND_PERSON');
        expect(await reasonOf(approveErpSupplierBill(clerk, bill.id, approval({ billNumber: 'SP-1' })))).toBe('ERP_ACCOUNTING_APPROVE_REQUIRED');
        expect(await reasonOf(approveErpSupplierBill(controller, bill.id, approval({ billNumber: 'SP-1', expectedVersion: 2 })))).toBe('ERP_STALE_VERSION');
        expect(await reasonOf(approveErpSupplierBill(controller, bill.id, approval({ billNumber: 'SP-1', expenseAccountCode: '401' })))).toBe('ERP_BILL_ACCOUNT_INVALID');
        expect(await reasonOf(approveErpSupplierBill(controller, bill.id, approval({ billNumber: 'SP-1', expenseAccountCode: '609' })))).toBe('ERP_BILL_ACCOUNT_INVALID');
        expect(await reasonOf(approveErpSupplierBill(controller, bill.id, approval({ billNumber: 'SP-1', dueDay: '2026-02-01' })))).toBe('ERP_FIELD_INVALID');
        expect((await approveErpSupplierBill(controller, bill.id, approval({ billNumber: 'SP-1' }))).status).toBe('APPROVED');
    });

    test('a misread decimal and a misread or changed bank account need review and correction', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const controller = await w.ctxOf(w.T1, 'controller');
        // The total read as 1200.00 where the lines say 120.00.
        const decimal = await capture(clerk, document({ NUMBER: 'DM-1 @9900', TOTAL: '1200.00 @9100' }));
        expect(decimal.captureFlags).toEqual(['TOTALS_MISMATCH']);
        expect(await reasonOf(approveErpSupplierBill(controller, decimal.id, approval({ billNumber: 'DM-1', total: '1200.00', acknowledgedFlags: ['TOTALS_MISMATCH'] })))).toBe('ERP_BILL_TOTALS_MISMATCH');
        const unacknowledged = approveErpSupplierBill(controller, decimal.id, approval({ billNumber: 'DM-1' }));
        await expect(unacknowledged).rejects.toMatchObject({ details: { reason: 'ERP_BILL_FLAGS_UNACKNOWLEDGED', flags: ['TOTALS_MISMATCH'] } });
        const fixed = await approveErpSupplierBill(controller, decimal.id, approval({ billNumber: 'DM-1', acknowledgedFlags: ['TOTALS_MISMATCH'] }));
        expect(fixed).toMatchObject({ status: 'APPROVED', grossMinor: 12000, reviewFlags: ['TOTALS_MISMATCH'], correctedFields: ['total'] });

        // A digit of the bank account misread: the IBAN fails its check digits.
        const misread = IBAN_A.slice(0, -1) + (IBAN_A.endsWith('9') ? '8' : '9');
        const badIban = await capture(clerk, document({ NUMBER: 'IB-1 @9900', IBAN: `${misread} @9200` }));
        expect(badIban.captureFlags).toEqual(['IBAN_INVALID']);
        expect(badIban.reading).toMatchObject({ ibanValid: false });
        expect(await reasonOf(approveErpSupplierBill(controller, badIban.id, approval({ billNumber: 'IB-1', iban: misread, acknowledgedFlags: ['IBAN_INVALID'] })))).toBe('ERP_BILL_IBAN_INVALID');
        const corrected = await approveErpSupplierBill(controller, badIban.id, approval({ billNumber: 'IB-1', acknowledgedFlags: ['IBAN_INVALID'] }));
        expect(corrected.correctedFields).toEqual(['iban']);

        // A valid account other than the last approved one is a change somebody acknowledges.
        const changed = await capture(clerk, document({ NUMBER: 'IB-2 @9900', IBAN: `${IBAN_B} @9900` }));
        expect(changed.captureFlags).toEqual(['IBAN_CHANGED']);
        await expect(approveErpSupplierBill(controller, changed.id, approval({ billNumber: 'IB-2', iban: IBAN_B })))
            .rejects.toMatchObject({ details: { reason: 'ERP_BILL_FLAGS_UNACKNOWLEDGED', flags: ['IBAN_CHANGED'] } });
        // Typing the account in at approval is checked again, whatever was read.
        const typed = await capture(clerk, document({ NUMBER: 'IB-3 @9900', IBAN: null }));
        expect(typed.captureFlags).toEqual([]);
        await expect(approveErpSupplierBill(controller, typed.id, approval({ billNumber: 'IB-3', iban: IBAN_B })))
            .rejects.toMatchObject({ details: { reason: 'ERP_BILL_FLAGS_UNACKNOWLEDGED', flags: ['IBAN_CHANGED'] } });
        expect((await approveErpSupplierBill(controller, changed.id, approval({ billNumber: 'IB-2', iban: IBAN_B, acknowledgedFlags: ['IBAN_CHANGED'] }))).reviewFlags).toEqual(['IBAN_CHANGED']);

        // A document naming another supplier's VAT number, and an image the synthetic provider cannot read.
        const foreign = await capture(clerk, document({ NUMBER: 'SM-1 @9900', SUPPLIER_VAT: 'BG999999999 @9900' }));
        expect(foreign.captureFlags).toContain('SUPPLIER_MISMATCH');
        const image = await capture(clerk, Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]), { mimeType: 'image/png' });
        expect(image.captureFlags).toEqual(['LOW_CONFIDENCE', 'TOTALS_MISMATCH', 'SUPPLIER_MISMATCH']);
    });

    test('a file found infected before is never kept, and the original is served only while it checks out', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const before = await prisma.erpSupplierBill.count({ where: { tenantId: w.T1 } });
        // The same bytes under another file of this workspace, condemned by an earlier check.
        const condemned = document({ NUMBER: 'AV-1 @9900' });
        await prisma.fileRecord.create({
            data: {
                tenantId: w.T1,
                pathKey: `tenants/${w.T1}/evidence/condemned`,
                originalName: 'condemned.pdf',
                mimeType: 'application/pdf',
                sizeBytes: condemned.length,
                sha256: createHash('sha256').update(condemned).digest('hex'),
                uploadedByUserId: clerk.userId,
                status: 'FAILED',
                scanStatus: 'INFECTED',
            },
        });
        expect(await reasonOf(capture(clerk, condemned))).toBe('ERP_BILL_FILE_INFECTED');
        expect(await prisma.erpSupplierBill.count({ where: { tenantId: w.T1 } })).toBe(before);
        expect(await reasonOf(capture(clerk, document(), { mimeType: 'application/zip' }))).toBe('ERP_BILL_FILE_TYPE');
        expect(await reasonOf(capture(clerk, new Uint8Array(0)))).toBe('ERP_BILL_FILE_SIZE');

        const bytes = document({ NUMBER: 'FR-1 @9900' });
        const bill = await capture(clerk, bytes);
        const file = await readErpSupplierBillFile(clerk, bill.id);
        expect(Buffer.from(file.bytes).equals(Buffer.from(bytes))).toBe(true);
        expect(file.sha256).toBe(bill.fileSha256);
        const record = await prisma.fileRecord.findUniqueOrThrow({ where: { id: bill.fileRecordId } });
        expect(record.scanStatus).toBe('PENDING');
        await prisma.fileRecord.update({ where: { id: record.id }, data: { sha256: 'f'.repeat(64) } });
        expect(await reasonOf(readErpSupplierBillFile(clerk, bill.id))).toBe('ERP_BILL_FILE_ALTERED');
        await prisma.fileRecord.update({ where: { id: record.id }, data: { sha256: record.sha256 } });
        expect((await readErpSupplierBillFile(clerk, bill.id)).sha256).toBe(bill.fileSha256);
    });

    test('the brakes stop intake and an external OCR provider, and leave reading', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const bill = await capture(clerk, document({ NUMBER: 'BR-1 @9900' }));
        brakes.intake = false;
        expect(await reasonOf(capture(clerk, document({ NUMBER: 'BR-2 @9900' })))).toBe('ERP_BILL_INTAKE_PAUSED');
        expect((await getErpSupplierBill(clerk, bill.id)).id).toBe(bill.id);
        brakes.intake = true;
        brakes.external = true;
        expect(await reasonOf(capture(clerk, document({ NUMBER: 'BR-3 @9900' })))).toBe('ERP_OCR_PROVIDER_NOT_REGISTERED');
    });

    test('the database freezes a bill, holds its shape and one approval per number, and nobody deletes one', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const controller = await w.ctxOf(w.T1, 'controller');
        const bill = await capture(clerk, document({ NUMBER: 'DB-1 @9900' }));
        const set = (data: Record<string, unknown>) => runInTenantContext(clerk, (db) => db.erpSupplierBill.updateMany({ where: { id: bill.id }, data }));
        await expect(set({ fileSha256: 'a'.repeat(64), version: 2 })).rejects.toThrow(/ERP_SUPPLIER_BILL_FIXED/);
        await expect(set({ supplierId: otherSupplierId, version: 2 })).rejects.toThrow(/ERP_SUPPLIER_BILL_FIXED/);
        await expect(set({ captureFlags: [], readingJson: {}, version: 2 })).rejects.toThrow(/ERP_SUPPLIER_BILL_FIXED/);
        // Approved by its own uploader, or with an unacknowledged capture flag, or with a total that is not the sum.
        const approvedBy = (userId: string, extra: Record<string, unknown> = {}) => set({
            status: 'APPROVED', billNumber: 'DB-1', billNumberKey: 'DB1', documentDay: new Date('2026-02-10'), dueDay: new Date('2026-03-12'),
            currency: 'EUR', linesJson: [{ vatRateBp: 2000, netMinor: 10000 }], netMinor: 10000, vatMinor: 2000, grossMinor: 12000,
            expenseAccountCode: '602', reviewFlags: bill.captureFlags, decidedByUserId: userId, decidedAt: new Date(), version: 2, ...extra,
        });
        await expect(approvedBy(clerk.userId)).rejects.toThrow(/ErpSupplierBill_shape/);
        await expect(approvedBy(controller.userId, { grossMinor: 12001 })).rejects.toThrow(/ErpSupplierBill_shape/);
        // The account read differs from the last approved one: approving it without acknowledging that is refused too.
        expect(bill.captureFlags).toEqual(['IBAN_CHANGED']);
        await expect(approvedBy(controller.userId, { reviewFlags: [] })).rejects.toThrow(/ErpSupplierBill_shape/);
        await expect(approvedBy(controller.userId, { version: 3 })).rejects.toThrow(/ERP_SUPPLIER_BILL_FIXED/);
        await expect(runInTenantContext(clerk, (db) => db.erpSupplierBill.deleteMany({ where: { id: bill.id } }))).rejects.toThrow(/permission denied/);

        // The partial unique: a second approved bill with the same number, written around the usecase.
        const twin = await capture(clerk, document({ NUMBER: 'DB-1 @9900' }, 'NOTE: twin'));
        await approveErpSupplierBill(controller, bill.id, approval({ billNumber: 'DB-1', acknowledgedFlags: ['DUPLICATE_NUMBER', 'IBAN_CHANGED'] }));
        await expect(runInTenantContext(clerk, (db) => db.erpSupplierBill.updateMany({
            where: { id: twin.id },
            data: {
                status: 'APPROVED', billNumber: 'DB-1', billNumberKey: 'DB1', documentDay: new Date('2026-02-10'), dueDay: new Date('2026-03-12'),
                currency: 'EUR', linesJson: [{ vatRateBp: 2000, netMinor: 10000 }], netMinor: 10000, vatMinor: 2000, grossMinor: 12000,
                expenseAccountCode: '602', reviewFlags: twin.captureFlags, decidedByUserId: controller.userId, decidedAt: new Date(), version: 2,
            },
        }))).rejects.toThrow(/Unique constraint|duplicate key/);
        // A rejected bill never changes again.
        await rejectErpSupplierBill(clerk, twin.id, { expectedVersion: 1, rejectCode: 'DUPLICATE' });
        await expect(runInTenantContext(clerk, (db) => db.erpSupplierBill.updateMany({ where: { id: twin.id }, data: { rejectCode: 'OTHER', version: 3 } }))).rejects.toThrow(/ERP_SUPPLIER_BILL_FIXED/);
    });

    test('another workspace sees nothing; a workspace without ERP and a non-person reach nothing', async () => {
        const reader = await w.ctxOf(w.T1, 'reader');
        const mine = await listErpSupplierBills(reader, { bookId });
        expect(mine.items.length).toBeGreaterThan(0);
        expect(await reasonOf(capture(reader, document({ NUMBER: 'RD-1 @9900' })))).toBe('ERP_ACCOUNTING_MANAGE_REQUIRED');
        expect(await reasonOf(rejectErpSupplierBill(reader, mine.items[0].id, { expectedVersion: 1, rejectCode: 'OTHER' }))).toBe('ERP_ACCOUNTING_MANAGE_REQUIRED');
        expect((await readErpSupplierBillFile(reader, mine.items[0].id)).sha256).toBe(mine.items[0].fileSha256);
        const other = await w.ctxOf(w.T2, 'owner2');
        expect((await listErpSupplierBills(other)).items).toEqual([]);
        expect(await reasonOf(getErpSupplierBill(other, mine.items[0].id))).toBe('status-404');
        expect(await reasonOf(readErpSupplierBillFile(other, mine.items[0].id))).toBe('status-404');
        expect(await reasonOf(captureErpSupplierBill(other, { bookId, supplierId, commandId: cmd(), mimeType: 'text/plain', bytes: document() }))).toBe('status-404');
        const off = await w.ctxOf(w.T3, 'owner3');
        expect(await reasonOf(listErpSupplierBills(off))).toMatch(/MODULE_NOT_GRANTED|MODULE_NOT_HELD/);
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const job = { ...clerk, actorType: 'JOB' } as RequestContext;
        expect(await reasonOf(capture(job, document({ NUMBER: 'JB-1 @9900' })))).toBe('ERP_PERSON_REQUIRED');
        const key = { ...clerk, apiKeyId: 'key-1' } as RequestContext;
        expect(await reasonOf(capture(key, document({ NUMBER: 'AK-1 @9900' })))).toBe('ERP_PERSON_REQUIRED');
        const controller = await w.ctxOf(w.T1, 'controller');
        const pending = (await listErpSupplierBills(reader, { bookId, status: 'CAPTURED' })).items[0];
        expect(await reasonOf(approveErpSupplierBill({ ...controller, actorType: 'JOB' } as RequestContext, pending.id, approval()))).toBe('ERP_PERSON_REQUIRED');
    });
});
