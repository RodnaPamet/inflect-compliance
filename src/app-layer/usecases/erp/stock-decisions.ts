/**
 * What an activation and a correction share (Inflect Business P25.2a): stock
 * lines one person prepares and another approves.
 *
 * The prepared lines are kept as `linesJson`, in base units, with the lot and
 * serial NUMBERS a person counted rather than row ids, because an opening
 * names lots nobody has recorded yet. The trigger compares every line that is
 * posted with them, one for one, so an approval posts exactly what its
 * approver read (`contentHash`).
 *
 * @module usecases/erp/stock-decisions
 */
import { z } from 'zod';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError, forbidden } from '@/lib/errors/types';
import { formatQuantity, quantityOf } from '@/lib/erp/quantity';
import { ensureStockLotsInTx, ensureStockSerialsInTx, readStockItemsInTx, stockPairKey } from './stock-lines';
import type { StockLineInput } from './stock-journal';
import { assertErpInventoryPerson, holdsErpInventoryKey, isErpPerson, recordErpDenial } from './policy';

const plannedLine = z.object({
    itemId: z.string(),
    binId: z.string(),
    lotCode: z.string().nullable(),
    expiryDay: z.string().nullable(),
    serialCode: z.string().nullable(),
    /** Base units; signed on a correction. */
    quantity: z.string(),
    /** Activation only: how much of it the other system held for orders. */
    externalReserved: z.string().optional(),
    /** Reversal only. */
    reversesLineId: z.string().optional(),
});
export type StockPlannedLine = z.infer<typeof plannedLine>;

/** The stored lines, as they were prepared. */
export function plannedLinesOf(stored: unknown): StockPlannedLine[] {
    return z.array(plannedLine).parse(stored);
}

export interface StockDecisionInput {
    decision: 'APPROVE' | 'REJECT';
    /** The content the decider read. */
    contentHash: string;
}

/**
 * Deciding takes `erp_inventory.approve`, in person. Approving takes somebody
 * other than the preparer; anybody who may approve may reject, the preparer
 * included, so that a wrong one can be withdrawn.
 */
export async function assertStockDecider(
    ctx: RequestContext,
    entity: 'ErpStockActivation' | 'ErpStockCorrection',
    row: { id: string; preparedByUserId: string },
    decision: StockDecisionInput['decision'],
): Promise<void> {
    if (decision === 'APPROVE' && row.preparedByUserId === ctx.userId) {
        await recordErpDenial(ctx, entity, row.id, 'ERP_STOCK_SECOND_PERSON');
        throw forbidden('It is approved by a person other than the one who prepared it.', { reason: 'ERP_STOCK_SECOND_PERSON' });
    }
}

/** The key deciding takes, asked before the record is read. */
export function assertMayDecideStock(ctx: RequestContext, entity: string, id: string): Promise<void> {
    return assertErpInventoryPerson(ctx, 'approve', entity, id);
}

/** Whether the caller could approve and reject it now, as the usecase decides it. */
export function stockDecisionCan(ctx: RequestContext, row: { status: string; preparedByUserId: string }) {
    const decide = row.status === 'PREPARED' && holdsErpInventoryKey(ctx, 'approve') && isErpPerson(ctx);
    return { approve: decide && row.preparedByUserId !== ctx.userId, reject: decide };
}

/**
 * The row a decision found: still open and unchanged, or the decision the
 * same person already made (`true`), which answers again.
 */
export function stockDecisionReplayed(
    ctx: RequestContext,
    row: { status: string; decidedByUserId: string | null; contentHash: string },
    input: StockDecisionInput,
): boolean {
    if (row.contentHash !== input.contentHash) {
        throw new ConflictError('That is not the content that was prepared. Read it again before deciding.', { reason: 'ERP_STOCK_CONTENT_DIFFERS' });
    }
    if (row.status === 'PREPARED') return false;
    if (row.decidedByUserId === ctx.userId && row.status === (input.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED')) return true;
    throw new ConflictError('It was already decided.', { reason: 'ERP_STOCK_ALREADY_DECIDED' });
}

/**
 * Prepared lines as journal lines, their lots and serials written where they
 * are new. An item whose tracking changed since is refused: it was counted
 * another way.
 */
export async function plannedStockLinesInTx(db: PrismaTx, ctx: RequestContext, lines: readonly StockPlannedLine[]): Promise<StockLineInput[]> {
    const items = await readStockItemsInTx(db, ctx, lines.map((l) => l.itemId));
    const lots = await ensureStockLotsInTx(
        db, ctx, lines.flatMap((l) => (l.lotCode === null ? [] : [{ itemId: l.itemId, lotCode: l.lotCode, expiryDay: l.expiryDay }])),
    );
    const serials = await ensureStockSerialsInTx(
        db, ctx, lines.flatMap((l) => (l.serialCode === null ? [] : [{ itemId: l.itemId, serialCode: l.serialCode }])),
    );
    return lines.map((l) => {
        const item = items.get(l.itemId);
        const counted = l.serialCode !== null ? 'SERIAL' : l.lotCode !== null ? 'LOT' : 'NONE';
        if (!item || item.tracking !== counted || (counted === 'LOT' && item.expiryTracked !== (l.expiryDay !== null))) {
            throw new ConflictError('An item is tracked another way since this was prepared. Prepare it again.', { reason: 'ERP_STOCK_TRACKING', itemId: l.itemId });
        }
        const onHandDelta = quantityOf(l.quantity);
        return {
            itemId: l.itemId,
            binId: l.binId,
            lotId: l.lotCode === null ? null : (lots.get(stockPairKey(l.itemId, l.lotCode)) ?? null),
            serialId: l.serialCode === null ? null : (serials.get(stockPairKey(l.itemId, l.serialCode)) ?? null),
            onHandDelta,
            reservedDelta: BigInt(0),
            quantityText: formatQuantity(onHandDelta < BigInt(0) ? -onHandDelta : onHandDelta),
            unitCode: item.unitCode,
            reversesLineId: l.reversesLineId ?? null,
        };
    });
}
