/**
 * When a quote revision needs a commercial approval, and the closed
 * vocabularies its decisions use (Inflect Business P06.2). Pure: no database,
 * no request context, so the server, the screens and the tests read one rule.
 *
 * A revision needs an approval when its largest effective line discount is
 * ABOVE the workspace's limit (a discount exactly at the limit does not), or,
 * while the workspace asks it, when it has a line of its own (no catalogue
 * product, so no list price to measure a discount against). Within the
 * limits, a seller's submission is itself the approval.
 */

export interface QuoteApprovalPolicy {
    /** A discount above this, in basis points, needs an approval. */
    approvalDiscountBp: number;
    /** Whether a line of its own needs an approval. */
    approvalForCustomLines: boolean;
}

export interface QuoteApprovalSubject {
    /** The revision's largest effective line discount, in basis points. */
    maxDiscountBp: number;
    /** Lines written without a catalogue product. */
    customLineCount: number;
}

export type QuoteApprovalReason = 'DISCOUNT_ABOVE_LIMIT' | 'CUSTOM_LINES';

export interface QuoteApprovalRequirement {
    required: boolean;
    /** Every reason that holds, in a fixed order; empty when none does. */
    reasons: QuoteApprovalReason[];
}

export const DEFAULT_QUOTE_APPROVAL_POLICY: QuoteApprovalPolicy = {
    approvalDiscountBp: 1000,
    approvalForCustomLines: true,
};

export function quoteApprovalRequirement(
    subject: QuoteApprovalSubject,
    policy: QuoteApprovalPolicy,
): QuoteApprovalRequirement {
    const reasons: QuoteApprovalReason[] = [];
    if (subject.maxDiscountBp > policy.approvalDiscountBp) reasons.push('DISCOUNT_ABOVE_LIMIT');
    if (policy.approvalForCustomLines && subject.customLineCount > 0) reasons.push('CUSTOM_LINES');
    return { required: reasons.length > 0, reasons };
}

/** Why an approver sends a revision back to its seller. */
export const QUOTE_RETURN_REASONS = ['DISCOUNT_TOO_HIGH', 'PRICING_ERROR', 'TERMS', 'BUYER_DETAILS', 'OTHER'] as const;
export type QuoteReturnReason = (typeof QUOTE_RETURN_REASONS)[number];

/** Why a customer declined a presented revision. */
export const QUOTE_DECLINE_REASONS = ['PRICE', 'TIMING', 'COMPETITOR', 'SCOPE', 'NO_DECISION', 'OTHER'] as const;
export type QuoteDeclineReason = (typeof QUOTE_DECLINE_REASONS)[number];

/** How a customer accepted; mirrors the `CrmQuoteAcceptanceMethod` enum. */
export const QUOTE_ACCEPTANCE_METHODS = ['SIGNED_DOCUMENT', 'EMAIL', 'PURCHASE_ORDER', 'VERBAL', 'OTHER'] as const;
export type QuoteAcceptanceMethod = (typeof QUOTE_ACCEPTANCE_METHODS)[number];

/** The decisions a caller may ask for; EXPIRE is the server's own step. */
export const QUOTE_DECISION_ACTIONS = ['SUBMIT', 'APPROVE', 'RETURN', 'PRESENT', 'ACCEPT', 'DECLINE'] as const;
export type QuoteDecisionAction = (typeof QUOTE_DECISION_ACTIONS)[number];

/** The status a caller's action starts from. SUBMIT's destination depends on the policy. */
export const QUOTE_DECISION_FROM = {
    SUBMIT: 'DRAFT',
    APPROVE: 'PENDING_APPROVAL',
    RETURN: 'PENDING_APPROVAL',
    PRESENT: 'APPROVED',
    ACCEPT: 'PRESENTED',
    DECLINE: 'PRESENTED',
} as const satisfies Record<QuoteDecisionAction, string>;

/** How far ahead of the server's clock an acceptance time may be (clock skew). */
export const QUOTE_ACCEPTANCE_CLOCK_SKEW_MS = 5 * 60_000;

/**
 * Whether a customer's acceptance time can stand for a revision: not ahead of
 * now (beyond the skew), not before the revision was written, and within the
 * offer's validity (before the end of its last valid day, UTC).
 */
export function acceptanceTimeRefusal(
    acceptedAt: Date,
    revision: { createdAt: Date; validUntil: Date },
    now: Date = new Date(),
): 'IN_FUTURE' | 'BEFORE_REVISION' | 'AFTER_VALIDITY' | null {
    const t = acceptedAt.getTime();
    if (t > now.getTime() + QUOTE_ACCEPTANCE_CLOCK_SKEW_MS) return 'IN_FUTURE';
    if (t < revision.createdAt.getTime() - QUOTE_ACCEPTANCE_CLOCK_SKEW_MS) return 'BEFORE_REVISION';
    if (t >= revision.validUntil.getTime() + 86_400_000) return 'AFTER_VALIDITY';
    return null;
}
