/**
 * Stock quantities (Inflect Business P10.2): decimal text, up to twelve whole
 * digits and six decimals, as a quote line keeps its quantity. Compared and
 * summed exactly as integers of millionths (BigInt), never as floats, so ten
 * deliveries of 0.1 are one, and the database's numeric sums agree.
 */

export const STOCK_QUANTITY_DECIMALS = 6;
const SCALE = BigInt(10) ** BigInt(STOCK_QUANTITY_DECIMALS);
const QUANTITY = /^(\d{1,12})(?:\.(\d{1,6}))?$/;

/** A quantity in millionths, or null when the text is not one (negative, more than six decimals, too long, empty). */
export function parseStockQuantity(raw: unknown): bigint | null {
    if (typeof raw !== 'string') return null;
    const m = QUANTITY.exec(raw.trim());
    if (!m) return null;
    return BigInt(m[1]) * SCALE + BigInt((m[2] ?? '').padEnd(STOCK_QUANTITY_DECIMALS, '0'));
}

/** Millionths as decimal text with no trailing zeros: 9_000_000n → `"9"`, 1_500_000n → `"1.5"`, -500_000n → `"-0.5"`. */
export function formatStockQuantity(units: bigint): string {
    const negative = units < BigInt(0);
    const abs = negative ? -units : units;
    const whole = abs / SCALE;
    const fraction = (abs % SCALE).toString().padStart(STOCK_QUANTITY_DECIMALS, '0').replace(/0+$/, '');
    return `${negative ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`;
}

