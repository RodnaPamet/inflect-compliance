/**
 * What a correction rests on, asked when it is prepared and again whenever it
 * goes forward (Inflect Business P19).
 *
 * A correction may be started on the last day it could replace the filing
 * and approved a week later, when the law asks for something else. So how a
 * filing is corrected is worked out again at approval, when an attempt starts
 * and when it leaves, and never taken from the packet. The accountant's
 * opinion on the rules is asked at the same moments, because it can be taken
 * back.
 */
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError } from '@/lib/errors/types';
import type { ErpAmendmentBasis } from '@/lib/erp/filing/contract';
import { sofiaDay } from '../tax-support';
import type { FilingPacketService } from './packet-service';

type SettledPacket = { id: string; settledOutcome: string | null; amendsPacketId: string | null; amendmentBasis: string | null };

/** Accepted statutory corrections of a period. One accepted after a rejection counts as what the rejected one was. */
function statutoryCorrectionsTaken(settled: readonly SettledPacket[]): number {
    const byId = new Map(settled.map((s) => [s.id, s]));
    const isStatutory = (first: SettledPacket): boolean => {
        let s: SettledPacket | undefined = first;
        while (s?.amendmentBasis === 'REJECTED_BY_AUTHORITY' && s.amendsPacketId) s = byId.get(s.amendsPacketId);
        return s?.amendmentBasis === 'STATUTORY_CORRECTION';
    };
    return settled.filter((s) => s.settledOutcome === 'ACCEPTED' && isStatutory(s)).length;
}

/** A period's packets the authority decided, newest first. */
function settledPacketsInTx(db: PrismaTx, ctx: RequestContext, bookId: string, service: string, periodLabel: string): Promise<SettledPacket[]> {
    return db.erpFilingPacket.findMany({
        where: { tenantId: ctx.tenantId, bookId, filingService: service, periodLabel, settledOutcome: { not: null } },
        orderBy: { revision: 'desc' }, take: 50, select: { id: true, settledOutcome: true, amendsPacketId: true, amendmentBasis: true },
    });
}

/** Which settled packet a new one corrects, and how. A first packet corrects none. */
export async function amendmentOf(
    db: PrismaTx, ctx: RequestContext, bookId: string, service: FilingPacketService, periodLabel: string, corrects: string | undefined, today: string,
): Promise<{ amendsPacketId: string; amendmentBasis: ErpAmendmentBasis } | Record<string, never>> {
    const settled = await settledPacketsInTx(db, ctx, bookId, service.service, periodLabel);
    const last = settled[0];
    if (!last) {
        if (corrects) throw new ConflictError('Nothing filed for this period can be corrected.', { reason: 'ERP_FILING_NOTHING_TO_CORRECT' });
        return {};
    }
    // A rejected one is replaced by the next; an accepted one only when a person says they correct it.
    if (last.settledOutcome === 'REJECTED') return { amendsPacketId: last.id, amendmentBasis: 'REJECTED_BY_AUTHORITY' };
    if (corrects !== last.id) throw new ConflictError('This period is already accepted. Say which filing you correct.', { reason: 'ERP_FILING_ALREADY_ACCEPTED', packetId: last.id });
    const basis = service.correctionBasis(periodLabel, today, statutoryCorrectionsTaken(settled));
    if (typeof basis !== 'string') throw new ConflictError(basis.message, { reason: basis.reason });
    return { amendsPacketId: last.id, amendmentBasis: basis };
}

export interface AdvancingPacket {
    readonly bookId: string;
    readonly filingService: string;
    readonly periodLabel: string;
    readonly rulesetVersion: string;
    readonly rulesetHash: string;
    readonly amendsPacketId: string | null;
    readonly amendmentBasis: string | null;
}

/** Why a correction no longer stands on what it was prepared on, or null. */
export async function correctionBasisRefusalInTx(db: PrismaTx, ctx: RequestContext, service: FilingPacketService, p: AdvancingPacket, now: Date): Promise<ConflictError | null> {
    if (!p.amendsPacketId) return null;
    const settled = await settledPacketsInTx(db, ctx, p.bookId, p.filingService, p.periodLabel);
    const today = settled[0]?.settledOutcome === 'REJECTED' ? 'REJECTED_BY_AUTHORITY' : service.correctionBasis(p.periodLabel, sofiaDay(now), statutoryCorrectionsTaken(settled));
    if (settled[0]?.id === p.amendsPacketId && today === p.amendmentBasis) return null;
    return new ConflictError('How this filing may be corrected changed since the correction was prepared. Prepare it again.', {
        reason: 'ERP_FILING_CORRECTION_BASIS_CHANGED', preparedAs: p.amendmentBasis, today: typeof today === 'string' ? today : today.reason,
    });
}

/** Whether the newest opinion on exactly these rules approves them. An older approval does not outlive a later refusal. */
export async function rulesRefusalInTx(db: PrismaTx, ctx: RequestContext, p: AdvancingPacket): Promise<ConflictError | null> {
    const review = await db.erpTaxRulesetReview.findFirst({
        where: { tenantId: ctx.tenantId, bookId: p.bookId, rulesetVersion: p.rulesetVersion, rulesetHash: p.rulesetHash },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { reviewOutcome: true },
    });
    return review?.reviewOutcome === 'APPROVED' ? null : new ConflictError('An accountant approves these rules first.', { reason: 'ERP_TAX_RULESET_NOT_APPROVED' });
}
