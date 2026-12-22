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

import { clean, codeBlock, documentOf, IMPORT_TEXT_LIMITS, importedLinkHref, ImportTextBudget, orderedMarks, paragraph, textNode, textParagraph } from './import-text';

export { importedLinkHref } from './import-text';

export const ADF_LIMITS = IMPORT_TEXT_LIMITS;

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
    return orderedMarks(out);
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

/** Inline content of a paragraph-like node. */
function inlineOf(node: Obj, b: ImportTextBudget, depth: number): ItemTextNode[] {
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

/** A list item: its first child a paragraph (item text's `paragraph block*`). */
function listItem(node: Obj, b: ImportTextBudget, depth: number, listDepth: number): ItemTextNode | null {
    const inner = blocksOf(childrenOf(node), b, depth + 1, listDepth);
    if (b.cut && inner.length === 0) return null;
    const content = inner[0]?.type === 'paragraph' ? inner : [{ type: 'paragraph' } as ItemTextNode, ...inner];
    if (!b.take(1, 30)) return null;
    return { type: 'listItem', content };
}

function list(node: Obj, ordered: boolean, b: ImportTextBudget, depth: number, listDepth: number): ItemTextNode[] {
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

function table(node: Obj, b: ImportTextBudget, depth: number): ItemTextNode[] {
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
function blocksOf(nodes: Obj[], b: ImportTextBudget, depth: number, listDepth: number): ItemTextNode[] {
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
                const block = codeBlock(childrenOf(n).map((c) => str(c.text)).join(''), isObj(n.attrs) ? str(n.attrs.language) : '', b);
                if (block) out.push(block);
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
    const b = new ImportTextBudget();
    if (!isObj(input) || input.type !== 'doc') return { document: null, cut: false };
    const blocks = blocksOf(childrenOf(input), b, 0, 0);
    return { document: documentOf(blocks), cut: b.cut };
}

/** An ADF document's plain text (for a comment's or change's summary), cut to `max` characters. */
export function adfPlainText(input: unknown, max = 2_000): string {
    if (!isObj(input)) return '';
    return clean(plainOf(input)).replace(/\s+/g, ' ').trim().slice(0, max);
}
