/**
 * The taxes on expenses of a year (чл. 204 to 217 ЗКПО; Inflect Business
 * P35.2). Pure. They are declared in the same yearly return, on their own
 * part, and paid by the same day. The expense stays recognised: nothing here
 * moves a row of part V, and the tax itself is booked as the year's expense.
 *
 * What a person states is the yearly sum of a kind. Which invoice was for
 * representation and which for advertising is their reading of the documents.
 */
import { divideHalfUp } from './advances';
import type { CitExpenseTaxes } from './contract';
import type { CitRuleset } from './ruleset';

const ZERO = BigInt(0);

/** In the order of the return's part VIII: чл. 204, ал. 1, т. 1, т. 2 and т. 4. */
export const CIT_EXPENSE_KINDS = ['REPRESENTATION', 'SOCIAL_IN_KIND', 'PRIVATE_USE'] as const;
export type CitExpenseKind = (typeof CIT_EXPENSE_KINDS)[number];
export const isCitExpenseKind = (code: string): code is CitExpenseKind => (CIT_EXPENSE_KINDS as readonly string[]).includes(code);

export interface CitExpenseBase {
    readonly id: string;
    readonly kind: string;
    readonly amountMinor: bigint;
    /** Income of the same kind, such as what staff paid towards it, or the part the law leaves out. */
    readonly lessMinor: bigint;
}

export function expenseTaxes(ruleset: CitRuleset, bases: readonly CitExpenseBase[]): CitExpenseTaxes {
    const lines = CIT_EXPENSE_KINDS.flatMap((kind) => {
        const own = bases.filter((b) => b.kind === kind);
        if (own.length === 0) return [];
        const sum = (of: (b: CitExpenseBase) => bigint) => own.reduce((s, b) => s + of(b), ZERO);
        const [spent, less] = [sum((b) => b.amountMinor), sum((b) => b.lessMinor)];
        const base = spent > less ? spent - less : ZERO;
        const rateBp = ruleset.expenseTaxes[kind];
        return [{
            kind, article: ARTICLES[kind], spentMinor: spent.toString(), lessMinor: less.toString(), baseMinor: base.toString(), rateBp,
            taxMinor: divideHalfUp(base * BigInt(rateBp), BigInt(10_000)).toString(), entryIds: own.map((b) => b.id),
        }];
    });
    return { lines, totalMinor: lines.reduce((s, l) => s + BigInt(l.taxMinor), ZERO).toString() };
}

const ARTICLES: Readonly<Record<CitExpenseKind, string>> = {
    REPRESENTATION: 'чл. 204, ал. 1, т. 1', SOCIAL_IN_KIND: 'чл. 204, ал. 1, т. 2', PRIVATE_USE: 'чл. 204, ал. 1, т. 4',
};
