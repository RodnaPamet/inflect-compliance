/**
 * Whether a margin adds up (Infleqt Audit 8H): to the totals the import took of the sales file,
 * and within itself. Every comparison is exact, in whole millionths, as both sides are kept; a
 * page shows the amounts to the cent. Nothing here reads the lines: the statement summed them
 * once (`figures.filed`), the import summed them once (`AuditDataset`), and this compares the two.
 */
import { fromMillionths, toMillionths } from '@/lib/audit-datasets/kinds';
import type { MarginFigure, MarginFigures, MarginParameters } from './margin';

/**
 * LINES: every line of the file was read, once. REVENUE: the lines' values as filed, before any
 * VAT is taken off. OWN_COST: the cost the lines carry themselves, before any purchase average.
 * PERIODS and GROUPS: the periods, and the groups with the other groups, add up to the whole.
 */
export const MARGIN_CHECKS = ['LINES', 'REVENUE', 'OWN_COST', 'PERIODS', 'GROUPS'] as const;
export type MarginCheck = (typeof MARGIN_CHECKS)[number];

/**
 * Why a check was not made: a run made before 8H kept no sums as filed; a run of some groups
 * reads only a part of the file; the file's record is no longer there to say what it held.
 */
export const MARGIN_NOT_CHECKED = ['MADE_BEFORE', 'SOME_GROUPS', 'FILE_GONE'] as const;
export type MarginNotChecked = (typeof MARGIN_NOT_CHECKED)[number];

/** What the import summed of the same file (`AuditDataset`): a total is null where its column is absent. */
export interface SalesFileTotals {
    rowsStored: number;
    valueTotal: string | null;
    valueMissingRows: number;
    costValueTotal: string | null;
    costMissingRows: number;
}

/** One side of a check: how many lines, and their amount where the check has one. */
export interface MarginSide {
    lines: number;
    amount: string | null;
}

export type MarginCheckResult = { check: MarginCheck; state: 'MATCH' | 'DIFFERS'; run: MarginSide; against: MarginSide } | { check: MarginCheck; state: 'NOT_CHECKED'; why: MarginNotChecked };

export interface MarginReconciliation {
    /** DIFFERS when any check differs; MATCH when every check was made and matches; otherwise NOT_CHECKED. */
    state: 'MATCH' | 'DIFFERS' | 'NOT_CHECKED';
    checks: MarginCheckResult[];
}

const same = (a: MarginSide, b: MarginSide) => a.lines === b.lines && (a.amount === null) === (b.amount === null) && (a.amount === null || toMillionths(a.amount) === toMillionths(b.amount!));
const compared = (check: MarginCheck, run: MarginSide, against: MarginSide): MarginCheckResult => ({ check, state: same(run, against) ? 'MATCH' : 'DIFFERS', run, against });

/** Lines, revenue and cost of some figures, added up exactly. */
function summed(figures: readonly MarginFigure[]): { lines: number; revenue: string; cost: string } {
    const ZERO = BigInt(0);
    let [lines, revenue, cost] = [0, ZERO, ZERO];
    for (const figure of figures) {
        lines += figure.lines;
        revenue += toMillionths(figure.revenue);
        cost += toMillionths(figure.cost);
    }
    return { lines, revenue: fromMillionths(revenue), cost: fromMillionths(cost) };
}

/** A sum of parts against the whole it should make, lines and revenue and cost alike. */
function partsOfWhole(check: MarginCheck, parts: readonly MarginFigure[], whole: MarginFigure): MarginCheckResult {
    const sum = summed(parts);
    const run = { lines: sum.lines, amount: sum.revenue };
    const against = { lines: whole.lines, amount: whole.revenue };
    const costAgrees = toMillionths(sum.cost) === toMillionths(whole.cost);
    return { check, state: same(run, against) && costAgrees ? 'MATCH' : 'DIFFERS', run, against };
}

/**
 * Whether the run's figures reconcile. `file` is what the import summed of the run's sales file:
 * it is compared only when the run read every group and kept its sums as filed.
 */
export function reconcileMargin(figures: MarginFigures, parameters: Pick<MarginParameters, 'groups'>, file: SalesFileTotals | null): MarginReconciliation {
    const checks: MarginCheckResult[] = [];
    const filed = figures.filed;
    const why: MarginNotChecked | null = !filed ? 'MADE_BEFORE' : parameters.groups !== null ? 'SOME_GROUPS' : file === null ? 'FILE_GONE' : null;
    if (why !== null || !filed || file === null) {
        for (const check of ['LINES', 'REVENUE', 'OWN_COST'] as const) checks.push({ check, state: 'NOT_CHECKED', why: why ?? 'MADE_BEFORE' });
    } else {
        checks.push(compared('LINES', { lines: filed.lines, amount: null }, { lines: file.rowsStored, amount: null }));
        checks.push(compared('REVENUE', { lines: filed.valueLines, amount: filed.value }, { lines: file.rowsStored - file.valueMissingRows, amount: file.valueTotal ?? '0' }));
        checks.push(compared('OWN_COST', { lines: filed.ownCostLines, amount: filed.ownCost }, { lines: file.rowsStored - file.costMissingRows, amount: file.costValueTotal ?? '0' }));
    }
    checks.push(partsOfWhole('PERIODS', figures.periods, figures.all));
    checks.push(partsOfWhole('GROUPS', [...figures.groups.map(({ all }) => all), ...(figures.otherGroups ? [figures.otherGroups.all] : [])], figures.all));
    const state = checks.some(({ state }) => state === 'DIFFERS') ? 'DIFFERS' : checks.every(({ state }) => state === 'MATCH') ? 'MATCH' : 'NOT_CHECKED';
    return { state, checks };
}
