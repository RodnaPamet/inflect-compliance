/**
 * THE NOTES VAULT'S RULES: the limits of an import, what a note's path may be,
 * and how a Markdown note becomes the text a search reads.
 *
 * Pure and client-safe: the page that opens the archive in the browser and the
 * server that stores the notes apply the same rules. The server applies them
 * again to whatever it is sent, and only `services/note-screening.ts` decides
 * whether a note is stored.
 */
import { stripInvisible } from '@/lib/text/invisible-chars';

/** The most notes one vault holds. */
export const NOTES_VAULT_MAX_NOTES = 1000;
/** The largest note, in UTF-8 bytes: the file as it is sent, and its text after cleaning. */
export const NOTE_MAX_BYTES = 100 * 1024;
/** The most text one vault holds, in UTF-8 bytes. */
export const NOTES_VAULT_MAX_BYTES = 5 * 1024 * 1024;
/** Notes sent in one request. */
export const NOTES_PER_BATCH = 25;
/**
 * The largest batch request, in bytes. JSON writes a quote, a backslash and a
 * line end as two characters, so a full batch can be twice its text; the rest is
 * for the paths.
 */
export const NOTES_BATCH_MAX_REQUEST_BYTES = 2 * NOTES_PER_BATCH * NOTE_MAX_BYTES + 64 * 1024;
/** Folders an administrator may choose. */
export const NOTES_VAULT_MAX_FOLDERS = 200;
/** The longest path of a note or a folder, in characters. */
export const NOTE_PATH_MAX_CHARS = 400;

/** Why a note is not stored. A code, never the rule or the wording that caught it. */
export const NOTE_REFUSALS = [
    /** Not a `.md` file. */
    'NOT_MARKDOWN',
    /** A path that could name something outside the vault, a hidden folder, or a name nobody can read. */
    'PATH_NOT_ALLOWED',
    /** Not inside a chosen folder. */
    'OUTSIDE_FOLDERS',
    'TOO_LARGE',
    /** No letter or digit left after cleaning. */
    'EMPTY',
    /** The name or the text reads as an order to an AI model. */
    'LOOKS_LIKE_ATTACK',
    /** The name or the text holds something shaped like a password or a key. */
    'LOOKS_LIKE_SECRET',
    /** The vault holds as many notes, or as much text, as it may. */
    'VAULT_FULL',
] as const;
export type NoteRefusal = (typeof NOTE_REFUSALS)[number];

/** The joiner and the colour mark an emoji is written with; anywhere else they are hidden characters. */
const INSIDE_AN_EMOJI = /(?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F])\u200D(?=\p{Extended_Pictographic})|(?<=\p{Emoji})\uFE0F/gu;
/** Control and format characters, what draws nothing, line separators, broken pairs, markup and the Windows separator. */
const NOT_IN_A_PATH = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}<>\\]/u;

/**
 * The one spelling of a note's or folder's path inside the vault, or null when
 * the path is not allowed. The root folder is `""` and is not asked here.
 */
export function normaliseNotePath(raw: string): string | null {
    // Before the Unicode form, whose cost can grow faster than the text.
    if (typeof raw !== 'string' || raw.length > NOTE_PATH_MAX_CHARS * 2) return null;
    const path = raw.normalize('NFC');
    if (path.length > NOTE_PATH_MAX_CHARS || /^[A-Za-z]:/.test(path)) return null;
    if (NOT_IN_A_PATH.test(path.replace(INSIDE_AN_EMOJI, ''))) return null;
    const allowed = path.split('/').every((segment) => segment.trim() !== '' && !segment.trimStart().startsWith('.'));
    return allowed ? path : null;
}

/** Whether a normalised path is inside one of the folders, by whole names: `Public2/x.md` is not inside `Public`. */
export function isInsideFolders(path: string, folders: readonly string[]): boolean {
    return folders.some((folder) => folder === '' || path.startsWith(`${folder}/`));
}

/** A note's folder and file name, without the extension every note has. */
export function noteTitle(path: string): string {
    return path.replace(/\.md$/i, '');
}

/** What the search index cuts into passages, and so what the guards read beside the stored text. */
export function noteSearchText(path: string, text: string): string {
    return `Note ${noteTitle(path)}\n\n${text}`;
}

/** The HTML tags taken out of the running text, by what stands in their place: a new line, a space, nothing. */
const TAGS_THAT_BREAK_A_LINE = 'blockquote|br|dd|details|div|dl|dt|h[1-6]|hr|li|ol|p|pre|summary|table|tbody|tfoot|thead|tr|ul';
const TAGS_THAT_SEPARATE = 'iframe|img|input|td|th';
const TAGS_THAT_ONLY_FORMAT = 'a|abbr|b|big|center|cite|code|del|em|font|i|ins|kbd|mark|q|s|samp|script|small|span|strike|strong|style|sub|sup|tt|u|var|wbr';
/**
 * An HTML tag written as one: a name from the lists above, and nothing but
 * `name=value` attributes and the few that stand alone. So `if a<b and c>d` and
 * a placeholder such as `<title>` or `<team name>` stay words. Bounded, so an
 * unclosed one is given up on.
 */
const HTML_TAG = new RegExp(
    `<\\/?(${TAGS_THAT_BREAK_A_LINE}|${TAGS_THAT_SEPARATE}|${TAGS_THAT_ONLY_FORMAT})` +
        '(?:\\s{1,50}(?:[\\w:-]{1,50}\\s{0,5}=\\s{0,5}(?:"[^"]{0,2000}"|\'[^\']{0,2000}\'|[^\\s"\'<>]{1,2000})' +
        '|(?:open|checked|disabled|hidden|controls|allowfullscreen|nowrap|autoplay|loop|muted))){0,30}\\s{0,50}\\/?>',
    'iy',
);
const BREAKS_A_LINE = new RegExp(`^(?:${TAGS_THAT_BREAK_A_LINE})$`, 'i');
const SEPARATES = new RegExp(`^(?:${TAGS_THAT_SEPARATE})$`, 'i');

const PLAIN_RUN = /[^`\\%<![\]\n]+/y;
const BLANK_LINE = /\n[ \t]*(?=\n)/y;
const FENCE_OPENS = /[ \t>]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*(`{3,}(?=[^`\n]*(?:\n|$))|~{3,})/y;
/** `<https://…>`, `<ivan@example.com>`, `<mailto:…>`. */
const AUTOLINK = /<(?:mailto:)?((?:[a-z][a-z0-9+.-]{0,30}:\/\/|tel:)[^\s<>]+|[^\s<>@:/]+@[^\s<>@]+)>/iy;
const EMBED = /!\[\[[^[\]\n]*\]\]/y;
/** The `[[` of a link, with the page and the bar when words follow them. A table writes the bar as `\|`. */
const WIKILINK_OPENS = /\[\[(?:[^[\]\n|]*\|(?!\]\]))?(?=[^[\]\n]*\]\])/y;
/** The `(address "title")` after a link's words. */
const DESTINATION = /\([ \t]{0,20}(?:<[^<>\n]*>|[^\s()<>]*(?:\([^\s()<>]*\)[^\s()<>]*)*)(?:[ \t]{1,20}(?:"[^"\n]{0,500}"|'[^'\n]{0,500}'))?[ \t]{0,20}\)/y;

/** Line endings as `\n`, no hidden or control characters, no broken pairs. */
function plainCharacters(text: string): string {
    return stripInvisible(text)
        .replace(/\r\n?|[\u0085\u2028\u2029]/g, '\n')
        .replace(/[\v\f]/g, ' ')
        .replace(/(?![\n\t])\p{Cc}/gu, '')
        .replace(/\p{Cs}/gu, '\uFFFD');
}

/** `value` without the quotes YAML may put round it. */
function unquoted(value: string): string {
    const v = value.trim();
    const quote = v[0];
    return v.length > 1 && (quote === '"' || quote === "'") && v.endsWith(quote) ? v.slice(1, -1).trim() : v;
}

/** The title and tags in the properties at the top of a note, and the note under them. */
function splitProperties(text: string): { title: string; tags: string; body: string } {
    const none = { title: '', tags: '', body: text };
    const lines = text.split('\n');
    if (lines[0].trimEnd() !== '---') return none;
    const end = lines.findIndex((line, i) => i > 0 && /^(?:---|\.\.\.)$/.test(line.trimEnd()));
    if (end === -1) return none;
    const properties = lines.slice(1, end);
    // Two rules with prose between them are not properties, and the prose is kept.
    if (!properties.every((line) => line.trim() === '' || /^(?:[ \t]|-[ \t]|-$|#|["']?[^\s:"'][^:]{0,200}:(?:\s|$))/.test(line))) return none;

    const values = (name: RegExp): string[] => {
        const at = properties.findIndex((line) => name.test(line));
        if (at === -1) return [];
        const own = properties[at].slice(properties[at].indexOf(':') + 1).trim();
        const under: string[] = [];
        for (let i = at + 1; i < properties.length && /^(?:[ \t]|-(?:[ \t]|$)|$)/.test(properties[i]); i++) {
            under.push(properties[i].replace(/^[ \t]*(?:-(?=[ \t]|$))?/, ''));
        }
        return [/^[|>][+-]?\d?$/.test(own) ? '' : own, ...under].map(unquoted).filter((v) => v !== '');
    };
    const tags = values(/^["']?tags?["']?:/i)
        .flatMap((v) => v.replace(/^\[|\]$/g, '').split(','))
        .map(unquoted)
        .filter((v) => v !== '');
    return { title: values(/^["']?title["']?:/i).join(' '), tags: tags.join(', '), body: lines.slice(end + 1).join('\n') };
}

/** Where each run of backticks starts, by its length, for finding the one that closes a code span. */
function backtickRuns(text: string): Map<number, number[]> {
    const runs = new Map<number, number[]>();
    for (const m of text.matchAll(/`+/g)) {
        const at = runs.get(m[0].length);
        if (at) at.push(m.index);
        else runs.set(m[0].length, [m.index]);
    }
    return runs;
}

/**
 * Markdown with what is not text taken out. One pass from left to right: every
 * search either moves the position on or is remembered as having found nothing,
 * so hostile text costs no more than ordinary text.
 */
function withoutMarkup(text: string): string {
    const out: string[] = [];
    /** Open `[`: where it stands in `out`, and whether it opens an image. */
    let open: { at: number; image: boolean }[] = [];
    const runs = backtickRuns(text);
    const runsPassed = new Map<number, number>();
    const notFound = new Set<string>();
    let wikilinkEnds = -1;
    let i = 0;

    const match = (re: RegExp): RegExpExecArray | null => {
        re.lastIndex = i;
        return re.exec(text);
    };
    /** The position after the next `mark` from `from`, or -1. */
    const after = (mark: string, from: number): number => {
        if (notFound.has(mark)) return -1;
        const at = text.indexOf(mark, from);
        if (at === -1) notFound.add(mark);
        return at === -1 ? -1 : at + mark.length;
    };
    const closingRun = (length: number, from: number): number => {
        const starts = runs.get(length) ?? [];
        let n = runsPassed.get(length) ?? 0;
        while (n < starts.length && starts[n] < from) n++;
        runsPassed.set(length, n);
        return n < starts.length ? starts[n] : -1;
    };
    const keep = (end: number): void => {
        out.push(text.slice(i, end));
        i = end;
    };

    while (i < text.length) {
        if (i === 0 || text[i - 1] === '\n') {
            const fence = match(FENCE_OPENS);
            if (fence) {
                // Kept whole, as written, to the fence that closes it or to the end.
                const closes = new RegExp(`\\n[ \\t>]*${fence[1][0]}{${fence[1].length},}[ \\t]*(?=\\n|$)`, 'g');
                closes.lastIndex = i;
                const end = closes.exec(text);
                keep(end ? end.index + end[0].length : text.length);
                open = [];
                continue;
            }
        }
        const plain = match(PLAIN_RUN);
        if (plain) {
            keep(i + plain[0].length);
            continue;
        }
        switch (text[i]) {
            case '\n':
                // A link's words never run past a blank line.
                if (match(BLANK_LINE)) open = [];
                keep(i + 1);
                continue;
            case '\\':
                // The character after it is only that character.
                keep(text[i + 1] === '\n' ? i + 1 : Math.min(i + 2, text.length));
                continue;
            case '`': {
                let end = i;
                while (text[end] === '`') end++;
                const close = closingRun(end - i, end);
                const inOneParagraph = close !== -1 && !text.slice(end, close).includes('\n\n');
                keep(inOneParagraph ? close + (end - i) : end);
                continue;
            }
            case '%': {
                const end = text[i + 1] === '%' ? after('%%', i + 2) : -1;
                if (end === -1) keep(i + 1);
                else i = end;
                continue;
            }
            case '<': {
                const end = text.startsWith('<!--', i) ? after('-->', i + 4) : -1;
                if (end !== -1) {
                    i = end;
                    continue;
                }
                const address = match(AUTOLINK);
                if (address) {
                    // `Ivan<ivan@example.com>`: a space, or the name becomes part of the address.
                    const joined = i > 0 && /\S/.test(text[i - 1]) && !/[([{"'<>|]/.test(text[i - 1]);
                    out.push(joined ? ` ${address[1]}` : address[1]);
                    i += address[0].length;
                    continue;
                }
                const tag = match(HTML_TAG);
                if (!tag) {
                    keep(i + 1);
                    continue;
                }
                const name = tag[1].toLowerCase();
                i += tag[0].length;
                if ((name === 'script' || name === 'style') && tag[0][1] !== '/') {
                    const mark = `</${name}>`;
                    const codeEnds = after(mark, i);
                    if (codeEnds !== -1) i = codeEnds;
                }
                out.push(BREAKS_A_LINE.test(name) ? '\n' : SEPARATES.test(name) ? ' ' : '');
                continue;
            }
            case '!': {
                const embed = match(EMBED);
                if (embed) i += embed[0].length;
                else if (text[i + 1] === '[') {
                    open.push({ at: out.length, image: true });
                    out.push('![');
                    i += 2;
                } else keep(i + 1);
                continue;
            }
            case '[': {
                const link = match(WIKILINK_OPENS);
                if (link) {
                    i += link[0].length;
                    wikilinkEnds = text.indexOf(']]', i);
                    continue;
                }
                open.push({ at: out.length, image: false });
                keep(i + 1);
                continue;
            }
            default: {
                // `]`
                if (i === wikilinkEnds) {
                    i += 2;
                    continue;
                }
                const from = open.pop();
                i += 1;
                const destination = from && text[i] === '(' ? match(DESTINATION) : null;
                if (!from || !destination) {
                    out.push(']');
                    continue;
                }
                i += destination[0].length;
                if (from.image) out.length = from.at;
                else out[from.at] = '';
            }
        }
    }
    return out.join('');
}

/**
 * The text of a Markdown note: its title and tags as plain lines, then the note
 * with comments, embeds, images and HTML tags out, and links as their words.
 * Code stays as written. A `<` that opens no known tag stays too, so the result
 * is NOT free of markup: `services/note-screening.ts` makes it so, and scans it.
 */
export function cleanNoteText(markdown: string): string {
    const { title, tags, body } = splitProperties(plainCharacters(markdown));
    const parts = [withoutMarkup(title), withoutMarkup(tags && `Tags: ${tags}`), withoutMarkup(body)];
    return parts
        .join('\n\n')
        .split('\n')
        .map((line) => line.trimEnd())
        .join('\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}
