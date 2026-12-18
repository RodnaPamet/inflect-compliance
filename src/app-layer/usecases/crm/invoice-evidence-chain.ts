/**
 * CRM's invoice evidence chain (roadmap F5, first gate): the finance page's
 * read-only answer to "where is the record of an invoice incomplete?". The
 * rules (population, gap codes, thresholds, completeness) are the pure
 * `src/lib/crm/invoice-evidence-chain.ts`; this module only reads the rows.
 *
 * It WRITES NOTHING: no intent moves, no row is added, and the only audit row
 * it can cause is the AUTHZ_DENIED of a refused caller. A finance reviewer
 * alone reads it (`crm.finance_review`, a person, never a key), because the
 * finance queue is theirs and an entry is read by finance even after its
 * account was made private.
 *
 * SIX READS, whatever the population: the intents in the chain, then their
 * HANDED_OFF events, their effective or in-review references and their open
 * attempts (DISPATCHING or UNKNOWN, the only states that can read UNKNOWN
 * now), then the balance observations and status facts of the references old
 * enough to be a LINKED_NO_RECORD gap. Every read is tenant-led on an
 * existing index and read one past its cap; a cut read makes the verdict
 * INCOMPLETE.
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext } from '@/lib/db-context';
import {
    CRM_EVIDENCE_CHAIN_READ_CAPS,
    CRM_EVIDENCE_CHAIN_STATUSES,
    evidenceChainVerdict,
    recordCandidateLinkIds,
    type CrmEvidenceChainCaps,
    type CrmEvidenceChainReadName,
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

/** The evidence chain of the workspace's finance entries. Finance reviewers only; read-only. */
export async function getCrmInvoiceEvidenceChain(
    ctx: RequestContext,
    options: CrmEvidenceChainOptions = {},
): Promise<CrmEvidenceChainView> {
    await assertCrmFinanceReviewer(ctx, 'CrmInvoiceIntent', 'evidence-chain');
    const caps: CrmEvidenceChainCaps = { ...CRM_EVIDENCE_CHAIN_READ_CAPS, ...(options.caps ?? {}) };
    const now = options.now ?? new Date();

    return runInTenantContext(ctx, async (db) => {
        const intents = capped(
            await db.crmInvoiceIntent.findMany({
                where: { tenantId: ctx.tenantId, status: { in: [...CRM_EVIDENCE_CHAIN_STATUSES] } },
                orderBy: [{ offeredAt: 'asc' }, { id: 'asc' }],
                take: caps.intents + 1,
                select: { id: true, status: true, quoteNumber: true, revisionNumber: true, issuerLockedAt: true },
            }),
            caps.intents,
        );
        const intentIds = intents.rows.map((i) => i.id);

        const [events, links, attempts] = await Promise.all([
            db.crmInvoiceIntentEvent.findMany({
                where: { tenantId: ctx.tenantId, intentId: { in: intentIds }, kind: 'HANDED_OFF' },
                orderBy: [{ intentId: 'asc' }, { toVersion: 'asc' }],
                take: caps.events + 1,
                select: { intentId: true, kind: true, createdAt: true },
            }),
            db.crmInvoiceLink.findMany({
                where: { tenantId: ctx.tenantId, intentId: { in: intentIds }, state: { in: ['EFFECTIVE', 'IN_REVIEW'] } },
                orderBy: [{ intentId: 'asc' }, { recordedAt: 'asc' }, { id: 'asc' }],
                take: caps.links + 1,
                select: { id: true, intentId: true, state: true, recordedAt: true },
            }),
            db.crmInvoiceAttempt.findMany({
                where: { tenantId: ctx.tenantId, intentId: { in: intentIds }, state: { in: ['DISPATCHING', 'UNKNOWN'] } },
                orderBy: [{ intentId: 'asc' }, { attemptNumber: 'asc' }],
                take: caps.attempts + 1,
                select: { id: true, intentId: true, state: true, dispatchedAt: true },
            }),
        ]);
        const linkRead = capped(links, caps.links);
        // A cut reference read cannot say which references are old enough: the
        // verdict is INCOMPLETE anyway, so the candidates are read from what was read.
        const candidates = recordCandidateLinkIds(intents.rows, linkRead.rows, now);

        const [observations, facts] = await Promise.all([
            db.crmInvoiceBalanceObservation.findMany({
                where: { tenantId: ctx.tenantId, linkId: { in: candidates } },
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
                where: { tenantId: ctx.tenantId, linkId: { in: candidates } },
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

        const verdict = evidenceChainVerdict({
            now,
            caps,
            intents,
            events: capped(events, caps.events),
            links: linkRead,
            attempts: capped(attempts, caps.attempts),
            // Text columns under a CHECK of the same closed lists, as the standing's own reader casts them.
            observations: capped(
                observations.map((o) => ({ ...o, observationSource: o.observationSource as CrmInvoiceBalanceSource })),
                caps.observations,
            ),
            facts: capped(
                facts.map((f) => ({ ...f, factKind: f.factKind as CrmInvoiceFactKind })),
                caps.facts,
            ),
        });
        if (verdict.status !== 'COMPLETE') return verdict;
        return { ...verdict, gaps: verdict.gaps.map((g) => ({ ...g, quoteReference: quoteReference(g.quoteNumber) })) };
    });
}
