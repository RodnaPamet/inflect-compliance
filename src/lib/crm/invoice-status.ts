/**
 * An issued invoice's standing (Inflect Business P07.3b), read as separate
 * dimensions, never one status: whether it was issued, whether it was
 * delivered, what is unpaid on it, whether it was voided and whether it is
 * disputed. Each comes from its own facts, as the provider's own API keeps
 * issuing, sending, reminders, payment and matching apart (evidence E11), so
 * a delivered invoice is not thereby paid and a voided one keeps its payment
 * history.
 *
 * WHAT IS UNPAID comes from BALANCE OBSERVATIONS: a read of the connected
 * book's closing operations (`CONNECTION_READ`), or a check finance recorded
 * from its own books (`FINANCE_CHECK`), each with the time its source states
 * and where it came from. The latest observation by that time decides, from
 * whichever source; one older than `CRM_INVOICE_BALANCE_STALE_MS` is shown as
 * stale with its time, never replaced by a zero or a guess. A finance check is
 * corrected by a new observation naming it, never by an edit: the corrected
 * one stays in the history and stops counting; `ENTERED_IN_ERROR` withdraws it
 * and states no figures.
 *
 * DELIVERY, VOID and DISPUTE come from STATUS FACTS finance recorded, each
 * with when it happened and a closed code. A fact recorded in error is
 * RETRACTED by a new fact naming it, never deleted.
 *
 * Only the invoice that is the intent's EFFECTIVE reference counts: an
 * observation or a fact recorded against a reference that was superseded
 * stays in the history and decides nothing.
 *
 * THE AMOUNTS ARE FINANCE'S. Anybody who sees the entry reads whether its
 * invoice is unpaid, partly paid or paid, as of when and from where; how much
 * is unpaid or settled is shown to finance alone (`withoutAmounts`).
 *
 * Pure and client-safe: the finance sheet reads the same rules the server
 * applies.
 */

/** A balance whose source time is older than this is shown as stale. */
export const CRM_INVOICE_BALANCE_STALE_MS = 24 * 60 * 60 * 1000;

/** Where a balance observation came from. */
export const CRM_INVOICE_BALANCE_SOURCES = ['CONNECTION_READ', 'FINANCE_CHECK'] as const;
export type CrmInvoiceBalanceSource = (typeof CRM_INVOICE_BALANCE_SOURCES)[number];

/** Why a finance check was corrected. `ENTERED_IN_ERROR` withdraws it and states no figures. */
export const CRM_INVOICE_BALANCE_CORRECTIONS = ['ENTERED_IN_ERROR', 'WRONG_AMOUNT', 'WRONG_DATE', 'OTHER'] as const;
export type CrmInvoiceBalanceCorrection = (typeof CRM_INVOICE_BALANCE_CORRECTIONS)[number];

/** What finance records about an issued invoice besides its balance. */
export const CRM_INVOICE_FACT_KINDS = ['DELIVERED', 'VOIDED', 'DISPUTE_OPENED', 'DISPUTE_CLOSED', 'RETRACTED'] as const;
export type CrmInvoiceFactKind = (typeof CRM_INVOICE_FACT_KINDS)[number];

/** The closed code each kind of fact takes: how it was delivered, why voided, what is disputed, how it ended, why retracted. */
export const CRM_INVOICE_FACT_CODES = {
    DELIVERED: ['EMAIL', 'POST', 'HAND', 'PORTAL', 'OTHER'],
    VOIDED: ['CREDIT_NOTE', 'CANCELLED_IN_BOOK', 'OTHER'],
    DISPUTE_OPENED: ['PRICE', 'QUANTITY', 'QUALITY', 'NOT_RECEIVED', 'OTHER'],
    DISPUTE_CLOSED: ['SETTLED', 'CREDIT_NOTE', 'WITHDRAWN', 'OTHER'],
    RETRACTED: ['ENTERED_IN_ERROR', 'OTHER'],
} as const satisfies Record<CrmInvoiceFactKind, readonly string[]>;
export type CrmInvoiceFactCode = (typeof CRM_INVOICE_FACT_CODES)[CrmInvoiceFactKind][number];

export function isFactCodeOf(kind: CrmInvoiceFactKind, code: unknown): code is CrmInvoiceFactCode {
    return typeof code === 'string' && (CRM_INVOICE_FACT_CODES[kind] as readonly string[]).includes(code);
}

/** A balance observation as the dimensions read it. */
export interface InvoiceBalanceObservationFacts {
    id: string;
    linkId: string;
    observationSource: CrmInvoiceBalanceSource;
    currency: string;
    /** Null exactly on a withdrawal (`ENTERED_IN_ERROR`). */
    amountMinor: number | null;
    unpaidMinor: number | null;
    sourceTimestamp: Date | null;
    observedAt: Date;
    correctsObservationId: string | null;
}

/** A status fact as the dimensions read it. */
export interface InvoiceStatusFactFacts {
    id: string;
    linkId: string;
    factKind: CrmInvoiceFactKind;
    factCode: string;
    /** When it happened; null on a retraction. */
    occurredAt: Date | null;
    recordedAt: Date;
    retractsFactId: string | null;
}

export type CrmInvoiceIssuedState = 'ISSUED' | 'IN_PROGRESS' | 'NOT_ISSUED';
export type CrmInvoicePaymentState = 'NOT_OBSERVED' | 'UNPAID' | 'PARTIAL' | 'PAID';

export interface CrmInvoicePaymentDimension {
    state: CrmInvoicePaymentState;
    /** The observation that decides it, or null when none does. */
    observationId: string | null;
    source: CrmInvoiceBalanceSource | null;
    currency: string | null;
    amountMinor: number | null;
    unpaidMinor: number | null;
    /** What the book shows as settled: the amount less what is unpaid. */
    settledMinor: number | null;
    /** The time the deciding source states. */
    asOf: Date | null;
    observedAt: Date | null;
    /** Its source time is older than `CRM_INVOICE_BALANCE_STALE_MS`. */
    stale: boolean;
}

export interface CrmInvoiceFactDimension<S extends string> {
    state: S;
    factId: string | null;
    code: string | null;
    occurredAt: Date | null;
}

export interface CrmInvoiceDimensions {
    issued: CrmInvoiceIssuedState;
    delivery: CrmInvoiceFactDimension<'DELIVERED' | 'NOT_RECORDED'>;
    payment: CrmInvoicePaymentDimension;
    void: CrmInvoiceFactDimension<'VOID' | 'NOT_VOID'>;
    dispute: CrmInvoiceFactDimension<'NONE' | 'OPEN' | 'CLOSED'>;
}

export interface InvoiceDimensionsInput {
    /** The intent's status. */
    intentStatus: string;
    /** The intent's effective invoice reference, or null. */
    effectiveLinkId: string | null;
    observations: readonly InvoiceBalanceObservationFacts[];
    facts: readonly InvoiceStatusFactFacts[];
    now: Date;
}

const NO_PAYMENT: CrmInvoicePaymentDimension = {
    state: 'NOT_OBSERVED',
    observationId: null,
    source: null,
    currency: null,
    amountMinor: null,
    unpaidMinor: null,
    settledMinor: null,
    asOf: null,
    observedAt: null,
    stale: false,
};

/** Issued once the intent carries an effective invoice; in progress while it is handed off or being issued. */
export function issuedStateOf(intentStatus: string, effectiveLinkId: string | null): CrmInvoiceIssuedState {
    if (effectiveLinkId !== null && (intentStatus === 'LINKED' || intentStatus === 'IN_REVIEW')) return 'ISSUED';
    if (intentStatus === 'HANDED_OFF' || intentStatus === 'ISSUING') return 'IN_PROGRESS';
    return 'NOT_ISSUED';
}

/**
 * The observations that still count, on one invoice: not corrected by a later
 * observation, and not a withdrawal themselves.
 */
export function liveObservations(
    observations: readonly InvoiceBalanceObservationFacts[],
    linkId: string,
): InvoiceBalanceObservationFacts[] {
    const corrected = new Set(observations.map((o) => o.correctsObservationId).filter((id): id is string => id !== null));
    return observations.filter((o) => o.linkId === linkId && !corrected.has(o.id) && o.unpaidMinor !== null && o.amountMinor !== null && o.sourceTimestamp !== null);
}

/** Later source time first, then later recording, then id: the order the latest is taken in. */
function compareObservations(a: InvoiceBalanceObservationFacts, b: InvoiceBalanceObservationFacts): number {
    const bySource = (b.sourceTimestamp?.getTime() ?? 0) - (a.sourceTimestamp?.getTime() ?? 0);
    if (bySource !== 0) return bySource;
    const byObserved = b.observedAt.getTime() - a.observedAt.getTime();
    if (byObserved !== 0) return byObserved;
    return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

export function paymentStateOf(amountMinor: number, unpaidMinor: number): Exclude<CrmInvoicePaymentState, 'NOT_OBSERVED'> {
    if (unpaidMinor === 0) return 'PAID';
    return unpaidMinor < amountMinor ? 'PARTIAL' : 'UNPAID';
}

/** What the latest live observation of the invoice says is unpaid, and how fresh it is. */
export function paymentDimension(observations: readonly InvoiceBalanceObservationFacts[], linkId: string, now: Date): CrmInvoicePaymentDimension {
    const latest = liveObservations(observations, linkId).sort(compareObservations)[0];
    if (!latest) return NO_PAYMENT;
    const amount = latest.amountMinor!;
    const unpaid = latest.unpaidMinor!;
    const asOf = latest.sourceTimestamp!;
    return {
        state: paymentStateOf(amount, unpaid),
        observationId: latest.id,
        source: latest.observationSource,
        currency: latest.currency,
        amountMinor: amount,
        unpaidMinor: unpaid,
        settledMinor: amount - unpaid,
        asOf,
        observedAt: latest.observedAt,
        stale: now.getTime() - asOf.getTime() > CRM_INVOICE_BALANCE_STALE_MS,
    };
}

/** The facts that still count, on one invoice, in the order they were recorded: neither retracted nor a retraction. */
export function liveFacts(facts: readonly InvoiceStatusFactFacts[], linkId: string): InvoiceStatusFactFacts[] {
    const retracted = new Set(facts.map((f) => f.retractsFactId).filter((id): id is string => id !== null));
    return facts
        .filter((f) => f.linkId === linkId && f.factKind !== 'RETRACTED' && !retracted.has(f.id))
        .sort((a, b) => a.recordedAt.getTime() - b.recordedAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function lastOf(facts: readonly InvoiceStatusFactFacts[], kinds: readonly CrmInvoiceFactKind[]): InvoiceStatusFactFacts | null {
    for (let i = facts.length - 1; i >= 0; i -= 1) {
        if (kinds.includes(facts[i].factKind)) return facts[i];
    }
    return null;
}

function factDimension<S extends string>(fact: InvoiceStatusFactFacts | null, state: S): CrmInvoiceFactDimension<S> {
    return { state, factId: fact?.id ?? null, code: fact?.factCode ?? null, occurredAt: fact?.occurredAt ?? null };
}

/** Whether a dispute is open now: the last live dispute fact opened one. */
export function disputeStateOf(live: readonly InvoiceStatusFactFacts[]): 'NONE' | 'OPEN' | 'CLOSED' {
    const last = lastOf(live, ['DISPUTE_OPENED', 'DISPUTE_CLOSED']);
    if (!last) return 'NONE';
    return last.factKind === 'DISPUTE_OPENED' ? 'OPEN' : 'CLOSED';
}

/** Every dimension of an intent's invoice, from its intent status, its effective reference and its facts. */
export function invoiceDimensions(input: InvoiceDimensionsInput): CrmInvoiceDimensions {
    const issued = issuedStateOf(input.intentStatus, input.effectiveLinkId);
    const linkId = issued === 'ISSUED' ? input.effectiveLinkId : null;
    if (linkId === null) {
        return {
            issued,
            delivery: factDimension(null, 'NOT_RECORDED'),
            payment: NO_PAYMENT,
            void: factDimension(null, 'NOT_VOID'),
            dispute: factDimension(null, 'NONE'),
        };
    }
    const live = liveFacts(input.facts, linkId);
    const delivered = lastOf(live, ['DELIVERED']);
    const voided = lastOf(live, ['VOIDED']);
    const dispute = lastOf(live, ['DISPUTE_OPENED', 'DISPUTE_CLOSED']);
    return {
        issued,
        delivery: factDimension(delivered, delivered ? 'DELIVERED' : 'NOT_RECORDED'),
        payment: paymentDimension(input.observations, linkId, input.now),
        void: factDimension(voided, voided ? 'VOID' : 'NOT_VOID'),
        dispute: factDimension(dispute, disputeStateOf(live)),
    };
}

/** Whether a reader is given what is unpaid and settled, or finance alone is. */
export type CrmInvoiceAmounts = 'SHOWN' | 'FINANCE_ONLY';

/** The dimensions as somebody other than finance reads them: the payment state, its time and its source, and no amount. */
export function withoutAmounts(dimensions: CrmInvoiceDimensions): CrmInvoiceDimensions {
    return { ...dimensions, payment: { ...dimensions.payment, amountMinor: null, unpaidMinor: null, settledMinor: null } };
}

/**
 * Why a new fact cannot be recorded on the invoice now, or null. A second
 * void while one stands, a dispute opened while one is open, a dispute closed
 * while none is, and a retraction of anything but a live fact of the invoice
 * (for a dispute fact, only the last one) are refused.
 */
export function factRefusal(
    facts: readonly InvoiceStatusFactFacts[],
    linkId: string,
    kind: CrmInvoiceFactKind,
    retractsFactId: string | null,
): 'ALREADY_VOID' | 'DISPUTE_OPEN' | 'NO_OPEN_DISPUTE' | 'NOT_RETRACTABLE' | null {
    const live = liveFacts(facts, linkId);
    switch (kind) {
        case 'VOIDED':
            return lastOf(live, ['VOIDED']) ? 'ALREADY_VOID' : null;
        case 'DISPUTE_OPENED':
            return disputeStateOf(live) === 'OPEN' ? 'DISPUTE_OPEN' : null;
        case 'DISPUTE_CLOSED':
            return disputeStateOf(live) === 'OPEN' ? null : 'NO_OPEN_DISPUTE';
        case 'RETRACTED': {
            const target = live.find((f) => f.id === retractsFactId);
            if (!target) return 'NOT_RETRACTABLE';
            if (target.factKind === 'DISPUTE_OPENED' || target.factKind === 'DISPUTE_CLOSED') {
                return lastOf(live, ['DISPUTE_OPENED', 'DISPUTE_CLOSED'])?.id === target.id ? null : 'NOT_RETRACTABLE';
            }
            return null;
        }
        default:
            return null;
    }
}
