/**
 * The figures a provisional close freezes (Inflect Business P18.2): the trial
 * balance, every source's reading and the result before tax. The hash is of
 * the canonical content, so the same ledger and sources always give the same
 * one, and the lock compares it with what they say then. Pure.
 *
 * @module lib/erp/close/snapshot
 */
import { contentHashOf } from '@/lib/erp/vat/hash';
import { ERP_PROVISIONAL_CLOSE_CONTRACT, type CloseSourceReading } from './contract';

/** An account's posted total to the month's end; minor units as text. */
export interface FrozenBalance {
    readonly accountCode: string;
    readonly currency: string;
    readonly statementLine: string | null;
    readonly debitMinor: string;
    readonly creditMinor: string;
}

export interface FrozenClose {
    readonly contract: typeof ERP_PROVISIONAL_CLOSE_CONTRACT;
    readonly bookId: string;
    readonly periodCode: string;
    readonly currency: string;
    readonly trialBalance: readonly FrozenBalance[];
    readonly sources: readonly CloseSourceReading[];
    /** The sources that did not agree when it was frozen. */
    readonly unresolved: readonly string[];
    /** The year's income less expense to the month's end, before corporate tax and the closing transfer; a profit is positive. */
    readonly resultBeforeTaxMinor: string;
}

export function freezeClose(input: Pick<FrozenClose, 'bookId' | 'periodCode' | 'currency' | 'trialBalance' | 'sources' | 'resultBeforeTaxMinor'>): { content: FrozenClose; hash: string } {
    const content: FrozenClose = {
        contract: ERP_PROVISIONAL_CLOSE_CONTRACT,
        bookId: input.bookId, periodCode: input.periodCode, currency: input.currency,
        trialBalance: [...input.trialBalance].sort((a, b) => order(`${a.currency}:${a.accountCode}`, `${b.currency}:${b.accountCode}`)),
        // A warning changes nothing about the figures.
        sources: input.sources.map(({ warnings: _warnings, ...source }) => source),
        unresolved: input.sources.filter((s) => s.applies && !s.agrees).map((s) => s.code),
        resultBeforeTaxMinor: input.resultBeforeTaxMinor,
    };
    return { content, hash: contentHashOf(content) };
}

function order(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

export type CloseDifference =
    | { readonly kind: 'ACCOUNT'; readonly accountCode: string; readonly currency: string; readonly fromMinor: string; readonly toMinor: string }
    | { readonly kind: 'SOURCE'; readonly code: string; readonly fromAgrees: boolean; readonly toAgrees: boolean }
    | { readonly kind: 'RESULT_BEFORE_TAX'; readonly fromMinor: string; readonly toMinor: string };

/** What changed between two frozen closes of the same month. */
export function closeDifferences(before: FrozenClose, after: FrozenClose): CloseDifference[] {
    const out: CloseDifference[] = [];
    const key = (b: FrozenBalance) => `${b.currency}:${b.accountCode}`;
    const was = new Map(before.trialBalance.map((b) => [key(b), b]));
    const is = new Map(after.trialBalance.map((b) => [key(b), b]));
    const net = (b: FrozenBalance | undefined) => (b ? BigInt(b.debitMinor) - BigInt(b.creditMinor) : BigInt(0));
    for (const k of [...new Set([...was.keys(), ...is.keys()])].sort()) {
        const a = was.get(k);
        const b = is.get(k);
        if (a?.debitMinor === b?.debitMinor && a?.creditMinor === b?.creditMinor && a?.statementLine === b?.statementLine) continue;
        const of = (b ?? a) as FrozenBalance;
        out.push({ kind: 'ACCOUNT', accountCode: of.accountCode, currency: of.currency, fromMinor: net(a).toString(), toMinor: net(b).toString() });
    }
    const readBefore = new Map(before.sources.map((s) => [s.code, s]));
    for (const s of after.sources) {
        const p = readBefore.get(s.code);
        if (p?.watermark !== s.watermark) out.push({ kind: 'SOURCE', code: s.code, fromAgrees: p?.agrees ?? false, toAgrees: s.agrees });
    }
    if (before.resultBeforeTaxMinor !== after.resultBeforeTaxMinor) {
        out.push({ kind: 'RESULT_BEFORE_TAX', fromMinor: before.resultBeforeTaxMinor, toMinor: after.resultBeforeTaxMinor });
    }
    return out;
}
