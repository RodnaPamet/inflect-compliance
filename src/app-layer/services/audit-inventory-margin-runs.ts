/**
 * What a page reads of a margin (Infleqt Audit 8a): how it was made, what it adds up to
 * by period and by product group, and its listed products with their periods. What every
 * run has is `audit-inventory-runs.ts`'s. Read only; who may see it is asked by the callers.
 */
import type { PrismaTx } from '@/lib/db-context';
import { isAuditReadOnly } from '@/lib/audit-lifecycle';
import { MARGIN_FORMULA_VERSION, type MarginCell, type MarginFigures, type MarginOutcome, type MarginParameters, type MarginWarning } from '@/lib/audit-inventory/margin';
import { mayRecordInventory } from '../policies/audit-inventory.policies';
import { AuditInventoryRunRepository, type StoredResult, type StoredRun } from '../repositories/AuditInventoryRunRepository';
import type { RequestContext } from '../types';
import { toRunBasics, type RunBasics } from './audit-inventory-runs';

const text = (amount: { toFixed(): string } | null) => amount && amount.toFixed();

export const marginFiguresOf = (run: StoredRun) => run.figures as unknown as MarginFigures;
export const marginParametersOf = (run: StoredRun) => run.parameters as unknown as MarginParameters;

export interface MarginRunSummary extends RunBasics {
    procedure: 'MARGIN';
    parameters: MarginParameters;
    figures: MarginFigures;
    warnings: MarginWarning[];
}

export interface MarginRunView extends MarginRunSummary {
    audit: { id: string; title: string; status: string };
    closed: boolean;
    /** The newest one over the same sales, those set aside left out. Null: this one is. */
    newer: { id: string; number: number } | null;
    formulasChanged: boolean;
    can: { record: boolean };
}

/** One listed product, and what it sold in each period. Amounts decimal text. */
export interface MarginResultRow {
    outcome: MarginOutcome;
    rank: number;
    code: string;
    name: string | null;
    group: string | null;
    unit: string | null;
    quantity: string;
    revenue: string;
    cost: string;
    margin: string | null;
    lines: number;
    revenueLines: number;
    costedLines: number;
    purchaseCostedLines: number;
    periods: MarginCell[];
}

export async function toMarginSummaries(db: PrismaTx, ctx: RequestContext, runs: readonly StoredRun[]): Promise<MarginRunSummary[]> {
    const basics = await toRunBasics(db, ctx, runs);
    return runs.map((run, i) => ({ ...basics[i]!, procedure: 'MARGIN', parameters: marginParametersOf(run), figures: marginFiguresOf(run), warnings: run.warnings as MarginWarning[] }));
}

export async function toMarginView(db: PrismaTx, ctx: RequestContext, run: StoredRun): Promise<MarginRunView> {
    const audit = await db.audit.findFirstOrThrow({ where: { id: run.auditId, tenantId: ctx.tenantId }, select: { id: true, title: true, status: true } });
    const [summary] = await toMarginSummaries(db, ctx, [run]);
    const closed = isAuditReadOnly(audit.status);
    const newer = (await AuditInventoryRunRepository.madeAfter(db, ctx, run))[0];
    return {
        ...summary!,
        audit,
        closed,
        newer: newer ? { id: newer.id, number: newer.number } : null,
        formulasChanged: run.formulaVersion !== MARGIN_FORMULA_VERSION,
        can: { record: !closed && run.setAsideAt === null && mayRecordInventory(ctx) },
    };
}

export function toMarginRows(rows: readonly StoredResult[]): MarginResultRow[] {
    return rows.map((row) => ({
        outcome: row.outcome as MarginOutcome,
        rank: row.rank,
        code: row.itemCode!,
        name: row.itemName,
        group: row.productGroup,
        unit: row.unit,
        quantity: text(row.quantity)!,
        revenue: text(row.value)!,
        cost: text(row.cost)!,
        margin: text(row.margin),
        lines: row.lines!,
        revenueLines: row.revenueLines!,
        costedLines: row.costedLines!,
        purchaseCostedLines: row.purchaseCostedLines!,
        periods: row.periods as unknown as MarginCell[],
    }));
}
