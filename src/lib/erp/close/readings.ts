/**
 * How a source or a step of a close answers, and what a new answer does to
 * its line of the checklist (Inflect Business P18.2). Pure.
 *
 * @module lib/erp/close/readings
 */
import { contentHashOf } from '@/lib/erp/vat/hash';
import { figureMatches, type CloseBlocker, type CloseFigure, type CloseSourceReading } from './contract';
import type { ErpCloseItemCode, ErpCloseItemStatus } from './codes';

/** A source's reading, or a step's: the same answer to the same questions. */
export type CloseItemReading = Omit<CloseSourceReading, 'code'> & { readonly code: ErpCloseItemCode };

/** At most this many references are named beside a blocker's count. */
export const CLOSE_BLOCKER_REFS = 20;

export function closeFigure(figure: string, currency: string, ledgerMinor: bigint, sourceMinor: bigint, accountCode?: string): CloseFigure {
    return {
        figure, ...(accountCode ? { accountCode } : {}), currency,
        ledgerMinor: ledgerMinor.toString(), sourceMinor: sourceMinor.toString(), differenceMinor: (ledgerMinor - sourceMinor).toString(),
    };
}

/** The same figure without its amounts, still saying whether it matches. */
export function withholdFigure(f: CloseFigure): CloseFigure {
    return { ...f, ledgerMinor: null, sourceMinor: null, differenceMinor: null, withheld: 'TOO_FEW_PEOPLE', matches: figureMatches(f) };
}

/** One blocker per named record up to a limit, each carrying how many there are. */
export function blockersOf(code: string, refs: ReadonlyArray<string | null>, total = refs.length): CloseBlocker[] {
    if (total === 0) return [];
    const named = refs.slice(0, CLOSE_BLOCKER_REFS).filter((r): r is string => !!r);
    if (named.length === 0) return [{ code, count: total }];
    return named.map((ref) => ({ code, ref, count: total }));
}

/**
 * The reading of everything a source read. `facts` is what the figures were
 * made from: two readings with one watermark read the same things.
 */
export function closeReading<C extends ErpCloseItemCode>(
    code: C, applies: boolean, figures: readonly CloseFigure[], blockers: readonly CloseBlocker[], facts: unknown,
): Omit<CloseSourceReading, 'code'> & { readonly code: C } {
    const agrees = applies && blockers.length === 0 && figures.every(figureMatches);
    return { code, applies, agrees, watermark: contentHashOf({ code, applies, figures, blockers, facts }), figures, blockers };
}

/**
 * The status a line has once its source is read again. A signature holds only
 * for the watermark it names; a stale line stays stale until a person signs
 * it again, even when the source moves back.
 */
export function nextItemStatus(
    item: { readonly itemStatus: ErpCloseItemStatus; readonly signedWatermark: string | null },
    reading: { readonly applies: boolean; readonly watermark: string },
): ErpCloseItemStatus {
    if (!reading.applies) return 'NOT_APPLICABLE';
    if (item.itemStatus === 'NOT_APPLICABLE') return item.signedWatermark ? 'STALE' : 'OPEN';
    if (item.itemStatus === 'SIGNED' && item.signedWatermark !== reading.watermark) return 'STALE';
    return item.itemStatus;
}

const BALANCE = /^-?(?:0|[1-9]\d{0,12})(?:\.\d{1,2})?$/;

/** An outside balance as signed minor units; a balance may exceed what one journal holds. */
export function parseBalanceMinor(text: unknown): bigint | null {
    if (typeof text !== 'string' || !BALANCE.test(text)) return null;
    const negative = text.startsWith('-');
    const [whole, frac = ''] = (negative ? text.slice(1) : text).split('.');
    const minor = BigInt(whole) * BigInt(100) + BigInt((frac + '00').slice(0, 2));
    return negative ? -minor : minor;
}
