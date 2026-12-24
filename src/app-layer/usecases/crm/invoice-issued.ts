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
 *   - an intent being issued through a connection, or already in review, takes
 *     nothing, and the audit row says so: a person settles that first.
 *
 * A void in ERP's books is a VOIDED fact on the linked invoice. An answer
 * states the document as it stands, so an answer after the void records both.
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
import { CRM_INVOICE_STATUS_ROWS_MAX, factSelect, toFactFacts } from './invoice-status-view';

/** Who issued it, as the finance sheet names it. */
export const CRM_INVOICE_ERP_ISSUER_NAME = 'Inflect ERP';

export type CrmInvoiceIssuedOutcome =
    /** The intent now has its invoice. */
    | 'LINKED'
    /** The intent had been handed off or linked: finance decides. */
    | 'IN_REVIEW'
    /** The invoice's figures are not the intent's: held for finance. */
    | 'HELD'
    /** The linked invoice is void in the issuer's books. */
    | 'VOIDED'
    /** Everything the answer says is already recorded. */
    | 'ALREADY_APPLIED'
    /** The request names no invoice intent of this workspace. */
    | 'NO_INTENT'
    /** The document was told before with other content: refused. */
    | 'CONTENT_DIFFERS'
    /** The intent is being issued, in review or held, or the invoice waits in review: a person settles it. */
    | 'NOT_APPLIED';

const issuedCommandId = (documentId: string) => `erp-issued/${documentId}`;
const voidedCommandId = (documentId: string) => `erp-voided/${documentId}`;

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
        const issued = told ? 'ALREADY_APPLIED' : await recordIssued(db, ctx, intent, message, referenceKey);
        if (!message.voidedAt || issued === 'HELD' || issued === 'NOT_APPLIED') return issued;
        return (await recordVoid(db, ctx, intent.id, message)) ?? issued;
    });
}

/** What an earlier answer about this document wrote: its link, or the hold its figures raised. */
async function alreadyTold(db: PrismaTx, ctx: RequestContext, message: CrmInvoiceIssued) {
    const where = { tenantId: ctx.tenantId, commandId: issuedCommandId(message.documentId) };
    const select = { intentId: true, commandFingerprint: true } as const;
    return (await db.crmInvoiceLink.findFirst({ where, select })) ?? (await db.crmInvoiceIntentEvent.findFirst({ where, select }));
}

async function step(
    db: PrismaTx,
    ctx: RequestContext,
    intent: IntentRow,
    data: { status: CrmInvoiceIntentStatus; holdReasonCode?: string | null; issuer?: 'ERP'; issuerLockedAt?: Date },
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
        await logEvent(db, ctx, {
            action: 'CRM_INVOICE_INTENT_HELD',
            entityType: 'CrmInvoiceIntent',
            entityId: intent.id,
            details: 'ERP issued an invoice with other figures; held for finance',
            detailsJson: { ...audit, event: 'crm_invoice_intent_held', reasonCode: 'ERP_FIGURES_DIFFER', toVersion: intent.version + 1 },
        });
        return 'HELD';
    }

    const to = taken ? 'IN_REVIEW' as const : 'LINKED' as const;
    const reason = taken ? 'ISSUED_BY_ERP' : null;
    const link = await db.crmInvoiceLink.create({
        data: {
            ...common,
            linkSource: 'ERP',
            externalIssuer: CRM_INVOICE_ERP_ISSUER_NAME,
            externalIssuerKey: `erp:${message.bookId}`,
            externalReference: message.documentNumber,
            externalReferenceKey: referenceKey,
            sourceTimestamp: new Date(`${message.issueDay}T00:00:00.000Z`),
            state: taken ? 'IN_REVIEW' : 'EFFECTIVE',
            reviewReasonCode: reason,
            recordedByUserId: ctx.userId,
        },
        select: { id: true },
    });
    await step(db, ctx, intent, taken
        ? { status: to }
        : { status: to, holdReasonCode: null, issuer: 'ERP', issuerLockedAt: new Date() });
    await db.crmInvoiceIntentEvent.create({
        data: {
            ...common, kind: taken ? 'REVIEW_OPENED' : 'LINKED', fromStatus: intent.status, toStatus: to,
            toVersion: intent.version + 1, reasonCode: reason, linkId: link.id, actorUserId: ctx.userId,
        },
    });
    await logEvent(db, ctx, {
        action: taken ? 'CRM_INVOICE_REFERENCE_IN_REVIEW' : 'CRM_INVOICE_REFERENCE_LINKED',
        entityType: 'CrmInvoiceIntent',
        entityId: intent.id,
        details: taken ? 'ERP’s invoice recorded for review' : 'ERP’s invoice linked',
        detailsJson: {
            ...audit,
            event: taken ? 'crm_invoice_reference_in_review' : 'crm_invoice_reference_linked',
            linkId: link.id, toStatus: to, toVersion: intent.version + 1, reviewReasonCode: reason,
        },
    });
    return to;
}

/** The void of an invoice already linked. Null when there is nothing new to say. */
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
    const intent = await db.crmInvoiceIntent.findFirst({ where: { tenantId: ctx.tenantId, id: intentId }, select: { status: true } });
    // Dismissed, or replaced by a later invoice: its void says nothing about the intent.
    if (!link || link.state === 'DISMISSED' || link.state === 'SUPERSEDED') return null;
    const facts = await db.crmInvoiceStatusFact.findMany({
        where: { tenantId: ctx.tenantId, intentId },
        orderBy: [{ recordedAt: 'asc' }, { id: 'asc' }],
        take: CRM_INVOICE_STATUS_ROWS_MAX,
        select: factSelect,
    });
    const known = factRefusal(facts.map(toFactFacts), link.id, 'VOIDED', null) !== null;
    if (known) return null;
    const recordable = link.state === 'EFFECTIVE' && intent?.status === 'LINKED' && facts.length < CRM_INVOICE_STATUS_ROWS_MAX;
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
        details: recordable ? 'ERP voided the linked invoice' : 'ERP voided an invoice that waits in review',
        detailsJson: {
            category: 'custom', event: recordable ? 'crm_invoice_fact_recorded' : 'crm_invoice_erp_void_not_applied',
            linkId: link.id, issuerDocumentId: message.documentId, kind: 'VOIDED', code: 'CANCELLED_IN_BOOK', occurredAt: message.voidedAt,
        },
    });
    return recordable ? 'VOIDED' : 'NOT_APPLIED';
}
