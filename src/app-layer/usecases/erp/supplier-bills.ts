/**
 * Supplier bills (Inflect Business P16.2): capture, review and approval.
 *
 * A person uploads a supplier's document into a book, naming the supplier.
 * The file is hashed (bytes the workspace once found infected are refused and
 * nothing is kept), stored once per book and hash, and read by the OCR
 * provider. Only the in-process synthetic provider exists: a real provider receives
 * supplier documents and is a new sub-processor (`ERP_EXTERNAL_OCR_ACTIVE`).
 *
 * The same file uploaded again answers with the bill it made, and records
 * that it was seen again. A differently scanned copy of the same bill is a
 * new file, so it is a new CAPTURED bill flagged DUPLICATE_NUMBER against
 * the first: the supplier match is by bill number, never by file hash.
 *
 * Approval is a second person's act (`erp.accounting_approve`, never the
 * uploader): they confirm every field, the server checks the totals against
 * the lines and the bank account's check digits, and every review flag,
 * raised at capture or found again now (a changed bank account, another bill
 * with the same number), must be acknowledged by name. At most one bill per
 * supplier and number is APPROVED (partial unique), so a bill imported twice
 * is payable once. A bank account is kept only as a keyed hash and its last
 * four characters. Nothing here posts, pays or sends.
 *
 * @module usecases/erp/supplier-bills
 */
import type { Prisma } from '@prisma/client';
import { Readable } from 'node:stream';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent, type AuditEventDetails } from '@/app-layer/events/audit';
import { badRequest, ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { dateAsDay, dayAsDate, isCalendarDay } from '@/lib/erp/books';
import { ERP_BILL_INTAKE_ACTIVE, ERP_EXTERNAL_OCR_ACTIVE } from '@/lib/erp/bill-intake-brake';
import {
    billNumberKey,
    correctedFields,
    ERP_BILL_FLAGS,
    ERP_BILL_MAX_BYTES,
    ERP_BILL_MIME_TYPES,
    ERP_BILL_REJECT_CODES,
    fileSha256,
    ibanTail,
    ibanValid,
    normaliseIban,
    parseAmountOrZero,
    readingFlags,
    sortLines,
    storedReading,
    syntheticOcrProvider,
    totalsAgree,
    type BillLine,
    type ErpBillFlag,
    type ErpOcrProvider,
    type StoredBillReading,
} from '@/lib/erp/bills';
import { normaliseAccountCode } from '@/lib/erp/ledger';
import { ERP_VAT_RATES_BP, eurRateMicro, priceSale } from '@/lib/erp/pricing';
import { addDays } from '@/lib/erp/sales';
import { isPublishedRateInTx } from './reference-rates';
import { vatStandingInTx } from './vat-checks';
import { restsOnNumber, viesNumberOf } from '@/lib/erp/checks/vies-answer';
import { hashForLookup } from '@/lib/security/encryption';
import { buildStatutoryObjectKey, getProviderByName, getStorageProvider, type StorageProviderType } from '@/lib/storage';
import { runWithWrittenFile } from '@/app-layer/services/written-file';
import { withBillPartiesInTx } from './bill-parties';
import { isDownloadAllowed, getBlockedReason } from '@/lib/storage/av-scan';
import {
    assertErp,
    assertErpCommandId,
    assertErpPerson,
    erpFingerprint,
    erpPageSize,
    erpStaleVersion,
    isErpRecordId,
    recordErpDenial,
} from './policy';

const billSelect = {
    id: true, bookId: true, supplierId: true, fileRecordId: true, fileSha256: true, mimeType: true, sizeBytes: true,
    ocrProvider: true, readingJson: true, captureFlags: true, status: true, billNumberKey: true, duplicateOfBillId: true,
    billNumber: true, documentDay: true, dueDay: true, currency: true, linesJson: true, netMinor: true, vatMinor: true,
    grossMinor: true, eurRate: true, eurRateDay: true, eurRateSource: true, payeeIbanTail: true, expenseAccountCode: true, reviewFlags: true, correctedFields: true,
    rejectCode: true, decidedByUserId: true, decidedAt: true, journalId: true, uploadedByUserId: true,
    commandId: true, commandHash: true, version: true, createdAt: true,
} satisfies Prisma.ErpSupplierBillSelect;

export type ErpSupplierBillRow = Prisma.ErpSupplierBillGetPayload<{ select: typeof billSelect }>;

/** A bill as the API returns it: never its command hash or its bank account. */
export function supplierBillView(b: ErpSupplierBillRow) {
    const { commandHash: _hash, documentDay, dueDay, eurRateDay, readingJson, ...rest } = b;
    return {
        ...rest,
        reading: readingJson as unknown as StoredBillReading,
        documentDay: documentDay ? dateAsDay(documentDay) : null,
        dueDay: dueDay ? dateAsDay(dueDay) : null,
        eurRateDay: eurRateDay ? dateAsDay(eurRateDay) : null,
    };
}
export type ErpSupplierBillView = ReturnType<typeof supplierBillView>;

function audit(event: string, details: Record<string, unknown>): AuditEventDetails {
    return { category: 'custom', event, ...details };
}

function intakePaused(): never {
    throw new ConflictError('Bill intake is paused while bills are recovered. Captured bills stay readable.', { reason: 'ERP_BILL_INTAKE_PAUSED' });
}

/** The OCR provider in force: the synthetic one, or a refusal. */
export function resolveErpOcrProvider(): ErpOcrProvider {
    if (ERP_EXTERNAL_OCR_ACTIVE) {
        throw new ConflictError('No external OCR provider is registered.', { reason: 'ERP_OCR_PROVIDER_NOT_REGISTERED' });
    }
    return syntheticOcrProvider;
}

/** The keyed hash a bank account is compared by. */
export function erpIbanHash(iban: string): string {
    return hashForLookup(`erp:iban:${normaliseIban(iban)}`);
}

async function lockSupplier(db: PrismaTx, supplierId: string): Promise<void> {
    await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `erp-supplier-bills:${supplierId}`);
}

async function readBill(db: PrismaTx, ctx: RequestContext, billId: string): Promise<ErpSupplierBillRow> {
    if (!isErpRecordId(billId)) throw notFound('Supplier bill not found.');
    const b = await db.erpSupplierBill.findFirst({ where: { id: billId, tenantId: ctx.tenantId }, select: billSelect });
    if (!b) throw notFound('Supplier bill not found.');
    return b;
}

/** The supplier's VAT numbers, country prefixed. */
async function supplierVatNumbers(db: PrismaTx, ctx: RequestContext, supplierId: string): Promise<string[]> {
    const regs = await db.erpTaxRegistration.findMany({
        where: { tenantId: ctx.tenantId, supplierId, registrationKind: 'VAT' },
        select: { countryCode: true, registrationNumber: true },
        take: 20,
    });
    return regs.map((r) => `${r.countryCode}${r.registrationNumber}`);
}

/** The bank account hash on the supplier's last approved bill, other than this one. */
async function lastApprovedIbanHash(db: PrismaTx, ctx: RequestContext, supplierId: string, exceptId: string | null): Promise<string | null> {
    const last = await db.erpSupplierBill.findFirst({
        where: {
            tenantId: ctx.tenantId, supplierId, status: 'APPROVED', payeeIbanHash: { not: null },
            ...(exceptId ? { id: { not: exceptId } } : {}),
        },
        orderBy: [{ decidedAt: 'desc' }, { id: 'desc' }],
        select: { payeeIbanHash: true },
    });
    return last?.payeeIbanHash ?? null;
}

/** Another live bill of the supplier with the same number. */
async function sameNumber(db: PrismaTx, ctx: RequestContext, supplierId: string, key: string | null, exceptId: string | null) {
    if (!key) return null;
    return db.erpSupplierBill.findFirst({
        where: {
            tenantId: ctx.tenantId, supplierId, billNumberKey: key, status: { in: ['CAPTURED', 'APPROVED'] },
            ...(exceptId ? { id: { not: exceptId } } : {}),
        },
        orderBy: [{ status: 'asc' }, { createdAt: 'asc' }],
        select: { id: true, status: true },
    });
}

// ─── Capture ──────────────────────────────────────────────────────────────

export interface ErpSupplierBillCaptureInput {
    bookId: string;
    supplierId: string;
    commandId: string;
    mimeType: string;
    bytes: Uint8Array;
}

function cleanMime(value: string): string {
    const mime = value.split(';')[0].trim().toLowerCase();
    if (!(ERP_BILL_MIME_TYPES as readonly string[]).includes(mime)) {
        throw badRequest('A supplier document is a PDF, a PNG or JPEG image, or plain text.', { reason: 'ERP_BILL_FILE_TYPE', field: 'file' });
    }
    return mime;
}

const EXTENSION: Record<string, string> = { 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg', 'text/plain': 'txt' };

/** Capture a supplier's document: hash, store, read, flag. */
export async function captureErpSupplierBill(ctx: RequestContext, input: ErpSupplierBillCaptureInput) {
    if (!ERP_BILL_INTAKE_ACTIVE) intakePaused();
    await assertErpPerson(ctx, 'accounting_manage', 'ErpSupplierBill', input.supplierId ?? '-');
    const commandId = assertErpCommandId(input.commandId);
    if (!isErpRecordId(input.bookId)) throw notFound('Book not found.');
    if (!isErpRecordId(input.supplierId)) throw notFound('Supplier not found.');
    const mimeType = cleanMime(input.mimeType);
    if (input.bytes.length < 1 || input.bytes.length > ERP_BILL_MAX_BYTES) {
        throw badRequest('A supplier document is at most 10 MB and not empty.', { reason: 'ERP_BILL_FILE_SIZE', field: 'file' });
    }
    const sha256 = fileSha256(input.bytes);
    const commandHash = erpFingerprint({ op: 'capture', bookId: input.bookId, supplierId: input.supplierId, sha256, mimeType });

    // A replay, or the same file again: the bill it made.
    const prior = await runInTenantContext(ctx, async (db) => {
        const byCommand = await db.erpSupplierBill.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: billSelect });
        if (byCommand) {
            if (byCommand.commandHash !== commandHash) {
                throw new ConflictError('This command id was used for another bill.', { reason: 'ERP_BILL_COMMAND_REUSED' });
            }
            return { bill: byCommand, seenAgain: false };
        }
        const book = await db.erpBook.findFirst({ where: { id: input.bookId, tenantId: ctx.tenantId }, select: { status: true } });
        if (!book) throw notFound('Book not found.');
        if (book.status !== 'OPEN') throw new ConflictError('This book is archived.', { reason: 'ERP_BOOK_ARCHIVED' });
        const supplier = await db.erpSupplier.findFirst({ where: { id: input.supplierId, tenantId: ctx.tenantId }, select: { status: true } });
        if (!supplier) throw notFound('Supplier not found.');
        if (supplier.status !== 'ACTIVE') throw new ConflictError('This supplier is not active.', { reason: 'ERP_SUPPLIER_INACTIVE' });
        const sameFile = await db.erpSupplierBill.findFirst({
            where: { tenantId: ctx.tenantId, bookId: input.bookId, fileSha256: sha256 }, select: billSelect,
        });
        return sameFile ? { bill: sameFile, seenAgain: true } : null;
    });
    if (prior) {
        if (prior.seenAgain) await recordSeenAgain(ctx, prior.bill, input.supplierId);
        return { bill: supplierBillView(prior.bill), replayed: true, sameFile: prior.seenAgain };
    }

    // A hash that was ever quarantined stays refused, as on every upload path.
    const infected = await runInTenantContext(ctx, (db) => db.fileRecord.findFirst({
        where: { tenantId: ctx.tenantId, sha256, scanStatus: 'INFECTED' }, select: { id: true },
    }));
    if (infected) {
        await recordErpDenial(ctx, 'ErpSupplierBill', input.supplierId, 'ERP_BILL_FILE_INFECTED');
        throw badRequest('This file was found to contain malware before, so it is not accepted.', { reason: 'ERP_BILL_FILE_INFECTED', field: 'file' });
    }
    const provider = resolveErpOcrProvider();
    const reading = provider.read(input.bytes, mimeType);

    const storage = getStorageProvider();
    const fileName = `supplier-bill-${sha256.slice(0, 16)}.${EXTENSION[mimeType]}`;
    // The original is kept with the books when the workspace is purged.
    const pathKey = buildStatutoryObjectKey(ctx.tenantId, fileName);
    // No bill names these bytes: drop them, best-effort. The purge keeps this folder.
    const dropUnnamed = async () => {
        try { await storage.delete(pathKey); } catch { /* the answer is what the caller must see */ }
    };
    const written = await storage.write(pathKey, Readable.from(Buffer.from(input.bytes)), { mimeType });
    if (written.sha256 !== sha256 || written.sizeBytes !== input.bytes.length) {
        await dropUnnamed();
        throw new ConflictError('The supplier document was not stored intact.', { reason: 'ERP_BILL_FILE_ALTERED' });
    }

    const made = await runWithWrittenFile(ctx, { storage, pathKey }, async (db) => {
        await lockSupplier(db, input.supplierId);
        await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `erp-bill-file:${input.bookId}:${sha256}`);
        const raced = await db.erpSupplierBill.findFirst({
            where: { tenantId: ctx.tenantId, OR: [{ commandId }, { bookId: input.bookId, fileSha256: sha256 }] }, select: billSelect,
        });
        if (raced) {
            if (raced.commandId === commandId && raced.commandHash !== commandHash) {
                throw new ConflictError('This command id was used for another bill.', { reason: 'ERP_BILL_COMMAND_REUSED' });
            }
            return { bill: raced, raced: true, seenAgain: raced.commandId !== commandId };
        }
        const key = billNumberKey(reading.billNumber.value);
        const twin = await sameNumber(db, ctx, input.supplierId, key, null);
        const flags = readingFlags(reading, {
            supplierVatNumbers: await supplierVatNumbers(db, ctx, input.supplierId),
            lastApprovedIbanHash: await lastApprovedIbanHash(db, ctx, input.supplierId, null),
            sameNumberElsewhere: twin !== null,
        }, erpIbanHash);
        const file = await db.fileRecord.create({
            data: {
                tenantId: ctx.tenantId, pathKey, originalName: fileName, mimeType, sizeBytes: input.bytes.length, sha256,
                status: 'STORED', uploadedByUserId: ctx.userId, storedAt: new Date(), storageProvider: storage.name,
                domain: 'general',
            },
            select: { id: true },
        });
        const bill = await db.erpSupplierBill.create({
            data: {
                tenantId: ctx.tenantId, bookId: input.bookId, supplierId: input.supplierId, fileRecordId: file.id, fileStorageKey: pathKey,
                fileSha256: sha256, mimeType, sizeBytes: input.bytes.length, ocrProvider: provider.name,
                readingJson: storedReading(reading) as unknown as Prisma.InputJsonValue, captureFlags: flags,
                billNumberKey: key, duplicateOfBillId: twin?.id ?? null, uploadedByUserId: ctx.userId as string,
                commandId, commandHash, reviewFlags: [], correctedFields: [],
            },
            select: billSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_SUPPLIER_BILL_CAPTURED', entityType: 'ErpSupplierBill', entityId: bill.id,
            detailsJson: audit('erp_supplier_bill_captured', {
                bookId: input.bookId, supplierId: input.supplierId, fileSha256: sha256, ocrProvider: provider.name,
                flags, duplicateOfBillId: twin?.id ?? null,
            }),
        });
        return { bill, raced: false, seenAgain: false };
    });
    if (made.raced) await dropUnnamed();
    if (made.seenAgain) await recordSeenAgain(ctx, made.bill, input.supplierId);
    return { bill: supplierBillView(made.bill), replayed: made.raced, sameFile: made.seenAgain };
}

/** The same file was uploaded again: keep that as duplicate evidence. */
async function recordSeenAgain(ctx: RequestContext, bill: ErpSupplierBillRow, namedSupplierId: string): Promise<void> {
    await runInTenantContext(ctx, (db) => logEvent(db, ctx, {
        action: 'ERP_SUPPLIER_BILL_SEEN_AGAIN', entityType: 'ErpSupplierBill', entityId: bill.id,
        detailsJson: audit('erp_supplier_bill_seen_again', {
            bookId: bill.bookId, fileSha256: bill.fileSha256, supplierId: bill.supplierId,
            namedOtherSupplier: namedSupplierId !== bill.supplierId,
        }),
    }));
}

// ─── Approval and rejection ───────────────────────────────────────────────

export interface ErpSupplierBillApproveInput {
    expectedVersion: number;
    billNumber: string;
    documentDay: string;
    dueDay: string;
    currency: string;
    /** A bill in another currency than lev or euro: how many of its units one euro was, and the day of that rate. */
    eurRate?: string | null;
    eurRateDay?: string | null;
    /** `ECB` when the person took the published rate as it was proposed; anything else is a typed one. */
    eurRateSource?: 'ECB' | 'TYPED' | null;
    lines: Array<{ vatRateBp: number; net: string }>;
    total: string;
    iban: string | null;
    expenseAccountCode: string;
    acknowledgedFlags: string[];
}

/** The euro rate a foreign bill is reported at: the last one published when its tax became due (ЗДДС чл. 26 ал. 6). A person reads and types it. */
function cleanEurRate(input: ErpSupplierBillApproveInput): { eurRate: string | null; eurRateDay: string | null; eurRateSource: 'ECB' | 'TYPED' | null } {
    const { eurRate, eurRateDay } = input;
    if (input.currency === 'EUR' || input.currency === 'BGN') {
        if (eurRate || eurRateDay) throw badRequest('A bill in lev or euro has no rate to state.', { reason: 'ERP_FIELD_INVALID', field: 'eurRate' });
        return { eurRate: null, eurRateDay: null, eurRateSource: null };
    }
    if (!eurRate && !eurRateDay) throw badRequest('Say how many units of the bill\'s currency one euro was.', { reason: 'ERP_BILL_RATE_MISSING', field: 'eurRate' });
    if (typeof eurRate !== 'string' || eurRateMicro(eurRate) === null) {
        throw badRequest('A euro rate is a positive number with at most six decimals.', { reason: 'ERP_FIELD_INVALID', field: 'eurRate' });
    }
    if (typeof eurRateDay !== 'string' || !isCalendarDay(eurRateDay) || eurRateDay > addDays(input.documentDay, 31) || eurRateDay < addDays(input.documentDay, -31)) {
        throw badRequest('The day of the rate is YYYY-MM-DD, within a month of the bill.', { reason: 'ERP_FIELD_INVALID', field: 'eurRateDay' });
    }
    return { eurRate, eurRateDay, eurRateSource: input.eurRateSource === 'ECB' ? 'ECB' : 'TYPED' };
}

function cleanApproval(input: ErpSupplierBillApproveInput) {
    const key = billNumberKey(typeof input.billNumber === 'string' ? input.billNumber.trim() : '');
    if (!key || input.billNumber.trim().length > 40) throw badRequest('A bill number is 1 to 40 characters with a letter or digit.', { reason: 'ERP_FIELD_INVALID', field: 'billNumber' });
    if (!isCalendarDay(input.documentDay)) throw badRequest('The bill date is YYYY-MM-DD.', { reason: 'ERP_FIELD_INVALID', field: 'documentDay' });
    if (!isCalendarDay(input.dueDay) || input.dueDay < input.documentDay || input.dueDay > addDays(input.documentDay, 365)) {
        throw badRequest('The due day is YYYY-MM-DD, on or after the bill date and within 365 days.', { reason: 'ERP_FIELD_INVALID', field: 'dueDay' });
    }
    if (typeof input.currency !== 'string' || !/^[A-Z]{3}$/.test(input.currency)) throw badRequest('A currency is three capital letters.', { reason: 'ERP_FIELD_INVALID', field: 'currency' });
    if (!Array.isArray(input.lines) || input.lines.length < 1 || input.lines.length > 50) throw badRequest('A bill has 1 to 50 lines.', { reason: 'ERP_FIELD_INVALID', field: 'lines' });
    const lines: BillLine[] = input.lines.map((l) => {
        const net = typeof l.net === 'string' ? parseAmountOrZero(l.net) : null;
        if (!(ERP_VAT_RATES_BP as readonly number[]).includes(l.vatRateBp) || net === null || net < 1) {
            throw badRequest('Each line is a listed VAT rate and a positive net amount.', { reason: 'ERP_FIELD_INVALID', field: 'lines' });
        }
        return { vatRateBp: l.vatRateBp, netMinor: net };
    });
    const grossMinor = typeof input.total === 'string' ? parseAmountOrZero(input.total) : null;
    if (grossMinor === null || grossMinor < 1) throw badRequest('The total is a positive amount.', { reason: 'ERP_FIELD_INVALID', field: 'total' });
    if (!totalsAgree(lines, { netMinor: null, vatMinor: null, grossMinor })) {
        throw badRequest('The total is not the lines with their VAT.', { reason: 'ERP_BILL_TOTALS_MISMATCH', field: 'total' });
    }
    let iban: string | null = null;
    if (input.iban !== null && input.iban !== undefined && input.iban !== '') {
        if (typeof input.iban !== 'string' || !ibanValid(input.iban)) {
            throw badRequest('The bank account is not a valid IBAN.', { reason: 'ERP_BILL_IBAN_INVALID', field: 'iban' });
        }
        iban = normaliseIban(input.iban);
    }
    const account = normaliseAccountCode(input.expenseAccountCode);
    if (!account) throw badRequest('An expense account is a chart account code.', { reason: 'ERP_FIELD_INVALID', field: 'expenseAccountCode' });
    if (!Array.isArray(input.acknowledgedFlags) || input.acknowledgedFlags.some((f) => !(ERP_BILL_FLAGS as readonly string[]).includes(f))) {
        throw badRequest('Acknowledged flags are review flags.', { reason: 'ERP_FIELD_INVALID', field: 'acknowledgedFlags' });
    }
    const priced = priceSale(lines.map((l) => ({ label: '-', ...l })));
    return {
        billNumber: input.billNumber.trim(), key, documentDay: input.documentDay, dueDay: input.dueDay, currency: input.currency, ...cleanEurRate(input),
        lines: sortLines(lines), priced, iban, account, acknowledged: new Set(input.acknowledgedFlags),
    };
}

/** A second person confirms the bill's fields and approves it. */
export async function approveErpSupplierBill(ctx: RequestContext, billId: string, input: ErpSupplierBillApproveInput) {
    if (!ERP_BILL_INTAKE_ACTIVE) intakePaused();
    await assertErpPerson(ctx, 'accounting_approve', 'ErpSupplierBill', billId);
    const c = cleanApproval(input);
    const updated = await runInTenantContext(ctx, async (db) => {
        const peek = await readBill(db, ctx, billId);
        await lockSupplier(db, peek.supplierId);
        const bill = await readBill(db, ctx, billId);
        if (bill.version !== input.expectedVersion) throw erpStaleVersion('supplier bill', supplierBillView(bill));
        if (bill.status !== 'CAPTURED') throw new ConflictError('Only a captured bill is approved.', { reason: 'ERP_BILL_STATE' });
        if (bill.uploadedByUserId === ctx.userId) {
            await recordErpDenial(ctx, 'ErpSupplierBill', bill.id, 'ERP_BILL_SECOND_PERSON');
            throw forbidden('A bill is approved by a person other than its uploader.', { reason: 'ERP_BILL_SECOND_PERSON' });
        }
        const twin = await sameNumber(db, ctx, bill.supplierId, c.key, bill.id);
        if (twin?.status === 'APPROVED') {
            throw new ConflictError('The supplier already has an approved bill with this number.', { reason: 'ERP_BILL_DUPLICATE', billId: twin.id });
        }
        const account = await db.erpAccount.findFirst({
            where: { tenantId: ctx.tenantId, bookId: bill.bookId, code: c.account, kind: 'POSTING', controlKind: 'NONE' },
            select: { id: true },
        });
        if (!account) throw new ConflictError('The expense account is not a posting account of the book.', { reason: 'ERP_BILL_ACCOUNT_INVALID' });

        if (c.eurRateSource === 'ECB' && !(await isPublishedRateInTx(db, c.currency, c.eurRateDay as string, c.eurRate as string))) {
            throw new ConflictError('That is not the rate the European Central Bank published on that day.', { reason: 'ERP_BILL_RATE_NOT_PUBLISHED', field: 'eurRate' });
        }

        const ibanHash = c.iban ? erpIbanHash(c.iban) : null;
        const lastHash = await lastApprovedIbanHash(db, ctx, bill.supplierId, bill.id);
        const now: ErpBillFlag[] = [];
        if (twin) now.push('DUPLICATE_NUMBER');
        if (ibanHash && lastHash && ibanHash !== lastHash) now.push('IBAN_CHANGED');
        const flags = ERP_BILL_FLAGS.filter((f) => bill.captureFlags.includes(f) || now.includes(f));
        const missing = flags.filter((f) => !c.acknowledged.has(f));
        if (missing.length > 0) {
            throw new ConflictError('Every review flag must be acknowledged.', { reason: 'ERP_BILL_FLAGS_UNACKNOWLEDGED', flags: missing });
        }
        const corrected = correctedFields(bill.readingJson as unknown as StoredBillReading, {
            billNumber: c.billNumber, documentDay: c.documentDay, dueDay: c.dueDay, currency: c.currency,
            lines: c.lines, grossMinor: c.priced.grossMinor, ibanTail: c.iban ? ibanTail(c.iban) : null,
        });
        const moved = await db.erpSupplierBill.updateMany({
            where: { id: bill.id, tenantId: ctx.tenantId, version: bill.version, status: 'CAPTURED' },
            data: {
                status: 'APPROVED', billNumber: c.billNumber, billNumberKey: c.key, documentDay: dayAsDate(c.documentDay),
                dueDay: dayAsDate(c.dueDay), currency: c.currency, linesJson: c.lines as unknown as Prisma.InputJsonValue,
                netMinor: c.priced.netMinor, vatMinor: c.priced.vatMinor, grossMinor: c.priced.grossMinor,
                eurRate: c.eurRate, eurRateDay: c.eurRateDay ? dayAsDate(c.eurRateDay) : null, eurRateSource: c.eurRateSource, payeeIbanHash: ibanHash, payeeIbanTail: c.iban ? ibanTail(c.iban) : null, expenseAccountCode: c.account,
                reviewFlags: flags, correctedFields: corrected, decidedByUserId: ctx.userId, decidedAt: new Date(),
                version: { increment: 1 },
            },
        });
        if (moved.count !== 1) throw erpStaleVersion('supplier bill', supplierBillView(bill));
        await logEvent(db, ctx, {
            action: 'ERP_SUPPLIER_BILL_APPROVED', entityType: 'ErpSupplierBill', entityId: bill.id,
            detailsJson: audit('erp_supplier_bill_approved', {
                bookId: bill.bookId, supplierId: bill.supplierId, grossMinor: c.priced.grossMinor, currency: c.currency,
                reviewFlags: flags, correctedFields: corrected, bankAccountChanged: now.includes('IBAN_CHANGED'), ...(c.eurRateSource ? { eurRateSource: c.eurRateSource } : {}),
            }),
        });
        return readBill(db, ctx, bill.id);
    }).catch((e: unknown) => {
        if ((e as { code?: string })?.code === 'P2002') {
            throw new ConflictError('The supplier already has an approved bill with this number.', { reason: 'ERP_BILL_DUPLICATE' });
        }
        throw e;
    });
    return supplierBillView(updated);
}

/** Reject a captured bill with a closed reason (a duplicate, not ours, …). */
export async function rejectErpSupplierBill(ctx: RequestContext, billId: string, input: { expectedVersion: number; rejectCode: string }) {
    if (!ERP_BILL_INTAKE_ACTIVE) intakePaused();
    await assertErpPerson(ctx, 'accounting_manage', 'ErpSupplierBill', billId);
    if (!(ERP_BILL_REJECT_CODES as readonly string[]).includes(input.rejectCode)) throw badRequest('A rejection gives one of the listed reasons.', { reason: 'ERP_FIELD_INVALID', field: 'rejectCode' });
    const row = await runInTenantContext(ctx, async (db) => {
        const bill = await readBill(db, ctx, billId);
        if (bill.version !== input.expectedVersion) throw erpStaleVersion('supplier bill', supplierBillView(bill));
        if (bill.status !== 'CAPTURED') throw new ConflictError('Only a captured bill is rejected.', { reason: 'ERP_BILL_STATE' });
        const moved = await db.erpSupplierBill.updateMany({
            where: { id: bill.id, tenantId: ctx.tenantId, version: bill.version, status: 'CAPTURED' },
            data: { status: 'REJECTED', rejectCode: input.rejectCode, decidedByUserId: ctx.userId, decidedAt: new Date(), version: { increment: 1 } },
        });
        if (moved.count !== 1) throw erpStaleVersion('supplier bill', supplierBillView(bill));
        await logEvent(db, ctx, {
            action: 'ERP_SUPPLIER_BILL_REJECTED', entityType: 'ErpSupplierBill', entityId: bill.id,
            detailsJson: audit('erp_supplier_bill_rejected', {
                bookId: bill.bookId, supplierId: bill.supplierId, rejectCode: input.rejectCode, duplicateOfBillId: bill.duplicateOfBillId,
            }),
        });
        return readBill(db, ctx, bill.id);
    });
    return supplierBillView(row);
}

// ─── Reads ────────────────────────────────────────────────────────────────

export async function getErpSupplierBill(ctx: RequestContext, billId: string) {
    await assertErp(ctx, 'view', 'ErpSupplierBill', billId);
    return runInTenantContext(ctx, async (db) => {
        const bill = await readBill(db, ctx, billId);
        const [view] = await withBillPartiesInTx(db, ctx.tenantId, [supplierBillView(bill)]);
        return { ...view, vatCheck: await supplierVatCheckInTx(db, ctx.tenantId, bill) };
    });
}

/** What was known of a foreign supplier's VAT number when the bill was approved, and what is known now. It decides nothing. */
async function supplierVatCheckInTx(db: PrismaTx, tenantId: string, bill: ErpSupplierBillRow) {
    const on = bill.documentDay ?? bill.createdAt;
    const registration = await db.erpTaxRegistration.findFirst({
        where: { tenantId, supplierId: bill.supplierId, registrationKind: 'VAT', validFrom: { lte: on }, OR: [{ validTo: null }, { validTo: { gte: on } }] },
        orderBy: [{ validFrom: 'desc' }, { id: 'asc' }], select: { countryCode: true, registrationNumber: true },
    });
    const number = registration ? viesNumberOf(registration.countryCode, registration.registrationNumber) : null;
    if (!number || !restsOnNumber(number)) return null;
    return vatStandingInTx(db, tenantId, number, bill.status === 'APPROVED' ? bill.decidedAt : null);
}
export type ErpSupplierBillDetail = Awaited<ReturnType<typeof getErpSupplierBill>>;

export interface ErpSupplierBillListQuery {
    bookId?: string;
    supplierId?: string;
    status?: 'CAPTURED' | 'APPROVED' | 'REJECTED';
    limit?: number;
    cursor?: string;
}

export async function listErpSupplierBills(ctx: RequestContext, query: ErpSupplierBillListQuery = {}) {
    await assertErp(ctx, 'view', 'ErpSupplierBill');
    const take = erpPageSize(query.limit);
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.erpSupplierBill.findMany({
            where: {
                tenantId: ctx.tenantId,
                ...(query.bookId ? { bookId: query.bookId } : {}),
                ...(query.supplierId ? { supplierId: query.supplierId } : {}),
                ...(query.status ? { status: query.status } : {}),
            },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: take + 1,
            ...(query.cursor && isErpRecordId(query.cursor) ? { cursor: { id: query.cursor }, skip: 1 } : {}),
            select: billSelect,
        });
        const page = rows.slice(0, take);
        const items = await withBillPartiesInTx(db, ctx.tenantId, page.map(supplierBillView));
        return { items, nextCursor: rows.length > take ? page[page.length - 1].id : null };
    });
}

async function readStream(stream: NodeJS.ReadableStream, maxBytes: number): Promise<Buffer> {
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of stream as AsyncIterable<Buffer | string>) {
        const piece = typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk);
        total += piece.length;
        if (total > maxBytes) throw new ConflictError('The stored document is larger than it was.', { reason: 'ERP_BILL_FILE_ALTERED' });
        chunks.push(piece);
    }
    return Buffer.concat(chunks);
}

/** The name a bill's file is handed out under: it is stored without the one it came with. */
export function supplierBillFileName(bill: { readonly id: string; readonly mimeType: string }): string {
    return `supplier-bill-${bill.id}.${EXTENSION[bill.mimeType] ?? 'bin'}`;
}

/**
 * A bill's original file, exactly as uploaded: its hash and size are checked on every read.
 * Null when there is no such bill. The bytes are read after the transaction. Whoever calls
 * this has asked who may see the bill: its own page does, and the owner's export (#6956).
 */
export async function findSupplierBillFile(db: PrismaTx, tenantId: string, billId: string) {
    const bill = await db.erpSupplierBill.findFirst({
        where: { id: billId, tenantId }, select: { id: true, fileRecordId: true, fileSha256: true, sizeBytes: true, mimeType: true },
    });
    if (!bill) return null;
    const file = await db.fileRecord.findFirst({
        where: { id: bill.fileRecordId, tenantId }, select: { pathKey: true, sha256: true, scanStatus: true, storageProvider: true },
    });
    const altered = () => new ConflictError('The stored document does not check out.', { reason: 'ERP_BILL_FILE_ALTERED' });
    if (!file || file.sha256 !== bill.fileSha256) throw altered();
    if (!isDownloadAllowed(file.scanStatus)) throw forbidden(getBlockedReason());
    return {
        read: async () => {
            const store = getProviderByName(file.storageProvider as StorageProviderType);
            const bytes = await readStream(store.readStream(file.pathKey), ERP_BILL_MAX_BYTES);
            if (bytes.length !== bill.sizeBytes || fileSha256(bytes) !== bill.fileSha256) throw altered();
            return { bytes, sha256: bill.fileSha256, mimeType: bill.mimeType, fileName: supplierBillFileName(bill) };
        },
    };
}

/** The original file of a bill, for whoever may read the books. */
export async function readErpSupplierBillFile(ctx: RequestContext, billId: string) {
    await assertErp(ctx, 'view', 'ErpSupplierBill', billId);
    const file = await runInTenantContext(ctx, async (db) => {
        await readBill(db, ctx, billId);
        return findSupplierBillFile(db, ctx.tenantId, billId);
    });
    if (!file) throw notFound('Supplier bill not found.');
    return file.read();
}
