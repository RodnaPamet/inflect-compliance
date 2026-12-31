/**
 * A text to be found AS IT IS WRITTEN.
 *
 * Prisma sends `contains`, `startsWith` and `endsWith` as `LIKE` / `ILIKE`, and
 * a case-insensitive `equals` or `not` as `ILIKE` too, and escapes nothing. So
 * `%` stands for any text, `_` for any one character and `\` for "the next one
 * as it is": `100%` also found "1000 done", and `john_doe@…` was also
 * `johnXdoe@…`. The value is a bound parameter, so nothing could be injected;
 * the rows were simply not the ones asked for.
 *
 * Whatever is not a constant of the code goes through `escapeLike`
 * (`local/like-text-is-escaped` holds it). A case-insensitive `in` is compared
 * with `LOWER(…)` and needs none: escaping there would miss.
 *
 * Pure, so a client module may import it.
 */

/** `\`, `%` and `_` as themselves, in a `LIKE` pattern (the default escape character is `\`). */
export function escapeLike(text: string): string {
    return text.replace(/[\\%_]/g, (sign) => `\\${sign}`);
}

/** `%text%` for raw SQL, with the signs of the text itself taken literally. */
export function containsPattern(text: string): string {
    return `%${escapeLike(text)}%`;
}
