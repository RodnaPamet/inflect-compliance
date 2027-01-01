/**
 * The invoice a handed-off intent became, named by finance (Inflect Business
 * P07.1). An invoice is issued outside Inflect; finance attaches its
 * confirmed external reference by hand: who issued it (an accounting product
 * or an accountant, as finance names them), its number there and the time
 * the external record carries, with an optional note. Nothing here issues,
 * sends, posts or reaches a provider.
 *
 * RECORDING (`recordCrmInvoiceReference`) applies to a handed-off or linked
 * intent (a queued one is handed off first, so its issuer is fixed before any
 * invoice is named). Issuers and numbers are compared by FOLDED KEYS
 * (`src/lib/crm/invoice-reference.ts`), so `Microinvest` and `MICROINVEST`,
 * or `0000001234` and `1234`, are the same. The same reference again changes
 * nothing (`UNCHANGED`). A different reference on a linked intent, or a
 * number already effective on another intent (any issuer), never replaces
 * anything: it is recorded IN REVIEW, with why, and the intent waits in
 * review. Otherwise the reference is EFFECTIVE and the intent LINKED. One
 * reference is effective per intent and one per issuer and number in the
 * workspace (partial unique indexes); a reference is never rewritten
 * (trigger).
 *
 * A REVIEW DECISION (`decideCrmInvoiceReview`) CONFIRMS the reference in
 * review (the earlier one, if any, is SUPERSEDED by it) or DISMISSES it (the
 * intent goes back to its effective reference, or to handed off), with a
 * closed reason (`OTHER` needs a note). Confirming a number another intent's
 * reference from the same issuer still holds is refused: settle that one
 * first; so is replacing an invoice issued through an accounting connection.
 * ERP's own invoice for the request (`invoice-issued.ts`) waits here too when
 * the entry was already taken; once ERP voids it, it can only be dismissed. Every act names the version read (409 `CRM_STALE_VERSION`) and a
 * workspace-unique command id (the same command again answers `replayed`).
 * Everything here is a finance reviewer's: a person holding
 * `crm.finance_review`, never a key.
 */
import type { CrmInvoiceIntentStatus, CrmInvoiceLinkState } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, internal, notFound } from '@/lib/errors/types';
import { foldInvoiceIssuerKey, foldInvoiceReferenceKey, singleLineText } from '@/lib/crm/invoice-reference';
import { assertCrmFinanceReviewer, isRecordId } from './policy';
import { CRM_COMMAND_KEY } from './deals';
import { quoteText } from './quote-values';
import { CRM_INVOICE_HANDOFF_ISSUER } from './invoice-handoffs';
import { assertNoOpenErpInvoice } from './invoice-erp-notice-view';
import {
    CRM_INVOICE_REFERENCE_FROM,
    eventSelect,
    linkSelect,
    readVisibleIntent,
    sha256Of,
    toEventView,
    toLinkView,
    toView,
    type CrmInvoiceIntentEventView,
    type CrmInvoiceIntentView,
    type CrmInvoiceLinkView,
    type EventRow,
    type IntentRow,
    type LinkRow,
} from './invoice-intents';

export const CRM_INVOICE_ISSUER_NAME_MAX = 120;
export const CRM_INVOICE_REFERENCE_MAX = 100;
export const CRM_INVOICE_LINK_NOTE_MAX = 2000;
/** How far ahead of now an external record's time may be (clock skew). */
const SOURCE_TIME_SKEW_MS = 5 * 60 * 1000;

/** Why a recorded reference waits in review. A CHECK holds the same list. */
export const CRM_INVOICE_REVIEW_REASONS = ['REFERENCE_DIFFERS', 'REFERENCE_ON_ANOTHER_INTENT', 'ISSUED_BY_ERP'] as const;
export type CrmInvoiceReviewReason = (typeof CRM_INVOICE_REVIEW_REASONS)[number];
/** Why a reference in review is confirmed: the earlier one was wrong, the two intents really have distinct invoices, or ERP's invoice is the one. */
export const CRM_INVOICE_CONFIRM_REASONS = ['PRIOR_REFERENCE_WRONG', 'DISTINCT_INVOICES', 'ERP_INVOICE_STANDS', 'OTHER'] as const;
export type CrmInvoiceConfirmReason = (typeof CRM_INVOICE_CONFIRM_REASONS)[number];
/** Why a reference in review is dismissed. */
export const CRM_INVOICE_DISMISS_REASONS = ['ENTERED_IN_ERROR', 'DUPLICATE', 'OTHER'] as const;
export type CrmInvoiceDismissReason = (typeof CRM_INVOICE_DISMISS_REASONS)[number];
export const CRM_INVOICE_REVIEW_DECISIONS = ['CONFIRM', 'DISMISS'] as const;
export type CrmInvoiceReviewDecision = (typeof CRM_INVOICE_REVIEW_DECISIONS)[number];

/** Which confirmation fits which review: an `OTHER` with a note fits either. */
const CONFIRM_FITS: Record<CrmInvoiceReviewReason, CrmInvoiceConfirmReason> = {
    REFERENCE_DIFFERS: 'PRIOR_REFERENCE_WRONG',
    REFERENCE_ON_ANOTHER_INTENT: 'DISTINCT_INVOICES',
    ISSUED_BY_ERP: 'ERP_INVOICE_STANDS',
};

export interface RecordCrmInvoiceReferenceInput {
    externalIssuer: string;
    externalReference: string;
    /** The time the external record carries (ISO 8601). */
    sourceTimestamp: string;
    note?: string | null;
    expectedVersion: number;
    commandId: string;
}

/** LINKED: now the intent's invoice; UNCHANGED: it already was; IN_REVIEW: recorded, waiting for a decision. */
export type CrmInvoiceReferenceOutcome = 'LINKED' | 'UNCHANGED' | 'IN_REVIEW';

export interface CrmInvoiceReferenceResult {
    outcome: CrmInvoiceReferenceOutcome;
    intent: CrmInvoiceIntentView;
    link: CrmInvoiceLinkView;
    event: CrmInvoiceIntentEventView | null;
    replayed: boolean;
}

export interface DecideCrmInvoiceReviewInput {
    linkId: string;
    decision: CrmInvoiceReviewDecision;
    reasonCode: string;
    note?: string | null;
    expectedVersion: number;
    commandId: string;
}

export interface CrmInvoiceReviewResult {
    intent: CrmInvoiceIntentView;
    link: CrmInvoiceLinkView;
    /** The reference the confirmed one superseded, if any. */
    superseded: CrmInvoiceLinkView | null;
    event: CrmInvoiceIntentEventView;
    replayed: boolean;
}

// ─── Shared ─────────────────────────────────────────────────────────────────

function parseCommand(input: { expectedVersion: unknown; commandId: unknown }): { expectedVersion: number; commandId: string } {
    if (typeof input.commandId !== 'string' || !CRM_COMMAND_KEY.test(input.commandId)) {
        throw badRequest('A command key is 8 to 200 letters, digits or . _ : -', { reason: 'CRM_COMMAND_ID_INVALID', field: 'commandId' });
    }
    if (typeof input.expectedVersion !== 'number' || !Number.isInteger(input.expectedVersion) || input.expectedVersion < 1) {
        throw badRequest('Name the version you read.', { reason: 'CRM_VERSION_INVALID', field: 'expectedVersion' });
    }
    return { expectedVersion: input.expectedVersion, commandId: input.commandId };
}

function oneLine(value: unknown, max: number, field: string): string {
    const text = typeof value === 'string' ? singleLineText(value) : null;
    if (text === null) throw badRequest('A value is required.', { reason: 'CRM_FIELD_REQUIRED', field });
    if (text.length > max) throw badRequest('The text is too long.', { reason: 'CRM_TEXT_TOO_LONG', field, max });
    return text;
}

/** Lock the intent's row first, after the reference's own lock. */
async function lockIntent(db: PrismaTx, ctx: RequestContext, intentId: string): Promise<void> {
    await db.$queryRawUnsafe(
        'SELECT "id" FROM "CrmInvoiceIntent" WHERE "tenantId" = $1 AND "id" = $2 FOR UPDATE',
        ctx.tenantId,
        intentId,
    );
}

/**
 * One reference number at a time per workspace: two intents given the same
 * number at once see each other, so the second goes to review.
 */
async function lockReferenceKey(db: PrismaTx, ctx: RequestContext, referenceKey: string): Promise<void> {
    await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `crm-invoice-reference:${ctx.tenantId}:${referenceKey}`);
}

function staleOrState(latest: IntentRow, expectedVersion: number, message: string): ConflictError {
    if (latest.version !== expectedVersion) {
        return new ConflictError('The finance queue entry changed since you read it.', { reason: 'CRM_STALE_VERSION', latest: toView(latest) });
    }
    return new ConflictError(message, { reason: 'CRM_INVOICE_INTENT_STATE', status: latest.status });
}

/** Move the intent one step, from the version and status read under its lock. */
async function stepIntent(db: PrismaTx, ctx: RequestContext, intent: IntentRow, to: CrmInvoiceIntentStatus): Promise<void> {
    const moved = await db.crmInvoiceIntent.updateMany({
        where: { tenantId: ctx.tenantId, id: intent.id, version: intent.version, status: intent.status },
        data: { status: to, version: { increment: 1 } },
    });
    if (moved.count !== 1) throw internal('A finance queue entry moved under its lock.');
}

const COMMAND_REUSED = () =>
    new ConflictError('That command id was already used for another step.', { reason: 'CRM_INVOICE_INTENT_COMMAND_REUSED' });

// ─── Recording a reference ──────────────────────────────────────────────────

/** The time an external invoice record carries: an ISO time, not more than five minutes ahead. */
export function parseSourceTimestamp(value: unknown): Date {
    const when = typeof value === 'string' && value.trim() ? new Date(value) : null;
    if (!when || Number.isNaN(when.getTime())) {
        throw badRequest('Give the time the invoice record carries.', { reason: 'CRM_INVOICE_SOURCE_TIME', field: 'sourceTimestamp' });
    }
    if (when.getTime() > Date.now() + SOURCE_TIME_SKEW_MS) {
        throw badRequest('The invoice record’s time is in the future.', { reason: 'CRM_INVOICE_SOURCE_TIME_FUTURE', field: 'sourceTimestamp' });
    }
    return when;
}

function outcomeOf(link: LinkRow): CrmInvoiceReferenceOutcome {
    return link.reviewReasonCode !== null ? 'IN_REVIEW' : 'LINKED';
}

/**
 * Attach the external invoice reference finance confirmed to a handed-off or
 * linked intent. The same reference again changes nothing; a different one,
 * or one effective on another intent, waits in review.
 */
export async function recordCrmInvoiceReference(
    ctx: RequestContext,
    intentId: string,
    input: RecordCrmInvoiceReferenceInput,
): Promise<CrmInvoiceReferenceResult> {
    await assertCrmFinanceReviewer(ctx, 'CrmInvoiceIntent', intentId);
    const { expectedVersion, commandId } = parseCommand(input);
    const externalIssuer = oneLine(input.externalIssuer, CRM_INVOICE_ISSUER_NAME_MAX, 'externalIssuer');
    const externalReference = oneLine(input.externalReference, CRM_INVOICE_REFERENCE_MAX, 'externalReference');
    const issuerKey = foldInvoiceIssuerKey(externalIssuer);
    if (issuerKey === null) {
        throw badRequest('Name who issued the invoice with letters or digits.', { reason: 'CRM_INVOICE_ISSUER_INVALID', field: 'externalIssuer' });
    }
    const referenceKey = foldInvoiceReferenceKey(externalReference);
    if (referenceKey === null) {
        throw badRequest('An invoice number has letters or digits.', { reason: 'CRM_INVOICE_REFERENCE_INVALID', field: 'externalReference' });
    }
    const sourceTimestamp = parseSourceTimestamp(input.sourceTimestamp);
    const note = quoteText(input.note, CRM_INVOICE_LINK_NOTE_MAX, 'note');
    const fingerprint = sha256Of({
        scope: 'reference',
        userId: ctx.userId ?? null,
        intentId,
        externalIssuer,
        externalReference,
        sourceTimestamp: sourceTimestamp.toISOString(),
        note,
        expectedVersion,
    });

    return runInTenantContext(ctx, async (db): Promise<CrmInvoiceReferenceResult> => {
        const replayOf = async (link: LinkRow): Promise<CrmInvoiceReferenceResult> => {
            if (link.intentId !== intentId || link.recordedByUserId !== ctx.userId || link.commandFingerprint !== fingerprint) {
                throw COMMAND_REUSED();
            }
            const event = await db.crmInvoiceIntentEvent.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: eventSelect });
            return {
                outcome: outcomeOf(link),
                intent: toView(await readVisibleIntent(db, ctx, intentId)),
                link: toLinkView(link),
                event: event ? toEventView(event) : null,
                replayed: true,
            };
        };
        const recorded = () => db.crmInvoiceLink.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: linkSelect });

        const prior = await recorded();
        if (prior) return replayOf(prior);
        if (await db.crmInvoiceIntentEvent.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: { id: true } })) {
            throw COMMAND_REUSED();
        }

        // The intent exists for finance before anything is locked (404 alike).
        await readVisibleIntent(db, ctx, intentId);
        await lockReferenceKey(db, ctx, referenceKey);
        await lockIntent(db, ctx, intentId);
        const raced = await recorded();
        if (raced) return replayOf(raced);
        const intent = await readVisibleIntent(db, ctx, intentId);
        if (intent.issuer === 'CONNECTION') {
            // P07.3a: an entry issued through an accounting connection takes
            // its invoice from its attempts (or their reconciliation), never
            // a typed number: the route is fixed once the first attempt starts.
            throw new ConflictError('This entry is issued through an accounting connection: reconcile its attempt instead.', {
                reason: 'CRM_INVOICE_ISSUER_CONNECTION',
            });
        }
        if (intent.issuer === 'ERP') {
            throw new ConflictError('ERP issued this entry’s invoice: its number comes from ERP.', { reason: 'CRM_INVOICE_ISSUER_ERP' });
        }
        if (intent.version !== expectedVersion || !CRM_INVOICE_REFERENCE_FROM.includes(intent.status)) {
            throw staleOrState(intent, expectedVersion, 'An invoice is named only for a handed-off or linked entry.');
        }
        if (intent.issuer !== CRM_INVOICE_HANDOFF_ISSUER) throw internal('A handed-off entry carries no issuer.');
        await assertNoOpenErpInvoice(db, ctx, intentId);

        const [current, elsewhere] = await Promise.all([
            db.crmInvoiceLink.findFirst({
                where: { tenantId: ctx.tenantId, intentId: intent.id, state: 'EFFECTIVE' },
                select: linkSelect,
            }),
            db.crmInvoiceLink.findFirst({
                where: { tenantId: ctx.tenantId, externalReferenceKey: referenceKey, state: 'EFFECTIVE', intentId: { not: intent.id } },
                orderBy: { recordedAt: 'asc' },
                select: { intentId: true },
            }),
        ]);

        if (current && current.externalIssuerKey === issuerKey && current.externalReferenceKey === referenceKey) {
            return { outcome: 'UNCHANGED', intent: toView(intent), link: toLinkView(current), event: null, replayed: false };
        }

        const reviewReason: CrmInvoiceReviewReason | null = elsewhere
            ? 'REFERENCE_ON_ANOTHER_INTENT'
            : current
                ? 'REFERENCE_DIFFERS'
                : null;
        const state: CrmInvoiceLinkState = reviewReason ? 'IN_REVIEW' : 'EFFECTIVE';
        const to: CrmInvoiceIntentStatus = reviewReason ? 'IN_REVIEW' : 'LINKED';

        const link = await db.crmInvoiceLink.create({
            data: {
                tenantId: ctx.tenantId,
                intentId: intent.id,
                linkSource: 'MANUAL',
                externalIssuer,
                externalIssuerKey: issuerKey,
                externalReference,
                externalReferenceKey: referenceKey,
                sourceTimestamp,
                state,
                reviewReasonCode: reviewReason,
                conflictingIntentId: reviewReason === 'REFERENCE_ON_ANOTHER_INTENT' ? elsewhere!.intentId : null,
                linkNote: note,
                recordedByUserId: ctx.userId!,
                commandId,
                commandFingerprint: fingerprint,
            },
            select: linkSelect,
        });
        await stepIntent(db, ctx, intent, to);
        const event = await db.crmInvoiceIntentEvent.create({
            data: {
                tenantId: ctx.tenantId,
                intentId: intent.id,
                kind: reviewReason ? 'REVIEW_OPENED' : 'LINKED',
                fromStatus: intent.status,
                toStatus: to,
                toVersion: intent.version + 1,
                reasonCode: reviewReason,
                linkId: link.id,
                actorUserId: ctx.userId,
                commandId,
                commandFingerprint: fingerprint,
            },
            select: eventSelect,
        });
        await logEvent(db, ctx, {
            action: reviewReason ? 'CRM_INVOICE_REFERENCE_IN_REVIEW' : 'CRM_INVOICE_REFERENCE_LINKED',
            entityType: 'CrmInvoiceIntent',
            entityId: intent.id,
            details: reviewReason ? 'Invoice reference recorded for review' : 'Invoice reference attached',
            detailsJson: {
                category: 'custom',
                event: reviewReason ? 'crm_invoice_reference_in_review' : 'crm_invoice_reference_linked',
                linkId: link.id,
                revisionId: intent.revisionId,
                fromStatus: intent.status,
                toStatus: to,
                toVersion: intent.version + 1,
                reviewReasonCode: reviewReason,
                conflictingIntentId: link.conflictingIntentId,
                hasNote: note !== null,
            },
        });
        return {
            outcome: reviewReason ? 'IN_REVIEW' : 'LINKED',
            intent: toView(await readVisibleIntent(db, ctx, intentId)),
            link: toLinkView(link),
            event: toEventView(event),
            replayed: false,
        };
    });
}

// ─── Deciding a review ──────────────────────────────────────────────────────

function parseDecision(input: DecideCrmInvoiceReviewInput): {
    decision: CrmInvoiceReviewDecision;
    reasonCode: CrmInvoiceConfirmReason | CrmInvoiceDismissReason;
    note: string | null;
} {
    if (!(CRM_INVOICE_REVIEW_DECISIONS as readonly string[]).includes(input.decision)) {
        throw badRequest('Confirm or dismiss the reference.', { reason: 'CRM_INVOICE_REVIEW_DECISION', field: 'decision' });
    }
    const allowed: readonly string[] = input.decision === 'CONFIRM' ? CRM_INVOICE_CONFIRM_REASONS : CRM_INVOICE_DISMISS_REASONS;
    if (typeof input.reasonCode !== 'string' || !allowed.includes(input.reasonCode)) {
        throw badRequest('Choose why.', { reason: 'CRM_INVOICE_REVIEW_REASON', field: 'reasonCode' });
    }
    const note = quoteText(input.note, CRM_INVOICE_LINK_NOTE_MAX, 'note');
    if (input.reasonCode === 'OTHER' && !note) {
        throw badRequest('Say why.', { reason: 'CRM_INVOICE_REVIEW_NOTE_REQUIRED', field: 'note' });
    }
    return {
        decision: input.decision,
        reasonCode: input.reasonCode as CrmInvoiceConfirmReason | CrmInvoiceDismissReason,
        note,
    };
}

/**
 * Confirm or dismiss the reference an intent in review waits on. A
 * confirmation supersedes the intent's earlier reference.
 */
export async function decideCrmInvoiceReview(
    ctx: RequestContext,
    intentId: string,
    input: DecideCrmInvoiceReviewInput,
): Promise<CrmInvoiceReviewResult> {
    await assertCrmFinanceReviewer(ctx, 'CrmInvoiceIntent', intentId);
    const { expectedVersion, commandId } = parseCommand(input);
    const { decision, reasonCode, note } = parseDecision(input);
    const linkId = input.linkId;
    if (typeof linkId !== 'string' || !isRecordId(linkId)) {
        throw notFound('Invoice reference not found.', { reason: 'CRM_INVOICE_LINK_NOT_FOUND' });
    }
    const fingerprint = sha256Of({ scope: 'review', userId: ctx.userId ?? null, intentId, linkId, decision, reasonCode, note, expectedVersion });

    return runInTenantContext(ctx, async (db): Promise<CrmInvoiceReviewResult> => {
        const replayOf = async (event: EventRow): Promise<CrmInvoiceReviewResult> => {
            if (event.kind !== 'REVIEW_RESOLVED' || event.intentId !== intentId || event.actorUserId !== ctx.userId
                || event.commandFingerprint !== fingerprint) {
                throw COMMAND_REUSED();
            }
            const [link, superseded] = await Promise.all([
                db.crmInvoiceLink.findFirst({ where: { tenantId: ctx.tenantId, id: linkId }, select: linkSelect }),
                db.crmInvoiceLink.findFirst({ where: { tenantId: ctx.tenantId, supersededByLinkId: linkId }, select: linkSelect }),
            ]);
            if (!link) throw notFound('Invoice reference not found.', { reason: 'CRM_INVOICE_LINK_NOT_FOUND' });
            return {
                intent: toView(await readVisibleIntent(db, ctx, intentId)),
                link: toLinkView(link),
                superseded: superseded ? toLinkView(superseded) : null,
                event: toEventView(event),
                replayed: true,
            };
        };
        const recorded = () => db.crmInvoiceIntentEvent.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: eventSelect });

        const prior = await recorded();
        if (prior) return replayOf(prior);
        if (await db.crmInvoiceLink.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: { id: true } })) {
            throw COMMAND_REUSED();
        }

        await readVisibleIntent(db, ctx, intentId);
        const reviewed = await db.crmInvoiceLink.findFirst({
            where: { tenantId: ctx.tenantId, id: linkId, intentId },
            select: linkSelect,
        });
        if (!reviewed) throw notFound('Invoice reference not found.', { reason: 'CRM_INVOICE_LINK_NOT_FOUND' });
        await lockReferenceKey(db, ctx, reviewed.externalReferenceKey);
        await lockIntent(db, ctx, intentId);
        const raced = await recorded();
        if (raced) return replayOf(raced);
        const intent = await readVisibleIntent(db, ctx, intentId);
        if (intent.version !== expectedVersion || intent.status !== 'IN_REVIEW') {
            throw staleOrState(intent, expectedVersion, 'Only an entry in review takes a review decision.');
        }
        const link = await db.crmInvoiceLink.findFirst({ where: { tenantId: ctx.tenantId, id: linkId }, select: linkSelect });
        if (!link || link.state !== 'IN_REVIEW') {
            throw new ConflictError('That reference is not the one in review.', { reason: 'CRM_INVOICE_LINK_STATE', state: link?.state ?? null });
        }
        const reviewReason = link.reviewReasonCode as CrmInvoiceReviewReason;
        const current = await db.crmInvoiceLink.findFirst({
            where: { tenantId: ctx.tenantId, intentId, state: 'EFFECTIVE' },
            select: linkSelect,
        });
        const decidedAt = new Date();
        let superseded: LinkRow | null = null;
        let to: CrmInvoiceIntentStatus;

        if (decision === 'CONFIRM') {
            if (reasonCode !== 'OTHER' && reasonCode !== CONFIRM_FITS[reviewReason]) {
                throw badRequest('That reason does not fit this review.', { reason: 'CRM_INVOICE_REVIEW_REASON', field: 'reasonCode' });
            }
            // ERP's void is recorded under the locks held here (`invoice-issued.ts`).
            if (await db.crmInvoiceStatusFact.findFirst({ where: { tenantId: ctx.tenantId, linkId: link.id, factKind: 'VOIDED' }, select: { id: true } })) {
                throw new ConflictError('ERP voided this invoice, so it cannot be this entry’s: dismiss it.', { reason: 'CRM_INVOICE_REVIEW_VOIDED' });
            }
            const taken = await db.crmInvoiceLink.findFirst({
                where: {
                    tenantId: ctx.tenantId,
                    externalIssuerKey: link.externalIssuerKey,
                    externalReferenceKey: link.externalReferenceKey,
                    state: 'EFFECTIVE',
                    intentId: { not: intentId },
                },
                select: { intentId: true },
            });
            if (taken) {
                throw new ConflictError('Another entry still names this invoice from the same issuer: settle that one first.', {
                    reason: 'CRM_INVOICE_REFERENCE_TAKEN',
                    conflictingIntentId: taken.intentId,
                });
            }
            if (current?.linkSource === 'PROVIDER') {
                // The book's invoice exists and stays linked (trigger): two real
                // invoices are settled by cancelling one, not by renaming.
                throw new ConflictError('This entry’s invoice was issued through an accounting connection and stays: dismiss the other one.', {
                    reason: 'CRM_INVOICE_ISSUER_CONNECTION',
                });
            }
            if (current) {
                const s = await db.crmInvoiceLink.updateMany({
                    where: { tenantId: ctx.tenantId, id: current.id, state: 'EFFECTIVE' },
                    data: {
                        state: 'SUPERSEDED',
                        settledByUserId: ctx.userId,
                        settledAt: decidedAt,
                        settleReasonCode: reasonCode === 'OTHER' ? 'OTHER' : 'PRIOR_REFERENCE_WRONG',
                        supersededByLinkId: link.id,
                    },
                });
                if (s.count !== 1) throw internal('An effective reference moved under its lock.');
                superseded = await db.crmInvoiceLink.findFirst({ where: { tenantId: ctx.tenantId, id: current.id }, select: linkSelect });
            }
            const c = await db.crmInvoiceLink.updateMany({
                where: { tenantId: ctx.tenantId, id: link.id, state: 'IN_REVIEW' },
                data: { state: 'EFFECTIVE' },
            });
            if (c.count !== 1) throw internal('A reference in review moved under its lock.');
            to = 'LINKED';
        } else {
            const d = await db.crmInvoiceLink.updateMany({
                where: { tenantId: ctx.tenantId, id: link.id, state: 'IN_REVIEW' },
                data: { state: 'DISMISSED', settledByUserId: ctx.userId, settledAt: decidedAt, settleReasonCode: reasonCode },
            });
            if (d.count !== 1) throw internal('A reference in review moved under its lock.');
            to = current ? 'LINKED' : 'HANDED_OFF';
        }

        await stepIntent(db, ctx, intent, to);
        const event = await db.crmInvoiceIntentEvent.create({
            data: {
                tenantId: ctx.tenantId,
                intentId: intent.id,
                kind: 'REVIEW_RESOLVED',
                fromStatus: 'IN_REVIEW',
                toStatus: to,
                toVersion: intent.version + 1,
                reasonCode,
                linkId: link.id,
                intentNote: note,
                actorUserId: ctx.userId,
                commandId,
                commandFingerprint: fingerprint,
                createdAt: decidedAt,
            },
            select: eventSelect,
        });
        await logEvent(db, ctx, {
            action: decision === 'CONFIRM' ? 'CRM_INVOICE_REFERENCE_CONFIRMED' : 'CRM_INVOICE_REFERENCE_DISMISSED',
            entityType: 'CrmInvoiceIntent',
            entityId: intent.id,
            details: decision === 'CONFIRM' ? 'Invoice reference in review confirmed' : 'Invoice reference in review dismissed',
            detailsJson: {
                category: 'custom',
                event: decision === 'CONFIRM' ? 'crm_invoice_reference_confirmed' : 'crm_invoice_reference_dismissed',
                linkId: link.id,
                supersededLinkId: superseded?.id ?? null,
                reviewReasonCode: reviewReason,
                reasonCode,
                toStatus: to,
                toVersion: intent.version + 1,
            },
        });
        const fresh = await db.crmInvoiceLink.findFirst({ where: { tenantId: ctx.tenantId, id: link.id }, select: linkSelect });
        return {
            intent: toView(await readVisibleIntent(db, ctx, intentId)),
            link: toLinkView(fresh!),
            superseded: superseded ? toLinkView(superseded) : null,
            event: toEventView(event),
            replayed: false,
        };
    });
}
