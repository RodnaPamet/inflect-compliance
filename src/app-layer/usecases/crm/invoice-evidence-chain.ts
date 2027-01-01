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
 * SEVENTEEN READS, whatever the population, sent in two batches (eleven for steps 1
 * and 2, six for step 3), and five more for the rows when it lists a gap (step
 * 4). A relation load inside one of them is not counted here; the chain suite
 * holds that the statements do not grow with the population:
 *  1. the population COUNTED: the entries by status (one GROUP BY) and the
 *     accepted quotes with no entry (`openOfferWhere`), neither capped, and the
 *     workspace's order policy;
 *  2. the in-flight entries (HANDED_OFF, ISSUING, IN_REVIEW, at most
 *     `EVIDENCE_RECONCILE_MAX`, one past it); the HANDED_OFF entries with no
 *     effective reference; the workspace's attempts in DISPATCHING or UNKNOWN
 *     (`[tenantId, state, dispatchedAt]`);
 *     the ISSUING entries with no such attempt, each with its latest one
 *     (a relation load on `[tenantId, intentId, attemptNumber]`, which reads
 *     those entries' attempts and keeps the last: one a person started each);
 *     its references IN_REVIEW; the invoices ERP issued for an entry that could
 *     not take them and that nobody settled (`[tenantId, settledAt,
 *     receivedAt]`); and the LINKED entries' effective references
 *     recorded before the 7-day line that carry no record at all or carry a
 *     correction or retraction (the database filters through the reference's
 *     `balanceObservations` / `statusFacts`, each on its `[tenantId, linkId]`
 *     index); and the accepted quotes with no entry recorded before the 14-day
 *     line, oldest first on `[tenantId, status, statusChangedAt]`, at most
 *     `CRM_EVIDENCE_OFFERS_MAX`, each re-priced and asked the finance offer's
 *     own question (`exclusionOf`, then `orderExclusionOf`). The database walks
 *     past the accepted quotes that do have an entry to find them; they are not
 *     returned;
 *  3. the HANDED_OFF events of step 2's entries; the entries the attempts and
 *     references name, by id, for display; the observations and facts of
 *     step 2's references; and the in-flight entries' accepted revisions
 *     (`revisionWithQuoteSelect`, lines included) and stored documents, by id,
 *     as a handoff's planning reads them. Each in-flight entry is then judged
 *     by the finance queue's own `reconcileWith`: pricing and document checks
 *     are never derived here. A stored document is unique per revision and
 *     language, so the document read (ten a revision) is never cut. The
 *     revision's lines and quote, a document's file record and an issuing
 *     entry's attempts are relation loads of one statement each, sent when the
 *     parent read returns a row: with no such entry the call sends fewer
 *     statements, never more;
 *  4. for the entries it lists, by id: the buyer, the issuer and the latest
 *     attempt that made no invoice; their references attached or in review; the
 *     names of the accounting connections; and, for an entry in review that
 *     still has an attached invoice, that invoice's balance readings and facts.
 *     If those pass their caps the rows say the last state was not read, and
 *     every gap is still listed.
 * The reference reads are tenant-led on `[tenantId, intentId, state]` with
 * `state` filtered after the prefix: no `[tenantId, state]` index was added,
 * as the sets read are the outstanding work, small by construction. Every
 * capped read takes one row past its cap; a cut read makes the verdict
 * INCOMPLETE, or PARTIAL when it is the reconciliation's or the accepted
 * quotes' alone, and is logged
 * as a warning with ids, names and counts: the page says it to finance, the
 * log to an operator.
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { AppError } from '@/lib/errors/types';
import { logger } from '@/lib/observability/logger';
import { recordCrmEvidenceChain, type CrmEvidenceChainOutcome } from '@/lib/observability/metrics';
import {
    acceptedOfferCutoff,
    CRM_EVIDENCE_CHAIN_READ_CAPS,
    CRM_EVIDENCE_CHAIN_STATUSES,
    CRM_EVIDENCE_RECONCILE_STATUSES,
    evidenceChainVerdict,
    lastConfirmedState,
    recordLinkCutoff,
    type CrmEvidenceChainCaps,
    type CrmEvidenceChainReadName,
    type CrmEvidenceChainStatus,
    type CrmEvidenceChainVerdict,
    type CrmEvidenceGap,
    type CrmEvidenceLastState,
    type EvidenceChainOfferRow,
    type EvidenceChainRead,
    type EvidenceChainReconcileRow,
} from '@/lib/crm/invoice-evidence-chain';
import type { CrmInvoiceBalanceSource, CrmInvoiceFactKind } from '@/lib/crm/invoice-status';
import { assertCrmFinanceReviewer, mayWorkDeal } from './policy';
import { exclusionOf, intentSelect, issuerOf, reconcileWith, storedDocumentSelect, type CrmInvoiceIssuer } from './invoice-intents';
import { CRM_LIVE_ORDER_STATUSES, orderExclusionOf, readOrderPolicyInTx, salesOrderReference } from './order-policy';
import { revisionWithQuoteSelect } from './quote-decisions';
import { buyerOf, quoteReference } from './quote-views';

/** A gap as the sheet reads it: the core's, with what names the row and the last thing known about it. */
export type CrmEvidenceGapView = CrmEvidenceGap & {
    /** `Q-0001`. */
    quoteReference: string;
    /** The buyer as the accepted quote froze it. */
    buyerName: string;
    /** The route the entry is issued through, and the connection's name for CONNECTION; null while there is none. */
    issuer: CrmInvoiceIssuer | null;
    issuerConnection: string | null;
    /** The last thing confirmed about its invoice; null when nothing is. */
    last: CrmEvidenceLastState | null;
    /** There were too many records to read the last state; the entry's own sheet shows it. */
    lastUnread: boolean;
    /** The accepted quote's sales order that is not cancelled (`SO-0001`), when that is what it waits for. */
    orderReference: string | null;
    /** ERP_ALSO_ISSUED: the invoices ERP issued for the entry that nobody has settled, oldest first; else empty. */
    erpInvoices: Array<{ documentNumber: string; issueDay: string }>;
    /** The caller may take the step themselves; otherwise the deal's owner or a sales manager does. */
    mayAct: boolean;
};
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
const observationSelect = {
    id: true,
    linkId: true,
    observationSource: true,
    currency: true,
    amountMinor: true,
    unpaidMinor: true,
    sourceTimestamp: true,
    observedAt: true,
    correctsObservationId: true,
} as const;
const factSelect = {
    id: true,
    linkId: true,
    factKind: true,
    factCode: true,
    occurredAt: true,
    recordedAt: true,
    retractsFactId: true,
} as const;

const liveOrder = { status: { in: [...CRM_LIVE_ORDER_STATUSES] } };

/**
 * The accepted quotes finance never received: ACCEPTED (final, so current), no
 * entry, a team account, a deal not lost, and not ended by a cancelled order
 * (a cancelled order and a live one since is not ended).
 */
function openOfferWhere(tenantId: string) {
    return {
        tenantId,
        status: 'ACCEPTED' as const,
        invoiceIntent: { is: null },
        quote: { deal: { stage: { kind: { not: 'LOST' as const } }, account: { visibility: 'TEAM' as const } } },
        OR: [
            { salesOrders: { none: {} } },
            { salesOrders: { some: liveOrder } },
        ],
    };
}

const offerSelect = {
    ...revisionWithQuoteSelect,
    quote: {
        select: {
            ...revisionWithQuoteSelect.quote.select,
            deal: { select: { ownerUserId: true, stage: { select: { kind: true } }, account: { select: { visibility: true } } } },
        },
    },
    // At most one order that is not cancelled (partial unique).
    salesOrders: { where: liveOrder, take: 1, select: { orderNumber: true, status: true } },
} as const;

/** The rows' own reads (step 4): what names each listed entry, and the last thing confirmed about it. */
async function describeEntries(db: PrismaTx, ctx: RequestContext, now: Date, caps: CrmEvidenceChainCaps, intentIds: string[]) {
    const [entries, links] = await Promise.all([
        db.crmInvoiceIntent.findMany({
            where: { tenantId: ctx.tenantId, id: { in: intentIds } },
            take: intentIds.length,
            select: {
                id: true,
                issuer: true,
                issuerConnectionId: true,
                revision: { select: { buyerJson: true } },
                attempts: {
                    where: { state: { in: ['REFUSED', 'NOT_SENT', 'RESOLVED_NOT_ISSUED'] } },
                    orderBy: { attemptNumber: 'desc' },
                    take: 1,
                    select: { state: true, dispatchedAt: true, answeredAt: true, resolvedAt: true },
                },
            },
        }),
        db.crmInvoiceLink.findMany({
            where: { tenantId: ctx.tenantId, intentId: { in: intentIds }, state: { in: ['EFFECTIVE', 'IN_REVIEW'] } },
            orderBy: [{ recordedAt: 'asc' }, { id: 'asc' }],
            // One attached invoice an entry (partial unique), and the references in review, already read whole.
            take: intentIds.length + caps.reviewLinks,
            select: { ...linkSelect, externalIssuer: true, externalReference: true },
        }),
    ]);
    // Only an entry in review can hold a live record: a LINKED one is listed for having none.
    const inReview = new Set(links.filter((l) => l.state === 'IN_REVIEW').map((l) => l.intentId));
    const recordLinkIds = links.filter((l) => l.state === 'EFFECTIVE' && inReview.has(l.intentId)).map((l) => l.id);
    const connectionIds = [...new Set(entries.map((e) => e.issuerConnectionId).filter((id): id is string => id !== null))].sort();
    const [observations, facts, connections] = await Promise.all([
        db.crmInvoiceBalanceObservation.findMany({
            where: { tenantId: ctx.tenantId, linkId: { in: recordLinkIds } },
            orderBy: [{ linkId: 'asc' }, { observedAt: 'asc' }, { id: 'asc' }],
            take: caps.observations + 1,
            select: observationSelect,
        }),
        db.crmInvoiceStatusFact.findMany({
            where: { tenantId: ctx.tenantId, linkId: { in: recordLinkIds } },
            orderBy: [{ linkId: 'asc' }, { recordedAt: 'asc' }, { id: 'asc' }],
            take: caps.facts + 1,
            select: factSelect,
        }),
        db.crmAccountingConnection.findMany({
            where: { tenantId: ctx.tenantId, id: { in: connectionIds } },
            take: connectionIds.length,
            select: { id: true, connectionLabel: true },
        }),
    ]);
    const recordsCut = observations.length > caps.observations || facts.length > caps.facts;
    const observationsOf = groupBy(observations.map(toObservation), (o) => o.linkId);
    const factsOf = groupBy(facts.map(toFact), (f) => f.linkId);
    const linksOf = groupBy(links, (l) => l.intentId);
    const labels = new Map(connections.map((c) => [c.id, c.connectionLabel]));
    return new Map(entries.map((e) => {
        const own = linksOf.get(e.id) ?? [];
        const effective = own.find((l) => l.state === 'EFFECTIVE')?.id ?? '';
        const lastUnread = recordsCut && recordLinkIds.includes(effective);
        return [e.id, {
            buyerName: buyerOf(e.revision.buyerJson).name,
            issuer: issuerOf(e.issuer),
            issuerConnection: e.issuerConnectionId === null ? null : labels.get(e.issuerConnectionId) ?? null,
            last: lastUnread ? null : lastConfirmedState({
                now,
                attempt: e.attempts[0] ?? null,
                links: own,
                observations: observationsOf.get(effective) ?? [],
                facts: factsOf.get(effective) ?? [],
            }),
            lastUnread,
        }];
    }));
}

// Text columns under a CHECK of the same closed lists, as the standing's own reader casts them.
const toObservation = <T extends { observationSource: string }>(o: T) => ({ ...o, observationSource: o.observationSource as CrmInvoiceBalanceSource });
const toFact = <T extends { factKind: string }>(f: T) => ({ ...f, factKind: f.factKind as CrmInvoiceFactKind });

function groupBy<T>(rows: readonly T[], key: (row: T) => string): Map<string, T[]> {
    const out = new Map<string, T[]>();
    for (const row of rows) {
        const group = out.get(key(row));
        if (group) group.push(row);
        else out.set(key(row), [row]);
    }
    return out;
}

/** The evidence chain of the workspace's finance entries. Finance reviewers only; read-only. */
export async function getCrmInvoiceEvidenceChain(
    ctx: RequestContext,
    options: CrmEvidenceChainOptions = {},
): Promise<CrmEvidenceChainView> {
    const startedAt = performance.now();
    let outcome: CrmEvidenceChainOutcome = 'ERROR';
    try {
        const view = await readEvidenceChain(ctx, options);
        outcome = view.status;
        return view;
    } catch (err) {
        if (err instanceof AppError && err.status < 500) outcome = 'REFUSED';
        throw err;
    } finally {
        recordCrmEvidenceChain({ outcome, durationMs: performance.now() - startedAt });
    }
}

async function readEvidenceChain(ctx: RequestContext, options: CrmEvidenceChainOptions): Promise<CrmEvidenceChainView> {
    await assertCrmFinanceReviewer(ctx, 'CrmInvoiceIntent', 'evidence-chain');
    const caps: CrmEvidenceChainCaps = { ...CRM_EVIDENCE_CHAIN_READ_CAPS, ...(options.caps ?? {}) };
    const now = options.now ?? new Date();
    const cutoff = recordLinkCutoff(now);

    return runInTenantContext(ctx, async (db) => {
        const [byStatus, openOffers, orderPolicy, inFlight, handedOff, attempts, issuing, reviewLinks, recordLinks, offerRows, erpNotices] = await Promise.all([
            db.crmInvoiceIntent.groupBy({
                by: ['status'],
                where: { tenantId: ctx.tenantId, status: { in: [...CRM_EVIDENCE_CHAIN_STATUSES] } },
                _count: { _all: true },
            }),
            db.crmQuoteRevision.count({ where: openOfferWhere(ctx.tenantId) }),
            readOrderPolicyInTx(db, ctx.tenantId),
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
            db.crmQuoteRevision.findMany({
                where: { ...openOfferWhere(ctx.tenantId), statusChangedAt: { lte: acceptedOfferCutoff(now) } },
                orderBy: [{ statusChangedAt: 'asc' }, { id: 'asc' }],
                take: caps.offers + 1,
                select: offerSelect,
            }),
            db.crmInvoiceErpNotice.findMany({
                where: { tenantId: ctx.tenantId, settledAt: null },
                orderBy: [{ receivedAt: 'asc' }, { id: 'asc' }],
                take: caps.erpInvoices + 1,
                select: { intentId: true, receivedAt: true, documentNumber: true, issueDay: true },
            }),
        ]);
        const offerRead = capped(offerRows, caps.offers);
        const offers: EvidenceChainOfferRow[] = offerRead.rows.map((row) => ({
            quoteId: row.quote.id,
            quoteNumber: row.quote.quoteNumber,
            revisionNumber: row.revisionNumber,
            acceptedAt: row.statusChangedAt,
            // The finance offer's own answer. A quote ended by a cancelled order was never read.
            exclusion: exclusionOf(ctx, row, row.quote.deal) ?? orderExclusionOf(orderPolicy, row.salesOrders[0] ?? null, false),
        }));
        const handedOffRead = capped(handedOff, caps.handedOff);
        const attemptRead = capped(attempts, caps.attempts);
        const reviewRead = capped(reviewLinks, caps.reviewLinks);
        const recordRead = capped(recordLinks, caps.recordLinks);
        const erpRead = capped(erpNotices, caps.erpInvoices);
        const inFlightRead = capped(inFlight, caps.reconcile);
        const revisionIds = [...new Set(inFlightRead.rows.map((i) => i.revisionId))].sort();
        const recordLinkIds = recordRead.rows.map((l) => l.id);
        const named = [...new Set([...attemptRead.rows, ...erpRead.rows, ...reviewRead.rows, ...recordRead.rows].map((r) => r.intentId))].sort();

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
                select: observationSelect,
            }),
            db.crmInvoiceStatusFact.findMany({
                where: { tenantId: ctx.tenantId, linkId: { in: recordLinkIds } },
                orderBy: [{ linkId: 'asc' }, { recordedAt: 'asc' }, { id: 'asc' }],
                take: caps.facts + 1,
                select: factSelect,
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
            erpInvoices: erpRead,
            reviewLinks: reviewRead,
            recordLinks: recordRead,
            observations: capped(observations.map(toObservation), caps.observations),
            facts: capped(facts.map(toFact), caps.facts),
            reconcile: { rows: reconciled, cut: inFlightRead.cut },
            openOffers,
            offers: { rows: offers, cut: offerRead.cut },
            intents,
        });
        if (verdict.status === 'INCOMPLETE' || verdict.status === 'PARTIAL') {
            const cutReads: CrmEvidenceChainReadName[] = verdict.status === 'INCOMPLETE'
                ? verdict.cutReads
                : [...(verdict.reconcileCut ? (['reconcile'] as const) : []), ...(verdict.offersCut ? (['offers'] as const) : [])];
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

        const listed = [...new Set(verdict.gaps.map((g) => g.intentId).filter((id): id is string => id !== null))].sort();
        const entries = listed.length > 0 ? await describeEntries(db, ctx, now, caps, listed) : null;
        const erpByIntent = groupBy(erpRead.rows, (n) => n.intentId);
        const offerByQuote = new Map(offerRead.rows.map((row) => [row.quote.id, row]));
        const describe = (g: CrmEvidenceGap): Omit<CrmEvidenceGapView, keyof CrmEvidenceGap | 'quoteReference'> => {
            const offer = g.quoteId === null ? undefined : offerByQuote.get(g.quoteId);
            if (offer) {
                const order = offer.salesOrders[0];
                return {
                    buyerName: buyerOf(offer.buyerJson).name,
                    issuer: null,
                    issuerConnection: null,
                    last: null,
                    lastUnread: false,
                    erpInvoices: [],
                    orderReference: g.next === 'CONFIRM_ORDER' && order ? salesOrderReference(order.orderNumber) : null,
                    mayAct: mayWorkDeal(ctx, offer.quote.deal),
                };
            }
            // Finance alone reads the chain, and every entry's step is finance's.
            const erpInvoices = g.code === 'ERP_ALSO_ISSUED'
                ? (erpByIntent.get(g.intentId!) ?? []).map(({ documentNumber, issueDay }) => ({ documentNumber, issueDay }))
                : [];
            return { ...entries!.get(g.intentId!)!, orderReference: null, erpInvoices, mayAct: true };
        };
        return { ...verdict, gaps: verdict.gaps.map((g) => ({ ...g, quoteReference: quoteReference(g.quoteNumber), ...describe(g) })) };
    });
}
