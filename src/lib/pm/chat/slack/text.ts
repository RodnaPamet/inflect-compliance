/**
 * A Slack message's text as plain text (Islestone module A38c; Islestone's
 * `src/lib/chat/slack/text.ts`, sub-phase 5.4a, same licensor; its owner
 * decision 706).
 *
 * Slack writes `<@U123>` for a person, `<#C123|general>` for a channel,
 * `<!here>` for everybody present, `<https://x|label>` for a link, and escapes
 * `&`, `<` and `>`. The words and the links are kept, people by the display
 * names the caller read; nothing else of the markup survives. The text is
 * untrusted: the item-text door sanitises it afterwards, and nothing here
 * mentions anybody. One pass over tokens of at most 2,000 characters, so a long
 * message cannot make it backtrack. Pure.
 */
const TOKEN = /<([^<>\n]{1,2000})>/g;
const PERSON = /^[UW][A-Z0-9]{2,30}$/;

/** The people a message names, in order, each once. */
export function mentionedSlackUserIds(text: string, max = 10): string[] {
    const ids = [...text.matchAll(TOKEN)].map((m) => m[1]).filter((inner) => inner.startsWith('@')).map((inner) => inner.slice(1).split('|')[0]);
    return [...new Set(ids.filter((id) => PERSON.test(id)))].slice(0, max);
}

function tokenWords(inner: string, names: ReadonlyMap<string, string>, unknownPerson: string): string {
    const bar = inner.indexOf('|');
    const head = bar < 0 ? inner : inner.slice(0, bar);
    const label = bar < 0 ? '' : inner.slice(bar + 1);
    if (head.startsWith('@')) return `@${names.get(head.slice(1)) ?? (label || unknownPerson)}`;
    if (head.startsWith('#')) return `#${label || head.slice(1)}`;
    if (head.startsWith('!')) {
        const special = head.slice(1).split('^')[0];
        if (special === 'subteam' || special === 'date') return label;
        return `@${special}`;
    }
    if (/^https?:/i.test(head) && label && label !== head) return `${label} (${head})`;
    return /^https?:/i.test(head) ? head : label || head;
}

/** The message's text with Slack's markup turned into words. */
export function slackTextToPlain(text: string, names: ReadonlyMap<string, string>, unknownPerson: string): string {
    return text
        .replace(TOKEN, (_whole, inner: string) => tokenWords(inner, names, unknownPerson))
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&');
}

/** A text's first line with words on it, as a title of at most `max` characters. */
export function firstLineOf(text: string, max: number): string {
    const line = text.split('\n').map((l) => l.trim()).find((l) => l.length > 0) ?? '';
    return Array.from(line).slice(0, max).join('');
}
