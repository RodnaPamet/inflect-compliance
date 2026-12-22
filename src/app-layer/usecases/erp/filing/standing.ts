/**
 * Where a book's corporate tax and SAF-T filings stand, read in one pass
 * (Inflect Business P19). The calendar and the list of unresolved attempts
 * read the same answer, so they never give two different next steps.
 */
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { dateAsDay } from '@/lib/erp/books';
import { effectiveAttemptStatus, filingNextStep, type FilingNextStep } from '@/lib/erp/filing/attempt-rules';
import { ERP_PACKET_SERVICES, filingPeriodBounds, type ErpPacketService, type ErpScopeDecision } from '@/lib/erp/filing/contract';
import { positionOf, type ScopeSpan } from '@/lib/erp/filing/register-rules';
import { sofiaDay } from '../tax-support';
import { attemptSelect, attemptView, type AttemptRow } from './attempt-support';

const packetSelect = { id: true, filingService: true, periodLabel: true, revision: true, packetStatus: true, settledOutcome: true, amendsPacketId: true, version: true } as const;
export interface PacketStanding {
    readonly id: string;
    readonly revision: number;
    readonly packetStatus: string;
    readonly settledOutcome: string | null;
    readonly amendsPacketId: string | null;
    readonly version: number;
}

export interface PeriodStanding {
    readonly position: ErpScopeDecision | 'UNDECIDED';
    readonly packet: PacketStanding | null;
    readonly attempt: ReturnType<typeof attemptView> | null;
    readonly nextStep: FilingNextStep;
}

/** Every approved decision of the book. A book has a handful, and one is written each time the answer changes. */
export async function scopeSpansInTx(db: PrismaTx, ctx: RequestContext, bookId: string): Promise<ScopeSpan[]> {
    const rows = await db.erpFilingScope.findMany({
        where: { tenantId: ctx.tenantId, bookId, scopeStatus: 'APPROVED' }, orderBy: { revision: 'desc' }, take: 500,
        select: { revision: true, filingService: true, scopeDecision: true, effectiveFrom: true, effectiveTo: true },
    });
    return rows.map((s) => ({
        revision: s.revision, service: s.filingService, scopeDecision: s.scopeDecision as ErpScopeDecision, effectiveFrom: dateAsDay(s.effectiveFrom),
        effectiveTo: s.effectiveTo ? dateAsDay(s.effectiveTo) : null,
    }));
}

const keyOf = (service: string, periodLabel: string) => `${service}|${periodLabel}`;

/** How the named periods stand: the newest packet, the last attempt, and what to do next. */
export async function standingsInTx(
    db: PrismaTx, ctx: RequestContext, bookId: string, periodLabels: readonly string[], now: Date,
): Promise<(service: ErpPacketService, periodLabel: string) => PeriodStanding> {
    const spans = await scopeSpansInTx(db, ctx, bookId);
    const packets = await db.erpFilingPacket.findMany({
        where: { tenantId: ctx.tenantId, bookId, filingService: { in: [...ERP_PACKET_SERVICES] }, periodLabel: { in: [...periodLabels] } },
        orderBy: { revision: 'desc' }, distinct: ['filingService', 'periodLabel'], take: 1_000, select: packetSelect,
    });
    const attempts = await db.erpFilingAttempt.findMany({
        where: { tenantId: ctx.tenantId, bookId, packet: { periodLabel: { in: [...periodLabels] } } },
        orderBy: { attemptNo: 'desc' }, distinct: ['filingId'], take: 1_000, select: attemptSelect,
    });
    const packetOf = new Map(packets.map((p) => [keyOf(p.filingService, p.periodLabel), p]));
    const attemptOf = new Map<string, AttemptRow>(attempts.map((a) => [keyOf(a.filingService, a.packet.periodLabel), a]));
    const today = sofiaDay(now);
    return (service, periodLabel) => {
        const p = packetOf.get(keyOf(service, periodLabel)) ?? null;
        const a = attemptOf.get(keyOf(service, periodLabel)) ?? null;
        const position = positionOf(spans, service, periodLabel);
        return {
            position, attempt: a ? attemptView(a, now) : null,
            packet: p ? { id: p.id, revision: p.revision, packetStatus: p.packetStatus, settledOutcome: p.settledOutcome, amendsPacketId: p.amendsPacketId, version: p.version } : null,
            nextStep: filingNextStep({
                position, periodEnded: filingPeriodBounds(periodLabel).endsOn < today, packet: p, attemptStatus: a && a.packetId === p?.id ? effectiveAttemptStatus(a, now) : null,
            }),
        };
    };
}
