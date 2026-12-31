/**
 * A work item's comment as an email carries it (Islestone module A38a;
 * Islestone's `src/lib/comment-email/comment-text.ts`, sub-phase 5.4d, same
 * licensor; its owner decision 714): as HTML, and as plain text with each block
 * a paragraph.
 *
 * Islestone draws the HTML with `@tiptap/static-renderer`, which this
 * repository does not carry. Here the document is walked with one element per
 * node and mark of the item-text set (`src/lib/pm/item-text.ts`), as
 * `ItemRichText` does on the page, every text escaped; a node outside the set
 * writes nothing. The template passes what this makes through
 * `sanitizeRichTextHtml` again.
 *
 * A mention is the person's name as text; somebody who is no active member is
 * the unknown person's word. An agent the comment asked (6.3d) is its name too,
 * and is told the comment in the same plain text (`commentAsRead`). A link keeps
 * its target only as an absolute one the module's schemes allow: a path inside
 * the app means nothing in a mailbox.
 */
import { escapeHtml } from '@/lib/modules/pm/email-html';
import type { ItemTextDocument, ItemTextMark, ItemTextNode } from '@/lib/pm/item-text';
import { isAllowedPageUri } from '@/lib/pm/link-uri';

/** The most of a comment's text an email's text part carries: a comment's own bound. */
export const COMMENT_EMAIL_TEXT_MAX = 10_000;

export interface CommentEmailText {
    html: string;
    text: string;
}

type NameOf = (id: string) => string;

/** How the text names whom it mentions, by their ids. */
export interface CommentNames {
    person: NameOf;
    agent: NameOf;
}

/** An inline node that names somebody: `@` and their name, or null for any other node. */
function mentionOf(node: ItemTextNode, names: CommentNames): string | null {
    if (typeof node.attrs?.id !== 'string') return null;
    if (node.type === 'personMention') return `@${names.person(node.attrs.id)}`;
    return node.type === 'agentMention' ? `@${names.agent(node.attrs.id)}` : null;
}

const TEXTBLOCKS: ReadonlySet<string> = new Set(['paragraph', 'heading', 'codeBlock']);

/** Where a mark leads to, for a link with an absolute address that the module's schemes allow. */
function linkOf(mark: ItemTextMark): string | null {
    const href = mark.type === 'link' ? mark.attrs?.href : null;
    return typeof href === 'string' && isAllowedPageUri(href) && !href.trim().startsWith('/') ? href.trim() : null;
}
const addressOf = (node: ItemTextNode | undefined): string | null => (node?.marks ?? []).map(linkOf).find((href) => href !== null) ?? null;

/** How a comment is written as text: whom it names, and whether a link's address follows its words. */
interface Writing {
    names: CommentNames;
    addresses: boolean;
}

function inlineText(node: ItemTextNode, { names, addresses }: Writing): string {
    let out = '';
    let words = '';
    const inside = node.content ?? [];
    for (const [i, child] of inside.entries()) {
        if (child.type !== 'text') {
            out += child.type === 'hardBreak' ? '\n' : (mentionOf(child, names) ?? '');
            continue;
        }
        out += child.text ?? '';
        const address = addresses ? addressOf(child) : null;
        // One link's words may be several texts, a bold one among them: its address stands once, after the last.
        words = address ? words + (child.text ?? '') : '';
        if (!address || addressOf(inside[i + 1]) === address) continue;
        if (words !== address && `mailto:${words}` !== address) out += ` (${address})`;
        words = '';
    }
    return out;
}

function collect(node: ItemTextNode, how: Writing, out: string[], prefix: string): void {
    if (TEXTBLOCKS.has(node.type)) {
        out.push(prefix + inlineText(node, how));
        return;
    }
    if (node.type === 'listItem') {
        const [first, ...rest] = node.content ?? [];
        if (first) collect(first, how, out, `${prefix}- `);
        for (const child of rest) collect(child, how, out, `${prefix}  `);
        return;
    }
    const inside = node.type === 'blockquote' ? `${prefix}> ` : prefix;
    for (const child of node.content ?? []) collect(child, how, out, inside);
}

function written(doc: ItemTextDocument, how: Writing): string {
    const out: string[] = [];
    for (const node of doc.content) collect(node, how, out, '');
    return out.join('\n\n').trim();
}

/** The comment as plain text, as a person reads it: whom it mentions by name, a list's lines and a quote's marked. Whole. */
export function commentAsRead(doc: ItemTextDocument, names: CommentNames): string {
    return written(doc, { names, addresses: false });
}

/** The email's text part, where a link can only be followed by its address. */
function plainText(doc: ItemTextDocument, names: CommentNames): string {
    const text = written(doc, { names, addresses: true });
    return text.length > COMMENT_EMAIL_TEXT_MAX ? `${text.slice(0, COMMENT_EMAIL_TEXT_MAX)}…` : text;
}

const MARK_TAGS: Readonly<Record<string, string>> = { bold: 'strong', italic: 'em', strike: 's', code: 'code' };

function marked(mark: ItemTextMark, inner: string): string {
    const tag = MARK_TAGS[mark.type];
    if (tag) return `<${tag}>${inner}</${tag}>`;
    const href = linkOf(mark);
    return href === null ? inner : `<a href="${escapeHtml(href)}">${inner}</a>`;
}

const BLOCK_TAGS: Readonly<Record<string, string>> = { paragraph: 'p', blockquote: 'blockquote', bulletList: 'ul', listItem: 'li' };

function html(node: ItemTextNode, names: CommentNames): string {
    const inside = () => (node.content ?? []).map((child) => html(child, names)).join('');
    const tag = BLOCK_TAGS[node.type];
    if (tag) return `<${tag}>${inside()}</${tag}>`;
    switch (node.type) {
        case 'heading': {
            const level = node.attrs?.level === 1 ? 'h3' : 'h4';
            return `<${level}>${inside()}</${level}>`;
        }
        case 'orderedList':
            return `<ol>${inside()}</ol>`;
        case 'codeBlock':
            return `<pre><code>${escapeHtml((node.content ?? []).map((child) => child.text ?? '').join(''))}</code></pre>`;
        case 'horizontalRule':
            return '<hr>';
        case 'hardBreak':
            return '<br>';
        case 'personMention':
        case 'agentMention':
            return escapeHtml(mentionOf(node, names) ?? '');
        case 'text':
            return (node.marks ?? []).reduceRight((inner, mark) => marked(mark, inner), escapeHtml(node.text ?? ''));
        default:
            return '';
    }
}

/** The comment for an email: its HTML and its plain text. */
export function commentEmailText(doc: ItemTextDocument, names: CommentNames): CommentEmailText {
    return { html: doc.content.map((node) => html(node, names)).join(''), text: plainText(doc, names) };
}
