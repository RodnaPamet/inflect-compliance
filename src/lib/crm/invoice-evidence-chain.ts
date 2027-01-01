/**
 * CRM's invoice evidence chain (roadmap F5, first and second gates): a read-only look at
 * every finance entry whose invoice is under way or issued, and every accepted
 * quote finance never received, and the places where the record of what
 * happened to it has a gap. Pure and client-safe:
 * the usecase reads the rows, this module decides, and the finance page's
 * sheet reads the same codes and thresholds.
 *
 * THE POPULATION has two halves, each COUNTED by the database, never read row
 * by row; both empty is NOT_ASSESSED, never "no gaps":
 *  - `assessed`: every intent whose chain has begun, HANDED_OFF, ISSUING,
 *    LINKED and IN_REVIEW. QUEUED and HELD entries are outside it: they were
 *    sent to finance, and the finance queue itself is their record. One kind of
 *    HELD entry joins it: one for which ERP issued an invoice nobody has settled
 *    (`ERP_ALSO_ISSUED`), because that invoice exists already.
 *  - `openOffers`: every accepted quote at a TEAM account that has no entry at
 *    all, on a deal not lost. Left out because somebody ended them: a lost
 *    deal, and a quote whose only sales order was cancelled. A private
 *    account's quote is left out because finance may not see it.
 *
 * THE GAPS, a closed list (owner decisions, 2026-12-18, 2026-12-24 and
 * 2026-12-25):
 *  - HANDED_OFF_NO_LINK: handed off to finance's own books at least
 *    `CRM_EVIDENCE_HANDOFF_LINK_DAYS` (14) days ago, measured from the
 *    HANDED_OFF event, and still no EFFECTIVE invoice reference.
 *  - ATTEMPT_UNRESOLVED: an issue attempt whose outcome is unknown, read now
 *    (`effectiveAttemptState`: UNKNOWN, or still being sent past the grace
 *    period). A gap at once: nobody knows whether the book holds an invoice.
 *  - ERP_ALSO_ISSUED (owner decision, 2026-12-31): ERP issued an invoice for an
 *    entry that could not take it (it was being issued through a connection, in
 *    review, or held other figures), and nobody has settled which one stands. A
 *    gap at once, whatever the entry's status is now, until finance settles it
 *    or ERP voids the invoice; its age is shown. Until then nothing else issues
 *    or names an invoice for the entry, so any gap of the same entry that would
 *    say to do so names this step instead.
 *  - LINKED_NO_RECORD: linked to an invoice at least
 *    `CRM_EVIDENCE_LINK_RECORD_DAYS` (7) days ago, measured from the EFFECTIVE
 *    reference's `recordedAt`, with no live balance observation and no live
 *    status fact on it (`liveObservations`, `liveFacts`: the standing's own
 *    rules), so nothing says whether it was delivered, paid, voided or
 *    disputed.
 *  - IN_REVIEW_OPEN: a reference waiting in review; its age is shown, and it
 *    is a gap however young.
 *  - ISSUING_NO_INVOICE: an ISSUING entry with no attempt still open, whose
 *    LATEST attempt made no invoice (refused, never sent, or reconciled as not
 *    issued) at least `CRM_EVIDENCE_ISSUE_RETRY_DAYS` (14) days ago. Its issuer
 *    is fixed, so neither a handoff nor a typed reference can reach it: only a
 *    new attempt on the same connection can, and nobody has made one. The clock
 *    is when that attempt was last settled: `resolvedAt`, else `answeredAt`,
 *    else `dispatchedAt`; with no attempt read, `issuerLockedAt`. So a
 *    reconciliation made yesterday of an old attempt gives finance its 14 days.
 *  - ACCEPTED_NOT_OFFERED: a quote accepted at least
 *    `CRM_EVIDENCE_ACCEPTED_OFFER_DAYS` (14) days ago with no finance entry,
 *    WHATEVER stopped it: nobody offered it, its order was never opened or
 *    never confirmed, or its stored content no longer checks out. The clock is
 *    when the acceptance was RECORDED (the revision's `statusChangedAt`; an
 *    accepted revision is final), not the day the customer is said to have
 *    accepted, which may be typed in later. The finance queue's own exclusion
 *    code chooses the next step shown and never hides the row. A policy change,
 *    an order opened since, or an account made a team account since does not
 *    start the clock again.
 *  - REVISION_NOT_RECONCILED (second gate): an entry still in flight
 *    (HANDED_OFF, ISSUING or IN_REVIEW) whose intent, accepted revision and
 *    stored PDFs no longer agree, read now by the finance queue's own
 *    `reconcileWith` (NEEDS_REVIEW). It is a reading of the present, not a
 *    clock: nobody knows when the record stopped agreeing, so its `since` is
 *    the instant of the read and its age is never shown. A LINKED entry is
 *    never judged: its invoice is issued and settled against the revision
 *    as it was, so re-pricing it would only re-read history.
 *
 * WHAT IS READ: THE OUTSTANDING WORK, NEVER THE HISTORY. Every read is bounded
 * by what could still be a gap, so the reads do not grow with a workspace's
 * past and a COMPLETE verdict covers every entry of the population by
 * construction:
 *  - `handedOff`: the HANDED_OFF entries with no effective reference, and
 *    their HANDED_OFF events. An entry leaves that state when finance acts.
 *  - `attempts`: the workspace's attempts in DISPATCHING or UNKNOWN, the only
 *    states that can read UNKNOWN now.
 *  - `issuing`: the ISSUING entries with no attempt in those two states, each
 *    with its latest attempt. An entry leaves the set when finance issues it.
 *  - `reviewLinks`: the workspace's references IN_REVIEW. An IN_REVIEW entry
 *    is a gap only through one of them.
 *  - `erpInvoices`: the workspace's invoices ERP issued for an entry that could
 *    not take them, unsettled. One leaves the set when it is settled.
 *  - `recordLinks`: the EFFECTIVE references of LINKED entries recorded at or
 *    before now − 7 days that EITHER carry no balance observation and no
 *    status fact at all, OR carry a correction (an observation naming one it
 *    corrects) or a retraction (a fact naming one it retracts); and, for
 *    those, every observation and fact, judged here by `liveObservations` and
 *    `liveFacts`.
 *  - `offers`: the accepted quotes of `openOffers` recorded at or before
 *    now − 14 days, oldest first, capped at `CRM_EVIDENCE_OFFERS_MAX`, each
 *    with the exclusion the finance queue's offer would answer now. A quote
 *    leaves the set when it is offered. The database looks past the accepted
 *    quotes that have an entry; none of them is read.
 *  - `intents`: the entries the attempts, review links, ERP invoices and record links name,
 *    for display (number, revision, status).
 *  - `reconcile`: the in-flight entries (HANDED_OFF, ISSUING, IN_REVIEW),
 *    capped at `EVIDENCE_RECONCILE_MAX`, each with the state `reconcileWith`
 *    gave it over its revision (lines included) and stored documents, which
 *    the usecase reads in a fixed number of batched statements, as a handoff's
 *    planning does. In-flight entries are the work outstanding: an entry
 *    leaves the set when it is linked.
 *
 * WHY LEAVING OUT A REFERENCE WITH RECORDS AND NO CORRECTION IS EXACT. An
 * observation is dead only when another observation corrects it, or when it
 * is itself a withdrawal; a fact is dead only when another fact retracts it,
 * or when it is itself a retraction. The database holds that a withdrawal
 * (ENTERED_IN_ERROR, no figures) is exactly a correction
 * (`CrmInvoiceBalanceObservation_shape`) and that a RETRACTED fact is exactly
 * one naming the fact it retracts (`CrmInvoiceStatusFact_shape`). So on a
 * reference with no correction and no retraction row, every observation and
 * every fact is live: one row means a live record, and it cannot become a gap
 * again until a correction or a retraction is added, which puts it back in the
 * read. A reference with no rows at all is read and is a gap.
 *
 * This module still checks every rule on the rows it is given (the entry is
 * LINKED, the reference EFFECTIVE and old enough, nothing live), so the
 * database filter only narrows what is read and never decides a gap.
 *
 * WHAT IS NOT HERE. A LINKED entry's reconciliation: re-pricing every issued
 * invoice's revision (up to 100 lines each, decrypted) is a read that grows
 * with history, which this module refuses. Its reconciliation is checked for
 * in-flight entries only, at most `EVIDENCE_RECONCILE_MAX` of them (past it,
 * PARTIAL), and the entry's own sheet still shows it for any entry.
 *
 * COMPLETENESS. Each capped read takes one row past its cap.
 *  - Any read cut but `reconcile` and `offers`: the verdict is INCOMPLETE, names
 *    the cut reads and lists NO entry. A cut read could hide the row that closes a gap
 *    (an observation, a fact) and so invent one, or hide the gap itself.
 *  - `reconcile` cut: the verdict is PARTIAL. Its rows feed
 *    REVISION_NOT_RECONCILED alone and never close a gap, so every other code
 *    is whole and is listed, and so are the mismatches found among the entries
 *    that were compared (the oldest, by when they were offered). `reconcileCut`
 *    says how many that was. A PARTIAL verdict with no gaps is never "no gaps".
 *  - `offers` cut: PARTIAL too. Its rows are ACCEPTED_NOT_OFFERED and nothing
 *    else, so the oldest are listed and `offersCut` says how many.
 *    Its cap is ten times lower than the others and two full handoffs fill
 *    it, so one status for both would hide every gap of a finance backlog.
 */
import { effectiveAttemptState, type CrmInvoiceAttemptStateValue } from './accounting/issue';
import { CRM_INVOICE_DISPATCH_GRACE_MS } from './accounting/issue-policy';
import {
    invoiceDimensions,
    liveFacts,
    liveObservations,
    type CrmInvoiceFactKind,
    type CrmInvoicePaymentState,
    type InvoiceBalanceObservationFacts,
    type InvoiceStatusFactFacts,
} from './invoice-status';

const DAY_MS = 86_400_000;

/** A handed-off entry with no effective invoice reference this long after its handoff is a gap. */
export const CRM_EVIDENCE_HANDOFF_LINK_DAYS = 14;
/** A linked invoice with no live balance observation or status fact this long after it was recorded is a gap. */
export const CRM_EVIDENCE_LINK_RECORD_DAYS = 7;
/** An issuing entry whose latest attempt made no invoice is a gap this long after that attempt settled, if nobody tried again. */
export const CRM_EVIDENCE_ISSUE_RETRY_DAYS = 14;
/** A quote accepted this long ago (as recorded) with no finance entry is a gap. */
export const CRM_EVIDENCE_ACCEPTED_OFFER_DAYS = 14;

/** The statuses whose chain has begun: the population. */
export const CRM_EVIDENCE_CHAIN_STATUSES = ['HANDED_OFF', 'ISSUING', 'LINKED', 'IN_REVIEW'] as const;
export type CrmEvidenceChainStatus = (typeof CRM_EVIDENCE_CHAIN_STATUSES)[number];

/** The in-flight statuses whose reconciliation is a gap when it fails; LINKED entries are settled and never re-priced. */
export const CRM_EVIDENCE_RECONCILE_STATUSES = ['HANDED_OFF', 'ISSUING', 'IN_REVIEW'] as const;
export type CrmEvidenceReconcileStatus = (typeof CRM_EVIDENCE_RECONCILE_STATUSES)[number];

/**
 * How many in-flight entries are re-priced and checked against their stored
 * PDFs in one read. Each carries up to 100 decrypted lines, so this cap is
 * lower than the others; past it the verdict is PARTIAL.
 */
export const EVIDENCE_RECONCILE_MAX = 200;

/**
 * How many accepted quotes with no finance entry are read at once. Each is
 * re-priced over its decrypted lines, as `EVIDENCE_RECONCILE_MAX` is; past it
 * the oldest are listed and the verdict is PARTIAL.
 */
export const CRM_EVIDENCE_OFFERS_MAX = 200;

/**
 * The gaps, in the order the sheet groups them: an attempt nobody resolved, an
 * invoice ERP issued as well, then a missing or undecided invoice reference, then a quote finance never
 * received, then an invoice with nothing recorded. Overdue follow-up TASKS are
 * not here: CRM's sales report counts them (`overdue_tasks`, Business P11).
 */
export const CRM_EVIDENCE_GAP_CODES = [
    'ATTEMPT_UNRESOLVED',
    'ERP_ALSO_ISSUED',
    'IN_REVIEW_OPEN',
    'HANDED_OFF_NO_LINK',
    'ISSUING_NO_INVOICE',
    'ACCEPTED_NOT_OFFERED',
    'LINKED_NO_RECORD',
    'REVISION_NOT_RECONCILED',
] as const;
export type CrmEvidenceGapCode = (typeof CRM_EVIDENCE_GAP_CODES)[number];

/** What to do next about a gap: a closed list, each worded by the sheet. */
export const CRM_EVIDENCE_NEXT_STEPS = [
    'RECONCILE_ATTEMPT',
    'SETTLE_ERP_INVOICE',
    'DECIDE_REVIEW',
    'ATTACH_INVOICE',
    'ISSUE_AGAIN',
    'RECORD_STANDING',
    'COMPARE_WITH_QUOTE',
    'OFFER_TO_FINANCE',
    'OPEN_ORDER',
    'CONFIRM_ORDER',
    'CHECK_QUOTE',
] as const;
export type CrmEvidenceNextStep = (typeof CRM_EVIDENCE_NEXT_STEPS)[number];

/** The step an entry's gap waits for; an accepted quote's depends on what stops it. */
const ENTRY_STEP: Record<Exclude<CrmEvidenceGapCode, 'ACCEPTED_NOT_OFFERED'>, CrmEvidenceNextStep> = {
    ATTEMPT_UNRESOLVED: 'RECONCILE_ATTEMPT',
    ERP_ALSO_ISSUED: 'SETTLE_ERP_INVOICE',
    IN_REVIEW_OPEN: 'DECIDE_REVIEW',
    HANDED_OFF_NO_LINK: 'ATTACH_INVOICE',
    ISSUING_NO_INVOICE: 'ISSUE_AGAIN',
    LINKED_NO_RECORD: 'RECORD_STANDING',
    REVISION_NOT_RECONCILED: 'COMPARE_WITH_QUOTE',
};

/** What the finance queue's offer would answer for an accepted quote now; null when it would take it. */
export type CrmEvidenceOfferExclusion =
    | 'NOT_ACCEPTED'
    | 'INTEGRITY'
    | 'ACCOUNT_PRIVATE'
    | 'DEAL_LOST'
    | 'ORDER_REQUIRED'
    | 'ORDER_NOT_CONFIRMED'
    | 'ORDER_CANCELLED';

/**
 * The step each exclusion waits for. Null: not a gap. The database already
 * left these out; one read between its statements and this answer is dropped.
 */
const OFFER_STEP: Record<CrmEvidenceOfferExclusion, CrmEvidenceNextStep | null> = {
    INTEGRITY: 'CHECK_QUOTE',
    ORDER_REQUIRED: 'OPEN_ORDER',
    ORDER_NOT_CONFIRMED: 'CONFIRM_ORDER',
    NOT_ACCEPTED: null,
    ACCOUNT_PRIVATE: null,
    DEAL_LOST: null,
    ORDER_CANCELLED: null,
};

/**
 * Production read caps, each on a set of outstanding work, never on history.
 * A test may pass smaller ones; no caller changes these.
 */
export const CRM_EVIDENCE_CHAIN_READ_CAPS = {
    handedOff: 2000,
    events: 2000,
    attempts: 2000,
    issuing: 2000,
    erpInvoices: 2000,
    reviewLinks: 2000,
    recordLinks: 2000,
    observations: 20_000,
    facts: 20_000,
    reconcile: EVIDENCE_RECONCILE_MAX,
    offers: CRM_EVIDENCE_OFFERS_MAX,
} as const;
export type CrmEvidenceChainReadName = keyof typeof CRM_EVIDENCE_CHAIN_READ_CAPS;
export type CrmEvidenceChainCaps = Record<CrmEvidenceChainReadName, number>;

/** The latest a LINKED entry's effective reference may have been recorded and still be a LINKED_NO_RECORD gap now. */
export function recordLinkCutoff(now: Date): Date {
    return new Date(now.getTime() - CRM_EVIDENCE_LINK_RECORD_DAYS * DAY_MS);
}

/** The latest an acceptance may have been recorded and still be an ACCEPTED_NOT_OFFERED gap now. */
export function acceptedOfferCutoff(now: Date): Date {
    return new Date(now.getTime() - CRM_EVIDENCE_ACCEPTED_OFFER_DAYS * DAY_MS);
}

export interface EvidenceChainIntentRow {
    id: string;
    status: string;
    quoteNumber: number;
    revisionNumber: number;
    /** When the issuer was fixed: the fallback clock for a handoff whose event is missing. */
    issuerLockedAt: Date | null;
}

export interface EvidenceChainEventRow {
    intentId: string;
    kind: string;
    createdAt: Date;
}

export interface EvidenceChainLinkRow {
    id: string;
    intentId: string;
    state: string;
    recordedAt: Date;
}

export interface EvidenceChainAttemptRow {
    id: string;
    intentId: string;
    state: CrmInvoiceAttemptStateValue;
    dispatchedAt: Date;
}

/** An invoice ERP issued for an entry that could not take it, unsettled. */
export interface EvidenceChainErpInvoiceRow {
    intentId: string;
    receivedAt: Date;
}

/** An ISSUING entry with no attempt open, and its latest attempt (null when none was read). */
export interface EvidenceChainIssuingRow {
    intent: EvidenceChainIntentRow;
    latestAttempt: {
        state: CrmInvoiceAttemptStateValue;
        dispatchedAt: Date;
        answeredAt: Date | null;
        resolvedAt: Date | null;
    } | null;
}

/** An in-flight entry and the state the finance queue's reconciliation gave it now. */
export interface EvidenceChainReconcileRow {
    intent: EvidenceChainIntentRow;
    state: 'RECONCILED' | 'NEEDS_REVIEW';
}

/** An accepted quote with no finance entry, and what the queue's offer would answer for it now. */
export interface EvidenceChainOfferRow {
    quoteId: string;
    quoteNumber: number;
    revisionNumber: number;
    /** When the acceptance was recorded. */
    acceptedAt: Date;
    exclusion: CrmEvidenceOfferExclusion | null;
}

/** One read's rows and whether it was cut (it returned more than its cap). */
export interface EvidenceChainRead<T> {
    rows: readonly T[];
    cut: boolean;
}

export interface EvidenceChainInput {
    now: Date;
    caps: CrmEvidenceChainCaps;
    /** How many entries are in each status of the chain: counted, never capped. */
    counts: Partial<Record<CrmEvidenceChainStatus, number>>;
    /** HANDED_OFF entries with no effective reference. */
    handedOff: EvidenceChainRead<EvidenceChainIntentRow>;
    /** Their HANDED_OFF events. */
    events: EvidenceChainRead<EvidenceChainEventRow>;
    /** The workspace's attempts in DISPATCHING or UNKNOWN. */
    attempts: EvidenceChainRead<EvidenceChainAttemptRow>;
    /** ISSUING entries with no attempt in DISPATCHING or UNKNOWN, each with its latest attempt. */
    issuing: EvidenceChainRead<EvidenceChainIssuingRow>;
    /** The workspace's unsettled ERP invoices. */
    erpInvoices: EvidenceChainRead<EvidenceChainErpInvoiceRow>;
    /** The workspace's references IN_REVIEW. */
    reviewLinks: EvidenceChainRead<EvidenceChainLinkRow>;
    /** LINKED entries' effective references that could be a LINKED_NO_RECORD gap. */
    recordLinks: EvidenceChainRead<EvidenceChainLinkRow>;
    observations: EvidenceChainRead<InvoiceBalanceObservationFacts>;
    facts: EvidenceChainRead<InvoiceStatusFactFacts>;
    /** The in-flight entries (HANDED_OFF, ISSUING, IN_REVIEW) and their reconciliation, read now. */
    reconcile: EvidenceChainRead<EvidenceChainReconcileRow>;
    /** Accepted quotes with no finance entry, counted whatever their age, never capped. */
    openOffers: number;
    /** Those recorded at or before now − 14 days, oldest first. */
    offers: EvidenceChainRead<EvidenceChainOfferRow>;
    /** The entries the attempts, ERP invoices, review links and record links name (read by id, so never cut). */
    intents: readonly EvidenceChainIntentRow[];
    /** Grace for an attempt still being sent; the issue policy's by default. */
    graceMs?: number;
}

export interface CrmEvidenceGap {
    /** The finance entry, or null for an accepted quote that has none. */
    intentId: string | null;
    /** The quote to open: exactly when there is no entry. */
    quoteId: string | null;
    quoteNumber: number;
    revisionNumber: number;
    /** The entry's status; ACCEPTED, the quote's, when there is no entry. */
    status: string;
    code: CrmEvidenceGapCode;
    next: CrmEvidenceNextStep;
    /**
     * When the clock started: the handoff, the attempt, the reference recorded
     * or put to review, the last attempt settled, or the acceptance recorded. For
     * REVISION_NOT_RECONCILED, the instant of the read.
     */
    since: string;
    /** Whole days from `since` to `now`. */
    ageDays: number;
}

/** What a verdict that lists gaps carries. */
export interface CrmEvidenceChainFindings {
    now: string;
    /** Entries in the chain (HANDED_OFF, ISSUING, LINKED, IN_REVIEW), counted, and the held ones with an unsettled ERP invoice. */
    assessed: number;
    /** Accepted quotes with no finance entry, whatever their age, counted. */
    openOffers: number;
    gaps: CrmEvidenceGap[];
    counts: Record<CrmEvidenceGapCode, number>;
    thresholds: { handoffLinkDays: number; issueRetryDays: number; linkRecordDays: number; acceptedOfferDays: number };
}

export type CrmEvidenceChainVerdict =
    | { status: 'NOT_ASSESSED'; now: string; reason: 'NO_INTENTS_IN_CHAIN' }
    | { status: 'INCOMPLETE'; now: string; cutReads: CrmEvidenceChainReadName[]; caps: CrmEvidenceChainCaps; gaps: [] }
    /**
     * Every code whole but the named ones: REVISION_NOT_RECONCILED compared only
     * the oldest `reconcileCut.cap` entries under way, and ACCEPTED_NOT_OFFERED
     * lists only the oldest `offersCut.cap` quotes. At least one is set.
     */
    | ({ status: 'PARTIAL'; reconcileCut: { cap: number } | null; offersCut: { cap: number } | null } & CrmEvidenceChainFindings)
    | ({ status: 'COMPLETE' } & CrmEvidenceChainFindings);

function earliest<T>(rows: readonly T[], at: (row: T) => Date): T | null {
    let best: T | null = null;
    for (const row of rows) {
        if (best === null || at(row).getTime() < at(best).getTime()) best = row;
    }
    return best;
}

function groupBy<T>(rows: readonly T[], key: (row: T) => string): Map<string, T[]> {
    const out = new Map<string, T[]>();
    for (const row of rows) {
        const k = key(row);
        const list = out.get(k);
        if (list) list.push(row);
        else out.set(k, [row]);
    }
    return out;
}

/** The states an attempt settles in without an invoice: finance may try again on the same connection. */
const ATTEMPT_MADE_NO_INVOICE: ReadonlySet<CrmInvoiceAttemptStateValue> = new Set(['REFUSED', 'NOT_SENT', 'RESOLVED_NOT_ISSUED']);

const IN_CHAIN = new Set<string>(CRM_EVIDENCE_CHAIN_STATUSES);

/** The reads whose cut hides only gaps of their own code (see COMPLETENESS). */
const OWN_CODE_ONLY: ReadonlySet<CrmEvidenceChainReadName> = new Set(['reconcile', 'offers']);

/** What Inflect last learned from the invoicing side about an entry, and when it learned it. */
export type CrmEvidenceLastState =
    /** The latest attempt made no invoice: refused, never sent, or reconciled as not issued. */
    | { kind: 'ATTEMPT'; state: CrmInvoiceAttemptStateValue; at: string }
    /** An invoice number was recorded: attached, or waiting in review. */
    | { kind: 'INVOICE'; issuer: string; reference: string; inReview: boolean; at: string }
    | { kind: 'BALANCE'; state: Exclude<CrmInvoicePaymentState, 'NOT_OBSERVED'>; at: string }
    | { kind: 'FACT'; state: CrmInvoiceFactKind; at: string };

export interface EvidenceLastStateInput {
    now: Date;
    /** The entry's latest attempt, or null. */
    attempt: EvidenceChainIssuingRow['latestAttempt'];
    /** Its references that are EFFECTIVE or IN_REVIEW. */
    links: ReadonlyArray<{ id: string; state: string; externalIssuer: string; externalReference: string; recordedAt: Date }>;
    /** Every balance observation and status fact on its EFFECTIVE reference. */
    observations: readonly InvoiceBalanceObservationFacts[];
    facts: readonly InvoiceStatusFactFacts[];
}

/**
 * The last thing CONFIRMED about an entry's invoice, or null when nothing is.
 * An attempt still being sent, or whose outcome is unknown, confirms nothing;
 * one that made an invoice is told by the reference it recorded. The balance
 * and the facts are the standing's own live ones. Of what is left the latest
 * recorded stands, and at the same instant the later kind in the list above.
 */
export function lastConfirmedState(input: EvidenceLastStateInput): CrmEvidenceLastState | null {
    const found: CrmEvidenceLastState[] = [];
    const { attempt } = input;
    if (attempt && ATTEMPT_MADE_NO_INVOICE.has(attempt.state)) {
        found.push({ kind: 'ATTEMPT', state: attempt.state, at: attemptSettledAt(attempt).toISOString() });
    }
    for (const link of input.links) {
        found.push({
            kind: 'INVOICE',
            issuer: link.externalIssuer,
            reference: link.externalReference,
            inReview: link.state === 'IN_REVIEW',
            at: link.recordedAt.toISOString(),
        });
    }
    const effective = input.links.find((l) => l.state === 'EFFECTIVE');
    if (effective) {
        const { payment } = invoiceDimensions({
            intentStatus: 'LINKED',
            effectiveLinkId: effective.id,
            observations: input.observations,
            facts: input.facts,
            now: input.now,
        });
        if (payment.state !== 'NOT_OBSERVED' && payment.observedAt) {
            found.push({ kind: 'BALANCE', state: payment.state, at: payment.observedAt.toISOString() });
        }
        for (const fact of liveFacts(input.facts, effective.id)) {
            found.push({ kind: 'FACT', state: fact.factKind, at: fact.recordedAt.toISOString() });
        }
    }
    return found.reduce<CrmEvidenceLastState | null>((last, state) => (last === null || state.at >= last.at ? state : last), null);
}

/** When an attempt was last settled: reconciled, else answered, else sent. */
function attemptSettledAt(attempt: NonNullable<EvidenceChainIssuingRow['latestAttempt']>): Date {
    return attempt.resolvedAt ?? attempt.answeredAt ?? attempt.dispatchedAt;
}

/** The evidence chain's verdict, from the rows read. */
export function evidenceChainVerdict(input: EvidenceChainInput): CrmEvidenceChainVerdict {
    const now = input.now;
    const nowIso = now.toISOString();
    const reads: Record<CrmEvidenceChainReadName, EvidenceChainRead<unknown>> = {
        handedOff: input.handedOff,
        events: input.events,
        attempts: input.attempts,
        issuing: input.issuing,
        erpInvoices: input.erpInvoices,
        reviewLinks: input.reviewLinks,
        recordLinks: input.recordLinks,
        observations: input.observations,
        facts: input.facts,
        reconcile: input.reconcile,
        offers: input.offers,
    };
    const cutReads = (Object.keys(CRM_EVIDENCE_CHAIN_READ_CAPS) as CrmEvidenceChainReadName[]).filter((r) => reads[r].cut);
    if (cutReads.some((r) => !OWN_CODE_ONLY.has(r))) return { status: 'INCOMPLETE', now: nowIso, cutReads, caps: input.caps, gaps: [] };

    const erpInvoices = groupBy(input.erpInvoices.rows, (n) => n.intentId);
    const heldWithErpInvoice = new Set(input.intents.filter((i) => i.status === 'HELD' && erpInvoices.has(i.id)).map((i) => i.id)).size;
    const assessed = CRM_EVIDENCE_CHAIN_STATUSES.reduce((sum, s) => sum + (input.counts[s] ?? 0), heldWithErpInvoice);
    if (assessed === 0 && input.openOffers === 0) return { status: 'NOT_ASSESSED', now: nowIso, reason: 'NO_INTENTS_IN_CHAIN' };

    const graceMs = input.graceMs ?? CRM_INVOICE_DISPATCH_GRACE_MS;
    const intentById = new Map<string, EvidenceChainIntentRow>();
    for (const i of [...input.intents, ...input.handedOff.rows]) intentById.set(i.id, i);
    const inChain = (id: string): EvidenceChainIntentRow | null => {
        const intent = intentById.get(id);
        return intent && IN_CHAIN.has(intent.status) ? intent : null;
    };

    const gaps: CrmEvidenceGap[] = [];
    const clock = (since: Date) => ({
        since: since.toISOString(),
        ageDays: Math.max(0, Math.floor((now.getTime() - since.getTime()) / DAY_MS)),
    });
    // Issuing is refused while the entry does not match its quote, so that comes first.
    const mismatched = new Set(input.reconcile.rows.filter((r) => r.state === 'NEEDS_REVIEW').map((r) => r.intent.id));
    const gap = (intent: EvidenceChainIntentRow, code: Exclude<CrmEvidenceGapCode, 'ACCEPTED_NOT_OFFERED'>, since: Date) => {
        gaps.push({
            intentId: intent.id,
            quoteId: null,
            quoteNumber: intent.quoteNumber,
            revisionNumber: intent.revisionNumber,
            status: intent.status,
            code,
            next: nextStep(intent.id, code),
            ...clock(since),
        });
    };
    // While ERP's invoice is unsettled nothing else is issued or named, so that comes before either.
    const nextStep = (intentId: string, code: Exclude<CrmEvidenceGapCode, 'ACCEPTED_NOT_OFFERED'>): CrmEvidenceNextStep => {
        if ((code === 'ISSUING_NO_INVOICE' || code === 'HANDED_OFF_NO_LINK') && erpInvoices.has(intentId)) return 'SETTLE_ERP_INVOICE';
        return code === 'ISSUING_NO_INVOICE' && mismatched.has(intentId) ? 'COMPARE_WITH_QUOTE' : ENTRY_STEP[code];
    };

    // ATTEMPT_UNRESOLVED: the earliest unknown attempt of each entry.
    const unresolved = groupBy(
        input.attempts.rows.filter((a) => effectiveAttemptState(a, now, graceMs) === 'UNKNOWN'),
        (a) => a.intentId,
    );
    for (const [intentId, attempts] of unresolved) {
        const intent = inChain(intentId);
        if (intent) gap(intent, 'ATTEMPT_UNRESOLVED', earliest(attempts, (a) => a.dispatchedAt)!.dispatchedAt);
    }

    // ERP_ALSO_ISSUED: the earliest unsettled ERP invoice of each entry, whatever its status.
    for (const [intentId, notices] of erpInvoices) {
        const intent = intentById.get(intentId);
        if (intent) gap(intent, 'ERP_ALSO_ISSUED', earliest(notices, (n) => n.receivedAt)!.receivedAt);
    }

    // IN_REVIEW_OPEN: the earliest reference in review of each entry.
    for (const [intentId, links] of groupBy(input.reviewLinks.rows.filter((l) => l.state === 'IN_REVIEW'), (l) => l.intentId)) {
        const intent = inChain(intentId);
        if (intent) gap(intent, 'IN_REVIEW_OPEN', earliest(links, (l) => l.recordedAt)!.recordedAt);
    }

    // HANDED_OFF_NO_LINK.
    const handedOffAt = groupBy(input.events.rows.filter((e) => e.kind === 'HANDED_OFF'), (e) => e.intentId);
    for (const intent of input.handedOff.rows) {
        if (intent.status !== 'HANDED_OFF') continue;
        const event = earliest(handedOffAt.get(intent.id) ?? [], (e) => e.createdAt);
        const since = event?.createdAt ?? intent.issuerLockedAt;
        if (since && now.getTime() - since.getTime() >= CRM_EVIDENCE_HANDOFF_LINK_DAYS * DAY_MS) {
            gap(intent, 'HANDED_OFF_NO_LINK', since);
        }
    }

    // ISSUING_NO_INVOICE: nothing open and the latest attempt made no invoice. The
    // open attempts are read by a statement of their own, so an attempt that began
    // between the two reads is seen here and closes the gap.
    const openAttempt = new Set(input.attempts.rows.map((a) => a.intentId));
    for (const { intent, latestAttempt } of input.issuing.rows) {
        if (intent.status !== 'ISSUING' || openAttempt.has(intent.id)) continue;
        if (latestAttempt && !ATTEMPT_MADE_NO_INVOICE.has(latestAttempt.state)) continue;
        const since = latestAttempt ? attemptSettledAt(latestAttempt) : intent.issuerLockedAt;
        if (since && now.getTime() - since.getTime() >= CRM_EVIDENCE_ISSUE_RETRY_DAYS * DAY_MS) {
            gap(intent, 'ISSUING_NO_INVOICE', since);
        }
    }

    // ACCEPTED_NOT_OFFERED: whatever stops the quote, the queue's own answer names the step.
    const offerLine = acceptedOfferCutoff(now).getTime();
    for (const offer of input.offers.rows) {
        const next = offer.exclusion === null ? 'OFFER_TO_FINANCE' : OFFER_STEP[offer.exclusion];
        if (next === null || offer.acceptedAt.getTime() > offerLine) continue;
        gaps.push({
            intentId: null,
            quoteId: offer.quoteId,
            quoteNumber: offer.quoteNumber,
            revisionNumber: offer.revisionNumber,
            status: 'ACCEPTED',
            code: 'ACCEPTED_NOT_OFFERED',
            next,
            ...clock(offer.acceptedAt),
        });
    }

    // LINKED_NO_RECORD: once per entry, on its earliest effective reference with nothing live.
    const cutoff = recordLinkCutoff(now).getTime();
    const recordCandidates = input.recordLinks.rows
        .filter((l) => l.state === 'EFFECTIVE' && l.recordedAt.getTime() <= cutoff)
        .sort((a, b) => a.recordedAt.getTime() - b.recordedAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const recorded = new Set<string>();
    for (const link of recordCandidates) {
        const intent = intentById.get(link.intentId);
        if (!intent || intent.status !== 'LINKED' || recorded.has(intent.id)) continue;
        const observed = liveObservations(input.observations.rows, link.id).length > 0;
        const factual = liveFacts(input.facts.rows, link.id).length > 0;
        if (!observed && !factual) {
            gap(intent, 'LINKED_NO_RECORD', link.recordedAt);
            recorded.add(intent.id);
        }
    }

    // REVISION_NOT_RECONCILED: an in-flight entry whose reconciliation reads NEEDS_REVIEW now.
    const reconcileStatuses = new Set<string>(CRM_EVIDENCE_RECONCILE_STATUSES);
    const reconciledSeen = new Set<string>();
    for (const row of input.reconcile.rows) {
        if (row.state !== 'NEEDS_REVIEW' || !reconcileStatuses.has(row.intent.status) || reconciledSeen.has(row.intent.id)) continue;
        reconciledSeen.add(row.intent.id);
        gap(row.intent, 'REVISION_NOT_RECONCILED', now);
    }

    const order = new Map(CRM_EVIDENCE_GAP_CODES.map((c, i) => [c, i]));
    const idOf = (g: CrmEvidenceGap) => `${g.intentId ?? g.quoteId}`;
    gaps.sort(
        (a, b) =>
            order.get(a.code)! - order.get(b.code)!
            || a.since.localeCompare(b.since)
            || (idOf(a) < idOf(b) ? -1 : idOf(a) > idOf(b) ? 1 : 0),
    );
    const counts = Object.fromEntries(CRM_EVIDENCE_GAP_CODES.map((c) => [c, 0])) as Record<CrmEvidenceGapCode, number>;
    for (const g of gaps) counts[g.code] += 1;
    const findings: CrmEvidenceChainFindings = {
        now: nowIso,
        assessed,
        openOffers: input.openOffers,
        gaps,
        counts,
        thresholds: {
            handoffLinkDays: CRM_EVIDENCE_HANDOFF_LINK_DAYS,
            issueRetryDays: CRM_EVIDENCE_ISSUE_RETRY_DAYS,
            linkRecordDays: CRM_EVIDENCE_LINK_RECORD_DAYS,
            acceptedOfferDays: CRM_EVIDENCE_ACCEPTED_OFFER_DAYS,
        },
    };
    if (cutReads.length === 0) return { status: 'COMPLETE', ...findings };
    return {
        status: 'PARTIAL',
        reconcileCut: input.reconcile.cut ? { cap: input.caps.reconcile } : null,
        offersCut: input.offers.cut ? { cap: input.caps.offers } : null,
        ...findings,
    };
}
