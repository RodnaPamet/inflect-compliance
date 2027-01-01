/**
 * The evidence chain's ORACLE (roadmap F5): the gaps worked out one record at a
 * time, from each entry's own detail (`getCrmInvoiceIntent`) and each quote's
 * own page (`getCrmQuote`), sharing no read with the chain. Slow on purpose.
 * The chain suite and the shadow run compare with it.
 *
 * THREE ANSWERS ARE NOT INDEPENDENT, because these pages call the functions the
 * chain calls:
 *   - whether an entry reconciles with its quote (`reconcileWith`);
 *   - what stops a quote from being offered (`exclusionOf`, `orderExclusionOf`);
 *   - whether a linked invoice has any record that still stands: the page's
 *     dimensions and the chain's pure core both ask `liveObservations` and
 *     `liveFacts` (`src/lib/crm/invoice-status.ts`). A corrected check or a
 *     retracted fact counted by mistake would drop the gap on both sides.
 * So agreement here shows that the chain asks them about the right records, not
 * that their own rules are right. Which entries and quotes count, every other
 * gap and every clock are worked out here. The chain suite also spells out its
 * expected answer, with an altered PDF, an altered quote, a check taken back, a
 * check corrected and a fact retracted in it.
 */
import type { PrismaClient } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { getCrmInvoiceIntent } from '@/app-layer/usecases/crm/invoice-intents';
import { getCrmQuote } from '@/app-layer/usecases/crm/quotes';

const DAY = 86_400_000;
/** `CRM_INVOICE_DISPATCH_GRACE_MS`, restated: an oracle takes no constant from what it judges. */
const DISPATCH_GRACE_MS = 120_000;

export interface ExpectedGap {
    intentId: string;
    code: string;
    since: string;
}

/** Every gap of the entries finance took, at `now`. */
export async function expectedEntryGaps(prisma: PrismaClient, finance: RequestContext, now: Date): Promise<{ assessed: number; gaps: ExpectedGap[] }> {
    const rows = await prisma.crmInvoiceIntent.findMany({ where: { tenantId: finance.tenantId }, select: { id: true } });
    const gaps: ExpectedGap[] = [];
    let assessed = 0;
    const oldest = (dates: Date[]) => [...dates].sort((a, b) => a.getTime() - b.getTime())[0];
    for (const { id } of rows) {
        const d = await getCrmInvoiceIntent(finance, id);
        const status = d.intent.status;
        const erp = d.erpInvoices.filter((i) => i.settledAt === null);
        if (status === 'QUEUED' || (status === 'HELD' && erp.length === 0)) continue;
        assessed += 1;
        const add = (code: string, since: Date) => gaps.push({ intentId: id, code, since: since.toISOString() });
        const past = (since: Date, days: number) => now.getTime() - since.getTime() >= days * DAY;

        const open = d.attempts.filter((a) => a.state === 'UNKNOWN' || (a.state === 'DISPATCHING' && now.getTime() - a.dispatchedAt.getTime() >= DISPATCH_GRACE_MS));
        if (open.length) add('ATTEMPT_UNRESOLVED', oldest(open.map((a) => a.dispatchedAt)));
        if (status === 'ISSUING' && !d.attempts.some((a) => a.state === 'UNKNOWN' || a.state === 'DISPATCHING')) {
            const last = [...d.attempts].sort((a, b) => b.attemptNumber - a.attemptNumber)[0];
            const settled = (last.resolvedAt ?? last.answeredAt)!;
            if (past(settled, 14)) add('ISSUING_NO_INVOICE', settled);
        }
        if (erp.length) add('ERP_ALSO_ISSUED', oldest(erp.map((i) => i.receivedAt)));
        const review = d.links.filter((l) => l.state === 'IN_REVIEW');
        if (review.length) add('IN_REVIEW_OPEN', oldest(review.map((l) => l.recordedAt)));
        const effective = d.links.filter((l) => l.state === 'EFFECTIVE');
        if (status === 'HANDED_OFF' && effective.length === 0) {
            const handed = d.events.find((e) => e.kind === 'HANDED_OFF')!.createdAt;
            if (past(handed, 14)) add('HANDED_OFF_NO_LINK', handed);
        }
        if (status === 'LINKED' && effective[0]) {
            const dims = d.status.dimensions;
            const nothingRecorded = dims.payment.state === 'NOT_OBSERVED'
                && dims.delivery.state === 'NOT_RECORDED' && dims.void.state === 'NOT_VOID' && dims.dispute.state === 'NONE';
            if (nothingRecorded && past(effective[0].recordedAt, 7)) add('LINKED_NO_RECORD', effective[0].recordedAt);
        }
        // In flight only: a LINKED entry is settled and never re-priced, whatever its reconciliation reads.
        if (['HANDED_OFF', 'ISSUING', 'IN_REVIEW'].includes(status) && d.reconciliation.state === 'NEEDS_REVIEW') add('REVISION_NOT_RECONCILED', now);
    }
    return { assessed, gaps };
}

const STEP_OF_REFUSAL: Record<string, string> = { ORDER_REQUIRED: 'OPEN_ORDER', ORDER_NOT_CONFIRMED: 'CONFIRM_ORDER', INTEGRITY: 'CHECK_QUOTE' };

/** Every accepted quote finance never received, at `now`: how many there are, and the next step of each past 14 days. */
export async function expectedOfferGaps(prisma: PrismaClient, finance: RequestContext, now: Date): Promise<{ open: number; out: Record<string, string> }> {
    const { tenantId } = finance;
    const out: Record<string, string> = {};
    let open = 0;
    for (const { id } of await prisma.crmQuote.findMany({ where: { tenantId }, select: { id: true } })) {
        const d = await getCrmQuote(finance, id).catch((err: { status?: number }) => {
            if (err.status === 404) return null; // another person's private account
            throw err;
        });
        if (!d || d.current.status !== 'ACCEPTED' || !d.finance || d.finance.intent) continue;
        const orders = await prisma.crmSalesOrder.findMany({ where: { tenantId, revisionId: d.current.id }, select: { status: true } });
        const deal = await prisma.crmDeal.findUniqueOrThrow({ where: { id: d.quote.dealId }, select: { stage: { select: { kind: true } } } });
        if (deal.stage.kind === 'LOST') continue;
        if (orders.length > 0 && orders.every((o) => o.status === 'CANCELLED')) continue;
        open += 1;
        if (now.getTime() - d.current.statusChangedAt.getTime() < 14 * DAY) continue;
        out[id] = d.finance.offer.allowed ? 'OFFER_TO_FINANCE' : STEP_OF_REFUSAL[d.finance.offer.refusal ?? ''] ?? `? ${d.finance.offer.refusal}`;
    }
    return { open, out };
}
