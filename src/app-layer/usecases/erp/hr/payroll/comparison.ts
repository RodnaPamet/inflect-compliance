/** What changed between two payslips, or two months of them (Inflect Business P23). Pure. */
import type { PayslipFigures, PayslipTotals } from '@/lib/erp/payroll/types';
import { sumPayAmounts } from '@/lib/erp/payroll/delta';

export interface LineChange {
    readonly key: string;
    readonly section: string;
    readonly code: string;
    /** In cents; null where that month has no such line. */
    readonly nowMinor: number | null;
    readonly previousMinor: number | null;
}

export interface FiguresChange {
    readonly now: PayslipTotals | null;
    readonly previous: PayslipTotals | null;
    /** The steps that differ, in payslip order. */
    readonly lines: readonly LineChange[];
}

export function compareFigures(now: PayslipFigures | null, previous: PayslipFigures | null): FiguresChange {
    const before = new Map((previous?.lines ?? []).map((l) => [l.key, l]));
    const after = new Set((now?.lines ?? []).map((l) => l.key));
    const lines = [
        ...(now?.lines ?? []).map((l) => ({ key: l.key, section: l.section, code: l.code, nowMinor: l.amountMinor, previousMinor: before.get(l.key)?.amountMinor ?? null })),
        ...(previous?.lines ?? []).filter((l) => !after.has(l.key))
            .map((l) => ({ key: l.key, section: l.section, code: l.code, nowMinor: null, previousMinor: l.amountMinor })),
    ];
    return { now: now?.totals ?? null, previous: previous?.totals ?? null, lines: lines.filter((l) => l.nowMinor !== l.previousMinor) };
}

export const totalsOf = (all: readonly PayslipFigures[]): PayslipTotals => sumPayAmounts(all).totals;
