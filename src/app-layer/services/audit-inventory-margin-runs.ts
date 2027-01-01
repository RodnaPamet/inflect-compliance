/**
 * What a page reads of a margin (Infleqt Audit 8a): how it was made, what it adds up to
 * by period and by product group, and its listed products with their periods. What every
 * run has is `audit-inventory-runs.ts`'s. Read only; who may see it is asked by the callers.
 */
import type { PrismaTx } from '@/lib/db-context';
import { isAuditReadOnly } from '@/lib/audit-lifecycle';
import type { ReopenedUnder } from '@/lib/audit-datasets/request-reopened';
import { MARGIN_FORMULA_VERSION, type MarginCell, type MarginFigures, type MarginOutcome, type MarginParameters, type MarginWarning } from '@/lib/audit-inventory/margin';
import { mayRecordInventory } from '../policies/audit-inventory.policies';
import { AuditInventoryRunRepository, type StoredResult, type StoredRun } from '../repositories/AuditInventoryRunRepository';
import type { RequestContext } from '../types';
import { reopenedUnderRun, toRunBasics, type RunBasics } from './audit-inventory-runs';

const text = (amount: { toFixed(): string } | null) => amount && amount.toFixed();

/** What a margin run stored has, asked of it rather than assumed: another procedure's run has other members. */
const has = (value: unknown, keys: readonly string[]): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value) && keys.every((key) => key in value);
const isFigures = (value: unknown): value is MarginFigures => has(value, ['all', 'periods', 'groups', 'otherGroups', 'listed']);
const isParameters = (value: unknown): value is MarginParameters => has(value, ['period', 'groups', 'vatRate', 'purchases']);
const isCells = (value: unknown): value is MarginCell[] => Array.isArray(value) && value.every((cell) => has(cell, ['startOn', 'lines', 'revenue', 'cost', 'margin']));

export function marginFiguresOf(run: StoredRun): MarginFigures {
    if (!isFigures(run.figures)) throw new Error('These are not the figures of a margin');
    return run.figures;
}
export function marginParametersOf(run: StoredRun): MarginParameters {
    if (!isParameters(run.parameters)) throw new Error('These are not the settings of a margin');
    return run.parameters;
}
function periodsOf(row: StoredResult): MarginCell[] {
    if (!isCells(row.periods)) throw new Error('These are not the periods of a margin');
    return row.periods;
}

export interface MarginRunSummary extends RunBasics {
    procedure: 'MARGIN';
    parameters: MarginParameters;
    figures: MarginFigures;
    warnings: MarginWarning[];
}

export interface MarginRunView extends MarginRunSummary {
    audit: { id: string; title: string; status: string };
    closed: boolean;
    /** The data it stands on whose request was reopened after the import. Empty once it is set aside. */
    requestsReopened: ReopenedUnder[];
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
        requestsReopened: await reopenedUnderRun(db, ctx, run),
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
        periods: periodsOf(row),
    }));
}
