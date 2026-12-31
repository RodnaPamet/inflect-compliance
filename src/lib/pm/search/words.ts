/**
 * What counts as a word in the module's search (Islestone module A11b, 6.5b1):
 * a run of two or more letters or digits, in any script. A snippet looks for
 * the query's words this way, and a comment has to hold a few of them to be
 * worth finding by its meaning.
 *
 * Pure and client-safe.
 */
export function searchWords(text: string): string[] {
    return text.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 2);
}
