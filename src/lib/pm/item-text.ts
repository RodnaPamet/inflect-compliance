/**
 * The PM module's item-text node set, without Tiptap (Islestone; module map,
 * F2; Islestone's owner decisions 340, 356 and 368).
 *
 * The editor's item-text extensions (`itemTextSchemaExtensions()` in
 * `./item-text-schema.ts`) define what a work item's description, an item or
 * page comment and an item template's description may hold: paragraphs,
 * headings 1 to 3, bullet and numbered lists, quote, a plain code block,
 * divider, hard break, the marks bold, italic, strike, inline code and link,
 * person mentions and, in a work item's comment alone, the agent it asked
 * (6.3d). This module states the same set as a table, so the
 * server's validator (`sanitizeItemTextDocument` in `./item-text-sanitize.ts`)
 * and the renderer read it without loading Tiptap.
 * `tests/unit/pm/item-text.test.ts` holds the table equal to the schema
 * Tiptap builds from those extensions, node by node, mark by mark and
 * attribute by attribute, and proves every document the validator accepts
 * builds and checks under that schema.
 *
 * The plain-text projection (`itemTextPlainText`) is the text of every text
 * node, blocks separated by a blank line and hard breaks by a newline; a
 * person mention projects as its token `<@userId>` and an agent's as
 * `<@agent:agentId>`, which the search text strips, so a mention never becomes
 * a lexeme.
 *
 * Client-safe and pure. Copied from Islestone (`src/lib/pages/item-text.ts`),
 * same licensor.
 */
import { agentMentionToken, MAX_MENTIONS_PER_TEXT, mentionToken } from './mention-token';

/** Deeper nesting than this is refused (the document's own depth, `doc` at 0). */
export const ITEM_TEXT_MAX_DEPTH = 16;
/** More nodes than this are refused. */
export const ITEM_TEXT_MAX_NODES = 10_000;
/** A serialised document longer than this is refused (counted on the JSON, before encryption). */
export const ITEM_TEXT_MAX_JSON = 100_000;
/** At most this many people a document may mention (2.7d's cap). */
export const ITEM_TEXT_MAX_MENTIONS = MAX_MENTIONS_PER_TEXT;
/** A link's title is kept up to this length. */
export const ITEM_TEXT_LINK_TITLE_MAX = 500;

/** One node's or mark's stored JSON (ProseMirror's shape). */
export interface ItemTextMark {
    type: string;
    attrs?: Record<string, unknown>;
}

export interface ItemTextNode {
    type: string;
    attrs?: Record<string, unknown>;
    content?: ItemTextNode[];
    marks?: ItemTextMark[];
    text?: string;
}

/**
 * A validated item-text document: `type: 'doc'` and its blocks. A type alias,
 * not an interface, so it is a plain JSON record wherever one is taken (a
 * project template's content, 4.1g).
 */
export type ItemTextDocument = {
    type: 'doc';
    content: ItemTextNode[];
};

/** What a node may contain: its content expression, in the schema's words. */
export type ItemTextContent =
    /** One or more blocks. */
    | 'block+'
    /** Inline nodes, possibly none. */
    | 'inline*'
    /** Text only, possibly none, never marked. */
    | 'text*'
    /** One or more list items. */
    | 'listItem+'
    /** A paragraph, then blocks. */
    | 'paragraph block*'
    /** Nothing: a leaf. */
    | 'none';

export interface ItemTextNodeSpec {
    group: 'block' | 'inline' | 'top';
    content: ItemTextContent;
    /** The attributes it may carry. */
    attrs: readonly string[];
    /** Whether its text may carry marks (a code block's may not). */
    marks: boolean;
}

/**
 * The nodes, by stored name. `text` is ProseMirror's text node; a
 * `personMention` holds an `id` and nothing else (ADR 0005 §6.3), and so does an
 * `agentMention` (6.3d), which the server stores only in the comment that asked
 * that agent (`sanitizeItemTextDocument`'s `agents`).
 */
export const ITEM_TEXT_NODES = {
    doc: { group: 'top', content: 'block+', attrs: [], marks: true },
    paragraph: { group: 'block', content: 'inline*', attrs: [], marks: true },
    heading: { group: 'block', content: 'inline*', attrs: ['level'], marks: true },
    blockquote: { group: 'block', content: 'block+', attrs: [], marks: true },
    bulletList: { group: 'block', content: 'listItem+', attrs: [], marks: true },
    orderedList: { group: 'block', content: 'listItem+', attrs: ['start', 'type'], marks: true },
    listItem: { group: 'top', content: 'paragraph block*', attrs: [], marks: true },
    codeBlock: { group: 'block', content: 'text*', attrs: ['language'], marks: false },
    horizontalRule: { group: 'block', content: 'none', attrs: [], marks: true },
    hardBreak: { group: 'inline', content: 'none', attrs: [], marks: true },
    text: { group: 'inline', content: 'none', attrs: [], marks: true },
    personMention: { group: 'inline', content: 'none', attrs: ['id'], marks: true },
    agentMention: { group: 'inline', content: 'none', attrs: ['id'], marks: true },
} as const satisfies Record<string, ItemTextNodeSpec>;

export type ItemTextNodeName = keyof typeof ITEM_TEXT_NODES;

/**
 * The marks, in the order the schema ranks them (ProseMirror compares a
 * node's marks in that order; the validator stores them so). `code`
 * excludes every other mark.
 */
export const ITEM_TEXT_MARKS = ['link', 'bold', 'code', 'italic', 'strike'] as const;
export type ItemTextMarkName = (typeof ITEM_TEXT_MARKS)[number];

/** The attributes a mark may carry; the link's `target`, `rel` and `class` are render-time and never stored. */
export const ITEM_TEXT_MARK_ATTRS: Record<ItemTextMarkName, readonly string[]> = {
    link: ['href', 'title', 'target', 'rel', 'class'],
    bold: [],
    code: [],
    italic: [],
    strike: [],
};

/** The marks that exclude every other (ProseMirror's `excludes: '_'`). */
export const ITEM_TEXT_EXCLUSIVE_MARKS: readonly ItemTextMarkName[] = ['code'];

export function isItemTextNode(name: unknown): name is ItemTextNodeName {
    return typeof name === 'string' && Object.prototype.hasOwnProperty.call(ITEM_TEXT_NODES, name);
}

export function isItemTextMark(name: unknown): name is ItemTextMarkName {
    return typeof name === 'string' && (ITEM_TEXT_MARKS as readonly string[]).includes(name);
}

/** The textblocks: their inline content is a line of the projection. */
const TEXTBLOCKS: ReadonlySet<string> = new Set(['paragraph', 'heading', 'codeBlock']);

/** The text of one textblock: text, a newline per hard break, a person's or an agent's mention as its token. */
function inlineText(node: ItemTextNode): string {
    let out = '';
    for (const child of node.content ?? []) {
        if (child.type === 'text') out += child.text ?? '';
        else if (child.type === 'hardBreak') out += '\n';
        else if (child.type === 'personMention' && typeof child.attrs?.id === 'string') out += mentionToken(child.attrs.id);
        else if (child.type === 'agentMention' && typeof child.attrs?.id === 'string') out += agentMentionToken(child.attrs.id);
    }
    return out;
}

function collectBlocks(node: ItemTextNode, out: string[]): void {
    if (TEXTBLOCKS.has(node.type)) {
        out.push(inlineText(node));
        return;
    }
    for (const child of node.content ?? []) collectBlocks(child, out);
}

/**
 * The plain-text projection: every textblock's text, separated by a blank
 * line; a hard break a newline; a person mention its token `<@userId>`, an
 * agent's `<@agent:agentId>`.
 */
export function itemTextPlainText(doc: ItemTextDocument): string {
    const blocks: string[] = [];
    for (const block of doc.content) collectBlocks(block, blocks);
    return blocks.join('\n\n');
}

/** Whether a document holds anything a reader would see: text or a mention. */
export function itemTextHasContent(doc: ItemTextDocument): boolean {
    const walk = (node: ItemTextNode): boolean =>
        (node.type === 'text' && (node.text ?? '').trim().length > 0) || node.type === 'personMention' || node.type === 'agentMention' || (node.content ?? []).some(walk);
    return doc.content.some(walk);
}
