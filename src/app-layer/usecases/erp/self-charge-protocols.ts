/**
 * Self-charge protocols (ЗДДС чл. 117): the document by which a book charges
 * itself the VAT of a service, or goods from the EU, bought from abroad.
 *
 * A protocol is about one approved supplier bill that charged no VAT. Its
 * base is the bill's net in the period's currency, at the euro rate the bill
 * was approved with; the tax is worked out here. It takes the next number of
 * the book's protocol series, gapless and apart from the invoices', under the
 * book's lock, and is issued within fifteen days of its tax point.
 *
 * What it says never changes. A wrong one is voided, keeping its number, and
 * another is issued, until a VAT return that reports its bill is approved.
 * Issuing and voiding are the act of the area that issues documents (SALES): a
 * book whose documents the former system still issues is refused, and so is one
 * on hold after a restore. In a rehearsal the number starts with TEST.
 * Nothing here posts a journal: the tax charged and the tax deducted are
 * equal, and the return reports both from the bill's own entry.
 *
 * @module usecases/erp/self-charge-protocols
 */
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { dateAsDay, dayAsDate, isCalendarDay, periodBounds, periodOfDay } from '@/lib/erp/books';
import type { DocumentLocale } from '@/lib/erp/documents/format';
import { renderProtocolPdf } from '@/lib/erp/documents/protocol-pdf';
import { inEuroMinor, storedBillLines, vatOf } from '@/lib/erp/pricing';
import {
    ERP_PROTOCOL_GROUNDS, ERP_PROTOCOL_VOID_CODES, PROTOCOL_RATE_BP, protocolDayAllowed, protocolGroundsFor,
    type ErpProtocolContent, type ErpProtocolGround, type ErpProtocolVoidCode,
} from '@/lib/erp/protocols';
import { formatDocumentNumber, nextDocumentNumber } from '@/lib/erp/sales';
import { REHEARSAL_NUMBER_PREFIX } from '@/lib/erp/cutover/areas';
import { ERP_ISSUANCE_ACTIVE } from '@/lib/erp/issuance-brake';
import { inPeriodCurrency } from '@/lib/erp/vat/classify';
import { contentHashOf } from '@/lib/erp/vat/hash';
import { isOtherMemberStateVat, vatPrefixOfCountry } from '@/lib/erp/vat/ruleset';
import { readPolicyInForceInTx } from './books';
import { lockErpBook } from './book-lock';
import { assertErpEffectsOpenInTx, isErpRehearsalInTx } from './cutover/authority';
import { asJson, oneOf, reportedInFrozenPackageInTx } from './tax-support';
import {
    assertErp, assertErpCommandId, assertErpPerson, erpFingerprint, erpPageSize, erpStaleVersion, holdsErpKey, isErpPerson, isErpRecordId,
} from './policy';

/** The policy series protocols are numbered in. */
export const ERP_PROTOCOL_SERIES_KIND = 'PROTOCOL';

const protocolSelect = {
    id: true, bookId: true, billId: true, number: true, documentNumber: true, taxPointDay: true, protocolDay: true, groundCode: true,
    chargedRateBp: true, supplierJson: true, bookJson: true, billJson: true, supplyLabel: true, baseMinor: true, vatMinor: true, currency: true,
    contentHash: true, protocolStatus: true, voidCode: true, voidedByUserId: true, voidedAt: true, commandHash: true, createdByUserId: true,
    version: true, createdAt: true,
} satisfies Prisma.ErpSelfChargeProtocolSelect;
type ProtocolRow = Prisma.ErpSelfChargeProtocolGetPayload<{ select: typeof protocolSelect }>;

/** What an issued protocol keeps of its parties and its bill, read back as it was frozen. */
const storedSupplier = z.object({ legalName: z.string(), countryCode: z.string(), vatNumber: z.string().nullable() }).strict();
const storedBook = z.object({ entityLabel: z.string(), taxpayerId: z.string(), vatNumber: z.string().nullable() }).strict();
const storedBill = z.object({
    number: z.string(), day: z.string(), currency: z.string(), netMinor: z.number().int(), eurRate: z.string().nullable(), eurRateDay: z.string().nullable(),
}).strict();

function contentOf(p: ProtocolRow): ErpProtocolContent {
    return {
        documentNumber: p.documentNumber, taxPointDay: dateAsDay(p.taxPointDay), protocolDay: dateAsDay(p.protocolDay),
        groundCode: p.groundCode as ErpProtocolGround, chargedRateBp: p.chargedRateBp, supplier: storedSupplier.parse(p.supplierJson),
        book: storedBook.parse(p.bookJson), bill: storedBill.parse(p.billJson),
        supplyLabel: p.supplyLabel, baseMinor: p.baseMinor, vatMinor: p.vatMinor, currency: p.currency,
    };
}

export function protocolView(p: ProtocolRow) {
    return {
        id: p.id, bookId: p.bookId, billId: p.billId, number: p.number, ...contentOf(p), contentHash: p.contentHash, protocolStatus: p.protocolStatus,
        voidCode: p.voidCode, voidedByUserId: p.voidedByUserId, voidedAt: p.voidedAt, createdByUserId: p.createdByUserId, version: p.version, createdAt: p.createdAt,
    };
}
export type ErpSelfChargeProtocolView = ReturnType<typeof protocolView>;

async function readProtocol(db: PrismaTx, ctx: RequestContext, protocolId: string): Promise<ProtocolRow> {
    if (!isErpRecordId(protocolId)) throw notFound('Protocol not found.');
    const row = await db.erpSelfChargeProtocol.findFirst({ where: { id: protocolId, tenantId: ctx.tenantId }, select: protocolSelect });
    if (!row) throw notFound('Protocol not found.');
    return row;
}

/** The live protocol of each named bill. */
export async function liveProtocolsInTx(db: PrismaTx, tenantId: string, billIds: readonly string[]): Promise<Map<string, ErpSelfChargeProtocolView>> {
    if (billIds.length === 0) return new Map();
    const rows = await db.erpSelfChargeProtocol.findMany({
        where: { tenantId, billId: { in: [...billIds] }, protocolStatus: 'ISSUED' }, select: protocolSelect, take: billIds.length,
    });
    return new Map(rows.map((r) => [r.billId, protocolView(r)]));
}

export interface ErpProtocolInput {
    commandId: string;
    billId: string;
    groundCode: string;
    /** What was bought, as the protocol names it. */
    supplyLabel: string;
    /** The day the tax became due: for a service, the day it was completed. */
    taxPointDay: string;
    protocolDay: string;
}

function cleanInput(input: ErpProtocolInput) {
    const commandId = assertErpCommandId(input.commandId);
    if (!isErpRecordId(input.billId)) throw notFound('Supplier bill not found.');
    const groundCode = oneOf(input.groundCode, ERP_PROTOCOL_GROUNDS, 'groundCode');
    const supplyLabel = sanitizePlainText(typeof input.supplyLabel === 'string' ? input.supplyLabel : '').replace(/\s+/g, ' ').trim();
    if (supplyLabel.length < 1 || supplyLabel.length > 200) throw badRequest('Say what was bought, in up to 200 characters.', { reason: 'ERP_FIELD_INVALID', field: 'supplyLabel' });
    for (const field of ['taxPointDay', 'protocolDay'] as const) {
        if (!isCalendarDay(input[field])) throw badRequest('A day is written YYYY-MM-DD.', { reason: 'ERP_FIELD_INVALID', field });
    }
    if (!protocolDayAllowed(input.taxPointDay, input.protocolDay)) {
        throw badRequest('A protocol is issued on its tax point or within fifteen days after it.', { reason: 'ERP_PROTOCOL_DAY', field: 'protocolDay' });
    }
    return { commandId, billId: input.billId, groundCode, supplyLabel, taxPointDay: input.taxPointDay, protocolDay: input.protocolDay };
}

/** The bill, its supplier and the book as the protocol names them, or a refusal. */
async function readParties(db: PrismaTx, ctx: RequestContext, billId: string, groundCode: ErpProtocolGround, taxPointDay: string) {
    const bill = await db.erpSupplierBill.findFirst({
        where: { id: billId, tenantId: ctx.tenantId },
        select: { bookId: true, supplierId: true, status: true, billNumber: true, documentDay: true, currency: true, netMinor: true, vatMinor: true, linesJson: true, eurRate: true, eurRateDay: true },
    });
    if (!bill) throw notFound('Supplier bill not found.');
    if (bill.status !== 'APPROVED' || !bill.billNumber || !bill.documentDay || !bill.currency || bill.netMinor === null) {
        throw new ConflictError('A protocol is about an approved bill.', { reason: 'ERP_BILL_STATE' });
    }
    if (bill.vatMinor !== 0) throw new ConflictError('The supplier charged VAT on this bill, so there is none to charge yourself.', { reason: 'ERP_PROTOCOL_BILL_HAS_VAT' });
    const supplier = await db.erpSupplier.findFirst({
        where: { id: bill.supplierId, tenantId: ctx.tenantId },
        select: {
            legalName: true, countryCode: true,
            taxRegistrations: { where: { registrationKind: 'VAT' }, orderBy: { validFrom: 'desc' }, take: 20, select: { countryCode: true, registrationNumber: true, validFrom: true, validTo: true } },
        },
    });
    if (!supplier) throw notFound('Supplier not found.');
    const vat = supplier.taxRegistrations.find((r) => dateAsDay(r.validFrom) <= taxPointDay && (r.validTo === null || taxPointDay <= dateAsDay(r.validTo)));
    const vatNumber = vat ? `${vatPrefixOfCountry(vat.countryCode)}${vat.registrationNumber}` : null;
    if (!protocolGroundsFor(supplier.countryCode).includes(groundCode)) {
        throw badRequest('This ground does not fit the supplier\'s country.', { reason: 'ERP_PROTOCOL_GROUND', field: 'groundCode', countryCode: supplier.countryCode });
    }
    if (groundCode === 'GOODS_FROM_EU' && !isOtherMemberStateVat(vatNumber)) {
        throw new ConflictError('Goods from the EU need the supplier\'s VAT number there.', { reason: 'ERP_PROTOCOL_SUPPLIER_VAT' });
    }
    return {
        bookId: bill.bookId,
        lineNets: storedBillLines(bill.linesJson).map((l) => l.netMinor),
        supplier: { legalName: supplier.legalName, countryCode: supplier.countryCode, vatNumber },
        bill: {
            number: bill.billNumber, day: dateAsDay(bill.documentDay), currency: bill.currency, netMinor: bill.netMinor,
            eurRate: bill.eurRate, eurRateDay: bill.eurRateDay ? dateAsDay(bill.eurRateDay) : null,
        },
    };
}

/** The base and the tax in the period's currency, line by line as the bill's entry in the return is worked out. */
function chargedOn(currency: string, bill: ErpProtocolContent['bill'], lineNets: readonly number[]): { baseMinor: number; vatMinor: number } {
    const { eurRate } = bill;
    let baseMinor = 0;
    let vatMinor = 0;
    for (const net of lineNets) {
        const base = inPeriodCurrency(eurRate ? inEuroMinor(net, eurRate) : net, eurRate ? 'EUR' : bill.currency, currency);
        if (base === null) throw new ConflictError('The bill is in another currency and was approved with no euro rate.', { reason: 'ERP_PROTOCOL_NO_RATE' });
        baseMinor += base;
        vatMinor += vatOf(base, PROTOCOL_RATE_BP);
    }
    return { baseMinor, vatMinor };
}

/** Issue the protocol of a bill. The same command again answers with it. */
export async function issueErpSelfChargeProtocol(ctx: RequestContext, input: ErpProtocolInput) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpSelfChargeProtocol', input.billId ?? '-');
    const c = cleanInput(input);
    const commandHash = erpFingerprint(c);
    return runInTenantContext(ctx, async (db) => {
        const facts = await readParties(db, ctx, c.billId, c.groundCode, c.taxPointDay);
        await lockErpBook(db, facts.bookId);
        const before = await db.erpSelfChargeProtocol.findFirst({ where: { tenantId: ctx.tenantId, commandId: c.commandId }, select: protocolSelect });
        if (before) {
            if (before.commandHash !== commandHash) throw new ConflictError('This command id was used for another protocol.', { reason: 'ERP_COMMAND_REUSED' });
            return { ...protocolView(before), replayed: true };
        }
        if (!ERP_ISSUANCE_ACTIVE) throw new ConflictError('Issuance is paused while documents are recovered. Issued documents stay readable.', { reason: 'ERP_ISSUANCE_PAUSED' });
        const live = await db.erpSelfChargeProtocol.findFirst({ where: { tenantId: ctx.tenantId, billId: c.billId, protocolStatus: 'ISSUED' }, select: { id: true } });
        if (live) throw new ConflictError('This bill has a protocol. Void it before issuing another.', { reason: 'ERP_PROTOCOL_EXISTS', protocolId: live.id });
        const book = await db.erpBook.findFirst({ where: { id: facts.bookId, tenantId: ctx.tenantId }, select: { status: true, entityLabel: true, taxpayerId: true, vatNumber: true } });
        if (!book || book.status !== 'OPEN') throw new ConflictError('This book is archived.', { reason: 'ERP_BOOK_ARCHIVED' });
        const { series, currency } = await readNumbering(db, ctx, facts.bookId, c.taxPointDay);
        if (await reportedInFrozenPackageInTx(db, ctx.tenantId, facts.bookId, 'SUPPLIER_BILL', c.billId)) {
            throw new ConflictError('An approved VAT return reports this bill already.', { reason: 'ERP_PROTOCOL_REPORTED' });
        }
        const last = await db.erpSelfChargeProtocol.findFirst({ where: { tenantId: ctx.tenantId, bookId: facts.bookId }, orderBy: { number: 'desc' }, select: { number: true } });
        const { rehearsal } = await assertErpEffectsOpenInTx(db, ctx, { bookId: facts.bookId, domain: 'SALES', act: 'ISSUE' });
        const seriesPrefix = rehearsal ? REHEARSAL_NUMBER_PREFIX : series.prefix;
        const number = nextDocumentNumber(last?.number ?? null, rehearsal && !formatDocumentNumber(seriesPrefix, series.nextNumber) ? 1 : series.nextNumber);
        const documentNumber = formatDocumentNumber(seriesPrefix, number);
        if (!documentNumber) throw new ConflictError('The series has no ten-digit number left.', { reason: 'ERP_SERIES_EXHAUSTED' });
        const charged = chargedOn(currency, facts.bill, facts.lineNets);
        const content: ErpProtocolContent = {
            documentNumber, taxPointDay: c.taxPointDay, protocolDay: c.protocolDay, groundCode: c.groundCode, chargedRateBp: PROTOCOL_RATE_BP,
            supplier: facts.supplier, book: { entityLabel: book.entityLabel, taxpayerId: book.taxpayerId, vatNumber: book.vatNumber }, bill: facts.bill,
            supplyLabel: c.supplyLabel, ...charged, currency,
        };
        const row = await db.erpSelfChargeProtocol.create({
            data: {
                tenantId: ctx.tenantId, bookId: facts.bookId, billId: c.billId, seriesPrefix, number, documentNumber,
                taxPointDay: dayAsDate(c.taxPointDay), protocolDay: dayAsDate(c.protocolDay), groundCode: c.groundCode, chargedRateBp: content.chargedRateBp,
                supplierJson: asJson(content.supplier), bookJson: asJson(content.book), billJson: asJson(content.bill), supplyLabel: c.supplyLabel,
                ...charged, currency, contentHash: contentHashOf({ domain: 'inflect-erp-protocol/1', ...content }),
                commandId: c.commandId, commandHash, createdByUserId: ctx.userId as string,
            },
            select: protocolSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_PROTOCOL_ISSUED', entityType: 'ErpSelfChargeProtocol', entityId: row.id,
            detailsJson: { category: 'custom', event: 'erp_protocol_issued', bookId: row.bookId, billId: row.billId, documentNumber, groundCode: c.groundCode, contentHash: row.contentHash },
        });
        return { ...protocolView(row), replayed: false };
    });
}

/** The protocol series in force, and the currency of an open period of a book registered for VAT. */
async function readNumbering(db: PrismaTx, ctx: RequestContext, bookId: string, day: string) {
    const period = await db.erpFiscalPeriod.findFirst({ where: { tenantId: ctx.tenantId, bookId, periodCode: periodOfDay(day) }, select: { status: true } });
    if (!period) throw new ConflictError('No period is open for the tax point.', { reason: 'ERP_PERIOD_NOT_OPEN' });
    if (period.status !== 'OPEN') throw new ConflictError('The tax point\'s period is closed.', { reason: 'ERP_PERIOD_CLOSED' });
    const policy = await readPolicyInForceInTx(db, ctx.tenantId, bookId, day);
    if (!policy) throw new ConflictError('No accounting policy is in force on the tax point.', { reason: 'ERP_POLICY_MISSING' });
    if (policy.vatStatus !== 'REGISTERED') throw new ConflictError('A book not registered for VAT charges itself none here.', { reason: 'ERP_PROTOCOL_NOT_REGISTERED' });
    const series = policy.documentSeries.find((s) => s.documentKind === ERP_PROTOCOL_SERIES_KIND);
    if (!series) throw new ConflictError('The policy in force names no protocol series.', { reason: 'ERP_PROTOCOL_SERIES_MISSING' });
    return { series, currency: periodBounds(periodOfDay(day)).currency };
}

/** Void a protocol no approved return reports. It keeps its number. */
export async function voidErpSelfChargeProtocol(ctx: RequestContext, protocolId: string, input: { expectedVersion: number; voidCode: ErpProtocolVoidCode }) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpSelfChargeProtocol', protocolId);
    const voidCode = oneOf(input.voidCode, ERP_PROTOCOL_VOID_CODES, 'voidCode');
    return runInTenantContext(ctx, async (db) => {
        await lockErpBook(db, (await readProtocol(db, ctx, protocolId)).bookId);
        const p = await readProtocol(db, ctx, protocolId);
        if (p.protocolStatus === 'VOIDED' && p.voidCode === voidCode && p.version === input.expectedVersion + 1) return { ...protocolView(p), replayed: true };
        if (p.version !== input.expectedVersion) throw erpStaleVersion('protocol', protocolView(p));
        if (p.protocolStatus !== 'ISSUED') throw new ConflictError('Only an issued protocol is voided.', { reason: 'ERP_PROTOCOL_STATE' });
        if (await reportedInFrozenPackageInTx(db, ctx.tenantId, p.bookId, 'SUPPLIER_BILL', p.billId)) {
            throw new ConflictError('An approved VAT return reports this protocol. Withdraw the return first.', { reason: 'ERP_PROTOCOL_REPORTED' });
        }
        await assertErpEffectsOpenInTx(db, ctx, { bookId: p.bookId, domain: 'SALES', act: 'ISSUE' });
        const moved = await db.erpSelfChargeProtocol.updateMany({
            where: { id: p.id, tenantId: ctx.tenantId, version: p.version, protocolStatus: 'ISSUED' },
            data: { protocolStatus: 'VOIDED', voidCode, voidedByUserId: ctx.userId, voidedAt: new Date(), version: p.version + 1 },
        });
        if (moved.count !== 1) throw erpStaleVersion('protocol', protocolView(p));
        const row = await readProtocol(db, ctx, protocolId);
        await logEvent(db, ctx, {
            action: 'ERP_PROTOCOL_VOIDED', entityType: 'ErpSelfChargeProtocol', entityId: row.id,
            detailsJson: { category: 'custom', event: 'erp_protocol_voided', bookId: row.bookId, billId: row.billId, documentNumber: row.documentNumber, voidCode },
        });
        return { ...protocolView(row), replayed: false };
    });
}

const mayManage = (ctx: RequestContext) => isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_manage');

export async function getErpSelfChargeProtocol(ctx: RequestContext, protocolId: string) {
    await assertErp(ctx, 'view', 'ErpSelfChargeProtocol', protocolId);
    const row = await runInTenantContext(ctx, (db) => readProtocol(db, ctx, protocolId));
    return { ...protocolView(row), can: { void: mayManage(ctx) && row.protocolStatus === 'ISSUED' } };
}

/** A book's protocols, newest number first. */
export async function listErpSelfChargeProtocols(ctx: RequestContext, query: { bookId: string; status?: string; billId?: string; cursor?: string; limit?: number }) {
    await assertErp(ctx, 'view', 'ErpSelfChargeProtocol', query.bookId);
    const take = erpPageSize(query.limit);
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.erpSelfChargeProtocol.findMany({
            where: {
                tenantId: ctx.tenantId, bookId: query.bookId, ...(query.billId ? { billId: query.billId } : {}),
                ...(query.status ? { protocolStatus: oneOf(query.status, ['ISSUED', 'VOIDED'] as const, 'status') } : {}),
            },
            orderBy: { number: 'desc' }, take: take + 1, select: protocolSelect,
            ...(query.cursor && isErpRecordId(query.cursor) ? { cursor: { id: query.cursor }, skip: 1 } : {}),
        });
        const page = rows.slice(0, take);
        return { items: page.map(protocolView), nextCursor: rows.length > take ? page[page.length - 1].id : null, can: { manage: mayManage(ctx) } };
    });
}

/** The protocol as a PDF, from its frozen content and only while that still hashes to what was issued. */
export async function printErpSelfChargeProtocol(ctx: RequestContext, protocolId: string, locale: DocumentLocale) {
    await assertErp(ctx, 'view', 'ErpSelfChargeProtocol', protocolId);
    const { row, rehearsal } = await runInTenantContext(ctx, async (db) => ({
        row: await readProtocol(db, ctx, protocolId), rehearsal: await isErpRehearsalInTx(db, ctx.tenantId),
    }));
    const content = contentOf(row);
    if (contentHashOf({ domain: 'inflect-erp-protocol/1', ...content }) !== row.contentHash) {
        throw new ConflictError('This document no longer reads as it was issued.', { reason: 'ERP_PROTOCOL_ALTERED' });
    }
    const bytes = await renderProtocolPdf({ content, contentHash: row.contentHash, issuedAt: row.createdAt, voided: row.protocolStatus === 'VOIDED', rehearsal, locale });
    return { bytes, fileName: `protocol-${row.documentNumber}-${locale}.pdf` };
}
