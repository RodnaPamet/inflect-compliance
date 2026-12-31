/**
 * The arithmetic of the range panel's two boxes. A bound is stored in whole
 * units and may be shown in larger ones: with a scale of 100, a stored 550 is
 * shown and typed as 5.5.
 */

/** The bounds that were given, the smaller one first. */
export function normalizeRangeBounds(min?: number, max?: number): { min?: number; max?: number } {
    if (min !== undefined && max !== undefined) {
        return min <= max ? { min, max } : { min: max, max: min };
    }
    if (min !== undefined) return { min };
    return max !== undefined ? { max } : {};
}

/** A stored bound as the text of its box. */
export function storageToDraft(storage: number | undefined, displayScale: number): string {
    if (storage === undefined) return "";
    if (displayScale === 1) return String(Math.trunc(storage));
    // Through a number again, which drops the zeros at the end.
    return String(Number((storage / displayScale).toFixed(2)));
}

/** What may stay of a typed text: digits, and with a scale one decimal point. */
export function sanitizeNumericDraft(raw: string, displayScale: number): string {
    if (displayScale === 1) return raw.replace(/\D/g, "");
    const [whole = "", ...decimals] = raw.replace(/[^\d.]/g, "").split(".");
    return decimals.length > 0 ? `${whole}.${decimals.join("")}` : whole;
}

/**
 * The stored bound that a text stands for: undefined for an empty box, null
 * for a text that is no number.
 */
export function draftToStorage(
    draft: string,
    displayScale: number,
    parse?: (typed: string) => number,
): number | undefined | null {
    const text = draft.trim();
    if (text === "") return undefined;
    // Rounded, because 0.29 * 100 is 28.999999999999996 and a token is cut.
    const storage = parse ? parse(text) : Math.round(Number(text) * displayScale);
    return Number.isFinite(storage) ? storage : null;
}

/** The text one step further, never below zero. An empty box counts from zero. */
export function stepDraft(draft: string, step: number, displayScale: number): string {
    const from = Number(draft) || 0;
    return storageToDraft(Math.max(0, from + step) * displayScale, displayScale);
}
