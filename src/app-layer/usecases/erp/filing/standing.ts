/**
 * Where a book's corporate tax and SAF-T filings stand, read in one pass
 * (Inflect Business P19). The calendar and the list of unresolved attempts
 * read the same answer, so they never give two different next steps.
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { dateAsDay } from '@/lib/erp/books';
import { decidingPacket, effectiveAttemptStatus, filingNextStep, type FilingNextStep } from '@/lib/erp/filing/attempt-rules';
import { ERP_PACKET_SERVICES, filingPeriodBounds, type ErpPacketService, type ErpScopeDecision } from '@/lib/erp/filing/contract';
import { positionOf, type ScopeSpan } from '@/lib/erp/filing/register-rules';
import { sofiaDay } from '../tax-support';
import { attemptSelect, attemptView, type AttemptRow } from './attempt-support';

const packetSelect = { id: true, filingService: true, periodLabel: true, revision: true, packetStatus: true, settledOutcome: true, amendsPacketId: true, amendmentBasis: true, version: true } as const;
export interface PacketStanding {
    readonly id: string;
    readonly revision: number;
    readonly packetStatus: string;
    readonly settledOutcome: string | null;
    readonly amendsPacketId: string | null;
    readonly amendmentBasis: string | null;
    readonly version: number;
}

export interface PeriodStanding {
    readonly position: ErpScopeDecision | 'UNDECIDED';
    readonly packet: PacketStanding | null;
    readonly attempt: ReturnType<typeof attemptView> | null;
    /** By when the authority's last refusal is answered, whatever was tried since. */
    readonly correctionDueDay: string | null;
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

/** How the named periods stand: the packet that decides, the last attempt, and what to do next. */
export async function standingsInTx(
    db: PrismaTx, ctx: RequestContext, bookId: string, periodLabels: readonly string[], now: Date,
): Promise<(service: ErpPacketService, periodLabel: string) => PeriodStanding> {
    const spans = await scopeSpansInTx(db, ctx, bookId);
    const packetWhere = { tenantId: ctx.tenantId, bookId, filingService: { in: [...ERP_PACKET_SERVICES] }, periodLabel: { in: [...periodLabels] } };
    const newestPackets = { orderBy: { revision: 'desc' }, distinct: ['filingService', 'periodLabel'], take: 1_000, select: packetSelect } satisfies Prisma.ErpFilingPacketFindManyArgs;
    const packets = await db.erpFilingPacket.findMany({ where: packetWhere, ...newestPackets });
    const decided = await db.erpFilingPacket.findMany({ where: { ...packetWhere, settledOutcome: { not: null } }, ...newestPackets });
    const attemptWhere = { tenantId: ctx.tenantId, bookId, packet: { periodLabel: { in: [...periodLabels] } } };
    const newestAttempts = { orderBy: { attemptNo: 'desc' }, distinct: ['filingId'], take: 1_000, select: attemptSelect } satisfies Prisma.ErpFilingAttemptFindManyArgs;
    const attempts = await db.erpFilingAttempt.findMany({ where: attemptWhere, ...newestAttempts });
    const answers = await db.erpFilingAttempt.findMany({ where: { ...attemptWhere, attemptStatus: { in: ['ACCEPTED', 'REJECTED'] } }, ...newestAttempts });
    const byPacketPeriod = (rows: typeof packets) => new Map(rows.map((p) => [keyOf(p.filingService, p.periodLabel), p]));
    const byAttemptPeriod = (rows: readonly AttemptRow[]) => new Map(rows.map((a) => [keyOf(a.filingService, a.packet.periodLabel), a]));
    const [packetOf, decidedOf, attemptOf, answerOf] = [byPacketPeriod(packets), byPacketPeriod(decided), byAttemptPeriod(attempts), byAttemptPeriod(answers)];
    const today = sofiaDay(now);
    return (service, periodLabel) => {
        const key = keyOf(service, periodLabel);
        const p = decidingPacket(packetOf.get(key) ?? null, decidedOf.get(key) ?? null);
        const a = attemptOf.get(key) ?? null;
        const answer = answerOf.get(key);
        const position = positionOf(spans, service, periodLabel);
        return {
            position, attempt: a ? attemptView(a, now) : null,
            packet: p ? {
                id: p.id, revision: p.revision, packetStatus: p.packetStatus, settledOutcome: p.settledOutcome, amendsPacketId: p.amendsPacketId, amendmentBasis: p.amendmentBasis,
                version: p.version,
            } : null,
            correctionDueDay: answer?.attemptStatus === 'REJECTED' && answer.correctionDueDay ? dateAsDay(answer.correctionDueDay) : null,
            nextStep: filingNextStep({
                position, periodEnded: filingPeriodBounds(periodLabel).endsOn < today, packet: p, attemptStatus: a && a.packetId === p?.id ? effectiveAttemptStatus(a, now) : null,
            }),
        };
    };
}
