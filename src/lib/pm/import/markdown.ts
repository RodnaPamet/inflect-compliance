/**
 * Linear's Markdown to item text (Islestone module A40a; Islestone's owner
 * decision 737, written for this product). In-house, line by line: what item text
 * holds is kept, the rest stays as its text. Pure and client-safe; never throws
 * on any input, and every scan is bounded, so no text can hold a worker.
 *
 *   paragraphs (a line's end kept as a break, as Linear shows it), headings
 *   (levels above 3 as 3), quotes, bullet and numbered lists with lists inside
 *   them, fenced code, rules, and in a line bold, italic, strike, code and links
 *   (a link only on an absolute `http`, `https` or `mailto` address,
 *   `importedLinkHref`); a task's box stays as written ("[x] done"); tables as
 *   one paragraph a row, cells joined by " | "; an image as "[image: name]" and a
 *   link to a file of the source's own as "[file: name]", since the file itself
 *   comes as an attachment. HTML is text like any other.
 *
 * The output is bounded as Jira's is (`import-text.ts`), and the import still
 * passes it through the module's sanitiser, which has the last word
 * (`tests/unit/pm/import-markdown.test.ts` holds that it always accepts it).
 */
import type { ItemTextDocument, ItemTextMark, ItemTextNode } from '@/lib/pm/item-text';

import { codeBlock, documentOf, IMPORT_TEXT_LIMITS, importedLinkHref, ImportTextBudget, orderedMarks, paragraph, textNode } from './import-text';

export interface MarkdownConversion {
    document: ItemTextDocument | null;
    /** Whether the budget cut anything. */
    cut: boolean;
}

/** The input read, at most: more than the 30,000 characters kept, since marks and addresses are not text. */
const MAX_INPUT = 200_000;
/** Marks inside marks, at most; deeper ones stay as written. */
const MAX_INLINE_DEPTH = 8;
/** A link's text and its address, at most. */
const MAX_LINK_TEXT = 1_000;
const MAX_LINK_HREF = 2_100;
/** Brackets inside a link's own, at most, so a row of open ones is not read again from each. */
const MAX_NESTED = 32;

type Marks = ReadonlyMap<string, ItemTextMark>;

// ─── In a line ─────────────────────────────────────────────────────────────

/** An address without the punctuation that ends the sentence it stands in. */
function withoutPunctuation(url: string): string {
    let end = url.length;
    while (end > 0 && `)]*_~.,;:!?'"`.includes(url[end - 1]!)) end--;
    return url.slice(0, end);
}

interface Bracketed {
    text: string;
    href: string;
    end: number;
}

/** `[text](address "title")` from its opening bracket, brackets inside the text balanced; null when it is not one. */
function bracketed(s: string, open: number): Bracketed | null {
    let depth = 0;
    let close = -1;
    const stop = Math.min(s.length, open + MAX_LINK_TEXT);
    for (let i = open; i < stop; i++) {
        const c = s[i];
        if (c === '\\') i++;
        else if (c === '[') {
            if (++depth > MAX_NESTED) return null;
        } else if (c === ']' && --depth === 0) {
            close = i;
            break;
        }
    }
    if (close < 0 || s[close + 1] !== '(') return null;
    let parens = 0;
    const last = Math.min(s.length, close + 1 + MAX_LINK_HREF);
    for (let i = close + 1; i < last; i++) {
        const c = s[i];
        if (c === '\\') i++;
        else if (c === '(') {
            if (++parens > MAX_NESTED) return null;
        } else if (c === ')' && --parens === 0) {
            const target = s.slice(close + 2, i).trim();
            const href = target.startsWith('<') ? target.slice(1).split('>')[0]! : (target.split(/\s/)[0] ?? '');
            return { text: s.slice(open + 1, close), href, end: i + 1 };
        }
    }
    return null;
}

const unescaped = (s: string) => s.replace(/\\([!-/:-@[-`{-~])/g, '$1');
const isWord = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}]/u.test(c);
const isSpace = (c: string | undefined) => c === undefined || /\s/.test(c);

/** Each mark by its delimiter, longest first. */
const DELIMITERS: ReadonlyArray<{ mark: ItemTextMark; text: string }> = [
    { mark: { type: 'bold' }, text: '**' },
    { mark: { type: 'bold' }, text: '__' },
    { mark: { type: 'strike' }, text: '~~' },
    { mark: { type: 'italic' }, text: '*' },
    { mark: { type: 'italic' }, text: '_' },
];

/** Where the delimiter opened before `from` closes: after a character that is no space, an underscore never inside a word. */
function closerOf(s: string, delimiter: string, from: number): number {
    const single = delimiter.length === 1;
    for (let i = s.indexOf(delimiter, from); i >= 0; i = s.indexOf(delimiter, i + 1)) {
        // A pair is not two single ones: `*a **b** c*` closes at its end.
        if (single && s[i + 1] === delimiter) {
            i++;
            continue;
        }
        if (i === from || isSpace(s[i - 1]) || s[i - 1] === '\\') continue;
        // `***both***`: the outer pair closes at the end of the run.
        while (!single && s[i + delimiter.length] === delimiter[0]) i++;
        if (delimiter[0] === '_' && isWord(s[i + delimiter.length])) continue;
        return i;
    }
    return -1;
}

/** Writes the inline content of one paragraph, its text gathered until a mark or a link ends it. */
class InlineWriter {
    readonly out: ItemTextNode[] = [];

    constructor(
        private readonly b: ImportTextBudget,
        private readonly isFile: (url: string) => boolean,
    ) {}

    private put(text: string, marks: Marks): void {
        text.split('\n').forEach((line, i) => {
            if (this.b.cut) return;
            if (i > 0 && this.b.line() && this.b.take(1, 20)) this.out.push({ type: 'hardBreak' });
            const node = textNode(line, orderedMarks(marks), this.b);
            if (node) this.out.push(node);
        });
    }

    private link(text: string, href: string, marks: Marks, depth: number): void {
        if (this.isFile(href)) {
            this.put(text.trim() && text !== href ? `[file: ${unescaped(text).trim()}]` : '[file]', marks);
            return;
        }
        const to = importedLinkHref(href);
        const inner: Marks = to ? new Map(marks).set('link', { type: 'link', attrs: { href: to } }) : marks;
        this.write(text.trim() ? text : href, inner, depth + 1);
        // An address that cannot be a link is not lost.
        if (!to && href && text !== href) this.put(` (${href})`, marks);
    }

    write(s: string, marks: Marks, depth = 0): void {
        const unclosed = new Set<string>();
        let from = 0;
        let i = 0;
        const flush = (to: number) => {
            if (to > from) this.put(unescaped(s.slice(from, to)), marks);
        };
        const skipTo = (end: number) => {
            from = end;
            i = end;
        };
        while (i < s.length && !this.b.cut) {
            const c = s[i]!;
            if (c === '\\') {
                i += 2;
                continue;
            }
            if (c === '`') {
                let run = 1;
                while (s[i + run] === '`') run++;
                const ticks = '`'.repeat(run);
                const end = unclosed.has(ticks) ? -1 : s.indexOf(ticks, i + run);
                if (end < 0) {
                    unclosed.add(ticks);
                    i += run;
                    continue;
                }
                flush(i);
                this.put(s.slice(i + run, end).replace(/\n/g, ' '), new Map(marks).set('code', { type: 'code' }));
                skipTo(end + run);
                continue;
            }
            const image = c === '!' && s[i + 1] === '[';
            const link = image || (c === '[' && !marks.has('link')) ? bracketed(s, image ? i + 1 : i) : null;
            if (link) {
                flush(i);
                const name = unescaped(link.text).replace(/\s+/g, ' ').trim();
                if (image) this.put(name ? `[image: ${name}]` : '[image]', marks);
                else this.link(link.text, link.href, marks, depth);
                skipTo(link.end);
                continue;
            }
            if ((c === 'h' || c === '<') && !marks.has('link') && !isWord(s[i - 1])) {
                const angled = c === '<';
                const url = /^https?:\/\/[^\s<>]+/.exec(s.slice(i + (angled ? 1 : 0), i + MAX_LINK_HREF))?.[0];
                if (url && (!angled || s[i + 1 + url.length] === '>')) {
                    const href = angled ? url : withoutPunctuation(url);
                    flush(i);
                    if (this.isFile(href)) this.put('[file]', marks);
                    else this.put(href, importedLinkHref(href) === href ? new Map(marks).set('link', { type: 'link', attrs: { href } }) : marks);
                    skipTo(i + (angled ? url.length + 2 : href.length));
                    continue;
                }
            }
            const opening = depth < MAX_INLINE_DEPTH ? DELIMITERS.find((d) => s.startsWith(d.text, i) && !unclosed.has(d.text)) : undefined;
            if (opening) {
                const { text: delimiter, mark } = opening;
                const inner = i + delimiter.length;
                const opens = !isSpace(s[inner]) && !marks.has(mark.type) && !(delimiter[0] === '_' && isWord(s[i - 1]));
                const end = opens ? closerOf(s, delimiter, inner) : -1;
                if (end >= 0) {
                    flush(i);
                    this.write(s.slice(inner, end), new Map(marks).set(mark.type, mark), depth + 1);
                    skipTo(end + delimiter.length);
                    continue;
                }
                // Nothing closes it from here, so nothing after closes it either.
                if (opens) unclosed.add(delimiter);
                i = inner;
                continue;
            }
            i++;
        }
        flush(s.length);
    }
}

// ─── Lines and blocks ──────────────────────────────────────────────────────

// Each is one pass over the line, however long: no run of a character can be
// shared out between two parts of a pattern, so none is tried again from each of
// its places (one line of 200,000 spaces after a `#` took a minute that way).
const FENCE = /^ {0,3}(`{3,}(?!`)|~{3,}(?!~))([^`]*)$/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]([\s\S]*))?$/;
const RULE = /^ {0,3}(?:\*[ \t]*){3,}$|^ {0,3}(?:-[ \t]*){3,}$|^ {0,3}(?:_[ \t]*){3,}$/;
const QUOTE = /^ {0,3}> ?/;
const ITEM = /^([ \t]*)([-*+]|\d{1,9}[.)])(?:[ \t]([\s\S]*))?$/;
const TABLE_ROW = /^ {0,3}\|.*\|[ \t]*$/;
const TABLE_RULE = /^[\s|:-]+$/;

const isBlank = (line: string | undefined) => line === undefined || line.trim() === '';
/** A line's indent, a tab as four. */
const indentOf = (line: string) => (/^[ \t]*/.exec(line)?.[0] ?? '').replace(/\t/g, '    ').length;
const dedent = (line: string, by: number) => {
    const spaced = line.replace(/^[ \t]*/, (w) => w.replace(/\t/g, '    '));
    return spaced.slice(Math.min(by, indentOf(line)));
};
/** A heading's words, without the `#`s that may close it ("## Name ##"). */
const headingText = (raw: string) => {
    const text = raw.trim();
    let end = text.length;
    while (text[end - 1] === '#') end--;
    return end > 0 && end < text.length && isSpace(text[end - 1]) ? text.slice(0, end).trimEnd() : text;
};
const startsBlock = (line: string) => FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || ITEM.test(line) || TABLE_ROW.test(line);

class MarkdownReader {
    readonly b = new ImportTextBudget();

    constructor(private readonly isFile: (url: string) => boolean) {}

    private inline(text: string): ItemTextNode[] {
        const w = new InlineWriter(this.b, this.isFile);
        w.write(text, new Map());
        return w.out;
    }

    private textBlock(text: string): ItemTextNode[] {
        const content = this.inline(text);
        const p = content.length > 0 ? paragraph(content, this.b) : null;
        return p ? [p] : [];
    }

    /** The items of the list that starts at `at`: each one's own lines without their indent, and where the list ends. */
    private itemsAt(lines: readonly string[], at: number): { items: string[][]; ordered: boolean; start: number; end: number } {
        const first = ITEM.exec(lines[at]!)!;
        const ordered = /\d/.test(first[2]!);
        const indent = indentOf(lines[at]!);
        const items: string[][] = [];
        let inside = 0;
        let i = at;
        for (; i < lines.length; i++) {
            const line = lines[i]!;
            const m = ITEM.exec(line);
            const own = m && !RULE.test(line) && /\d/.test(m[2]!) === ordered && indentOf(line) <= indent + 1 && indentOf(line) >= indent - 1;
            if (own) {
                inside = indentOf(line) + m[2]!.length + 1;
                items.push([(m[3] ?? '').replace(/^[ \t]+/, '')]);
            } else if (isBlank(line)) {
                // A blank line belongs to the item only when what follows does.
                const next = lines.slice(i + 1, i + 20).find((l) => !isBlank(l));
                const goesOn = next !== undefined && (indentOf(next) >= inside || (ITEM.test(next) && !RULE.test(next) && Math.abs(indentOf(next) - indent) <= 1));
                if (!goesOn) break;
                items[items.length - 1]!.push('');
            } else if (indentOf(line) > indent + 1 || !startsBlock(line)) {
                // Deeper lines are the item's; a line of plain text right under it carries its paragraph on.
                if (indentOf(line) <= indent + 1 && isBlank(lines[i - 1])) break;
                items[items.length - 1]!.push(dedent(line, inside));
            } else break;
        }
        return { items, ordered, start: Number.parseInt(first[2]!, 10), end: i };
    }

    private list(lines: readonly string[], at: number, depth: number, listDepth: number): { nodes: ItemTextNode[]; end: number } {
        const { items, ordered, start, end } = this.itemsAt(lines, at);
        // Deeper lists than item text shows well: their text as paragraphs.
        if (listDepth >= IMPORT_TEXT_LIMITS.maxListDepth) return { nodes: items.flatMap((item) => (this.b.cut ? [] : this.textBlock(item.join('\n').trim()))), end };
        const content: ItemTextNode[] = [];
        for (const item of items) {
            if (this.b.cut) break;
            const inner = this.blocks(item, depth + 1, listDepth + 1);
            if (this.b.cut && inner.length === 0) break;
            if (!this.b.take(1, 30)) break;
            content.push({ type: 'listItem', content: inner[0]?.type === 'paragraph' ? inner : [{ type: 'paragraph' }, ...inner] });
        }
        if (content.length === 0 || !this.b.take(1, 40)) return { nodes: [], end };
        if (!ordered) return { nodes: [{ type: 'bulletList', content }], end };
        return { nodes: [start > 1 && start < 100_000 ? { type: 'orderedList', attrs: { start }, content } : { type: 'orderedList', content }], end };
    }

    blocks(lines: readonly string[], depth: number, listDepth: number): ItemTextNode[] {
        const out: ItemTextNode[] = [];
        // Quotes and lists inside each other past any reader's patience: their text.
        if (depth > IMPORT_TEXT_LIMITS.maxListDepth * 2) return this.textBlock(lines.join('\n').trim());
        let i = 0;
        while (i < lines.length && !this.b.cut) {
            const line = lines[i]!;
            if (isBlank(line)) {
                i++;
                continue;
            }
            const fence = FENCE.exec(line);
            if (fence) {
                const mark = fence[1]!;
                const closes = (l: string) => l.trim().startsWith(mark) && l.trim().replaceAll(mark[0]!, '') === '';
                let end = i + 1;
                while (end < lines.length && !closes(lines[end]!)) end++;
                const block = codeBlock(lines.slice(i + 1, end).join('\n'), fence[2]!.trim().split(/\s/, 1)[0] ?? '', this.b);
                if (block) out.push(block);
                i = end + 1;
                continue;
            }
            const heading = HEADING.exec(line);
            if (heading) {
                const content = this.inline(headingText(heading[2] ?? ''));
                const level = Math.min(3, heading[1]!.length);
                if (this.b.line() && this.b.take(1, 40)) out.push(content.length > 0 ? { type: 'heading', attrs: { level }, content } : { type: 'heading', attrs: { level } });
                i++;
                continue;
            }
            if (RULE.test(line)) {
                if (this.b.line() && this.b.take(1, 30)) out.push({ type: 'horizontalRule' });
                i++;
                continue;
            }
            if (QUOTE.test(line)) {
                let end = i;
                while (end < lines.length && QUOTE.test(lines[end]!)) end++;
                const inner = this.blocks(lines.slice(i, end).map((l) => l.replace(QUOTE, '')), depth + 1, listDepth);
                if (inner.length > 0 && this.b.take(1, 30)) out.push({ type: 'blockquote', content: inner });
                i = end;
                continue;
            }
            if (ITEM.test(line)) {
                const { nodes, end } = this.list(lines, i, depth, listDepth);
                out.push(...nodes);
                i = end;
                continue;
            }
            if (TABLE_ROW.test(line)) {
                if (!TABLE_RULE.test(line)) out.push(...this.textBlock(line.trim().slice(1, -1).split('|').map((cell) => cell.trim()).join(' | ')));
                i++;
                continue;
            }
            let end = i + 1;
            while (end < lines.length && !isBlank(lines[end]) && !startsBlock(lines[end]!)) end++;
            // Two spaces or a backslash before a line's end say what its end says already.
            out.push(...this.textBlock(lines.slice(i, end).map((l) => l.trim().replace(/\\$/, '')).join('\n')));
            i = end;
        }
        return out;
    }
}

/** Markdown as item text, or `document: null` when it says nothing. `isFile` tells an address that is a file of the source's own. */
export function markdownToItemText(input: unknown, isFile: (url: string) => boolean = () => false): MarkdownConversion {
    if (typeof input !== 'string') return { document: null, cut: false };
    const reader = new MarkdownReader(isFile);
    const blocks = reader.blocks(input.slice(0, MAX_INPUT).replace(/\r\n?/g, '\n').split('\n'), 0, 0);
    return { document: documentOf(blocks), cut: reader.b.cut || input.length > MAX_INPUT };
}
