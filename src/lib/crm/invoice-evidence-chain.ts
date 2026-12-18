/**
 * CRM's invoice evidence chain (roadmap F5, first gate): a read-only look at
 * every finance entry whose invoice is under way or issued, and the places
 * where the record of what happened to it has a gap. Pure and client-safe:
 * the usecase reads the rows, this module decides, and the finance page's
 * sheet reads the same codes and thresholds.
 *
 * THE POPULATION is every intent whose chain has begun: HANDED_OFF, ISSUING,
 * LINKED and IN_REVIEW. QUEUED and HELD entries are outside it: the chain
 * starts when finance takes an entry (a handoff or a first issue attempt), and
 * until then the finance queue itself is the record. An empty population is
 * NOT_ASSESSED, never "no gaps".
 *
 * THE GAPS, a closed list (owner decisions, 2026-12-18):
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
 *
 * WHAT IS NOT HERE. Whether the accepted revision and its stored PDFs still
 * reconcile is not a gap of this gate: checking it re-prices every revision
 * (up to 100 lines each, decrypted), which would bound the population at a
 * size a working finance team passes in months. Handoff and issuing both
 * refuse an entry that does not reconcile, and the entry's own sheet shows
 * the reconciliation read now.
 *
 * COMPLETENESS. The usecase reads every population one past its cap; when any
 * read was cut, the verdict is INCOMPLETE, names the cut reads and lists NO
 * entry, because a cut read could hide the very row that closes a gap (a
 * reference, an observation) and so invent one.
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

/** The statuses whose chain has begun: the population. */
export const CRM_EVIDENCE_CHAIN_STATUSES = ['HANDED_OFF', 'ISSUING', 'LINKED', 'IN_REVIEW'] as const;
export type CrmEvidenceChainStatus = (typeof CRM_EVIDENCE_CHAIN_STATUSES)[number];

/** The gaps, in the order the sheet groups them. */
export const CRM_EVIDENCE_GAP_CODES = ['ATTEMPT_UNRESOLVED', 'IN_REVIEW_OPEN', 'HANDED_OFF_NO_LINK', 'LINKED_NO_RECORD'] as const;
export type CrmEvidenceGapCode = (typeof CRM_EVIDENCE_GAP_CODES)[number];

/**
 * Production read caps. A test may pass smaller ones; no caller changes these.
 * `observations` and `facts` are read only for the references old enough to
 * be a LINKED_NO_RECORD gap.
 */
export const CRM_EVIDENCE_CHAIN_READ_CAPS = {
    intents: 2000,
    events: 2000,
    links: 5000,
    attempts: 5000,
    observations: 20_000,
    facts: 20_000,
} as const;
export type CrmEvidenceChainReadName = keyof typeof CRM_EVIDENCE_CHAIN_READ_CAPS;
export type CrmEvidenceChainCaps = Record<CrmEvidenceChainReadName, number>;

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

/** One read's rows and whether it was cut (it returned more than its cap). */
export interface EvidenceChainRead<T> {
    rows: readonly T[];
    cut: boolean;
}

export interface EvidenceChainInput {
    now: Date;
    caps: CrmEvidenceChainCaps;
    intents: EvidenceChainRead<EvidenceChainIntentRow>;
    events: EvidenceChainRead<EvidenceChainEventRow>;
    links: EvidenceChainRead<EvidenceChainLinkRow>;
    attempts: EvidenceChainRead<EvidenceChainAttemptRow>;
    observations: EvidenceChainRead<InvoiceBalanceObservationFacts>;
    facts: EvidenceChainRead<InvoiceStatusFactFacts>;
    /** Grace for an attempt still being sent; the issue policy's by default. */
    graceMs?: number;
}

export interface CrmEvidenceGap {
    intentId: string;
    quoteNumber: number;
    revisionNumber: number;
    status: string;
    code: CrmEvidenceGapCode;
    /** When the clock started: the handoff, the attempt, the reference recorded or put to review. */
    since: string;
    /** Whole days from `since` to `now`. */
    ageDays: number;
}

export type CrmEvidenceChainVerdict =
    | { status: 'NOT_ASSESSED'; now: string; reason: 'NO_INTENTS_IN_CHAIN' }
    | { status: 'INCOMPLETE'; now: string; cutReads: CrmEvidenceChainReadName[]; caps: CrmEvidenceChainCaps; gaps: [] }
    | {
          status: 'COMPLETE';
          now: string;
          /** Entries in the population. */
          assessed: number;
          gaps: CrmEvidenceGap[];
          counts: Record<CrmEvidenceGapCode, number>;
          thresholds: { handoffLinkDays: number; linkRecordDays: number };
      };

/** The links whose age makes them LINKED_NO_RECORD candidates: the effective references of LINKED entries recorded long enough ago. */
export function recordCandidateLinkIds(
    intents: readonly EvidenceChainIntentRow[],
    links: readonly EvidenceChainLinkRow[],
    now: Date,
): string[] {
    const linked = new Set(intents.filter((i) => i.status === 'LINKED').map((i) => i.id));
    const limit = now.getTime() - CRM_EVIDENCE_LINK_RECORD_DAYS * DAY_MS;
    return links
        .filter((l) => l.state === 'EFFECTIVE' && linked.has(l.intentId) && l.recordedAt.getTime() <= limit)
        .map((l) => l.id)
        .sort();
}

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

/** The evidence chain's verdict, from the rows read. */
export function evidenceChainVerdict(input: EvidenceChainInput): CrmEvidenceChainVerdict {
    const now = input.now;
    const nowIso = now.toISOString();
    const reads: Record<CrmEvidenceChainReadName, EvidenceChainRead<unknown>> = {
        intents: input.intents,
        events: input.events,
        links: input.links,
        attempts: input.attempts,
        observations: input.observations,
        facts: input.facts,
    };
    const cutReads = (Object.keys(CRM_EVIDENCE_CHAIN_READ_CAPS) as CrmEvidenceChainReadName[]).filter((r) => reads[r].cut);
    if (cutReads.length > 0) return { status: 'INCOMPLETE', now: nowIso, cutReads, caps: input.caps, gaps: [] };

    const population = input.intents.rows.filter((i) => (CRM_EVIDENCE_CHAIN_STATUSES as readonly string[]).includes(i.status));
    if (population.length === 0) return { status: 'NOT_ASSESSED', now: nowIso, reason: 'NO_INTENTS_IN_CHAIN' };

    const graceMs = input.graceMs ?? CRM_INVOICE_DISPATCH_GRACE_MS;
    const handedOffAt = groupBy(input.events.rows.filter((e) => e.kind === 'HANDED_OFF'), (e) => e.intentId);
    const linksOf = groupBy(input.links.rows, (l) => l.intentId);
    const attemptsOf = groupBy(input.attempts.rows, (a) => a.intentId);
    const candidates = new Set(recordCandidateLinkIds(population, input.links.rows, now));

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

    for (const intent of population) {
        const links = linksOf.get(intent.id) ?? [];
        const effective = links.filter((l) => l.state === 'EFFECTIVE');

        const unresolved = earliest(
            (attemptsOf.get(intent.id) ?? []).filter((a) => effectiveAttemptState(a, now, graceMs) === 'UNKNOWN'),
            (a) => a.dispatchedAt,
        );
        if (unresolved) gap(intent, 'ATTEMPT_UNRESOLVED', unresolved.dispatchedAt);

        const inReview = earliest(links.filter((l) => l.state === 'IN_REVIEW'), (l) => l.recordedAt);
        if (inReview) gap(intent, 'IN_REVIEW_OPEN', inReview.recordedAt);

        if (intent.status === 'HANDED_OFF' && effective.length === 0) {
            const event = earliest(handedOffAt.get(intent.id) ?? [], (e) => e.createdAt);
            const since = event?.createdAt ?? intent.issuerLockedAt;
            if (since && now.getTime() - since.getTime() >= CRM_EVIDENCE_HANDOFF_LINK_DAYS * DAY_MS) {
                gap(intent, 'HANDED_OFF_NO_LINK', since);
            }
        }

        if (intent.status === 'LINKED') {
            for (const link of effective) {
                if (!candidates.has(link.id)) continue;
                const observed = liveObservations(input.observations.rows, link.id).length > 0;
                const recorded = liveFacts(input.facts.rows, link.id).length > 0;
                if (!observed && !recorded) {
                    gap(intent, 'LINKED_NO_RECORD', link.recordedAt);
                    break;
                }
            }
        }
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
    return {
        status: 'COMPLETE',
        now: nowIso,
        assessed: population.length,
        gaps,
        counts,
        thresholds: { handoffLinkDays: CRM_EVIDENCE_HANDOFF_LINK_DAYS, linkRecordDays: CRM_EVIDENCE_LINK_RECORD_DAYS },
    };
}
