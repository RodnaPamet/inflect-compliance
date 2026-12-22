/**
 * Work-item keys in a text a PM module view shows (Islestone module A12d;
 * Islestone's `segmentKeys` in `src/app-layer/domain/mention.ts`, same
 * licensor; its owner decision 131): a key such as `WEB-12` links to its item
 * when the text is shown, and nothing is stored for it.
 *
 * Pure and client-safe.
 */
import { parseKey } from '@/app-layer/domain/pm/work-item-key';

/** A text node's display segments: plain text, or a work-item key to link. */
export type KeySegment = { kind: 'text'; text: string } | { kind: 'key'; key: string };

/** A key not inside a longer word, upper case. */
const KEY_SCAN = /(?<![A-Za-z0-9-])([A-Z][A-Z0-9]{1,9})-(\d{1,10})(?![A-Za-z0-9])/g;

/**
 * Split one text for display: plain text, and the keys whose prefix the
 * reader knows. A key with an unknown prefix stays the text it was; the
 * segments joined give the text back.
 */
export function segmentKeys(text: string, isKnownPrefix: (prefix: string) => boolean): KeySegment[] {
    const out: KeySegment[] = [];
    let last = 0;
    let buffer = '';
    for (const m of text.matchAll(KEY_SCAN)) {
        const at = m.index ?? 0;
        buffer += text.slice(last, at);
        last = at + m[0].length;
        const parsed = parseKey(m[0]);
        if (parsed && isKnownPrefix(parsed.prefix)) {
            if (buffer) out.push({ kind: 'text', text: buffer });
            buffer = '';
            out.push({ kind: 'key', key: m[0] });
        } else {
            buffer += m[0];
        }
    }
    buffer += text.slice(last);
    if (buffer) out.push({ kind: 'text', text: buffer });
    return out;
}
