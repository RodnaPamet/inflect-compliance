/**
 * An ERP invoice an entry could not take, settled (owner decision, 31 December
 * 2026). ERP told CRM it issued the invoice while the entry was being issued
 * through an accounting connection, was in review, or held other figures
 * (`invoice-issued.ts` records it). Until it is settled nothing else can issue an
 * invoice for the entry: no attempt, no release from hold, no typed reference
 * (`assertNoOpenErpInvoice`, and triggers). Reconciling an attempt whose outcome
 * is unknown, deciding a review and recording a lost attempt stay possible: none
 * of them makes another invoice.
 *
 * ERP voiding the invoice settles it by itself. Otherwise finance does
 * (`settleCrmInvoiceErpNotice`): a person holding `crm.finance_review`, naming the
 * entry's version and a workspace-unique command id (the same command again
 * answers `replayed`), with a code from a closed list
 * (`src/lib/crm/invoice-erp-notice.ts`). ERP_INVOICE_STANDS records ERP's invoice
 * on the entry exactly as its answer would have (`takeErpInvoiceInTx`): the entry
 * is LINKED, or waits IN_REVIEW when it was already handed off or linked. The
 * other two change nothing but the row. CRM never writes to ERP or asks whether
 * the workspace holds it, so an invoice that must go is voided in ERP by hand.
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, internal, notFound } from '@/lib/errors/types';
import { foldInvoiceReferenceKey } from '@/lib/crm/invoice-reference';
import {
    CRM_ERP_NOTICE_SETTLE_CODES,
    erpNoticeRefusal,
    type CrmErpNoticeRefusal,
    type CrmErpNoticeSettleCode,
} from '@/lib/crm/invoice-erp-notice';
import { readOpenModuleDispatchHold } from '@/app-layer/automation/module-dispatch-hold';
import { CRM_COMMAND_KEY } from './deals';
import { erpNoticeFacts, erpNoticeSelect, toErpNoticeView, type CrmInvoiceErpNoticeView, type ErpNoticeRow } from './invoice-erp-notice-view';
import { CRM_INVOICE_INTENT_NOTE_MAX, readVisibleIntent, sha256Of, toView, type CrmInvoiceIntentView, type IntentRow } from './invoice-intents';
import { assertCrmFinanceReviewer, isRecordId } from './policy';
import { quoteText } from './quote-values';

/** Who issued it, as the finance sheet names it. */
export const CRM_INVOICE_ERP_ISSUER_NAME = 'Inflect ERP';
/** `/` is outside every caller's key alphabet: ERP's own document. */
export const erpIssuedCommandId = (documentId: string) => `erp-issued/${documentId}`;
export const erpVoidedCommandId = (documentId: string) => `erp-voided/${documentId}`;

export interface ErpInvoice {
    documentId: string;
    bookId: string;
    documentNumber: string;
    /** `YYYY-MM-DD`. */
    issueDay: string;
    contentDigest: string;
}

/**
 * Record ERP's invoice as the entry's reference, under the entry's lock and the
 * number's: LINKED, or IN_REVIEW on an entry already handed off or linked.
 */
export async function takeErpInvoiceInTx(
    db: PrismaTx,
    ctx: RequestContext,
    intent: IntentRow,
    invoice: ErpInvoice & { referenceKey: string },
): Promise<{ outcome: 'LINKED' | 'IN_REVIEW'; linkId: string }> {
    const taken = intent.status === 'HANDED_OFF' || intent.status === 'LINKED';
    const outcome = taken ? 'IN_REVIEW' as const : 'LINKED' as const;
    const reason = taken ? 'ISSUED_BY_ERP' : null;
    const common = {
        tenantId: ctx.tenantId, intentId: intent.id,
        commandId: erpIssuedCommandId(invoice.documentId), commandFingerprint: invoice.contentDigest,
    };
    const link = await db.crmInvoiceLink.create({
        data: {
            ...common,
            linkSource: 'ERP',
            externalIssuer: CRM_INVOICE_ERP_ISSUER_NAME,
            externalIssuerKey: `erp:${invoice.bookId}`,
            externalReference: invoice.documentNumber,
            externalReferenceKey: invoice.referenceKey,
            sourceTimestamp: new Date(`${invoice.issueDay}T00:00:00.000Z`),
            state: taken ? 'IN_REVIEW' : 'EFFECTIVE',
            reviewReasonCode: reason,
            recordedByUserId: ctx.userId,
        },
        select: { id: true },
    });
    const moved = await db.crmInvoiceIntent.updateMany({
        where: { tenantId: ctx.tenantId, id: intent.id, version: intent.version, status: intent.status },
        data: {
            status: outcome,
            version: { increment: 1 },
            holdReasonCode: null,
            // The issuer is fixed once: an entry a connection was issuing keeps it.
            ...(intent.issuer === null ? { issuer: 'ERP', issuerLockedAt: new Date() } : {}),
        },
    });
    if (moved.count !== 1) throw internal('A finance queue entry moved under its lock.');
    await db.crmInvoiceIntentEvent.create({
        data: {
            ...common, kind: taken ? 'REVIEW_OPENED' : 'LINKED', fromStatus: intent.status, toStatus: outcome,
            toVersion: intent.version + 1, reasonCode: reason, linkId: link.id, actorUserId: ctx.userId,
        },
    });
    return { outcome, linkId: link.id };
}

export interface SettleCrmInvoiceErpNoticeInput {
    noticeId: string;
    settleCode: string;
    note?: string | null;
    /** The entry's version as read. */
    expectedVersion: number;
    commandId: string;
}

export interface CrmInvoiceErpNoticeResult {
    /** LINKED or IN_REVIEW: ERP's invoice is on the entry now. SETTLED: only the block is gone. */
    outcome: 'LINKED' | 'IN_REVIEW' | 'SETTLED';
    intent: CrmInvoiceIntentView;
    erpInvoice: CrmInvoiceErpNoticeView;
    replayed: boolean;
}

const REFUSED: Record<CrmErpNoticeRefusal, () => ConflictError> = {
    REVIEW_OPEN: () => new ConflictError('An invoice number waits in review on this entry: decide it first.', refused('REVIEW_OPEN')),
    RESTORE_HELD: () => new ConflictError('CRM is held after a restore, and the accounting book may hold this entry’s invoice: release the hold before ERP’s invoice can stand.', refused('RESTORE_HELD')),
    FIGURES_DIFFER: () => new ConflictError('ERP’s invoice has other figures than this entry, so it cannot be this entry’s invoice.', refused('FIGURES_DIFFER')),
    ATTEMPT_OPEN: () => new ConflictError('An earlier attempt’s outcome is not known: reconcile it before ERP’s invoice can stand.', refused('ATTEMPT_OPEN')),
    BOOK_INVOICE_ISSUED: () => new ConflictError('This entry’s invoice was issued through an accounting connection and stays. ERP’s has to be voided in ERP.', refused('BOOK_INVOICE_ISSUED')),
    NO_OTHER_INVOICE: () => new ConflictError('This entry has no other invoice.', refused('NO_OTHER_INVOICE')),
};
const refused = (refusal: CrmErpNoticeRefusal) => ({ reason: 'CRM_INVOICE_ERP_SETTLE_REFUSED', refusal });

function parse(input: SettleCrmInvoiceErpNoticeInput): { settleCode: CrmErpNoticeSettleCode; note: string | null } {
    if (typeof input.commandId !== 'string' || !CRM_COMMAND_KEY.test(input.commandId)) {
        throw badRequest('A command key is 8 to 200 letters, digits or . _ : -', { reason: 'CRM_COMMAND_ID_INVALID', field: 'commandId' });
    }
    if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 1) {
        throw badRequest('Name the version you read.', { reason: 'CRM_VERSION_INVALID', field: 'expectedVersion' });
    }
    const settleCode = CRM_ERP_NOTICE_SETTLE_CODES.find((c) => c === input.settleCode);
    if (!settleCode) throw badRequest('Choose which invoice stands.', { reason: 'CRM_INVOICE_ERP_SETTLE_CODE', field: 'settleCode' });
    const note = quoteText(input.note, CRM_INVOICE_INTENT_NOTE_MAX, 'note');
    if (settleCode === 'OTHER' && !note) {
        throw badRequest('Say why another invoice is safe.', { reason: 'CRM_INVOICE_ERP_SETTLE_NOTE_REQUIRED', field: 'note' });
    }
    return { settleCode, note };
}

/** The entry's side of the settling rules: an attempt whose outcome is open, where its invoice came from, and whether CRM is held after a restore. */
async function readErpNoticeContext(db: PrismaTx, ctx: RequestContext, intentId: string): Promise<{ attemptOpen: boolean; effectiveSource: string | null; restoreHeld: boolean }> {
    const [open, link, hold] = await Promise.all([
        db.crmInvoiceAttempt.findFirst({ where: { tenantId: ctx.tenantId, intentId, state: { in: ['DISPATCHING', 'UNKNOWN'] } }, select: { id: true } }),
        db.crmInvoiceLink.findFirst({ where: { tenantId: ctx.tenantId, intentId, state: 'EFFECTIVE' }, select: { linkSource: true } }),
        readOpenModuleDispatchHold(db, ctx.tenantId, 'CRM'),
    ]);
    return { attemptOpen: open !== null, effectiveSource: link?.linkSource ?? null, restoreHeld: hold !== null };
}

/** Settle an ERP invoice the entry could not take. Finance only. */
export async function settleCrmInvoiceErpNotice(
    ctx: RequestContext,
    intentId: string,
    input: SettleCrmInvoiceErpNoticeInput,
): Promise<CrmInvoiceErpNoticeResult> {
    await assertCrmFinanceReviewer(ctx, 'CrmInvoiceIntent', intentId);
    const { settleCode, note } = parse(input);
    const { noticeId, expectedVersion, commandId } = input;
    const fingerprint = sha256Of({ scope: 'erp-notice', userId: ctx.userId ?? null, intentId, noticeId, settleCode, note, expectedVersion });

    return runInTenantContext(ctx, async (db): Promise<CrmInvoiceErpNoticeResult> => {
        const result = async (row: ErpNoticeRow, outcome: CrmInvoiceErpNoticeResult['outcome'], replayed: boolean) => {
            const intent = await readVisibleIntent(db, ctx, intentId);
            const { attemptOpen, effectiveSource, restoreHeld } = await readErpNoticeContext(db, ctx, intentId);
            return { outcome, intent: toView(intent), erpInvoice: toErpNoticeView(row, erpNoticeFacts(row, intent, attemptOpen, effectiveSource, restoreHeld), true), replayed };
        };
        const recorded = () => db.crmInvoiceErpNotice.findFirst({ where: { tenantId: ctx.tenantId, settleCommandId: commandId }, select: erpNoticeSelect });
        const replayOf = async (row: ErpNoticeRow) => {
            if (row.id !== noticeId || row.intentId !== intentId || row.settledByUserId !== ctx.userId || row.settleCommandFingerprint !== fingerprint) {
                throw new ConflictError('That command id was already used for another step.', { reason: 'CRM_INVOICE_INTENT_COMMAND_REUSED' });
            }
            const event = await db.crmInvoiceIntentEvent.findFirst({
                where: { tenantId: ctx.tenantId, commandId: erpIssuedCommandId(row.issuerDocumentId) },
                select: { kind: true },
            });
            const outcome = settleCode !== 'ERP_INVOICE_STANDS' ? 'SETTLED' : event?.kind === 'REVIEW_OPENED' ? 'IN_REVIEW' : 'LINKED';
            return result(row, outcome, true);
        };

        const prior = await recorded();
        if (prior) return replayOf(prior);
        await readVisibleIntent(db, ctx, intentId);
        const notice = isRecordId(noticeId)
            ? await db.crmInvoiceErpNotice.findFirst({ where: { tenantId: ctx.tenantId, intentId, id: noticeId }, select: erpNoticeSelect })
            : null;
        if (!notice) throw notFound('ERP invoice not found.', { reason: 'CRM_INVOICE_ERP_NOTICE_NOT_FOUND' });
        const referenceKey = foldInvoiceReferenceKey(notice.documentNumber);
        if (referenceKey === null) throw internal('A recorded ERP invoice has no number.');

        // The number's lock, then the entry's row: the order ERP's answer and
        // every other recording of a reference take them in.
        await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `crm-invoice-reference:${ctx.tenantId}:${referenceKey}`);
        await db.$queryRawUnsafe('SELECT "id" FROM "CrmInvoiceIntent" WHERE "tenantId" = $1 AND "id" = $2 FOR UPDATE', ctx.tenantId, intentId);
        const raced = await recorded();
        if (raced) return replayOf(raced);
        const intent = await readVisibleIntent(db, ctx, intentId);
        const open = await db.crmInvoiceErpNotice.findFirst({ where: { tenantId: ctx.tenantId, id: notice.id, settledAt: null }, select: { id: true } });
        if (!open) {
            throw new ConflictError('That ERP invoice is already settled.', { reason: 'CRM_INVOICE_ERP_NOTICE_SETTLED' });
        }
        if (intent.version !== expectedVersion) {
            throw new ConflictError('The finance queue entry changed since you read it.', { reason: 'CRM_STALE_VERSION', latest: toView(intent) });
        }
        const { attemptOpen, effectiveSource, restoreHeld } = await readErpNoticeContext(db, ctx, intentId);
        const refusal = erpNoticeRefusal(settleCode, erpNoticeFacts(notice, intent, attemptOpen, effectiveSource, restoreHeld));
        if (refusal) throw REFUSED[refusal]();

        const stands = settleCode === 'ERP_INVOICE_STANDS'
            ? await takeErpInvoiceInTx(db, ctx, intent, {
                  documentId: notice.issuerDocumentId, bookId: notice.issuerBookId, documentNumber: notice.documentNumber,
                  issueDay: notice.issueDay, contentDigest: notice.contentDigest, referenceKey,
              })
            : null;
        const settled = await db.crmInvoiceErpNotice.updateMany({
            where: { tenantId: ctx.tenantId, id: notice.id, settledAt: null },
            data: {
                settleCode, settledAt: new Date(), settledByUserId: ctx.userId, settleNote: note,
                settleCommandId: commandId, settleCommandFingerprint: fingerprint,
            },
        });
        if (settled.count !== 1) throw internal('An ERP invoice moved under its entry’s lock.');
        await logEvent(db, ctx, {
            action: 'CRM_INVOICE_ERP_NOTICE_SETTLED',
            entityType: 'CrmInvoiceIntent',
            entityId: intentId,
            details: 'ERP’s invoice for the entry settled by finance',
            detailsJson: {
                category: 'custom',
                event: 'crm_invoice_erp_notice_settled',
                noticeId: notice.id,
                issuerDocumentId: notice.issuerDocumentId,
                documentNumber: notice.documentNumber,
                settleCode,
                linkId: stands?.linkId ?? null,
                fromStatus: intent.status,
                toStatus: stands?.outcome ?? intent.status,
                hasNote: note !== null,
            },
        });
        const row = await db.crmInvoiceErpNotice.findFirst({ where: { tenantId: ctx.tenantId, id: notice.id }, select: erpNoticeSelect });
        return result(row!, stands?.outcome ?? 'SETTLED', false);
    });
}
