/**
 * The PM module's mention token grammar (Islestone; module map, F2): the one
 * spelling of a person mention in plain text, `<@userId>`, and the cap on how
 * many people one text may mention. A mention in an item-text document is a
 * `personMention { id }` node; the token is its plain-text projection
 * (`itemTextPlainText`), which the search text strips, so a mention never
 * becomes a lexeme. A12 brings the rest of Islestone's grammar
 * (`parseMentionIds`, `mentionIdsOf`, keys in text) beside it.
 *
 * Pure and client-safe. Copied from Islestone (`src/app-layer/domain/mention.ts`,
 * its first part), same licensor.
 */

/** At most this many people are mentioned by one text; later tokens are text. */
export const MAX_MENTIONS_PER_TEXT = 20;

/** What a user id in a token may be: a cuid, or a test fixture's id. */
export const MENTION_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The token for a person. */
export function mentionToken(userId: string): string {
    if (!MENTION_ID.test(userId)) throw new Error('mentionToken: not a user id');
    return `<@${userId}>`;
}
