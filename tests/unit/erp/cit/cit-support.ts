/** A year's inputs in whole units, for the corporate tax unit tests (P19). */
import type { CitComputation, CitFacts } from '@/lib/erp/cit/contract';
import { computeCit, type CitInput } from '@/lib/erp/cit/compute';
import { citRulesetFor, type CitRuleset } from '@/lib/erp/cit/ruleset';

export const cents = (units: number): bigint => BigInt(Math.round(units * 100));
export const text = (units: number): string => cents(units).toString();

export const FACTS: CitFacts = {
    activity: 'ACTIVE', lossElection: null, advanceRegime: 'NONE', advancesDetermined: null, overpaidUse: null, donations: null, interest: null, nextYear: null,
};

export function rulesOf(year: number): CitRuleset {
    const found = citRulesetFor(year);
    if (!found) throw new Error(`No rules for ${year}`);
    return found;
}

export interface YearInUnits {
    readonly year?: number;
    readonly ruleset?: CitRuleset;
    readonly income?: number;
    readonly expense?: number;
    readonly result?: number;
    readonly financial?: number;
    readonly resultMoved?: boolean;
    readonly assets?: ReadonlyArray<readonly [CitInput['assets'][number]['code'], number]>;
    readonly stated?: ReadonlyArray<readonly [string, number]>;
    readonly losses?: ReadonlyArray<readonly [year: number, amount: number, used: number]>;
    readonly advances?: ReadonlyArray<readonly [month: string, amount: number]>;
    readonly expenses?: ReadonlyArray<readonly [kind: string, spent: number, less: number]>;
    readonly facts?: Partial<CitFacts> | null;
}

/** `result` is the accounting result; income and expense are filled so that it comes out. */
export function compute(y: YearInUnits): CitComputation {
    const taxYear = y.year ?? 2026;
    const income = y.income ?? 500_000;
    const expense = y.expense ?? income - (y.result ?? 0);
    return computeCit({
        ruleset: y.ruleset ?? rulesOf(taxYear), taxYear, incomeMinor: cents(income), netSalesMinor: cents(income), expenseMinor: cents(expense),
        resultMoved: y.resultMoved ?? true, financialExpenseMinor: cents(y.financial ?? 0),
        assets: (y.assets ?? []).map(([code, amount]) => ({ code, about: code, amountMinor: cents(amount) })),
        adjustments: (y.stated ?? []).map(([code, amount], i) => ({ id: `entry-${i}`, code, amountMinor: cents(amount) })),
        losses: (y.losses ?? []).map(([year, amount, used]) => ({ year, amountMinor: cents(amount), usedMinor: cents(used) })),
        advances: (y.advances ?? []).map(([code, amount], i) => ({ id: `advance-${i}`, code, amountMinor: cents(amount) })),
        expenseBases: (y.expenses ?? []).map(([kind, spent, less], i) => ({ id: `expense-${i}`, kind, amountMinor: cents(spent), lessMinor: cents(less) })),
        facts: y.facts === null ? null : { ...FACTS, ...y.facts },
    });
}

/** The amounts of the rows named, in minor text; a row the schedule does not hold is `undefined`. */
export function rowsOf(c: CitComputation, ...codes: string[]): Record<string, string | undefined> {
    return Object.fromEntries(codes.map((code) => [code, c.rows.find((r) => r.code === code)?.amountMinor]));
}

export const codesOf = (c: Pick<CitComputation, 'findings'>): string[] => c.findings.map((f) => (f.subject ? `${f.code}:${f.subject}` : f.code));
