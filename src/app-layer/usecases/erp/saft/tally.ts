/**
 * Running sums of a SAF-T build (Inflect Business P19). Kept between steps in
 * the packet's working state, so amounts are decimal text of minor units and
 * nothing here names anybody.
 */
import type { SaftSectionTotals } from '@/lib/erp/saft/write-monthly';

export interface Tally { entries: number; debit: string; credit: string }

export const tally = (): Tally => ({ entries: 0, debit: '0', credit: '0' });

export function addTo(t: Tally, entries: number, debitMinor: number | bigint, creditMinor: number | bigint): void {
    t.entries += entries;
    t.debit = (BigInt(t.debit) + BigInt(debitMinor)).toString();
    t.credit = (BigInt(t.credit) + BigInt(creditMinor)).toString();
}

export const totalsOf = (t: Tally): SaftSectionTotals => ({ entries: t.entries, debitMinor: BigInt(t.debit), creditMinor: BigInt(t.credit) });

export const bothOf = (a: Tally, b: Tally): Tally => ({
    entries: a.entries + b.entries, debit: (BigInt(a.debit) + BigInt(b.debit)).toString(), credit: (BigInt(a.credit) + BigInt(b.credit)).toString(),
});

/** One amount under a key, as text. */
export function addKey(sums: Record<string, string>, key: string, minor: number | bigint): void {
    sums[key] = (BigInt(sums[key] ?? '0') + BigInt(minor)).toString();
}
