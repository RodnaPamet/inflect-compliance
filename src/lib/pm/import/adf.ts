/**
 * Jira's Atlassian Document Format to item text (Islestone module A39c;
 * Islestone's `src/lib/import/adf.ts`, sub-phase 5.5b, same licensor; its owner
 * decision 737). In-house, node by node: what item text holds is kept, the rest
 * becomes its text. Pure and client-safe; never throws on any input.
 *
 *   paragraph, heading (levels above 3 as 3), blockquote, bullet and ordered
 *   lists (a list item's first child made a paragraph), code block, rule, hard
 *   break, text with bold, italic, strike, code and link marks (a link only on an
 *   absolute `http`, `https` or `mailto` address, `importedLinkHref`); panels,
 *   expands, layouts, decision and task lists as their content; tables as one
 *   paragraph a row, cells joined by " | "; media as "[image: name]" or "[file]";
 *   mentions as the name as text (imported text mentions nobody); emoji as their
 *   text; dates, statuses and cards as their text or address. Underline, colours,
 *   sub- and superscript marks are dropped, their text kept.
 *
 * The output is bounded below item text's caps by a budget; what passes it is cut
 * and counted (`cut`). A document that cannot be read at all is null. The import
 * still passes the result through the module's sanitiser, which has the last word
 * (`tests/unit/pm/import-adf-fuzz.test.ts` holds that it always accepts it).
 */
import type { ItemTextDocument, ItemTextMark, ItemTextNode } from '@/lib/pm/item-text';
import { isAllowedPageUri } from '@/lib/pm/link-uri';

/**
 * The href an imported link may keep, or null. The module's link rule admits a
 * same-origin path (`/…`) and `tel:`, but a path in Jira's text is relative to
 * the Jira site, so kept as a link it would point into this workspace; a link from
 * an import is kept only on an absolute `http`, `https` or `mailto` address,
 * and anything else stays as its text.
 */
export function importedLinkHref(raw: string): string | null {
    const href = raw.trim();
    if (!href || href.length > 2_000 || !isAllowedPageUri(href)) return null;
    return /^(?:https?|mailto):/i.test(href) ? href : null;
}

/** The converter's own bounds, under item text's (10,000 nodes, 100,000 characters of JSON, 16 levels). */
export const ADF_LIMITS = { maxNodes: 8_000, maxJsonChars: 80_000, maxListDepth: 5, maxInputDepth: 64, maxTextChars: 30_000, maxLines: 2_000 } as const;

export interface AdfConversion {
    document: ItemTextDocument | null;
    /** Whether the budget cut anything. */
    cut: boolean;
}

type Obj = Record<string, unknown>;

function isObj(v: unknown): v is Obj {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function childrenOf(node: Obj): Obj[] {
    const c = node.content;
    return Array.isArray(c) ? c.filter(isObj) : [];
}

function str(v: unknown): string {
    return typeof v === 'string' ? v : '';
}

/** Control characters (but tab and newline) never reach item text. */
function clean(text: string): string {
    return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u2028\u2029]/g, '');
}

/**
 * What the output may still hold: nodes and JSON characters under item
 * text's caps, and 30,000 characters of text on 2,000 lines.
 */
class Budget {
    nodes = 0;
    chars = 0;
    text = 0;
    lines = 0;
    cut = false;
    take(nodes: number, chars: number): boolean {
        if (this.nodes + nodes > ADF_LIMITS.maxNodes || this.chars + chars > ADF_LIMITS.maxJsonChars) {
            this.cut = true;
            return false;
        }
        this.nodes += nodes;
        this.chars += chars;
        return true;
    }
    /** A line (a block or a break): refused, and the rest cut, past the last line. */
    line(n = 1): boolean {
        if (this.lines + n > ADF_LIMITS.maxLines) {
            this.cut = true;
            return false;
        }
        this.lines += n;
        return true;
    }
    /** How much of `text` fits the text that is left; a shorter text cuts the rest. */
    textOf(text: string): string {
        const left = ADF_LIMITS.maxTextChars - this.text;
        if (text.length > left) {
            this.cut = true;
            text = text.slice(0, Math.max(0, left));
        }
        this.text += text.length;
        return text;
    }
}

const MARK_ORDER = ['link', 'bold', 'code', 'italic', 'strike'] as const;

/** ADF marks as item text's, in the schema's order; code alone when present. */
function marksOf(node: Obj): ItemTextMark[] {
    const raw = Array.isArray(node.marks) ? node.marks.filter(isObj) : [];
    const out = new Map<string, ItemTextMark>();
    for (const m of raw) {
        switch (m.type) {
            case 'strong':
                out.set('bold', { type: 'bold' });
                break;
            case 'em':
                out.set('italic', { type: 'italic' });
                break;
            case 'strike':
                out.set('strike', { type: 'strike' });
                break;
            case 'code':
                out.set('code', { type: 'code' });
                break;
            case 'link': {
                const href = importedLinkHref(isObj(m.attrs) ? str(m.attrs.href) : '');
                if (href) out.set('link', { type: 'link', attrs: { href } });
                break;
            }
            default:
                break;
        }
    }
    if (out.has('code')) {
        const link = out.get('link');
        return link ? [link, { type: 'code' }] : [{ type: 'code' }];
    }
    return MARK_ORDER.flatMap((k) => (out.has(k) ? [out.get(k)!] : []));
}

/** Plain text of a node and everything below it (for tables, cards and the like). */
function plainOf(node: Obj, depth = 0): string {
    if (depth > ADF_LIMITS.maxInputDepth) return '';
    switch (node.type) {
        case 'text':
            return str(node.text);
        case 'hardBreak':
            return ' ';
        case 'mention':
            return mentionText(node);
        case 'emoji':
            return emojiText(node);
        case 'date':
            return dateText(node);
        case 'status':
            return isObj(node.attrs) ? str(node.attrs.text) : '';
        case 'inlineCard':
        case 'blockCard':
        case 'embedCard':
            return isObj(node.attrs) ? str(node.attrs.url) : '';
        case 'media':
        case 'mediaInline':
            return mediaText(node);
        default:
            return childrenOf(node)
                .map((c) => plainOf(c, depth + 1))
                .join(node.type === 'paragraph' || node.type === 'heading' ? '' : ' ');
    }
}

function mentionText(node: Obj): string {
    const t = isObj(node.attrs) ? str(node.attrs.text) : '';
    return t ? (t.startsWith('@') ? t : `@${t}`) : '@someone';
}

function emojiText(node: Obj): string {
    if (!isObj(node.attrs)) return '';
    return str(node.attrs.text) || str(node.attrs.shortName);
}

function dateText(node: Obj): string {
    const ts = isObj(node.attrs) ? Number(str(node.attrs.timestamp) || node.attrs.timestamp) : NaN;
    if (!Number.isFinite(ts)) return '';
    const d = new Date(ts);
    return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
}

function mediaText(node: Obj): string {
    const attrs = isObj(node.attrs) ? node.attrs : {};
    const name = str(attrs.alt) || str(attrs.__fileName) || str(attrs.fileName);
    const kind = str(attrs.type) === 'file' ? 'file' : 'image';
    return name ? `[${kind}: ${name}]` : `[${kind}]`;
}

/** A text node, cut to what is left of the text budget. */
function textNode(text: string, marks: ItemTextMark[], b: Budget): ItemTextNode | null {
    const cleaned = clean(text);
    if (!cleaned) return null;
    const t = b.textOf(cleaned);
    if (!t) return null;
    const chars = t.length + 40 + marks.length * 30;
    if (!b.take(1, chars)) return null;
    return marks.length > 0 ? { type: 'text', text: t, marks } : { type: 'text', text: t };
}

/** Inline content of a paragraph-like node. */
function inlineOf(node: Obj, b: Budget, depth: number): ItemTextNode[] {
    const out: ItemTextNode[] = [];
    const push = (n: ItemTextNode | null) => {
        if (n) out.push(n);
    };
    for (const c of childrenOf(node)) {
        if (b.cut) break;
        switch (c.type) {
            case 'text':
                push(textNode(str(c.text), marksOf(c), b));
                break;
            case 'hardBreak':
                if (b.line() && b.take(1, 20)) out.push({ type: 'hardBreak' });
                break;
            case 'mention':
                push(textNode(mentionText(c), [], b));
                break;
            case 'emoji':
                push(textNode(emojiText(c), [], b));
                break;
            case 'date':
                push(textNode(dateText(c), [], b));
                break;
            case 'status':
                push(textNode(isObj(c.attrs) ? str(c.attrs.text) : '', [], b));
                break;
            case 'inlineCard': {
                const url = isObj(c.attrs) ? str(c.attrs.url).trim() : '';
                if (importedLinkHref(url)) push(textNode(url, [{ type: 'link', attrs: { href: url } }], b));
                else push(textNode(url, [], b));
                break;
            }
            case 'mediaInline':
                push(textNode(mediaText(c), [], b));
                break;
            default:
                if (depth < ADF_LIMITS.maxInputDepth) push(textNode(plainOf(c, depth + 1), [], b));
                break;
        }
    }
    // Adjacent text with the same marks reads the same; item text keeps them apart, which is valid.
    return out;
}

function paragraph(content: ItemTextNode[], b: Budget): ItemTextNode | null {
    if (!b.line() || !b.take(1, 30)) return null;
    return content.length > 0 ? { type: 'paragraph', content } : { type: 'paragraph' };
}

function textParagraph(text: string, b: Budget): ItemTextNode | null {
    const t = textNode(text, [], b);
    return t ? paragraph([t], b) : null;
}

/** A list item: its first child a paragraph (item text's `paragraph block*`). */
function listItem(node: Obj, b: Budget, depth: number, listDepth: number): ItemTextNode | null {
    const inner = blocksOf(childrenOf(node), b, depth + 1, listDepth);
    if (b.cut && inner.length === 0) return null;
    const content = inner[0]?.type === 'paragraph' ? inner : [{ type: 'paragraph' } as ItemTextNode, ...inner];
    if (!b.take(1, 30)) return null;
    return { type: 'listItem', content };
}

function list(node: Obj, ordered: boolean, b: Budget, depth: number, listDepth: number): ItemTextNode[] {
    const items = childrenOf(node).filter((c) => c.type === 'listItem' || c.type === 'taskItem' || c.type === 'decisionItem');
    if (listDepth >= ADF_LIMITS.maxListDepth) {
        // Deeper lists than item text shows well: their text as paragraphs.
        return items.flatMap((i) => {
            const p = textParagraph(plainOf(i, depth + 1), b);
            return p ? [p] : [];
        });
    }
    const out: ItemTextNode[] = [];
    for (const i of items) {
        if (b.cut) break;
        const li = i.type === 'listItem' ? listItem(i, b, depth, listDepth + 1) : (() => {
            const p = paragraph(inlineOf(i, b, depth + 1), b);
            return p && b.take(1, 30) ? ({ type: 'listItem', content: [p] } as ItemTextNode) : null;
        })();
        if (li) out.push(li);
    }
    if (out.length === 0 || !b.take(1, 40)) return [];
    if (ordered) {
        const order = isObj(node.attrs) ? Number(node.attrs.order) : NaN;
        const start = Number.isInteger(order) && order > 1 && order < 100_000 ? order : null;
        return [start ? { type: 'orderedList', attrs: { start }, content: out } : { type: 'orderedList', content: out }];
    }
    return [{ type: 'bulletList', content: out }];
}

function table(node: Obj, b: Budget, depth: number): ItemTextNode[] {
    const out: ItemTextNode[] = [];
    for (const row of childrenOf(node)) {
        if (b.cut) break;
        const cells = childrenOf(row).map((cell) => plainOf(cell, depth + 2).replace(/\s+/g, ' ').trim());
        const p = textParagraph(cells.join(' | '), b);
        if (p) out.push(p);
    }
    return out;
}

/** Blocks of a container: what item text holds kept, the rest as its blocks or text. */
function blocksOf(nodes: Obj[], b: Budget, depth: number, listDepth: number): ItemTextNode[] {
    const out: ItemTextNode[] = [];
    if (depth > ADF_LIMITS.maxInputDepth) return out;
    for (const n of nodes) {
        if (b.cut) break;
        switch (n.type) {
            case 'paragraph': {
                const p = paragraph(inlineOf(n, b, depth), b);
                if (p) out.push(p);
                break;
            }
            case 'heading': {
                const raw = isObj(n.attrs) ? Number(n.attrs.level) : 1;
                const level = Number.isInteger(raw) ? Math.min(3, Math.max(1, raw)) : 1;
                const content = inlineOf(n, b, depth);
                if (!b.line() || !b.take(1, 40)) break;
                out.push(content.length > 0 ? { type: 'heading', attrs: { level }, content } : { type: 'heading', attrs: { level } });
                break;
            }
            case 'blockquote': {
                const inner = blocksOf(childrenOf(n), b, depth + 1, listDepth);
                if (inner.length > 0 && b.take(1, 30)) out.push({ type: 'blockquote', content: inner });
                break;
            }
            case 'bulletList':
            case 'taskList':
            case 'decisionList':
                out.push(...list(n, false, b, depth, listDepth));
                break;
            case 'orderedList':
                out.push(...list(n, true, b, depth, listDepth));
                break;
            case 'codeBlock': {
                const raw = clean(childrenOf(n).map((c) => str(c.text)).join(''));
                // The code's lines count against the 2,000 lines, and what does not fit is cut.
                const lineList = raw.split('\n');
                const room = ADF_LIMITS.maxLines - b.lines;
                const fitting = lineList.length > room ? lineList.slice(0, Math.max(0, room)).join('\n') : raw;
                if (lineList.length > room) b.cut = true;
                if (room <= 0 || !b.line(Math.min(lineList.length, room))) break;
                const text = b.textOf(fitting);
                const lang = isObj(n.attrs) ? str(n.attrs.language).replace(/[^a-z0-9+#.-]/gi, '').slice(0, 30) : '';
                if (!b.take(2, text.length + 80)) break;
                const block: ItemTextNode = { type: 'codeBlock', ...(lang ? { attrs: { language: lang } } : {}) };
                if (text) block.content = [{ type: 'text', text }];
                out.push(block);
                break;
            }
            case 'rule':
                if (b.line() && b.take(1, 30)) out.push({ type: 'horizontalRule' });
                break;
            case 'panel':
            case 'expand':
            case 'nestedExpand':
            case 'layoutSection':
            case 'layoutColumn':
            case 'bodiedExtension':
            case 'listItem':
                if (n.type === 'expand' || n.type === 'nestedExpand') {
                    const title = isObj(n.attrs) ? str(n.attrs.title) : '';
                    if (title) {
                        const t = textNode(title, [{ type: 'bold' }], b);
                        const p = t ? paragraph([t], b) : null;
                        if (p) out.push(p);
                    }
                }
                out.push(...blocksOf(childrenOf(n), b, depth + 1, listDepth));
                break;
            case 'table':
                out.push(...table(n, b, depth));
                break;
            case 'mediaSingle':
            case 'mediaGroup':
                for (const m of childrenOf(n)) {
                    const p = textParagraph(mediaText(m), b);
                    if (p) out.push(p);
                }
                break;
            case 'blockCard':
            case 'embedCard': {
                const url = isObj(n.attrs) ? str(n.attrs.url).trim() : '';
                if (!url) break;
                const t = textNode(url, importedLinkHref(url) ? [{ type: 'link', attrs: { href: url } }] : [], b);
                const p = t ? paragraph([t], b) : null;
                if (p) out.push(p);
                break;
            }
            default: {
                // Anything else: its text, when it has any (an extension, an unknown node).
                const p = textParagraph(plainOf(n, depth + 1).replace(/\s+/g, ' ').trim(), b);
                if (p) out.push(p);
                break;
            }
        }
    }
    return out;
}

/**
 * An ADF document as item text, or `document: null` when it holds no text.
 * A string (Jira's version 2 bodies) is read as plain text by the caller.
 */
export function adfToItemText(input: unknown): AdfConversion {
    const b = new Budget();
    if (!isObj(input) || input.type !== 'doc') return { document: null, cut: false };
    const blocks = blocksOf(childrenOf(input), b, 0, 0);
    const meaningful = blocks.some(function has(n: ItemTextNode): boolean {
        return (n.type === 'text' && (n.text ?? '').trim().length > 0) || n.type === 'codeBlock' || n.type === 'horizontalRule' || (n.content ?? []).some(has);
    });
    return { document: meaningful ? { type: 'doc', content: blocks } : null, cut: b.cut };
}

/** An ADF document's plain text (for a comment's or change's summary), cut to `max` characters. */
export function adfPlainText(input: unknown, max = 2_000): string {
    if (!isObj(input)) return '';
    return clean(plainOf(input)).replace(/\s+/g, ' ').trim().slice(0, max);
}
