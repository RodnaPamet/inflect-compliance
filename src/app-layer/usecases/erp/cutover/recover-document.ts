/**
 * Recording again a sales document a database restore lost (Inflect Business
 * P27, rule 13).
 *
 * The document exists: the customer has it. So it is written here as it was,
 * with its own number, day and id, from the source it was made from, and it
 * takes no new number. It works while ERP is held, because the hold is
 * released only once every lost document is settled.
 *
 * It checks what issuing it checked (the source's lines, the buyer, the open
 * period, the VAT rules), except the pause on issuing, since nothing new is
 * issued. What the manifest says of the document (its hashes, its total) must
 * match what would be written, or nothing is written.
 *
 * The same id gives its journals the same event ids, so posting it again finds
 * a journal that survived rather than writing a second one. It is stored under
 * the command the first issuing would hash to, so a retry of that issuing
 * answers with this document.
 *
 * Writing and settling are one transaction; posting is the next one. A posting
 * that is refused leaves the document recorded, and the same call again
 * finishes it. The hold is not released before it is posted.
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError } from '@/lib/errors/types';
import { dateAsDay, isCalendarDay } from '@/lib/erp/books';
import { REHEARSAL_NUMBER_PREFIX } from '@/lib/erp/cutover/areas';
import { ERP_FISCAL_RECEIPT_CHANNELS_ACTIVE } from '@/lib/erp/issuance-brake';
import { ERP_LOST_DOCUMENT_VOIDS, type ErpRestoreManifestEffect } from '@/lib/erp/restore-hold';
import { priceSale, sourceContentHash, type SaleLine } from '@/lib/erp/routing';
import { storedBuyer, storedSaleLines } from '@/lib/erp/stored-documents';
import {
    creditNoteExceeds,
    ERP_NOTE_REASONS,
    formatDocumentNumber,
    issueDayAllowed,
    SALES_LAYOUT_FULL,
    renderedSha256,
    renderSalesDocument,
    saleHoldFor,
    salesContentHash,
    type ErpPaymentChannelCode,
    type FrozenBuyer,
} from '@/lib/erp/sales';
import { lockErpBook } from '../book-lock';
import { postErpSalesDocument, type ErpSalesPostingInput } from '../document-posting';
import { assertErpPerson, erpFingerprint, erpStaleVersion, isErpRecordId } from '../policy';
import { erpManifestOf, openErpHoldInTx } from '../restore-hold';
import { cleanLines } from '../routing';
import {
    abroadFacts, assertVatFits, bindWrittenSaleInTx, cleanChannel, cleanDueDay, cleanOutlet, completed, contentOf, documentSelect, ERP_SALES_SOURCE_SYSTEM, noteAccount, rateAsked, rateOfInvoice, saleRateInTx,
    getErpSalesDocument, isWrittenSaleRef, readBuyer, readDocument, readNumbering, readOpenPeriod, readSeller, salesDocumentView, writeDocument, type ErpSaleRateInput, type ErpSalesDocumentRow, type ErpSalesDocumentView, type ErpSalesWriteInput,
} from '../sales-documents';
import { reportedInFrozenPackageInTx } from '../tax-support';
import { isErpRehearsalInTx } from './authority';
import { isLostDocument, lockLostEffectInTx, lostEffectSettled, lostEffectView, numberTaken, settleLostEffectInTx, type ErpLostEffectRow } from './lost-effects';

/** The lost invoice, as it was issued. Its issue day and number are the lost effect's own. */
export interface ErpLostInvoiceInput extends ErpSaleRateInput {
    readonly kind: 'INVOICE';
    /** The source it was made from. An invoice written here lost its source with it, and gives its tax point instead. */
    readonly routedSourceId?: string;
    readonly taxPointDay?: string;
    /** The currency an invoice written here was in, when it was not the period's. */
    readonly currency?: string;
    readonly lines: SaleLine[];
    readonly customerId: string;
    readonly crmAccountId?: string | null;
    readonly dueDay: string;
    readonly paymentChannel: ErpPaymentChannelCode;
    readonly outletRef?: string | null;
    readonly advance?: boolean;
    /** The account it asked to be paid into, when it named one. */
    readonly payToIban?: string | null;
}

/** The lost note, as it was issued. */
export interface ErpLostNoteInput {
    readonly kind: 'DEBIT_NOTE' | 'CREDIT_NOTE';
    readonly invoiceId: string;
    readonly lines: SaleLine[];
    readonly noteReason: (typeof ERP_NOTE_REASONS)[number];
    readonly taxPointDay: string;
    readonly dueDay?: string | null;
    readonly paymentChannel: ErpPaymentChannelCode;
    readonly outletRef?: string | null;
}

export interface RecoverErpSalesDocumentInput {
    /** The lost effect's version. */
    readonly expectedVersion: number;
    /** What the document said. Not needed when it is here and only its void was lost. */
    readonly document?: ErpLostInvoiceInput | ErpLostNoteInput;
    /** The accounts it is posted to. Not needed for a document that was voided. */
    readonly posting?: Omit<ErpSalesPostingInput, 'expectedVersion'>;
    /** Why it was voided, for a document the manifest did not name. */
    readonly voidCode?: (typeof ERP_LOST_DOCUMENT_VOIDS)[number];
}

type WriteAgain = Omit<ErpSalesWriteInput, 'commandId' | 'series' | 'rehearsal' | 'again'> & { readonly prefix: string };

/** Record a lost sales document again, with its original number. The same call again answers with it, and finishes its posting. */
export async function recoverErpSalesDocument(ctx: RequestContext, lostEffectId: string, input: RecoverErpSalesDocumentInput) {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpLostEffect', lostEffectId);
    await assertErpPerson(ctx, 'accounting_manage', 'ErpLostEffect', lostEffectId);
    const outcome = await runInTenantContext(ctx, async (db) => {
        const effect = await lockLostEffectInTx(db, ctx, lostEffectId);
        if (effect.effectKind !== 'SALES_DOCUMENT') throw badRequest('Only a sales document is recorded again this way.', { reason: 'ERP_LOST_EFFECT_NOT_A_DOCUMENT' });
        if (effect.effectState === 'SETTLED') return { effect, row: await recoveredBefore(db, ctx, effect, input), replayed: true };
        if (effect.version !== input.expectedVersion) throw erpStaleVersion('lost effect', lostEffectView(ctx, effect));
        await lockErpBook(db, effect.bookId);
        const hold = await openErpHoldInTx(db, ctx.tenantId);
        const line = erpManifestOf(hold).effects.find((e) => e.kind === 'SALES_DOCUMENT' && e.reference === effect.effectReference);
        const voidCode = line ? line.voidCode ?? null : input.voidCode ?? null;
        if (voidCode !== null && !ERP_LOST_DOCUMENT_VOIDS.some((c) => c === voidCode)) throw badRequest('A void gives one of the listed reasons.', { reason: 'ERP_FIELD_INVALID', field: 'voidCode' });
        if (voidCode === null && !input.posting) throw postingNeeded();

        const number = effect.documentNumber as number;
        const carrying = await db.erpSalesDocument.findFirst({ where: { tenantId: ctx.tenantId, bookId: effect.bookId, number }, select: documentSelect });
        if (carrying && !(voidCode !== null && carrying.status === 'ISSUED' && isLostDocument(carrying, effect, hold.restoredFromAt))) throw numberTaken(carrying);
        let row = carrying ?? await writeAgain(db, ctx, effect, line, input);
        if (voidCode !== null) row = await voidAgain(db, ctx, row, voidCode);
        const settled = await settleLostEffectInTx(db, ctx, effect, { settlement: 'RECORDED_AGAIN', targetId: row.id, evidenceReference: null });
        return { effect: settled, row, replayed: false };
    });

    const { row } = outcome;
    const settled = { lostEffect: lostEffectView(ctx, outcome.effect), replayed: outcome.replayed };
    if (row.status !== 'ISSUED' || (row.journalId && !input.posting)) return { ...settled, document: await getErpSalesDocument(ctx, row.id), journals: [] };
    if (!input.posting) throw postingNeeded();
    const posted: { document: ErpSalesDocumentView; journals: Awaited<ReturnType<typeof postErpSalesDocument>>['journals'] }
        = await postErpSalesDocument(ctx, row.id, { ...input.posting, expectedVersion: row.version });
    return { ...settled, document: posted.document, journals: posted.journals };
}

function postingNeeded() {
    return badRequest('Name the accounts this document is posted to.', { reason: 'ERP_FIELD_INVALID', field: 'posting' });
}

/**
 * Void the document that took a lost document's number after the restore, and
 * before the hold. Voiding is otherwise refused while ERP is held. The lost one
 * is then settled outside ERP: a number has one document in a book, voided or
 * not.
 */
export async function voidErpNumberTakenAfterRestore(ctx: RequestContext, lostEffectId: string, input: { expectedVersion: number }): Promise<ErpSalesDocumentView> {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpLostEffect', lostEffectId);
    await assertErpPerson(ctx, 'accounting_manage', 'ErpLostEffect', lostEffectId);
    const row = await runInTenantContext(ctx, async (db) => {
        const effect = await lockLostEffectInTx(db, ctx, lostEffectId);
        if (effect.effectKind !== 'SALES_DOCUMENT') throw badRequest('Only a sales document is recorded again this way.', { reason: 'ERP_LOST_EFFECT_NOT_A_DOCUMENT' });
        if (effect.effectState === 'SETTLED') throw lostEffectSettled(effect);
        await lockErpBook(db, effect.bookId);
        const hold = await openErpHoldInTx(db, ctx.tenantId);
        const d = await db.erpSalesDocument.findFirst({ where: { tenantId: ctx.tenantId, bookId: effect.bookId, number: effect.documentNumber }, select: documentSelect });
        if (!d || isLostDocument(d, effect, hold.restoredFromAt)) throw new ConflictError('No other document here has this number.', { reason: 'ERP_RESTORE_NUMBER_FREE' });
        if (d.status === 'VOIDED' && d.version === input.expectedVersion + 1) return d;
        if (d.version !== input.expectedVersion) throw erpStaleVersion('sales document', salesDocumentView(d));
        if (d.status !== 'ISSUED') throw new ConflictError('Only an issued document is voided.', { reason: 'ERP_SALES_DOCUMENT_STATE' });
        if (await reportedInFrozenPackageInTx(db, ctx.tenantId, d.bookId, 'SALES_DOCUMENT', d.id)) {
            throw new ConflictError('A VAT return reports this document. Correct it by a note.', { reason: 'ERP_SALES_CORRECT_BY_NOTE' });
        }
        await readOpenPeriod(db, ctx, d.bookId, dateAsDay(d.taxPointDay));
        return voidAgain(db, ctx, d, 'DUPLICATE');
    });
    return salesDocumentView(row);
}

/** What was recorded again already: the same document answers, another is refused. */
async function recoveredBefore(db: PrismaTx, ctx: RequestContext, effect: ErpLostEffectRow, input: RecoverErpSalesDocumentInput): Promise<ErpSalesDocumentRow> {
    if (effect.settledCode !== 'RECORDED_AGAIN') throw lostEffectSettled(effect);
    const row = await readDocument(db, ctx, effect.settledTargetId as string);
    if (input.document && row.commandId === commandOf(effect) && !sameDocument(cleanDocument(input.document, dateAsDay(effect.happenedOn)), row)) {
        throw new ConflictError('This was recorded again with other content.', { reason: 'ERP_LOST_EFFECT_SETTLED', documentId: row.id });
    }
    return row;
}

function sameDocument(d: CleanInvoice | CleanNote, row: ErpSalesDocumentRow): boolean {
    if (d.kind !== 'INVOICE') return commandHashOf(d) === row.commandHash;
    const { taxPointDay, currency: _sale, ...asked } = d;
    return (taxPointDay === null || taxPointDay === dateAsDay(row.taxPointDay)) && commandHashOf({ ...asked, routedSourceId: d.routedSourceId ?? row.routedSourceId }) === row.commandHash;
}

const commandOf = (effect: ErpLostEffectRow): string => `erp-recover:${effect.id}`;

/** The document checked and written, with its own id and number. */
async function writeAgain(db: PrismaTx, ctx: RequestContext, effect: ErpLostEffectRow, line: ErpRestoreManifestEffect | undefined, input: RecoverErpSalesDocumentInput) {
    if (!input.document) throw badRequest('Say what the lost document said.', { reason: 'ERP_FIELD_INVALID', field: 'document' });
    const d = cleanDocument(input.document, dateAsDay(effect.happenedOn));
    const rehearsal = await isErpRehearsalInTx(db, ctx.tenantId);
    const { prefix: seriesPrefix, ...given } = d.kind === 'INVOICE' ? await invoiceAgain(db, ctx, effect, d) : await noteAgain(db, ctx, effect, d);
    const w = await completed(db, ctx, given);
    const held = saleHoldFor({
        channel: w.channel, kind: w.kind, outletRef: w.outletRef, buyerCountry: w.buyer.countryCode, receiptChannelsActive: ERP_FISCAL_RECEIPT_CHANNELS_ACTIVE,
        ...(w.layout === SALES_LAYOUT_FULL ? { abroad: { lines: w.lines, ...abroadFacts(w.buyer) } } : {}),
    });
    if (held) throw new ConflictError('ERP would hold this sale, so it cannot have issued it. Check the payment channel and the buyer.', { reason: 'ERP_RESTORE_SALE_HELD', holdCode: held });

    const prefix = rehearsal ? REHEARSAL_NUMBER_PREFIX : seriesPrefix;
    const number = effect.documentNumber as number;
    const content = contentOf(w, formatDocumentNumber(prefix, number));
    const differs = [
        ...(line?.documentKind !== undefined && line.documentKind !== w.kind ? ['documentKind'] : []),
        ...(line?.grossMinor !== undefined && line.grossMinor !== priceSale(w.lines).grossMinor ? ['grossMinor'] : []),
        ...(line?.contentSha256 !== undefined && line.contentSha256 !== salesContentHash(content) ? ['contentSha256'] : []),
        ...(line?.artifactSha256 !== undefined && line.artifactSha256 !== renderedSha256(renderSalesDocument(content, w.layout, rehearsal)) ? ['artifactSha256'] : []),
    ];
    if (differs.length > 0) {
        throw new ConflictError('This is not the document that was issued: it differs from what the manifest says of it. Nothing was written.', { reason: 'ERP_RESTORE_DOCUMENT_DIFFERS', differs });
    }
    // The id it had. A reference that was never an id gets a new one.
    const known = isErpRecordId(effect.effectReference) && (await db.erpSalesDocument.count({ where: { id: effect.effectReference, tenantId: ctx.tenantId } })) === 0;
    return writeDocument(db, ctx, {
        ...given, commandId: commandOf(effect), series: { prefix, nextNumber: number }, rehearsal, again: { ...(known ? { id: effect.effectReference } : {}), number, lostEffectId: effect.id },
    });
}

// ─── What the document said ───────────────────────────────────────────────

type CleanInvoice = ReturnType<typeof cleanInvoice>;
type CleanNote = ReturnType<typeof cleanNote>;

function cleanDocument(d: ErpLostInvoiceInput | ErpLostNoteInput, issueDay: string): CleanInvoice | CleanNote {
    if (d.kind === 'INVOICE') return cleanInvoice(d, issueDay);
    if (d.kind === 'DEBIT_NOTE' || d.kind === 'CREDIT_NOTE') return cleanNote(d, issueDay);
    throw badRequest('A document is an invoice, a debit note or a credit note.', { reason: 'ERP_FIELD_INVALID', field: 'kind' });
}

function cleanInvoice(d: ErpLostInvoiceInput, issueDay: string) {
    if (d.taxPointDay !== undefined && !isCalendarDay(d.taxPointDay)) throw badRequest('The tax point is YYYY-MM-DD.', { reason: 'ERP_FIELD_INVALID', field: 'taxPointDay' });
    return {
        kind: 'INVOICE' as const, routedSourceId: d.routedSourceId ?? null, taxPointDay: d.taxPointDay ?? null, lines: cleanLines(d.lines), customerId: d.customerId, crmAccountId: d.crmAccountId ?? null,
        issueDay, dueDay: cleanDueDay(issueDay, d.dueDay), paymentChannel: cleanChannel(d.paymentChannel), outletRef: cleanOutlet(d.outletRef), advance: d.advance === true,
        ...(d.payToIban ? { payToIban: d.payToIban } : {}), ...rateAsked(d),
        ...(d.currency ? { currency: d.currency } : {}),
    };
}

function cleanNote(d: ErpLostNoteInput, issueDay: string) {
    if (!ERP_NOTE_REASONS.some((r) => r === d.noteReason)) throw badRequest('A note gives one of the listed reasons.', { reason: 'ERP_FIELD_INVALID', field: 'noteReason' });
    const lines = cleanLines(d.lines);
    if (lines.some((l) => l.netMinor < 1)) throw badRequest('A note line is a positive net amount.', { reason: 'ERP_FIELD_INVALID', field: 'lines' });
    if (!isCalendarDay(d.taxPointDay)) throw badRequest('The tax point is YYYY-MM-DD.', { reason: 'ERP_FIELD_INVALID', field: 'taxPointDay' });
    if (d.kind === 'CREDIT_NOTE' && d.dueDay !== undefined && d.dueDay !== null) throw badRequest('A credit note has no due day.', { reason: 'ERP_FIELD_INVALID', field: 'dueDay' });
    return {
        kind: d.kind, invoiceId: d.invoiceId, lines, noteReason: d.noteReason, taxPointDay: d.taxPointDay, issueDay,
        dueDay: d.kind === 'DEBIT_NOTE' ? cleanDueDay(issueDay, d.dueDay) : null, paymentChannel: cleanChannel(d.paymentChannel), outletRef: cleanOutlet(d.outletRef),
    };
}

/** The hash `issueErpSalesInvoice` and `issueErpSalesNote` give the same request. */
const commandHashOf = (d: Omit<CleanInvoice, 'taxPointDay' | 'currency'> | CleanNote): string => erpFingerprint(d);

function assertIssueDay(taxPointDay: string, issueDay: string, kind: ErpSalesWriteInput['kind']): void {
    if (!issueDayAllowed(taxPointDay, issueDay, kind)) {
        throw new ConflictError('The lost document\'s issue day is not on its tax point or within the days the VAT Act gives after it.', { reason: 'ERP_SALES_ISSUE_DAY', taxPointDay, issueDay });
    }
}

async function sellerOf(db: PrismaTx, ctx: RequestContext, bookId: string) {
    const seller = await readSeller(db, ctx, bookId);
    if (seller.status !== 'OPEN') throw new ConflictError('This book is archived.', { reason: 'ERP_BOOK_ARCHIVED' });
    return seller;
}

/**
 * The source the invoice was made from. A written invoice and its source were
 * one transaction, so the restore lost both, and both are written again in one.
 */
async function sourceAgain(db: PrismaTx, ctx: RequestContext, effect: ErpLostEffectRow, d: CleanInvoice): Promise<string | null> {
    if (d.routedSourceId !== null) return d.routedSourceId;
    const ref = effect.sourceReference;
    if (ref === null || !isWrittenSaleRef(ref)) return null;
    if (d.taxPointDay === null) throw badRequest('Say the tax point the invoice printed.', { reason: 'ERP_FIELD_INVALID', field: 'taxPointDay' });
    return (await bindWrittenSaleInTx(db, ctx, { bookId: effect.bookId, ref, taxPointDay: d.taxPointDay, currency: d.currency, lines: d.lines })).id;
}

async function invoiceAgain(db: PrismaTx, ctx: RequestContext, effect: ErpLostEffectRow, d: CleanInvoice): Promise<WriteAgain> {
    const { taxPointDay: _printed, currency: _sale, ...asked } = d;
    const routedSourceId = await sourceAgain(db, ctx, effect, d);
    const binding = isErpRecordId(routedSourceId)
        ? await db.erpRoutedSource.findFirst({
            where: { id: routedSourceId, tenantId: ctx.tenantId },
            select: {
                id: true, bookId: true, issuer: true, status: true, reviewCode: true, sourceKind: true, sourceRef: true, sourceRevision: true, contractVersion: true,
                documentDay: true, currency: true, sourceHash: true,
            },
        })
        : null;
    if (!binding) {
        throw new ConflictError('The source of this invoice is lost too. Route it again first, with its own reference and lines, then record the invoice again.', { reason: 'ERP_RESTORE_SOURCE_MISSING' });
    }
    if (binding.bookId !== effect.bookId || binding.sourceRef !== effect.sourceReference) {
        throw new ConflictError('This is not the source the lost invoice was made from.', { reason: 'ERP_RESTORE_SOURCE_DIFFERS', sourceReference: effect.sourceReference });
    }
    const issued = await db.erpSalesDocument.findFirst({ where: { tenantId: ctx.tenantId, routedSourceId: binding.id, kind: 'INVOICE' }, select: { id: true, status: true } });
    if (issued) throw new ConflictError('This source revision already has its document.', { reason: 'ERP_SALES_SOURCE_ISSUED', documentId: issued.id, status: issued.status });
    if (binding.issuer !== 'NATIVE_ERP') throw new ConflictError('This source is issued by the external handoff, not by ERP.', { reason: 'ERP_SOURCE_NOT_NATIVE' });
    if (!(binding.status === 'ROUTED' || (binding.status === 'REVIEWED' && binding.reviewCode === 'CONFIRMED'))) {
        throw new ConflictError('This source is waiting for review or was voided.', { reason: 'ERP_SOURCE_NOT_ISSUABLE' });
    }
    const documentDay = dateAsDay(binding.documentDay);
    const hash = sourceContentHash({
        sourceKind: binding.sourceKind, sourceRef: binding.sourceRef, sourceRevision: binding.sourceRevision, contractVersion: binding.contractVersion, documentDay,
        currency: binding.currency, lines: d.lines,
    });
    if (hash !== binding.sourceHash) throw new ConflictError('These lines are not the routed revision\'s.', { reason: 'ERP_SALES_LINES_DIFFER' });
    if (binding.sourceKind === 'CRM_INVOICE_REQUEST') {
        const mapping = d.crmAccountId === null ? null : await db.erpCrmMapping.findFirst({
            where: { tenantId: ctx.tenantId, crmEntity: 'CRM_ACCOUNT', crmRecordId: d.crmAccountId, state: 'EFFECTIVE' }, select: { customerId: true },
        });
        if (!mapping || mapping.customerId !== d.customerId) throw new ConflictError('The CRM account is not mapped to this customer.', { reason: 'ERP_SALES_BUYER_UNMAPPED' });
    } else if (d.crmAccountId !== null) {
        throw badRequest('Only a CRM invoice request names a CRM account.', { reason: 'ERP_FIELD_INVALID', field: 'crmAccountId' });
    }
    assertIssueDay(documentDay, d.issueDay, 'INVOICE');
    const seller = await sellerOf(db, ctx, effect.bookId);
    const period = await readOpenPeriod(db, ctx, effect.bookId, documentDay);
    const rate = await saleRateInTx(db, { ...rateAsked(d), currency: binding.currency, periodCurrency: period.currency, taxPointDay: documentDay });
    const { series, vatRegistered } = await readNumbering(db, ctx, effect.bookId, documentDay);
    assertVatFits(d.lines, vatRegistered);
    return {
        bookId: effect.bookId, kind: 'INVOICE', advance: d.advance, routedSourceId: binding.id, relatesTo: null, noteReason: null, taxPointDay: documentDay, issueDay: d.issueDay,
        dueDay: d.dueDay, currency: binding.currency, rate, customerId: d.customerId, buyer: await readBuyer(db, ctx, d.customerId, documentDay), seller, lines: d.lines, vatRegistered,
        channel: d.paymentChannel, outletRef: d.outletRef, commandHash: commandHashOf({ ...asked, routedSourceId: binding.id }),
        prefix: series.prefix, payToIban: d.payToIban ?? null, refuseHold: false,
    };
}

async function noteAgain(db: PrismaTx, ctx: RequestContext, effect: ErpLostEffectRow, d: CleanNote): Promise<WriteAgain> {
    const invoice = isErpRecordId(d.invoiceId) ? await db.erpSalesDocument.findFirst({ where: { id: d.invoiceId, tenantId: ctx.tenantId }, select: documentSelect }) : null;
    if (!invoice) throw new ConflictError('The invoice of this note is lost too. Record the invoice again first.', { reason: 'ERP_RESTORE_SOURCE_MISSING' });
    if (invoice.bookId !== effect.bookId || ![invoice.id, invoice.documentNumber, String(invoice.number)].includes(effect.sourceReference)) {
        throw new ConflictError('This is not the invoice the lost note was made for.', { reason: 'ERP_RESTORE_SOURCE_DIFFERS', sourceReference: effect.sourceReference });
    }
    if (invoice.kind !== 'INVOICE' || invoice.status !== 'ISSUED' || !invoice.documentNumber) throw new ConflictError('A note relates to an issued invoice.', { reason: 'ERP_SALES_NOTE_TARGET' });
    if (d.taxPointDay < dateAsDay(invoice.taxPointDay)) throw badRequest('A note\'s tax point is on or after its invoice\'s.', { reason: 'ERP_FIELD_INVALID', field: 'taxPointDay' });
    assertIssueDay(d.taxPointDay, d.issueDay, d.kind);
    const seller = await sellerOf(db, ctx, effect.bookId);
    const period = await readOpenPeriod(db, ctx, effect.bookId, d.taxPointDay);
    const rate = rateOfInvoice(invoice, period.currency);
    const { series, vatRegistered } = await readNumbering(db, ctx, effect.bookId, d.taxPointDay);
    assertVatFits(d.lines, vatRegistered);
    if (d.kind === 'CREDIT_NOTE') {
        const history = await db.erpSalesDocument.findMany({
            where: { tenantId: ctx.tenantId, relatesToDocumentId: invoice.id, status: 'ISSUED' }, select: { kind: true, linesJson: true }, take: 500,
        });
        const over = creditNoteExceeds(
            storedSaleLines(invoice.linesJson), history.map((h) => ({ kind: h.kind as 'DEBIT_NOTE' | 'CREDIT_NOTE', lines: storedSaleLines(h.linesJson) })), d.lines,
        );
        if (over.length > 0) throw new ConflictError('A credit note credits more than is left on the invoice.', { reason: 'ERP_SALES_CREDIT_EXCEEDS', vatRatesBp: over });
    }
    return {
        bookId: effect.bookId, kind: d.kind, advance: false, routedSourceId: null, relatesTo: { id: invoice.id, documentNumber: invoice.documentNumber }, noteReason: d.noteReason,
        taxPointDay: d.taxPointDay, issueDay: d.issueDay, dueDay: d.dueDay, currency: invoice.currency, rate, customerId: invoice.customerId,
        buyer: storedBuyer(invoice.buyerJson), seller, lines: d.lines, vatRegistered, channel: d.paymentChannel, outletRef: d.outletRef,
        commandHash: commandHashOf(d), prefix: series.prefix, payToIban: noteAccount(invoice, d.issueDay), refuseHold: false,
    };
}

/** Void an issued document while ERP is held: never one that is posted or has notes. */
async function voidAgain(db: PrismaTx, ctx: RequestContext, row: ErpSalesDocumentRow, voidCode: string): Promise<ErpSalesDocumentRow> {
    const posting = row.journalId !== null || (await db.erpSourceEvent.count({
        where: { tenantId: ctx.tenantId, bookId: row.bookId, sourceSystem: ERP_SALES_SOURCE_SYSTEM, sourceId: row.id, journal: { status: { not: 'DISCARDED' } } },
    })) > 0;
    const notes = await db.erpSalesDocument.count({ where: { tenantId: ctx.tenantId, relatesToDocumentId: row.id, status: { not: 'VOIDED' } } });
    if (posting || notes > 0) throw new ConflictError('This document is posted or has notes, so it is corrected by a note, not voided.', { reason: 'ERP_SALES_CORRECT_BY_NOTE', documentId: row.id });
    const moved = await db.erpSalesDocument.updateMany({
        where: { id: row.id, tenantId: ctx.tenantId, status: 'ISSUED', version: row.version },
        data: { status: 'VOIDED', voidCode, voidedByUserId: ctx.userId ?? null, voidedAt: new Date(), version: row.version + 1 },
    });
    if (moved.count !== 1) throw erpStaleVersion('sales document', { id: row.id });
    await logEvent(db, ctx, {
        action: 'ERP_SALES_DOCUMENT_VOIDED', entityType: 'ErpSalesDocument', entityId: row.id,
        detailsJson: { category: 'custom', event: 'erp_sales_document_voided', bookId: row.bookId, documentNumber: row.documentNumber, voidCode, afterRestore: true },
    });
    return readDocument(db, ctx, row.id);
}
