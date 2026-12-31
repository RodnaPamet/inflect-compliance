/**
 * A person's text inside a `LIKE` or `ILIKE` pattern (#6918).
 *
 * In a pattern `%` stands for any text and `_` for any letter, and `\` takes the sign after
 * it as it is. Prisma writes `contains`, `startsWith`, `endsWith` and an insensitive `equals`
 * as such patterns and leaves the three signs as they are. So "100%" also found "1000 done",
 * and "Order_1" was taken for "Order 1". An insensitive `in` compares lowered texts instead,
 * and must not be escaped.
 *
 * `tests/guards/search-text-is-literal.test.ts` holds every `contains` and every insensitive
 * `equals` to this. Pure, and safe in a browser.
 */

/** The text with `%`, `_` and `\` standing for themselves (the backslash is PostgreSQL's own escape sign). */
export function escapeLike(text: string): string {
    return text.replace(/[\\%_]/g, (sign) => `\\${sign}`);
}

/** For a raw query, `%text%`: the text anywhere. */
export function containsPattern(text: string): string {
    return `%${escapeLike(text)}%`;
}

/** For a raw query, `text%`: the text at the start. */
export function prefixPattern(text: string): string {
    return `${escapeLike(text)}%`;
}
