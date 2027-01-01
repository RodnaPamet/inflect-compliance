/**
 * An issuing module answers CRM's invoice request (Inflect Business; D8, D16).
 *
 * ERP receives a CRM invoice request by value, naming CRM's invoice intent,
 * and issues the invoice in its own books. It then tells CRM, by value again
 * (`crm-invoice-issued/1`), and this records it on the intent:
 *
 *   - an intent finance has not taken (QUEUED, HELD) becomes LINKED, with
 *     issuer ERP and the document's number and day, when the figures are the
 *     intent's. When they are not, a queued intent is HELD instead
 *     (`ERP_FIGURES_DIFFER`), so nobody hands off or issues a second invoice
 *     before a person has looked;
 *   - an intent already handed off or linked is never overwritten: ERP's
 *     invoice waits IN_REVIEW on it, as a different external reference does;
 *   - an intent being issued through a connection, already in review, or held
 *     with other figures takes nothing. ERP's invoice is recorded beside it
 *     (`CrmInvoiceErpNotice`), as it is for the queued intent held above, and
 *     nothing else issues an invoice for the intent until finance settles it
 *     (`invoice-erp-notices.ts`) or ERP voids it.
 *
 * A void in ERP's books is a VOIDED fact on the invoice, linked or waiting in
 * review (where it can then only be dismissed), and settles one recorded beside
 * the intent. An answer states the document as it stands, so an
 * answer after the void records both.
 *
 * AT MOST ONCE. The command id is the issuer's document id, in a spelling no
 * caller's command id can take, unique per workspace on the link, the event
 * and the fact; it is asked under the intent's row lock. The same document
 * told differently is refused, never applied.
 *
 * It acts as the workspace's system user and asks finance for nothing: finance
 * approved the request when it was offered, and a review stays finance's.
 */
import type { CrmInvoiceIntentStatus } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, internal } from '@/lib/errors/types';
import { factRefusal } from '@/lib/crm/invoice-status';
import { foldInvoiceReferenceKey } from '@/lib/crm/invoice-reference';
import { CRM_INVOICE_ISSUED_JOB, parseCrmInvoiceIssued, type CrmInvoiceIssued } from '@/lib/modules/crm/contract/invoice-issued';
import { intentSelect, linkSelect, type IntentRow, type LinkRow } from './invoice-intents';
import { CRM_ERP_NOTICE_VOIDED } from '@/lib/crm/invoice-erp-notice';
import { erpIssuedCommandId as issuedCommandId, erpVoidedCommandId as voidedCommandId, takeErpInvoiceInTx } from './invoice-erp-notices';
import { CRM_INVOICE_STATUS_ROWS_MAX, factSelect, toFactFacts } from './invoice-status-view';

export type CrmInvoiceIssuedOutcome =
    /** The intent now has its invoice. */
    | 'LINKED'
    /** The intent had been handed off or linked: finance decides. */
    | 'IN_REVIEW'
    /** The invoice's figures are not the intent's: held for finance. */
    | 'HELD'
    /** The invoice, linked or in review, is void in the issuer's books. */
    | 'VOIDED'
    /** ERP voided an invoice the intent could not take: it no longer blocks another. */
    | 'CLEARED'
    /** Everything the answer says is already recorded. */
    | 'ALREADY_APPLIED'
    /** The request names no invoice intent of this workspace. */
    | 'NO_INTENT'
    /** The document was told before with other content: refused. */
    | 'CONTENT_DIFFERS'
    /** The intent is being issued, in review or held: a person settles it. */
    | 'NOT_APPLIED';

/** Record one answer. The message is checked again here: a queue payload is not a type. */
export async function applyCrmInvoiceIssued(input: CrmInvoiceIssued): Promise<CrmInvoiceIssuedOutcome> {
    const message = parseCrmInvoiceIssued(input);
    if (!message) throw badRequest('That is not an answer to an invoice request.', { reason: 'CRM_INVOICE_ISSUED_MALFORMED' });
    const referenceKey = foldInvoiceReferenceKey(message.documentNumber);
    if (referenceKey === null) throw badRequest('That is not an answer to an invoice request.', { reason: 'CRM_INVOICE_ISSUED_MALFORMED' });
    const ctx = await buildTenantSystemJobContext({
        tenantId: message.tenantId,
        job: CRM_INVOICE_ISSUED_JOB,
        discriminator: message.documentId,
    });
    return runInTenantContext(ctx, async (db) => {
        // The number's lock, then the intent's row: the order finance's own
        // recording takes them in, so a typed number and this one see each other.
        await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `crm-invoice-reference:${ctx.tenantId}:${referenceKey}`);
        await db.$queryRawUnsafe(
            'SELECT "id" FROM "CrmInvoiceIntent" WHERE "tenantId" = $1 AND "id" = $2 FOR UPDATE',
            ctx.tenantId,
            message.requestRef,
        );
        const intent = await db.crmInvoiceIntent.findFirst({ where: { tenantId: ctx.tenantId, id: message.requestRef }, select: intentSelect });
        if (!intent) return 'NO_INTENT';

        const told = await alreadyTold(db, ctx, message);
        if (told && (told.commandFingerprint !== message.contentDigest || told.intentId !== intent.id)) return 'CONTENT_DIFFERS';
        const issued = !told ? await recordIssued(db, ctx, intent, message, referenceKey)
            : (await recordMissingNotice(db, ctx, intent, message)) ? 'HELD' : 'ALREADY_APPLIED';
        if (!message.voidedAt) return issued;
        const cleared = await clearVoidedNotice(db, ctx, intent.id, message);
        if (issued === 'HELD' || issued === 'NOT_APPLIED') return issued;
        return (await recordVoid(db, ctx, intent.id, message)) ?? (cleared ? 'CLEARED' : issued);
    });
}

/** What an earlier answer about this document wrote: its link, the hold its figures raised, or its row beside the intent. */
async function alreadyTold(db: PrismaTx, ctx: RequestContext, message: CrmInvoiceIssued) {
    const where = { tenantId: ctx.tenantId, commandId: issuedCommandId(message.documentId) };
    const select = { intentId: true, commandFingerprint: true } as const;
    const applied = (await db.crmInvoiceLink.findFirst({ where, select })) ?? (await db.crmInvoiceIntentEvent.findFirst({ where, select }));
    if (applied) return applied;
    const notice = await db.crmInvoiceErpNotice.findFirst({
        where: { tenantId: ctx.tenantId, issuerDocumentId: message.documentId },
        select: { intentId: true, contentDigest: true },
    });
    return notice && { intentId: notice.intentId, commandFingerprint: notice.contentDigest };
}

/** ERP's invoice beside an intent that cannot take it. Until it is settled the intent takes no other. */
async function recordNotice(db: PrismaTx, ctx: RequestContext, intentId: string, intentStatus: CrmInvoiceIntentStatus, message: CrmInvoiceIssued) {
    await db.crmInvoiceErpNotice.create({
        data: {
            tenantId: ctx.tenantId, intentId, intentStatus,
            issuerDocumentId: message.documentId, issuerBookId: message.bookId,
            documentNumber: message.documentNumber, issueDay: message.issueDay,
            currency: message.currency, grossMinor: message.grossMinor, contentDigest: message.contentDigest,
        },
    });
}

/**
 * An intent this very answer put on hold before the row existed, still held by
 * it: write the row, so releasing the hold is not the way to a second invoice.
 * True when it was missing. A voided invoice needs none.
 */
async function recordMissingNotice(db: PrismaTx, ctx: RequestContext, intent: IntentRow, message: CrmInvoiceIssued): Promise<boolean> {
    if (message.voidedAt || intent.status !== 'HELD' || intent.holdReasonCode !== 'ERP_FIGURES_DIFFER') return false;
    const [hold, notice] = await Promise.all([
        db.crmInvoiceIntentEvent.findFirst({
            where: { tenantId: ctx.tenantId, intentId: intent.id, kind: 'HELD' },
            orderBy: { toVersion: 'desc' },
            select: { commandId: true },
        }),
        db.crmInvoiceErpNotice.findFirst({ where: { tenantId: ctx.tenantId, issuerDocumentId: message.documentId }, select: { id: true } }),
    ]);
    if (notice || hold?.commandId !== issuedCommandId(message.documentId)) return false;
    await recordNotice(db, ctx, intent.id, 'HELD', message);
    return true;
}

/** ERP voided an invoice the intent could not take. True when that is what settled it. */
async function clearVoidedNotice(db: PrismaTx, ctx: RequestContext, intentId: string, message: CrmInvoiceIssued): Promise<boolean> {
    const cleared = await db.crmInvoiceErpNotice.updateMany({
        where: { tenantId: ctx.tenantId, intentId, issuerDocumentId: message.documentId, settledAt: null },
        data: {
            settleCode: CRM_ERP_NOTICE_VOIDED, settledAt: new Date(),
            settleCommandId: voidedCommandId(message.documentId), settleCommandFingerprint: message.contentDigest,
        },
    });
    if (cleared.count === 0) return false;
    await logEvent(db, ctx, {
        action: 'CRM_INVOICE_ERP_NOTICE_SETTLED',
        entityType: 'CrmInvoiceIntent',
        entityId: intentId,
        details: 'ERP voided its invoice for an entry that could not take it',
        detailsJson: {
            category: 'custom', event: 'crm_invoice_erp_notice_settled', issuerDocumentId: message.documentId,
            documentNumber: message.documentNumber, settleCode: CRM_ERP_NOTICE_VOIDED, occurredAt: message.voidedAt,
        },
    });
    return true;
}

async function step(
    db: PrismaTx,
    ctx: RequestContext,
    intent: IntentRow,
    data: { status: CrmInvoiceIntentStatus; holdReasonCode: string },
): Promise<void> {
    const moved = await db.crmInvoiceIntent.updateMany({
        where: { tenantId: ctx.tenantId, id: intent.id, version: intent.version, status: intent.status },
        data: { ...data, version: { increment: 1 } },
    });
    if (moved.count !== 1) throw internal('A finance queue entry moved under its lock.');
}

async function recordIssued(
    db: PrismaTx,
    ctx: RequestContext,
    intent: IntentRow,
    message: CrmInvoiceIssued,
    referenceKey: string,
): Promise<'LINKED' | 'IN_REVIEW' | 'HELD' | 'NOT_APPLIED'> {
    const taken = intent.status === 'HANDED_OFF' || intent.status === 'LINKED';
    const open = intent.status === 'QUEUED' || intent.status === 'HELD';
    const sameFigures = intent.currency === message.currency && intent.grossMinor === message.grossMinor;
    const audit = {
        category: 'custom' as const,
        contractVersion: message.contractVersion,
        issuerDocumentId: message.documentId,
        requestRevision: message.requestRevision,
        documentNumber: message.documentNumber,
        issueDay: message.issueDay,
        fromStatus: intent.status,
        sameFigures,
    };
    // Being issued, in review, or held already with other figures.
    if (!taken && !(open && (sameFigures || intent.status === 'QUEUED'))) {
        await recordNotice(db, ctx, intent.id, intent.status, message);
        await logEvent(db, ctx, {
            action: 'CRM_INVOICE_ERP_ISSUED_NOT_APPLIED',
            entityType: 'CrmInvoiceIntent',
            entityId: intent.id,
            details: 'ERP issued an invoice for an entry that cannot take it now',
            detailsJson: { ...audit, event: 'crm_invoice_erp_issued_not_applied' },
        });
        return 'NOT_APPLIED';
    }

    const commandId = issuedCommandId(message.documentId);
    const common = { tenantId: ctx.tenantId, intentId: intent.id, commandId, commandFingerprint: message.contentDigest };
    if (open && !sameFigures) {
        await step(db, ctx, intent, { status: 'HELD', holdReasonCode: 'ERP_FIGURES_DIFFER' });
        await db.crmInvoiceIntentEvent.create({
            data: {
                ...common, kind: 'HELD', fromStatus: intent.status, toStatus: 'HELD', toVersion: intent.version + 1,
                reasonCode: 'ERP_FIGURES_DIFFER', intentNote: message.documentNumber, actorUserId: ctx.userId,
            },
        });
        await recordNotice(db, ctx, intent.id, 'HELD', message);
        await logEvent(db, ctx, {
            action: 'CRM_INVOICE_INTENT_HELD',
            entityType: 'CrmInvoiceIntent',
            entityId: intent.id,
            details: 'ERP issued an invoice with other figures; held for finance',
            detailsJson: { ...audit, event: 'crm_invoice_intent_held', reasonCode: 'ERP_FIGURES_DIFFER', toVersion: intent.version + 1 },
        });
        return 'HELD';
    }

    const { outcome: to, linkId } = await takeErpInvoiceInTx(db, ctx, intent, { ...message, referenceKey });
    await logEvent(db, ctx, {
        action: taken ? 'CRM_INVOICE_REFERENCE_IN_REVIEW' : 'CRM_INVOICE_REFERENCE_LINKED',
        entityType: 'CrmInvoiceIntent',
        entityId: intent.id,
        details: taken ? 'ERP’s invoice recorded for review' : 'ERP’s invoice linked',
        detailsJson: {
            ...audit,
            event: taken ? 'crm_invoice_reference_in_review' : 'crm_invoice_reference_linked',
            linkId, toStatus: to, toVersion: intent.version + 1, reviewReasonCode: taken ? 'ISSUED_BY_ERP' : null,
        },
    });
    return to;
}

/** The void of an invoice already linked, or waiting in review. Null when there is nothing new to say. */
async function recordVoid(
    db: PrismaTx,
    ctx: RequestContext,
    intentId: string,
    message: CrmInvoiceIssued,
): Promise<'VOIDED' | 'NOT_APPLIED' | null> {
    const commandId = voidedCommandId(message.documentId);
    if (await db.crmInvoiceStatusFact.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: { id: true } })) return null;
    const link: LinkRow | null = await db.crmInvoiceLink.findFirst({
        where: { tenantId: ctx.tenantId, commandId: issuedCommandId(message.documentId) },
        select: linkSelect,
    });
    // Dismissed, or replaced by a later invoice: its void says nothing about the intent.
    // Otherwise the intent is linked or in review, and this is its invoice or the one that waits.
    if (!link || link.state === 'DISMISSED' || link.state === 'SUPERSEDED') return null;
    const facts = await db.crmInvoiceStatusFact.findMany({
        where: { tenantId: ctx.tenantId, intentId },
        orderBy: [{ recordedAt: 'asc' }, { id: 'asc' }],
        take: CRM_INVOICE_STATUS_ROWS_MAX,
        select: factSelect,
    });
    const known = factRefusal(facts.map(toFactFacts), link.id, 'VOIDED', null) !== null;
    if (known) return null;
    const inReview = link.state === 'IN_REVIEW';
    const recordable = facts.length < CRM_INVOICE_STATUS_ROWS_MAX;
    if (recordable) {
        await db.crmInvoiceStatusFact.create({
            data: {
                tenantId: ctx.tenantId, intentId, linkId: link.id, factKind: 'VOIDED', factCode: 'CANCELLED_IN_BOOK',
                occurredAt: new Date(message.voidedAt!), recordedByUserId: ctx.userId, commandId, commandFingerprint: message.contentDigest,
            },
        });
    }
    await logEvent(db, ctx, {
        action: recordable ? 'CRM_INVOICE_FACT_RECORDED' : 'CRM_INVOICE_ERP_VOID_NOT_APPLIED',
        entityType: 'CrmInvoiceIntent',
        entityId: intentId,
        details: inReview ? 'ERP voided an invoice that waits in review' : 'ERP voided the linked invoice',
        detailsJson: {
            category: 'custom', event: recordable ? 'crm_invoice_fact_recorded' : 'crm_invoice_erp_void_not_applied',
            linkId: link.id, issuerDocumentId: message.documentId, kind: 'VOIDED', code: 'CANCELLED_IN_BOOK', occurredAt: message.voidedAt,
        },
    });
    return recordable ? 'VOIDED' : 'NOT_APPLIED';
}
