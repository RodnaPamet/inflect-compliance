/**
 * Which system writes a warehouse's stock at a moment (Inflect Business
 * P25.1a; decision U15). Pure.
 *
 * Exactly one system writes a warehouse's stock at any time: ERP, or an
 * external one whose figures ERP does not own. A window holds from
 * `validFrom` up to and not including `validTo`, so the instant one ends is
 * the instant the next may begin, and no moment has two writers. A moment no
 * window covers has NO writer, never ERP by default.
 */

export interface StockAuthorityWindow {
    writer: 'ERP' | 'EXTERNAL';
    validFrom: Date;
    validTo: Date | null;
}

/** The window covering `at`, or null where none does. */
export function stockAuthorityAt<W extends StockAuthorityWindow>(windows: readonly W[], at: Date): W | null {
    const time = at.getTime();
    return windows.find((w) => w.validFrom.getTime() <= time && (w.validTo === null || time < w.validTo.getTime())) ?? null;
}

/** Whether ERP writes the stock at `at`. */
export function erpWritesStockAt(windows: readonly StockAuthorityWindow[], at: Date): boolean {
    return stockAuthorityAt(windows, at)?.writer === 'ERP';
}
