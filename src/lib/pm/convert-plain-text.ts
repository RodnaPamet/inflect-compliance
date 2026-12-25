/**
 * The PM module's plain-text converter (Islestone module A2; Islestone's
 * `src/lib/pages/convert-plain-text.ts`, same licensor; its owner decisions
 * 370, 372 and 374).
 *
 * It turns plain text into an item-text document by its LINES only: the text
 * is sanitised (`sanitizePlainText`), line ends made `\n`, each line's
 * trailing whitespace trimmed, blank lines around the text dropped and a run
 * of blank lines one; then a blank line separates paragraphs and a single
 * newline is a hard break. Nothing else is read: `*`, `#`, `_` and backticks
 * stay the characters they were, and a work-item key stays text.
 *
 * A `<@userId>` token becomes a person mention node only where the caller's
 * allowance admits that person, at most `MAX_MENTIONS_PER_TEXT` people, and an
 * agent's `<@agent:agentId>` an agent mention only where the caller admits that
 * agent (the edit of a comment that asked it, 6.3d); every other token stays its
 * literal characters. The document always passes
 * `sanitizeItemTextDocument` under the converted text's caps, and is returned
 * as the validator stores it. Text with nothing in it converts to `null`.
 *
 * Pure (no I/O), server-side (it reads the sanitiser).
 */
import { InternalError } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';

import type { ItemTextDocument, ItemTextNode } from './item-text';
import { CONVERTED_ITEM_TEXT_LIMITS, NO_AGENTS, sanitizeItemTextDocument, type AgentAllowance } from './item-text-sanitize';
import { agentMentionTarget, MAX_MENTIONS_PER_TEXT, mentionTarget } from './mention-token';

/** Who a token may name: a predicate over user ids. */
export type MentionAllowance = (userId: string) => boolean;

/** No token names anybody (a machine's text). */
export const NO_MENTIONS: MentionAllowance = () => false;

/** Every valid token names its person (a person's own plain string). */
export const EVERY_TOKEN: MentionAllowance = () => true;

const TOKEN = /<@([^<>\s]{1,80})>/g;

/**
 * The converter's whitespace normalisation: `\r\n` and `\r` as `\n`, each
 * line's trailing whitespace trimmed, blank lines at either end dropped, and
 * a run of blank lines one blank line. Leading spaces on a line stay.
 */
export function normaliseItemPlainText(text: string): string {
    const lines = text.replace(/\r\n?/g, '\n').split('\n').map((line) => line.trimEnd());
    const out: string[] = [];
    for (const line of lines) {
        if (line === '' && (out.length === 0 || out[out.length - 1] === '')) continue;
        out.push(line);
    }
    while (out.length > 0 && out[out.length - 1] === '') out.pop();
    return out.join('\n');
}

/** One line's inline nodes: text, and the tokens the allowance admits as mentions. */
function lineNodes(line: string, mentions: MentionAllowance, agents: AgentAllowance, named: Set<string>): ItemTextNode[] {
    const out: ItemTextNode[] = [];
    let last = 0;
    let buffer = '';
    for (const m of line.matchAll(TOKEN)) {
        const at = m.index ?? 0;
        buffer += line.slice(last, at);
        last = at + m[0].length;
        const id = mentionTarget(m[1]!);
        const agentId = agentMentionTarget(m[1]!);
        const admitted = id !== null && mentions(id) && (named.has(id) || named.size < MAX_MENTIONS_PER_TEXT);
        if (!admitted && !(agentId !== null && agents(agentId))) {
            buffer += m[0];
            continue;
        }
        if (buffer) out.push({ type: 'text', text: buffer });
        buffer = '';
        if (admitted) named.add(id);
        out.push(admitted ? { type: 'personMention', attrs: { id } } : { type: 'agentMention', attrs: { id: agentId } });
    }
    buffer += line.slice(last);
    if (buffer) out.push({ type: 'text', text: buffer });
    return out;
}

/** Plain text as an item-text document, or `null` when nothing is left. */
export function plainTextToItemText(text: string | null | undefined, mentions: MentionAllowance = NO_MENTIONS, agents: AgentAllowance = NO_AGENTS): ItemTextDocument | null {
    if (!text) return null;
    const normalised = normaliseItemPlainText(sanitizePlainText(text));
    if (normalised.trim() === '') return null;
    const named = new Set<string>();
    const content: ItemTextNode[] = normalised.split(/\n{2,}/).map((paragraph) => {
        const inline: ItemTextNode[] = [];
        paragraph.split('\n').forEach((line, i) => {
            if (i > 0) inline.push({ type: 'hardBreak' });
            inline.push(...lineNodes(line, mentions, agents, named));
        });
        return inline.length > 0 ? { type: 'paragraph', content: inline } : { type: 'paragraph' };
    });
    const result = sanitizeItemTextDocument({ type: 'doc', content }, CONVERTED_ITEM_TEXT_LIMITS, agents);
    if (!result.ok) {
        // Unreachable for text: every node above is in the item-text set. Kept
        // loud, so a change to the set that breaks the converter fails its tests.
        throw new InternalError(`plainTextToItemText: the converted document was refused at ${result.refusal.path}: ${result.refusal.problem}`);
    }
    return result.document;
}
