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
 * the unknown person's word. A link keeps its target only as an absolute one
 * the module's schemes allow: a path inside the app means nothing in a mailbox.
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

/** A person's name as the email says it. */
type NameOf = (userId: string) => string;

const TEXTBLOCKS: ReadonlySet<string> = new Set(['paragraph', 'heading', 'codeBlock']);

function inlineText(node: ItemTextNode, nameOf: NameOf): string {
    let out = '';
    for (const child of node.content ?? []) {
        if (child.type === 'text') out += child.text ?? '';
        else if (child.type === 'hardBreak') out += '\n';
        else if (child.type === 'personMention' && typeof child.attrs?.id === 'string') out += `@${nameOf(child.attrs.id)}`;
    }
    return out;
}

function collect(node: ItemTextNode, nameOf: NameOf, out: string[], prefix: string): void {
    if (TEXTBLOCKS.has(node.type)) {
        out.push(prefix + inlineText(node, nameOf));
        return;
    }
    if (node.type === 'listItem') {
        const [first, ...rest] = node.content ?? [];
        if (first) collect(first, nameOf, out, `${prefix}- `);
        for (const child of rest) collect(child, nameOf, out, `${prefix}  `);
        return;
    }
    const inside = node.type === 'blockquote' ? `${prefix}> ` : prefix;
    for (const child of node.content ?? []) collect(child, nameOf, out, inside);
}

function plainText(doc: ItemTextDocument, nameOf: NameOf): string {
    const out: string[] = [];
    for (const node of doc.content) collect(node, nameOf, out, '');
    const text = out.join('\n\n').trim();
    return text.length > COMMENT_EMAIL_TEXT_MAX ? `${text.slice(0, COMMENT_EMAIL_TEXT_MAX)}…` : text;
}

const MARK_TAGS: Readonly<Record<string, string>> = { bold: 'strong', italic: 'em', strike: 's', code: 'code' };

function marked(mark: ItemTextMark, inner: string): string {
    const tag = MARK_TAGS[mark.type];
    if (tag) return `<${tag}>${inner}</${tag}>`;
    const href = mark.type === 'link' ? mark.attrs?.href : null;
    if (typeof href !== 'string' || !isAllowedPageUri(href) || href.trim().startsWith('/')) return inner;
    return `<a href="${escapeHtml(href.trim())}">${inner}</a>`;
}

const BLOCK_TAGS: Readonly<Record<string, string>> = { paragraph: 'p', blockquote: 'blockquote', bulletList: 'ul', listItem: 'li' };

function html(node: ItemTextNode, nameOf: NameOf): string {
    const inside = () => (node.content ?? []).map((child) => html(child, nameOf)).join('');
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
            return typeof node.attrs?.id === 'string' ? escapeHtml(`@${nameOf(node.attrs.id)}`) : '';
        case 'text':
            return (node.marks ?? []).reduceRight((inner, mark) => marked(mark, inner), escapeHtml(node.text ?? ''));
        default:
            return '';
    }
}

/** The comment for an email: its HTML and its plain text. */
export function commentEmailText(doc: ItemTextDocument, nameOf: NameOf): CommentEmailText {
    return { html: doc.content.map((node) => html(node, nameOf)).join(''), text: plainText(doc, nameOf) };
}
