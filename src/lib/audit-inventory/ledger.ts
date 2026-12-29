/**
 * THE STOCK LIST AGAINST THE ACCOUNTS (Infleqt Audit 7a): the total of a stock
 * list, or of several of one day, beside the balance of the inventory accounts in
 * the client's trial balance.
 *
 * The difference is the lists less the accounts, whole, with its sign. It is
 * never hidden and stops nothing. Whether the two agree is judged to the cent:
 * a line's value has up to 6 decimals and an account has 2.
 *
 * Pure.
 */
import { fromMillionths, toMillionths } from '@/lib/audit-datasets/kinds';
import { parseDecimal, type DecimalRefusal } from '@/lib/tabular/values';

/** One balance for a client that gives a list per warehouse. */
export const LEDGER_LISTS_MAX = 20;
/** Records of one audit, corrections included. */
export const LEDGER_BALANCES_PER_AUDIT = 200;
export const LEDGER_NOTE_MAX = 1_000;
export const LEDGER_TEXT_MAX = 200;

/**
 * A balance as a person types it: `2 512 000,00`, `2.512.000,00`, `2,512,000.00`.
 * `1,234` may be either in a file; money has no third decimal, so here it is
 * thousands. The page shows what was understood.
 */
export function readBalance(typed: string): { ok: true; value: string } | { ok: false; reason: DecimalRefusal } {
    let read = parseDecimal(typed, { maxDecimals: 2 });
    if (!read.ok && read.reason === 'AMBIGUOUS_GROUPING') read = parseDecimal(typed.replace(/[.,]/, ''), { maxDecimals: 2 });
    return read.ok ? { ok: true, value: read.value } : read;
}

export const sumOf = (amounts: readonly string[]) => fromMillionths(amounts.reduce((sum, amount) => sum + toMillionths(amount), BigInt(0)));

/** The lists less the accounts. Below zero, the accounts show more. */
export const differenceOf = (listTotals: readonly string[], balance: string) => fromMillionths(toMillionths(sumOf(listTotals)) - toMillionths(balance));

const CENT = BigInt(10_000);

/** An amount to the cent, half away from zero, in whole cents. */
function cents(amount: string): bigint {
    const of = toMillionths(amount);
    const half = CENT / BigInt(2);
    return (of < BigInt(0) ? of - half : of + half) / CENT;
}

/** `WHOLE`: to the last decimal. `TO_THE_CENT`: only the rounding differs. Null: they differ. */
export type Agreement = 'WHOLE' | 'TO_THE_CENT' | null;
export function agreementOf(listTotal: string, balance: string): Agreement {
    if (toMillionths(listTotal) === toMillionths(balance)) return 'WHOLE';
    return cents(listTotal) === cents(balance) ? 'TO_THE_CENT' : null;
}

export type ListsNotAgreed =
    /** The same list twice, imported again after its rows were removed: its total would be added twice. */
    | 'LIST_TWICE'
    /** Not one day, or not one currency. */
    | 'LISTS_DIFFER'
    | 'STOCK_VALUE_MISSING';

/** Why these lists cannot stand against one balance. */
export function whyNotOneBalance(lists: ReadonlyArray<{ day: string; currency: string | null; total: string | null; contentHash: string | null }>): ListsNotAgreed | null {
    if (new Set(lists.map(({ contentHash }) => contentHash)).size < lists.length) return 'LIST_TWICE';
    if (lists.some(({ total, currency }) => total === null || currency === null)) return 'STOCK_VALUE_MISSING';
    return new Set(lists.map(({ day, currency }) => `${day} ${currency}`)).size > 1 ? 'LISTS_DIFFER' : null;
}

/** The record that counts for a list: the newest that names it, by its hash, so the same file imported again keeps it. `balances` come newest first. */
export function balanceOf<T extends { lists: ReadonlyArray<{ contentHash: string }> }>(list: { contentHash: string | null }, balances: readonly T[]): T | null {
    return balances.find(({ lists }) => lists.some(({ contentHash }) => contentHash === list.contentHash)) ?? null;
}
