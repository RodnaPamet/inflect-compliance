/**
 * CRM's invoice evidence chain (roadmap F5, first and second gates): the finance page's
 * read-only answer to "where is the record of an invoice incomplete?". The
 * rules (population, gap codes, thresholds, completeness, and why each read
 * is bounded by outstanding work rather than by history) are the pure
 * `src/lib/crm/invoice-evidence-chain.ts`; this module only reads the rows.
 *
 * It WRITES NOTHING: no intent moves, no row is added, and the only audit row
 * it can cause is the AUTHZ_DENIED of a refused caller. A finance reviewer
 * alone reads it (`crm.finance_review`, a person, never a key), because the
 * finance queue is theirs and an entry is read by finance even after its
 * account was made private.
 *
 * THIRTEEN READS, whatever the population, in three rounds:
 *  1. the population COUNTED by status (one GROUP BY, never capped);
 *  2. the in-flight entries (HANDED_OFF, ISSUING, IN_REVIEW, at most
 *     `EVIDENCE_RECONCILE_MAX`, one past it); the HANDED_OFF entries with no
 *     effective reference; the workspace's attempts in DISPATCHING or UNKNOWN
 *     (`[tenantId, state, dispatchedAt]`);
 *     the ISSUING entries with no such attempt, each with its latest one
 *     (a relation load on `[tenantId, intentId, attemptNumber]`, which reads
 *     those entries' attempts and keeps the last: one a person started each);
 *     its references IN_REVIEW; and the LINKED entries' effective references
 *     recorded before the 7-day line that carry no record at all or carry a
 *     correction or retraction (the database filters through the reference's
 *     `balanceObservations` / `statusFacts`, each on its `[tenantId, linkId]`
 *     index);
 *  3. the HANDED_OFF events of round 2's entries; the entries the attempts and
 *     references name, by id, for display; the observations and facts of
 *     round 2's references; and the in-flight entries' accepted revisions
 *     (`revisionWithQuoteSelect`, lines included) and stored documents, by id,
 *     as a handoff's planning reads them. Each in-flight entry is then judged
 *     by the finance queue's own `reconcileWith`: pricing and document checks
 *     are never derived here. A stored document is unique per revision and
 *     language, so the document read (ten a revision) is never cut. The
 *     revision's lines and quote, a document's file record and an issuing
 *     entry's attempts are relation loads of one statement each, sent when the
 *     parent read returns a row: with no such entry the call sends fewer
 *     statements, never more.
 * The reference reads are tenant-led on `[tenantId, intentId, state]` with
 * `state` filtered after the prefix: no `[tenantId, state]` index was added,
 * as the sets read are the outstanding work, small by construction. Every
 * capped read takes one row past its cap; a cut read makes the verdict
 * INCOMPLETE, or PARTIAL when it is the reconciliation's alone, and is logged
 * as a warning with ids, names and counts: the page says it to finance, the
 * log to an operator.
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext } from '@/lib/db-context';
import { logger } from '@/lib/observability/logger';
import {
    CRM_EVIDENCE_CHAIN_READ_CAPS,
    CRM_EVIDENCE_CHAIN_STATUSES,
    CRM_EVIDENCE_RECONCILE_STATUSES,
    evidenceChainVerdict,
    recordLinkCutoff,
    type CrmEvidenceChainCaps,
    type CrmEvidenceChainReadName,
    type CrmEvidenceChainStatus,
    type CrmEvidenceChainVerdict,
    type CrmEvidenceGap,
    type EvidenceChainRead,
    type EvidenceChainReconcileRow,
} from '@/lib/crm/invoice-evidence-chain';
import type { CrmInvoiceBalanceSource, CrmInvoiceFactKind } from '@/lib/crm/invoice-status';
import { assertCrmFinanceReviewer } from './policy';
import { intentSelect, reconcileWith, storedDocumentSelect } from './invoice-intents';
import { revisionWithQuoteSelect } from './quote-decisions';
import { quoteReference } from './quote-views';

/** A gap as the sheet reads it: the core's, with the quote printed as `Q-0001`. */
export type CrmEvidenceGapView = CrmEvidenceGap & { quoteReference: string };
type WithReferences<V> = V extends { gaps: CrmEvidenceGap[] } ? Omit<V, 'gaps'> & { gaps: CrmEvidenceGapView[] } : V;
export type CrmEvidenceChainView = WithReferences<CrmEvidenceChainVerdict>;

export interface CrmEvidenceChainOptions {
    /** The instant "now". Defaults to the current time. */
    now?: Date;
    /** Smaller caps, for tests. Production callers pass nothing. */
    caps?: Partial<Record<CrmEvidenceChainReadName, number>>;
}

function capped<T>(rows: readonly T[], cap: number): EvidenceChainRead<T> {
    return rows.length > cap ? { rows: rows.slice(0, cap), cut: true } : { rows, cut: false };
}

const intentDisplaySelect = { id: true, status: true, quoteNumber: true, revisionNumber: true, issuerLockedAt: true } as const;
const linkSelect = { id: true, intentId: true, state: true, recordedAt: true } as const;

/** The evidence chain of the workspace's finance entries. Finance reviewers only; read-only. */
export async function getCrmInvoiceEvidenceChain(
    ctx: RequestContext,
    options: CrmEvidenceChainOptions = {},
): Promise<CrmEvidenceChainView> {
    await assertCrmFinanceReviewer(ctx, 'CrmInvoiceIntent', 'evidence-chain');
    const caps: CrmEvidenceChainCaps = { ...CRM_EVIDENCE_CHAIN_READ_CAPS, ...(options.caps ?? {}) };
    const now = options.now ?? new Date();
    const cutoff = recordLinkCutoff(now);

    return runInTenantContext(ctx, async (db) => {
        const [byStatus, inFlight, handedOff, attempts, issuing, reviewLinks, recordLinks] = await Promise.all([
            db.crmInvoiceIntent.groupBy({
                by: ['status'],
                where: { tenantId: ctx.tenantId, status: { in: [...CRM_EVIDENCE_CHAIN_STATUSES] } },
                _count: { _all: true },
            }),
            db.crmInvoiceIntent.findMany({
                where: { tenantId: ctx.tenantId, status: { in: [...CRM_EVIDENCE_RECONCILE_STATUSES] } },
                orderBy: [{ offeredAt: 'asc' }, { id: 'asc' }],
                take: caps.reconcile + 1,
                select: intentSelect,
            }),
            db.crmInvoiceIntent.findMany({
                where: { tenantId: ctx.tenantId, status: 'HANDED_OFF', links: { none: { state: 'EFFECTIVE' } } },
                orderBy: [{ offeredAt: 'asc' }, { id: 'asc' }],
                take: caps.handedOff + 1,
                select: intentDisplaySelect,
            }),
            db.crmInvoiceAttempt.findMany({
                where: { tenantId: ctx.tenantId, state: { in: ['DISPATCHING', 'UNKNOWN'] } },
                orderBy: [{ dispatchedAt: 'asc' }, { id: 'asc' }],
                take: caps.attempts + 1,
                select: { id: true, intentId: true, state: true, dispatchedAt: true },
            }),
            db.crmInvoiceIntent.findMany({
                where: { tenantId: ctx.tenantId, status: 'ISSUING', attempts: { none: { state: { in: ['DISPATCHING', 'UNKNOWN'] } } } },
                orderBy: [{ offeredAt: 'asc' }, { id: 'asc' }],
                take: caps.issuing + 1,
                select: {
                    ...intentDisplaySelect,
                    attempts: {
                        orderBy: { attemptNumber: 'desc' },
                        take: 1,
                        select: { state: true, dispatchedAt: true, answeredAt: true, resolvedAt: true },
                    },
                },
            }),
            db.crmInvoiceLink.findMany({
                where: { tenantId: ctx.tenantId, state: 'IN_REVIEW' },
                orderBy: [{ recordedAt: 'asc' }, { id: 'asc' }],
                take: caps.reviewLinks + 1,
                select: linkSelect,
            }),
            db.crmInvoiceLink.findMany({
                where: {
                    tenantId: ctx.tenantId,
                    state: 'EFFECTIVE',
                    recordedAt: { lte: cutoff },
                    intent: { status: 'LINKED' },
                    // Exact, not an approximation: a reference with records and no
                    // correction or retraction has a live record (see the core's header).
                    OR: [
                        { balanceObservations: { none: {} }, statusFacts: { none: {} } },
                        { balanceObservations: { some: { correctsObservationId: { not: null } } } },
                        { statusFacts: { some: { retractsFactId: { not: null } } } },
                    ],
                },
                orderBy: [{ recordedAt: 'asc' }, { id: 'asc' }],
                take: caps.recordLinks + 1,
                select: linkSelect,
            }),
        ]);
        const handedOffRead = capped(handedOff, caps.handedOff);
        const attemptRead = capped(attempts, caps.attempts);
        const reviewRead = capped(reviewLinks, caps.reviewLinks);
        const recordRead = capped(recordLinks, caps.recordLinks);
        const inFlightRead = capped(inFlight, caps.reconcile);
        const revisionIds = [...new Set(inFlightRead.rows.map((i) => i.revisionId))].sort();
        const recordLinkIds = recordRead.rows.map((l) => l.id);
        const named = [...new Set([...attemptRead.rows, ...reviewRead.rows, ...recordRead.rows].map((r) => r.intentId))].sort();

        const [events, intents, observations, facts, revisions, documents] = await Promise.all([
            db.crmInvoiceIntentEvent.findMany({
                where: { tenantId: ctx.tenantId, intentId: { in: handedOffRead.rows.map((i) => i.id) }, kind: 'HANDED_OFF' },
                orderBy: [{ intentId: 'asc' }, { toVersion: 'asc' }],
                take: caps.events + 1,
                select: { intentId: true, kind: true, createdAt: true },
            }),
            db.crmInvoiceIntent.findMany({
                where: { tenantId: ctx.tenantId, id: { in: named } },
                take: named.length,
                select: intentDisplaySelect,
            }),
            db.crmInvoiceBalanceObservation.findMany({
                where: { tenantId: ctx.tenantId, linkId: { in: recordLinkIds } },
                orderBy: [{ linkId: 'asc' }, { observedAt: 'asc' }, { id: 'asc' }],
                take: caps.observations + 1,
                select: {
                    id: true,
                    linkId: true,
                    observationSource: true,
                    currency: true,
                    amountMinor: true,
                    unpaidMinor: true,
                    sourceTimestamp: true,
                    observedAt: true,
                    correctsObservationId: true,
                },
            }),
            db.crmInvoiceStatusFact.findMany({
                where: { tenantId: ctx.tenantId, linkId: { in: recordLinkIds } },
                orderBy: [{ linkId: 'asc' }, { recordedAt: 'asc' }, { id: 'asc' }],
                take: caps.facts + 1,
                select: {
                    id: true,
                    linkId: true,
                    factKind: true,
                    factCode: true,
                    occurredAt: true,
                    recordedAt: true,
                    retractsFactId: true,
                },
            }),
            db.crmQuoteRevision.findMany({
                where: { tenantId: ctx.tenantId, id: { in: revisionIds } },
                take: revisionIds.length,
                select: revisionWithQuoteSelect,
            }),
            db.crmQuoteDocument.findMany({
                where: { tenantId: ctx.tenantId, revisionId: { in: revisionIds } },
                // Unique per revision and language: two each, so ten never cuts.
                take: revisionIds.length * 10,
                select: storedDocumentSelect,
            }),
        ]);
        const revisionById = new Map(revisions.map((r) => [r.id, r]));
        const reconciled: EvidenceChainReconcileRow[] = inFlightRead.rows.map((intent) => {
            const revision = revisionById.get(intent.revisionId);
            return {
                intent: {
                    id: intent.id,
                    status: intent.status,
                    quoteNumber: intent.quoteNumber,
                    revisionNumber: intent.revisionNumber,
                    issuerLockedAt: intent.issuerLockedAt,
                },
                // A revision that cannot be read does not reconcile, as a handoff's planning holds.
                state: revision ? reconcileWith(ctx, intent, revision, documents).state : 'NEEDS_REVIEW',
            };
        });

        const counts: Partial<Record<CrmEvidenceChainStatus, number>> = {};
        for (const row of byStatus) counts[row.status as CrmEvidenceChainStatus] = row._count._all;

        const verdict = evidenceChainVerdict({
            now,
            caps,
            counts,
            handedOff: handedOffRead,
            events: capped(events, caps.events),
            attempts: attemptRead,
            issuing: capped(
                issuing.map(({ attempts: latest, ...intent }) => ({ intent, latestAttempt: latest[0] ?? null })),
                caps.issuing,
            ),
            reviewLinks: reviewRead,
            recordLinks: recordRead,
            // Text columns under a CHECK of the same closed lists, as the standing's own reader casts them.
            observations: capped(
                observations.map((o) => ({ ...o, observationSource: o.observationSource as CrmInvoiceBalanceSource })),
                caps.observations,
            ),
            facts: capped(
                facts.map((f) => ({ ...f, factKind: f.factKind as CrmInvoiceFactKind })),
                caps.facts,
            ),
            reconcile: { rows: reconciled, cut: inFlightRead.cut },
            intents,
        });
        if (verdict.status === 'INCOMPLETE' || verdict.status === 'PARTIAL') {
            const cutReads: CrmEvidenceChainReadName[] = verdict.status === 'INCOMPLETE' ? verdict.cutReads : ['reconcile'];
            logger.warn('Invoice evidence chain read cut at its limit', {
                component: 'crm-invoice-evidence-chain',
                tenantId: ctx.tenantId,
                status: verdict.status,
                cutReads,
                caps: Object.fromEntries(cutReads.map((read) => [read, caps[read]])),
                entries: counts,
            });
        }
        if (verdict.status === 'NOT_ASSESSED' || verdict.status === 'INCOMPLETE') return verdict;
        return { ...verdict, gaps: verdict.gaps.map((g) => ({ ...g, quoteReference: quoteReference(g.quoteNumber) })) };
    });
}
