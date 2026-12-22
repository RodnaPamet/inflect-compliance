/**
 * What every source's text shares on its way to item text (Islestone modules
 * A39c and A40a; Islestone's `src/lib/import/adf.ts`, sub-phase 5.5b, same licensor;
 * its owner decision 737): the budget a converter writes within, the text, the
 * paragraphs and the code it writes, and the links it may keep. Jira's documents
 * are read by `adf.ts`, Linear's Markdown by `markdown.ts`. Pure and client-safe.
 */
import type { ItemTextDocument, ItemTextMark, ItemTextNode } from '@/lib/pm/item-text';
import { isAllowedPageUri } from '@/lib/pm/link-uri';

/**
 * The href an imported link may keep, or null. The module's link rule admits a
 * same-origin path (`/…`) and `tel:`, but a path in a source's text is relative to
 * the source's site, so kept as a link it would point into this workspace; a link from
 * an import is kept only on an absolute `http`, `https` or `mailto` address,
 * and anything else stays as its text.
 */
export function importedLinkHref(raw: string): string | null {
    const href = raw.trim();
    if (!href || href.length > 2_000 || !isAllowedPageUri(href)) return null;
    return /^(?:https?|mailto):/i.test(href) ? href : null;
}

/** The converter's own bounds, under item text's (10,000 nodes, 100,000 characters of JSON, 16 levels). */
export const IMPORT_TEXT_LIMITS = { maxNodes: 8_000, maxJsonChars: 80_000, maxListDepth: 5, maxInputDepth: 64, maxTextChars: 30_000, maxLines: 2_000 } as const;

/** Control characters (but tab and newline) never reach item text. */
export function clean(text: string): string {
    return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u2028\u2029]/g, '');
}

/**
 * What the output may still hold: nodes and JSON characters under item
 * text's caps, and 30,000 characters of text on 2,000 lines.
 */
export class ImportTextBudget {
    nodes = 0;
    chars = 0;
    text = 0;
    lines = 0;
    cut = false;
    take(nodes: number, chars: number): boolean {
        if (this.nodes + nodes > IMPORT_TEXT_LIMITS.maxNodes || this.chars + chars > IMPORT_TEXT_LIMITS.maxJsonChars) {
            this.cut = true;
            return false;
        }
        this.nodes += nodes;
        this.chars += chars;
        return true;
    }
    /** A line (a block or a break): refused, and the rest cut, past the last line. */
    line(n = 1): boolean {
        if (this.lines + n > IMPORT_TEXT_LIMITS.maxLines) {
            this.cut = true;
            return false;
        }
        this.lines += n;
        return true;
    }
    /** How much of `text` fits the text that is left; a shorter text cuts the rest. */
    textOf(text: string): string {
        const left = IMPORT_TEXT_LIMITS.maxTextChars - this.text;
        if (text.length > left) {
            this.cut = true;
            text = text.slice(0, Math.max(0, left));
        }
        this.text += text.length;
        return text;
    }
}

const MARK_ORDER = ['link', 'bold', 'code', 'italic', 'strike'] as const;

/** Marks in the schema's order; code alone (or in a link) when present. */
export function orderedMarks(marks: ReadonlyMap<string, ItemTextMark>): ItemTextMark[] {
    const kept: readonly string[] = marks.has('code') ? ['link', 'code'] : MARK_ORDER;
    return kept.flatMap((k) => marks.get(k) ?? []);
}

/** A text node, cut to what is left of the text budget. */
export function textNode(text: string, marks: ItemTextMark[], b: ImportTextBudget): ItemTextNode | null {
    const cleaned = clean(text);
    if (!cleaned) return null;
    const t = b.textOf(cleaned);
    if (!t) return null;
    const chars = t.length + 40 + marks.length * 30;
    if (!b.take(1, chars)) return null;
    return marks.length > 0 ? { type: 'text', text: t, marks } : { type: 'text', text: t };
}

export function paragraph(content: ItemTextNode[], b: ImportTextBudget): ItemTextNode | null {
    if (!b.line() || !b.take(1, 30)) return null;
    return content.length > 0 ? { type: 'paragraph', content } : { type: 'paragraph' };
}

export function textParagraph(text: string, b: ImportTextBudget): ItemTextNode | null {
    const t = textNode(text, [], b);
    return t ? paragraph([t], b) : null;
}

/** A code block: its lines count against the 2,000, and what does not fit is cut. */
export function codeBlock(source: string, language: string, b: ImportTextBudget): ItemTextNode | null {
    const raw = clean(source);
    const lineList = raw.split('\n');
    const room = IMPORT_TEXT_LIMITS.maxLines - b.lines;
    const fitting = lineList.length > room ? lineList.slice(0, Math.max(0, room)).join('\n') : raw;
    if (lineList.length > room) b.cut = true;
    if (room <= 0 || !b.line(Math.min(lineList.length, room))) return null;
    const text = b.textOf(fitting);
    const lang = language.replace(/[^a-z0-9+#.-]/gi, '').slice(0, 30);
    if (!b.take(2, text.length + 80)) return null;
    const block: ItemTextNode = { type: 'codeBlock', ...(lang ? { attrs: { language: lang } } : {}) };
    if (text) block.content = [{ type: 'text', text }];
    return block;
}

/** The blocks as a document, or null when they say nothing. */
export function documentOf(blocks: ItemTextNode[]): ItemTextDocument | null {
    const says = (n: ItemTextNode): boolean => (n.type === 'text' && (n.text ?? '').trim().length > 0) || n.type === 'codeBlock' || n.type === 'horizontalRule' || (n.content ?? []).some(says);
    return blocks.some(says) ? { type: 'doc', content: blocks } : null;
}
