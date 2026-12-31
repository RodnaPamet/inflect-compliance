/**
 * A PM page's content as Markdown (Islestone module A27a; Islestone's
 * `src/lib/pages/markdown.ts`, sub-phase 4.1e, same licensor; its owner
 * decisions 350, 351 and 365).
 *
 * Written from the validated `contentJson` (a projection the collaboration
 * server built over the page schema), never from HTML. The same text is the
 * input of the version compare (decision 350) and the export (A27c), so a diff
 * shows exactly what an export holds.
 *
 *   - Text is escaped: every Markdown punctuation character that could start
 *     syntax (`\ \` * _ [ ] < > | ~ &`) everywhere, and a line-start `#`,
 *     `-`, `+`, `=` or `1.`, so a page's text never becomes a heading, a list, a
 *     link or raw HTML in another renderer.
 *   - A link is written only when its target passes `isAllowedPageUri` (the
 *     sanitiser's schemes and same-origin paths), its spaces and brackets
 *     percent-encoded; any other link is its text alone.
 *   - References (ids only in the document, ADR 0005 §6.3) are what the
 *     caller resolved under the reader's visibility: a work item as its key
 *     and a link, a page as its current title and a link, a person as their
 *     current name; anything the reader cannot see reads as the "No access"
 *     or "Unknown person" label, never an id.
 *   - The three added blocks (decision 351): a toggle is its summary in bold
 *     followed by its content; a callout is a quote led by its tone's label;
 *     a table of contents is a list of the page's headings.
 *   - An image (A32h) is the word "Image" in brackets on a line of its own, with no
 *     address: the file is this app's and is read under the page's own rules.
 *     Islestone writes nothing for it; here a compare shows that one came or went.
 *   - Tables are GitHub tables, the first row the header; a cell's blocks are
 *     joined on one line, `|` escaped.
 *
 * Pure and client-safe: no Tiptap, no clock, no database, so a route may load
 * it (`tests/guards/pm-page-content-write-seam.test.ts`).
 */
import { isAllowedPageUri } from '../link-uri';
import { isRefId } from '../ref-id';

/** The ProseMirror JSON this module reads (the projection's shape; anything else is skipped). */
export interface PageJsonNode {
    type?: string;
    attrs?: Record<string, unknown>;
    content?: PageJsonNode[];
    text?: string;
    marks?: Array<{ type?: string; attrs?: Record<string, unknown> }>;
}

export type CalloutToneLabel = 'info' | 'success' | 'warning' | 'danger';

/** What the caller resolved for the references, under the reader's visibility. */
export interface PageReferenceResolver {
    /** A work item's key and link (`null` for the key alone), or `null` when the reader cannot see it. */
    item(id: string): { key: string; href: string | null } | null;
    /** A page's current title and link (`null` for the title alone), or `null`. */
    page(id: string): { title: string; href: string | null } | null;
    /** A person's current name, or `null`. */
    person(id: string): string | null;
}

export interface PageTextLabels {
    tones: Record<CalloutToneLabel, string>;
    noAccess: string;
    unknownPerson: string;
    /** An image's place (A32h): a line of its own, because the file is not part of the text. */
    image: string;
}

/** Nesting deeper than this is not written (the projection's own bound is 48). */
const MAX_DEPTH = 64;

/** Escape text so no Markdown renderer reads syntax in it. */
export function escapeMarkdownText(text: string): string {
    return text.replace(/[\\`*_[\]<>|~&]/g, (c) => `\\${c}`);
}

/** Escape what would start a block at the beginning of a line. */
function escapeLineStart(line: string): string {
    return line
        .replace(/^(\s*)([#+=-])/, (_m, ws: string, c: string) => `${ws}\\${c}`)
        .replace(/^(\s*)(\d{1,9})([.)])(?=\s|$)/, (_m, ws: string, n: string, p: string) => `${ws}${n}\\${p}`);
}

/** A link target as Markdown writes it, or `null` when it may not stand. */
export function markdownHref(raw: unknown): string | null {
    if (!isAllowedPageUri(raw)) return null;
    return (raw as string).trim().replace(/[\s()<>[\]\\]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);
}

function headingIdOf(node: PageJsonNode): string | null {
    const id = node.attrs?.id ?? node.attrs?.['data-toc-id'];
    return typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id) ? id : null;
}

/** The plain text of a node, references left out (as the projection's text leaves them). */
export function textOfNode(node: PageJsonNode, depth = 0): string {
    if (depth > MAX_DEPTH) return '';
    if (node.type === 'text') return node.text ?? '';
    if (node.type === 'hardBreak') return ' ';
    return (node.content ?? []).map((c) => textOfNode(c, depth + 1)).join('');
}

/** Every heading of a document, in order (the table of contents' entries). */
export function headingsOf(doc: PageJsonNode): Array<{ level: number; text: string; id: string | null }> {
    const out: Array<{ level: number; text: string; id: string | null }> = [];
    const visit = (node: PageJsonNode, depth: number) => {
        if (depth > MAX_DEPTH) return;
        if (node.type === 'heading') {
            const level = Number(node.attrs?.level);
            out.push({ level: level >= 1 && level <= 3 ? level : 1, text: textOfNode(node).trim(), id: headingIdOf(node) });
            return;
        }
        for (const child of node.content ?? []) visit(child, depth + 1);
    };
    visit(doc, 0);
    return out;
}

const MARK_ORDER = ['link', 'bold', 'italic', 'strike', 'code'] as const;

function markKey(marks: PageJsonNode['marks']): string {
    return JSON.stringify((marks ?? []).map((m) => [m.type, m.type === 'link' ? m.attrs?.href : null]).sort());
}

class Writer {
    constructor(
        private readonly refs: PageReferenceResolver,
        private readonly labels: PageTextLabels,
        private readonly doc: PageJsonNode,
        /** For a model (`pageToReadingText`): the words as written, with no escapes, marks or addresses. */
        private readonly asWritten = false,
    ) {}

    private words(text: string): string {
        return this.asWritten ? text : escapeMarkdownText(text);
    }

    private bold(text: string): string {
        return this.asWritten ? text : `**${text}**`;
    }

    /** A reference: its text, linked where it has an address. */
    private linked(text: string, href: string | null): string {
        return href === null || this.asWritten ? this.words(text) : `[${escapeMarkdownText(text)}](${markdownHref(href) ?? ''})`;
    }

    inline(nodes: readonly PageJsonNode[] | undefined): string {
        const list = nodes ?? [];
        let out = '';
        for (let i = 0; i < list.length; i++) {
            const node = list[i]!;
            if (node.type === 'text') {
                // Adjacent text with the same marks is written as one run.
                let text = node.text ?? '';
                while (i + 1 < list.length && list[i + 1]!.type === 'text' && markKey(list[i + 1]!.marks) === markKey(node.marks)) {
                    i++;
                    text += list[i]!.text ?? '';
                }
                out += this.marked(text, node.marks ?? []);
            } else if (node.type === 'hardBreak') out += this.asWritten ? '\n' : '\\\n';
            else out += this.reference(node);
        }
        return out;
    }

    private marked(text: string, marks: NonNullable<PageJsonNode['marks']>): string {
        if (text.length === 0 || this.asWritten) return text;
        const types = new Set(marks.map((m) => m.type));
        let out: string;
        if (types.has('code')) {
            const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((r) => r.length));
            const fence = '`'.repeat(longest + 1);
            const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
            out = `${fence}${pad}${text}${pad}${fence}`;
        } else out = escapeMarkdownText(text);
        for (const type of [...MARK_ORDER].reverse()) {
            if (!types.has(type) || type === 'code') continue;
            if (type === 'strike') out = `~~${out}~~`;
            else if (type === 'italic') out = `*${out}*`;
            else if (type === 'bold') out = `**${out}**`;
            else if (type === 'link') {
                const href = markdownHref(marks.find((m) => m.type === 'link')?.attrs?.href);
                if (href) out = `[${out}](${href})`;
            }
        }
        return out;
    }

    reference(node: PageJsonNode): string {
        const id = typeof node.attrs?.id === 'string' ? node.attrs.id : null;
        if (node.type === 'personMention') {
            const name = id ? this.refs.person(id) : null;
            return `@${this.words(name ?? this.labels.unknownPerson)}`;
        }
        if (node.type === 'workItemMention' || node.type === 'workItemEmbed') {
            const item = id ? this.refs.item(id) : null;
            return item ? this.linked(item.key, item.href) : this.words(this.labels.noAccess);
        }
        if (node.type === 'pageLink') {
            const page = id ? this.refs.page(id) : null;
            return page ? this.linked(page.title, page.href) : this.words(this.labels.noAccess);
        }
        return '';
    }

    /** A block as lines (no trailing blank line). */
    block(node: PageJsonNode, depth: number): string[] {
        if (depth > MAX_DEPTH) return [];
        switch (node.type) {
            case 'paragraph': {
                const text = this.inline(node.content);
                return text.length === 0 ? [] : this.asWritten ? text.split('\n') : text.split('\n').map(escapeLineStart);
            }
            case 'heading': {
                const level = Math.min(Math.max(Number(node.attrs?.level) || 1, 1), 6);
                return [`${'#'.repeat(level)} ${this.inline(node.content).replace(/\n/g, ' ')}`];
            }
            case 'blockquote':
                return this.blocks(node.content, depth).map((l) => (l.length > 0 ? `> ${l}` : '>'));
            case 'callout': {
                const tone = (['info', 'success', 'warning', 'danger'] as const).find((t) => t === node.attrs?.tone) ?? 'info';
                const body = this.blocks(node.content, depth).map((l) => (l.length > 0 ? `> ${l}` : '>'));
                return [`> ${this.bold(this.words(this.labels.tones[tone]))}`, ...(body.length > 0 ? ['>', ...body] : [])];
            }
            case 'details': {
                const summary = (node.content ?? []).find((c) => c.type === 'detailsSummary');
                const content = (node.content ?? []).find((c) => c.type === 'detailsContent');
                const title = summary ? this.inline(summary.content).replace(/\n/g, ' ') : '';
                return [...(title.length > 0 ? [this.bold(title)] : []), ...(content ? (title.length > 0 ? ['', ...this.blocks(content.content, depth)] : this.blocks(content.content, depth)) : [])];
            }
            case 'detailsContent':
                return this.blocks(node.content, depth);
            case 'bulletList':
            case 'orderedList': {
                const ordered = node.type === 'orderedList';
                let n = ordered ? Math.max(0, Math.floor(Number(node.attrs?.start ?? 1)) || 1) : 0;
                const out: string[] = [];
                for (const item of node.content ?? []) {
                    const marker = ordered ? `${n++}. ` : '- ';
                    const lines = this.blocks(item.content, depth, true);
                    if (lines.length === 0) lines.push('');
                    lines.forEach((l, i) => out.push(i === 0 ? `${marker}${l}` : l.length > 0 ? `${' '.repeat(marker.length)}${l}` : ''));
                }
                return out;
            }
            case 'codeBlock': {
                const text = textOfNode(node);
                const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((r) => r.length));
                const fence = '`'.repeat(longest + 1);
                return [fence, ...text.split('\n'), fence];
            }
            case 'horizontalRule':
                return ['---'];
            case 'table':
                return this.table(node);
            case 'tableOfContents': {
                const entries = headingsOf(this.doc).filter((h) => h.text.length > 0);
                const top = Math.min(...entries.map((h) => h.level));
                return entries.map((h) => `${'  '.repeat(h.level - top)}- ${this.words(h.text)}`);
            }
            case 'workItemEmbed':
                return [this.reference(node)];
            case 'image':
                return [this.words(`[${this.labels.image}]`)];
            default:
                // An unknown block (never in a validated projection): its text, escaped.
                return node.content ? this.blocks(node.content, depth) : [];
        }
    }

    /** Blocks separated by one blank line (in a list item, none before a nested list, so the list stays tight). */
    blocks(nodes: readonly PageJsonNode[] | undefined, depth: number, listItem = false): string[] {
        const out: string[] = [];
        for (const child of nodes ?? []) {
            const lines = this.block(child, depth + 1);
            if (lines.length === 0) continue;
            const nested = listItem && (child.type === 'bulletList' || child.type === 'orderedList');
            if (out.length > 0 && !nested) out.push('');
            out.push(...lines);
        }
        return out;
    }

    table(node: PageJsonNode): string[] {
        const rows = (node.content ?? []).filter((r) => r.type === 'tableRow').map((r) =>
            (r.content ?? []).map((cell) =>
                (cell.content ?? [])
                    .map((b) => this.inline(b.content ?? []))
                    .join(' ')
                    .replace(/\\\n|\n/g, ' ')
                    .trim(),
            ),
        );
        if (rows.length === 0) return [];
        const width = Math.max(1, ...rows.map((r) => r.length));
        const line = (cells: string[]) => `| ${Array.from({ length: width }, (_, i) => cells[i] ?? '').join(' | ')} |`;
        return [line(rows[0]!), `|${' --- |'.repeat(width)}`, ...rows.slice(1).map(line)];
    }
}

/**
 * A page as Markdown: its title as the first heading (when given), then its
 * content. Ends with one newline; an empty page with no title is the empty
 * string.
 */
export function pageToMarkdown(doc: PageJsonNode, refs: PageReferenceResolver, labels: PageTextLabels, title?: string): string {
    const lines = linesOf(new Writer(refs, labels, doc), doc);
    if (lines.length === 0 && title === undefined) return '';
    const head = title !== undefined ? [`# ${escapeMarkdownText(title)}`, ...(lines.length > 0 ? [''] : [])] : [];
    return `${[...head, ...lines].join('\n')}\n`;
}

/**
 * A page as a model reads it (6.4e): headings, lists, quotes, code and tables as
 * above, and every word as it was written.
 *
 *   - **No escapes**, because the guard on the way to a model knows a secret and a
 *     forged turn by their characters, and `sk\_live\_…` is neither to it.
 *   - **No marks**, for the same reason: one bold letter would hide the word it is in.
 *   - **A link is its words.** A work item's text gives no address either, and the
 *     id in an ordinary share link reads as a secret, which would end the turn.
 *
 * Ends with one newline; an empty page is the empty string.
 */
export function pageToReadingText(doc: PageJsonNode, refs: PageReferenceResolver, labels: PageTextLabels): string {
    const lines = linesOf(new Writer(refs, labels, doc, true), doc);
    return lines.length === 0 ? '' : `${lines.join('\n')}\n`;
}

/** A document's lines without the blank ones at either end (an empty paragraph). */
function linesOf(writer: Writer, doc: PageJsonNode): string[] {
    const written = writer.blocks(doc.content, 0);
    let start = 0;
    let end = written.length;
    while (start < end && written[start]!.trim() === '') start++;
    while (end > start && written[end - 1]!.trim() === '') end--;
    return written.slice(start, end);
}

/** The reference ids a document names, by kind (what a caller resolves before writing it). */
export function referenceIdsOf(doc: PageJsonNode): { people: string[]; workItems: string[]; pages: string[] } {
    const people = new Set<string>();
    const workItems = new Set<string>();
    const pages = new Set<string>();
    const visit = (node: PageJsonNode, depth: number) => {
        if (depth > MAX_DEPTH) return;
        const id = node.attrs?.id;
        if (isRefId(id)) {
            if (node.type === 'personMention') people.add(id);
            else if (node.type === 'workItemMention' || node.type === 'workItemEmbed') workItems.add(id);
            else if (node.type === 'pageLink') pages.add(id);
        }
        for (const child of node.content ?? []) visit(child, depth + 1);
    };
    visit(doc, 0);
    return { people: [...people], workItems: [...workItems], pages: [...pages] };
}
