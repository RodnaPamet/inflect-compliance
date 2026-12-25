/**
 * CRM's invoice evidence chain (roadmap F5, first and second gates): a read-only look at
 * every finance entry whose invoice is under way or issued, and the places
 * where the record of what happened to it has a gap. Pure and client-safe:
 * the usecase reads the rows, this module decides, and the finance page's
 * sheet reads the same codes and thresholds.
 *
 * THE POPULATION is every intent whose chain has begun: HANDED_OFF, ISSUING,
 * LINKED and IN_REVIEW. QUEUED and HELD entries are outside it: the chain
 * starts when finance takes an entry (a handoff or a first issue attempt), and
 * until then the finance queue itself is the record. Its size, `assessed`, is
 * COUNTED by the database, never read row by row; a population of zero is
 * NOT_ASSESSED, never "no gaps".
 *
 * THE GAPS, a closed list (owner decisions, 2026-12-18 and 2026-12-24):
 *  - HANDED_OFF_NO_LINK: handed off to finance's own books at least
 *    `CRM_EVIDENCE_HANDOFF_LINK_DAYS` (14) days ago, measured from the
 *    HANDED_OFF event, and still no EFFECTIVE invoice reference.
 *  - ATTEMPT_UNRESOLVED: an issue attempt whose outcome is unknown, read now
 *    (`effectiveAttemptState`: UNKNOWN, or still being sent past the grace
 *    period). A gap at once: nobody knows whether the book holds an invoice.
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
 *  - `recordLinks`: the EFFECTIVE references of LINKED entries recorded at or
 *    before now − 7 days that EITHER carry no balance observation and no
 *    status fact at all, OR carry a correction (an observation naming one it
 *    corrects) or a retraction (a fact naming one it retracts); and, for
 *    those, every observation and fact, judged here by `liveObservations` and
 *    `liveFacts`.
 *  - `intents`: the entries the attempts, review links and record links name,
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
 *  - Any read cut but `reconcile`: the verdict is INCOMPLETE, names the cut
 *    reads and lists NO entry. A cut read could hide the row that closes a gap
 *    (an observation, a fact) and so invent one, or hide the gap itself.
 *  - Only `reconcile` cut: the verdict is PARTIAL. Its rows feed
 *    REVISION_NOT_RECONCILED alone and never close a gap, so every other code
 *    is whole and is listed, and so are the mismatches found among the entries
 *    that were compared (the oldest, by when they were offered). `reconcileCut`
 *    says how many that was. A PARTIAL verdict with no gaps is never "no gaps".
 *    Its cap is ten times lower than the others and two full handoffs fill
 *    it, so one status for both would hide every gap of a finance backlog.
 */
import { effectiveAttemptState, type CrmInvoiceAttemptStateValue } from './accounting/issue';
import { CRM_INVOICE_DISPATCH_GRACE_MS } from './accounting/issue-policy';
import {
    liveFacts,
    liveObservations,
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

/** The gaps, in the order the sheet groups them. */
export const CRM_EVIDENCE_GAP_CODES = [
    'ATTEMPT_UNRESOLVED',
    'IN_REVIEW_OPEN',
    'HANDED_OFF_NO_LINK',
    'ISSUING_NO_INVOICE',
    'LINKED_NO_RECORD',
    'REVISION_NOT_RECONCILED',
] as const;
export type CrmEvidenceGapCode = (typeof CRM_EVIDENCE_GAP_CODES)[number];

/**
 * Production read caps, each on a set of outstanding work, never on history.
 * A test may pass smaller ones; no caller changes these.
 */
export const CRM_EVIDENCE_CHAIN_READ_CAPS = {
    handedOff: 2000,
    events: 2000,
    attempts: 2000,
    issuing: 2000,
    reviewLinks: 2000,
    recordLinks: 2000,
    observations: 20_000,
    facts: 20_000,
    reconcile: EVIDENCE_RECONCILE_MAX,
} as const;
export type CrmEvidenceChainReadName = keyof typeof CRM_EVIDENCE_CHAIN_READ_CAPS;
export type CrmEvidenceChainCaps = Record<CrmEvidenceChainReadName, number>;

/** The latest a LINKED entry's effective reference may have been recorded and still be a LINKED_NO_RECORD gap now. */
export function recordLinkCutoff(now: Date): Date {
    return new Date(now.getTime() - CRM_EVIDENCE_LINK_RECORD_DAYS * DAY_MS);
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
    /** The workspace's references IN_REVIEW. */
    reviewLinks: EvidenceChainRead<EvidenceChainLinkRow>;
    /** LINKED entries' effective references that could be a LINKED_NO_RECORD gap. */
    recordLinks: EvidenceChainRead<EvidenceChainLinkRow>;
    observations: EvidenceChainRead<InvoiceBalanceObservationFacts>;
    facts: EvidenceChainRead<InvoiceStatusFactFacts>;
    /** The in-flight entries (HANDED_OFF, ISSUING, IN_REVIEW) and their reconciliation, read now. */
    reconcile: EvidenceChainRead<EvidenceChainReconcileRow>;
    /** The entries the attempts, review links and record links name (read by id, so never cut). */
    intents: readonly EvidenceChainIntentRow[];
    /** Grace for an attempt still being sent; the issue policy's by default. */
    graceMs?: number;
}

export interface CrmEvidenceGap {
    intentId: string;
    quoteNumber: number;
    revisionNumber: number;
    status: string;
    code: CrmEvidenceGapCode;
    /**
     * When the clock started: the handoff, the attempt, the reference recorded
     * or put to review, or the last attempt settled. For
     * REVISION_NOT_RECONCILED, the instant of the read.
     */
    since: string;
    /** Whole days from `since` to `now`. */
    ageDays: number;
}

/** What a verdict that lists gaps carries. */
export interface CrmEvidenceChainFindings {
    now: string;
    /** Entries in the chain (HANDED_OFF, ISSUING, LINKED, IN_REVIEW), counted. */
    assessed: number;
    gaps: CrmEvidenceGap[];
    counts: Record<CrmEvidenceGapCode, number>;
    thresholds: { handoffLinkDays: number; issueRetryDays: number; linkRecordDays: number };
}

export type CrmEvidenceChainVerdict =
    | { status: 'NOT_ASSESSED'; now: string; reason: 'NO_INTENTS_IN_CHAIN' }
    | { status: 'INCOMPLETE'; now: string; cutReads: CrmEvidenceChainReadName[]; caps: CrmEvidenceChainCaps; gaps: [] }
    /** Every code whole but REVISION_NOT_RECONCILED: only the oldest `cap` entries under way were compared. */
    | ({ status: 'PARTIAL'; reconcileCut: { cap: number } } & CrmEvidenceChainFindings)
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

/** The evidence chain's verdict, from the rows read. */
export function evidenceChainVerdict(input: EvidenceChainInput): CrmEvidenceChainVerdict {
    const now = input.now;
    const nowIso = now.toISOString();
    const reads: Record<CrmEvidenceChainReadName, EvidenceChainRead<unknown>> = {
        handedOff: input.handedOff,
        events: input.events,
        attempts: input.attempts,
        issuing: input.issuing,
        reviewLinks: input.reviewLinks,
        recordLinks: input.recordLinks,
        observations: input.observations,
        facts: input.facts,
        reconcile: input.reconcile,
    };
    const cutReads = (Object.keys(CRM_EVIDENCE_CHAIN_READ_CAPS) as CrmEvidenceChainReadName[]).filter((r) => reads[r].cut);
    // A cut `reconcile` alone hides only its own code's gaps (see COMPLETENESS).
    if (cutReads.some((r) => r !== 'reconcile')) return { status: 'INCOMPLETE', now: nowIso, cutReads, caps: input.caps, gaps: [] };

    const assessed = CRM_EVIDENCE_CHAIN_STATUSES.reduce((sum, s) => sum + (input.counts[s] ?? 0), 0);
    if (assessed === 0) return { status: 'NOT_ASSESSED', now: nowIso, reason: 'NO_INTENTS_IN_CHAIN' };

    const graceMs = input.graceMs ?? CRM_INVOICE_DISPATCH_GRACE_MS;
    const intentById = new Map<string, EvidenceChainIntentRow>();
    for (const i of [...input.intents, ...input.handedOff.rows]) intentById.set(i.id, i);
    const inChain = (id: string): EvidenceChainIntentRow | null => {
        const intent = intentById.get(id);
        return intent && IN_CHAIN.has(intent.status) ? intent : null;
    };

    const gaps: CrmEvidenceGap[] = [];
    const gap = (intent: EvidenceChainIntentRow, code: CrmEvidenceGapCode, since: Date) => {
        gaps.push({
            intentId: intent.id,
            quoteNumber: intent.quoteNumber,
            revisionNumber: intent.revisionNumber,
            status: intent.status,
            code,
            since: since.toISOString(),
            ageDays: Math.max(0, Math.floor((now.getTime() - since.getTime()) / DAY_MS)),
        });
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
        const since = latestAttempt
            ? latestAttempt.resolvedAt ?? latestAttempt.answeredAt ?? latestAttempt.dispatchedAt
            : intent.issuerLockedAt;
        if (since && now.getTime() - since.getTime() >= CRM_EVIDENCE_ISSUE_RETRY_DAYS * DAY_MS) {
            gap(intent, 'ISSUING_NO_INVOICE', since);
        }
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
    gaps.sort(
        (a, b) =>
            order.get(a.code)! - order.get(b.code)!
            || a.since.localeCompare(b.since)
            || (a.intentId < b.intentId ? -1 : a.intentId > b.intentId ? 1 : 0),
    );
    const counts = Object.fromEntries(CRM_EVIDENCE_GAP_CODES.map((c) => [c, 0])) as Record<CrmEvidenceGapCode, number>;
    for (const g of gaps) counts[g.code] += 1;
    const findings: CrmEvidenceChainFindings = {
        now: nowIso,
        assessed,
        gaps,
        counts,
        thresholds: {
            handoffLinkDays: CRM_EVIDENCE_HANDOFF_LINK_DAYS,
            issueRetryDays: CRM_EVIDENCE_ISSUE_RETRY_DAYS,
            linkRecordDays: CRM_EVIDENCE_LINK_RECORD_DAYS,
        },
    };
    return input.reconcile.cut
        ? { status: 'PARTIAL', reconcileCut: { cap: input.caps.reconcile }, ...findings }
        : { status: 'COMPLETE', ...findings };
}
