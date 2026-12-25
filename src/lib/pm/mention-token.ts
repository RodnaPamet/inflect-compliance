/**
 * The PM module's mention token grammar (Islestone; module map, F2): the one
 * spelling of a person mention in plain text, `<@userId>`, and the cap on how
 * many people one text may mention. A mention in an item-text document is a
 * `personMention { id }` node; the token is its plain-text projection
 * (`itemTextPlainText`), which the search text strips, so a mention never
 * becomes a lexeme. An agent named in a comment (6.3d) is an
 * `agentMention { id }` node, whose token is `<@agent:agentId>`. A2b added
 * `mentionTarget` and `mentionIdsOf`; the keys a text names are
 * `./keys-in-text.ts` (A12d).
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

/** A token's inner text as a person's id, or `null` (an agent's `agent:…` and anything malformed). */
export function mentionTarget(inner: string): string | null {
    if (inner.includes(':')) return null;
    return MENTION_ID.test(inner) ? inner : null;
}

const AGENT = 'agent:';

/** The token for an agent. The colon, which no user id holds, keeps it from ever naming a person. */
export function agentMentionToken(agentId: string): string {
    if (!MENTION_ID.test(agentId)) throw new Error('agentMentionToken: not an agent id');
    return `<@${AGENT}${agentId}>`;
}

/** A token's inner text as an agent's id, or `null`. */
export function agentMentionTarget(inner: string): string | null {
    return inner.startsWith(AGENT) ? mentionTarget(inner.slice(AGENT.length)) : null;
}

type MentioningDocument = { content?: readonly unknown[] } | null | undefined;

/** Whom a document's nodes of one kind name, in order, each once, at most `MAX_MENTIONS_PER_TEXT`. */
function idsNamedBy(type: 'personMention' | 'agentMention', document: MentioningDocument): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    const walk = (node: unknown): void => {
        if (out.length >= MAX_MENTIONS_PER_TEXT || !node || typeof node !== 'object') return;
        const n = node as { type?: unknown; attrs?: { id?: unknown }; content?: unknown };
        if (n.type === type && typeof n.attrs?.id === 'string') {
            const id = mentionTarget(n.attrs.id);
            if (id && !seen.has(id)) {
                seen.add(id);
                out.push(id);
            }
        }
        if (Array.isArray(n.content)) for (const child of n.content) walk(child);
    };
    walk(document);
    return out;
}

/** The people a document's `personMention` nodes name. */
export const mentionIdsOf = (document: MentioningDocument): string[] => idsNamedBy('personMention', document);

/** The agents a document's `agentMention` nodes name (6.3d). */
export const agentIdsOf = (document: MentioningDocument): string[] => idsNamedBy('agentMention', document);
