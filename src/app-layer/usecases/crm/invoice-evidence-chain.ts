/**
 * CRM's invoice evidence chain (roadmap F5, first gate): the finance page's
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
 * NINE READS, whatever the population, in three rounds:
 *  1. the population COUNTED by status (one GROUP BY, never capped);
 *  2. the HANDED_OFF entries with no effective reference; the workspace's
 *     attempts in DISPATCHING or UNKNOWN (`[tenantId, state, dispatchedAt]`);
 *     its references IN_REVIEW; and the LINKED entries' effective references
 *     recorded before the 7-day line that carry no record at all or carry a
 *     correction or retraction (the database filters through the reference's
 *     `balanceObservations` / `statusFacts`, each on its `[tenantId, linkId]`
 *     index);
 *  3. the HANDED_OFF events of round 2's entries; the entries the attempts and
 *     references name, by id, for display; and the observations and facts of
 *     round 2's references.
 * The reference reads are tenant-led on `[tenantId, intentId, state]` with
 * `state` filtered after the prefix: no `[tenantId, state]` index was added,
 * as the sets read are the outstanding work, small by construction. Every
 * capped read takes one row past its cap; a cut read makes the verdict
 * INCOMPLETE.
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext } from '@/lib/db-context';
import {
    CRM_EVIDENCE_CHAIN_READ_CAPS,
    CRM_EVIDENCE_CHAIN_STATUSES,
    evidenceChainVerdict,
    recordLinkCutoff,
    type CrmEvidenceChainCaps,
    type CrmEvidenceChainReadName,
    type CrmEvidenceChainStatus,
    type CrmEvidenceChainVerdict,
    type CrmEvidenceGap,
    type EvidenceChainRead,
} from '@/lib/crm/invoice-evidence-chain';
import type { CrmInvoiceBalanceSource, CrmInvoiceFactKind } from '@/lib/crm/invoice-status';
import { assertCrmFinanceReviewer } from './policy';
import { quoteReference } from './quote-views';

/** A gap as the sheet reads it: the core's, with the quote printed as `Q-0001`. */
export type CrmEvidenceGapView = CrmEvidenceGap & { quoteReference: string };
export type CrmEvidenceChainView =
    | Exclude<CrmEvidenceChainVerdict, { status: 'COMPLETE' }>
    | (Omit<Extract<CrmEvidenceChainVerdict, { status: 'COMPLETE' }>, 'gaps'> & { gaps: CrmEvidenceGapView[] });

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
        const [byStatus, handedOff, attempts, reviewLinks, recordLinks] = await Promise.all([
            db.crmInvoiceIntent.groupBy({
                by: ['status'],
                where: { tenantId: ctx.tenantId, status: { in: [...CRM_EVIDENCE_CHAIN_STATUSES] } },
                _count: { _all: true },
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
        const recordLinkIds = recordRead.rows.map((l) => l.id);
        const named = [...new Set([...attemptRead.rows, ...reviewRead.rows, ...recordRead.rows].map((r) => r.intentId))].sort();

        const [events, intents, observations, facts] = await Promise.all([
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
        ]);

        const counts: Partial<Record<CrmEvidenceChainStatus, number>> = {};
        for (const row of byStatus) counts[row.status as CrmEvidenceChainStatus] = row._count._all;

        const verdict = evidenceChainVerdict({
            now,
            caps,
            counts,
            handedOff: handedOffRead,
            events: capped(events, caps.events),
            attempts: attemptRead,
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
            intents,
        });
        if (verdict.status !== 'COMPLETE') return verdict;
        return { ...verdict, gaps: verdict.gaps.map((g) => ({ ...g, quoteReference: quoteReference(g.quoteNumber) })) };
    });
}
