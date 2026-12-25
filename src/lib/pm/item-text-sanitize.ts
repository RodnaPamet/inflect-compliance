/**
 * The PM module's server-side door for item text (Islestone; module map, F2,
 * "the item-text sanitiser extension"; Islestone's owner decisions 340, 356,
 * 370 to 372).
 *
 * A work item's description, an item or page comment and an item template's
 * description are item-text documents (`./item-text.ts`). Every PM usecase
 * that stores one passes the request's document through
 * `sanitizeItemTextDocument`, which REFUSES any node, mark, key or attribute
 * the set does not know, naming the path, and sanitises every text node with
 * this repository's `sanitizePlainText` and every link with
 * `sanitizeUrlText`. It extends `src/lib/security/sanitize.ts`, whose HTML
 * sanitiser and plain-text rules it reuses unchanged, for the module's JSON
 * documents; nothing outside the module calls it.
 *
 * Copied from Islestone (`src/lib/security/sanitize.ts`, "Rich-text document
 * profile"), same licensor; `sanitizeRichTextDocument` is named
 * `sanitizeItemTextDocument` here, so it is not mistaken for a Platform door.
 */
import { sanitizePlainText, sanitizeUrlText } from '@/lib/security/sanitize';

import {
    ITEM_TEXT_EXCLUSIVE_MARKS,
    ITEM_TEXT_LINK_TITLE_MAX,
    ITEM_TEXT_MARK_ATTRS,
    ITEM_TEXT_MARKS,
    ITEM_TEXT_MAX_DEPTH,
    ITEM_TEXT_MAX_JSON,
    ITEM_TEXT_MAX_MENTIONS,
    ITEM_TEXT_MAX_NODES,
    ITEM_TEXT_NODES,
    isItemTextMark,
    isItemTextNode,
    itemTextPlainText,
    type ItemTextDocument,
    type ItemTextMark,
    type ItemTextNode,
    type ItemTextNodeName,
} from './item-text';
import { isAllowedPageUri } from './link-uri';
import { isRefId } from './ref-id';

/**
 * Why a document was refused: where (`content[0].content[2].marks[0]`) and
 * what. The usecase answers 400 `RICH_TEXT_INVALID` with both; neither ever
 * carries the document's text.
 */
export interface RichTextRefusal {
    path: string;
    problem: string;
}

export type RichTextResult =
    | { ok: true; document: ItemTextDocument; plainText: string; mentionIds: string[]; agentIds: string[] }
    | { ok: false; refusal: RichTextRefusal };

class RichTextInvalid extends Error {
    constructor(
        readonly path: string,
        readonly problem: string,
    ) {
        super(problem);
    }
}

const NODE_KEYS = new Set(['type', 'attrs', 'content', 'marks', 'text']);
const MARK_KEYS = new Set(['type', 'attrs']);
const MARK_RANK = new Map<string, number>(ITEM_TEXT_MARKS.map((m, i) => [m, i]));

function isPlainObject(v: unknown): v is Record<string, unknown> {
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
    // A plain object of any realm (a request body parsed by the runtime's own
    // JSON may come from another one): its prototype is null, or an
    // `Object.prototype`, whose own prototype is null.
    const proto: unknown = Object.getPrototypeOf(v);
    return proto === null || Object.getPrototypeOf(proto) === null;
}

interface WalkState {
    nodes: number;
    mentions: Set<string>;
    agents: Set<string>;
    mayName: AgentAllowance;
    maxNodes: number;
}

/** Which agents a text may name (6.3d). A chip of any other is left out of the text, which is kept. */
export type AgentAllowance = (agentId: string) => boolean;

/** Every text but the comment that asks an agent. */
export const NO_AGENTS: AgentAllowance = () => false;

/**
 * The caps a document is checked against. A request's document takes the
 * defaults; a document the converter (A2 brings it)
 * made from text that passed its own length cap takes `CONVERTED_ITEM_TEXT_LIMITS`
 * (sub-phase 4.1g): its structure is the text's lines, so its node count and
 * its JSON follow the text's length, and refusing it would refuse text that
 * was accepted (decision 372) or stored before.
 */
export interface RichTextLimits {
    maxNodes: number;
    maxJson: number;
}

export const DEFAULT_ITEM_TEXT_LIMITS: RichTextLimits = { maxNodes: ITEM_TEXT_MAX_NODES, maxJson: ITEM_TEXT_MAX_JSON };

/**
 * A converted text's caps: at most one text node and one hard break per
 * character of a 100,000-character text, and the JSON of the worst line
 * structure (a one-character line each time) for it.
 */
export const CONVERTED_ITEM_TEXT_LIMITS: RichTextLimits = { maxNodes: 250_000, maxJson: 8_000_000 };

function richTextMarks(raw: unknown, path: string, allowed: boolean): ItemTextMark[] | undefined {
    if (raw === undefined) return undefined;
    if (!Array.isArray(raw)) throw new RichTextInvalid(path, 'marks must be a list');
    if (raw.length === 0) return undefined;
    if (!allowed) throw new RichTextInvalid(path, 'this text may not be marked');
    const out: ItemTextMark[] = [];
    const seen = new Set<string>();
    raw.forEach((mark, i) => {
        const at = `${path}[${i}]`;
        if (!isPlainObject(mark)) throw new RichTextInvalid(at, 'a mark must be an object');
        for (const key of Object.keys(mark)) if (!MARK_KEYS.has(key)) throw new RichTextInvalid(at, `unknown key ${key}`);
        const type = mark.type;
        if (!isItemTextMark(type)) throw new RichTextInvalid(at, 'unknown mark');
        if (seen.has(type)) throw new RichTextInvalid(at, 'a mark appears twice');
        seen.add(type);
        const attrs = mark.attrs === undefined || mark.attrs === null ? {} : mark.attrs;
        if (!isPlainObject(attrs)) throw new RichTextInvalid(`${at}.attrs`, 'attrs must be an object');
        for (const key of Object.keys(attrs)) {
            if (!ITEM_TEXT_MARK_ATTRS[type].includes(key)) throw new RichTextInvalid(`${at}.attrs.${key}`, 'unknown attribute');
        }
        if (type !== 'link') {
            out.push({ type });
            return;
        }
        // A link: an allowed target, percent-encoded where markup could open; render-time attributes dropped.
        if (!isAllowedPageUri(attrs.href)) throw new RichTextInvalid(`${at}.attrs.href`, 'a link target outside the allowed schemes');
        for (const key of ['target', 'rel', 'class'] as const) {
            if (attrs[key] !== undefined && attrs[key] !== null && typeof attrs[key] !== 'string') throw new RichTextInvalid(`${at}.attrs.${key}`, 'must be text');
        }
        const kept: Record<string, unknown> = { href: sanitizeUrlText(attrs.href as string) };
        if (attrs.title !== undefined && attrs.title !== null) {
            if (typeof attrs.title !== 'string' || attrs.title.length > ITEM_TEXT_LINK_TITLE_MAX) throw new RichTextInvalid(`${at}.attrs.title`, 'a link title must be short text');
            const title = sanitizePlainText(attrs.title);
            if (title) kept.title = title;
        }
        out.push({ type, attrs: kept });
    });
    if (out.length > 1 && out.some((m) => (ITEM_TEXT_EXCLUSIVE_MARKS as readonly string[]).includes(m.type))) {
        throw new RichTextInvalid(path, 'inline code takes no other mark');
    }
    out.sort((a, b) => (MARK_RANK.get(a.type) ?? 0) - (MARK_RANK.get(b.type) ?? 0));
    return out;
}

function intAttr(v: unknown, min: number, max: number, fallback: number, path: string): number {
    if (v === undefined || v === null) return fallback;
    if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw new RichTextInvalid(path, `must be a whole number from ${min} to ${max}`);
    return v;
}

/** One node's attributes, checked and stored canonically: only what differs from the default. */
function richTextAttrs(type: ItemTextNodeName, raw: unknown, path: string, state: WalkState): Record<string, unknown> | undefined {
    const attrs = raw === undefined || raw === null ? {} : raw;
    if (!isPlainObject(attrs)) throw new RichTextInvalid(path, 'attrs must be an object');
    const known: readonly string[] = ITEM_TEXT_NODES[type].attrs;
    for (const key of Object.keys(attrs)) if (!known.includes(key)) throw new RichTextInvalid(`${path}.${key}`, 'unknown attribute');
    switch (type) {
        case 'heading':
            return { level: intAttr(attrs.level, 1, 3, 1, `${path}.level`) };
        case 'orderedList': {
            const out: Record<string, unknown> = {};
            const start = intAttr(attrs.start, 0, 100_000, 1, `${path}.start`);
            if (start !== 1) out.start = start;
            if (attrs.type !== undefined && attrs.type !== null) {
                if (typeof attrs.type !== 'string' || !/^[1aAiI]$/.test(attrs.type)) throw new RichTextInvalid(`${path}.type`, 'an unknown numbering');
                out.type = attrs.type;
            }
            return Object.keys(out).length > 0 ? out : undefined;
        }
        case 'codeBlock':
            // Plain code blocks only (decision 351): a language is accepted and not stored.
            if (attrs.language !== undefined && attrs.language !== null && (typeof attrs.language !== 'string' || attrs.language.length > 64)) {
                throw new RichTextInvalid(`${path}.language`, 'must be short text');
            }
            return undefined;
        case 'personMention': {
            if (!isRefId(attrs.id)) throw new RichTextInvalid(`${path}.id`, 'a mention names a person by id');
            state.mentions.add(attrs.id);
            if (state.mentions.size > ITEM_TEXT_MAX_MENTIONS) throw new RichTextInvalid(path, `at most ${ITEM_TEXT_MAX_MENTIONS} people may be mentioned`);
            return { id: attrs.id };
        }
        case 'agentMention': {
            if (!isRefId(attrs.id)) throw new RichTextInvalid(`${path}.id`, 'a mention names an agent by id');
            if (state.mayName(attrs.id)) state.agents.add(attrs.id);
            return { id: attrs.id };
        }
        default:
            return undefined;
    }
}

function richTextNode(raw: unknown, path: string, depth: number, state: WalkState, marksAllowed: boolean): ItemTextNode | null {
    if (!isPlainObject(raw)) throw new RichTextInvalid(path, 'a node must be an object');
    for (const key of Object.keys(raw)) if (!NODE_KEYS.has(key)) throw new RichTextInvalid(path, `unknown key ${key}`);
    const type = raw.type;
    if (!isItemTextNode(type) || type === 'doc') throw new RichTextInvalid(path, 'unknown node');
    state.nodes += 1;
    if (state.nodes > state.maxNodes) throw new RichTextInvalid(path, `more than ${state.maxNodes} nodes`);
    if (depth > ITEM_TEXT_MAX_DEPTH) throw new RichTextInvalid(path, `nested deeper than ${ITEM_TEXT_MAX_DEPTH}`);
    const spec = ITEM_TEXT_NODES[type];
    const inline = spec.group === 'inline';
    if (!inline && raw.marks !== undefined && !(Array.isArray(raw.marks) && raw.marks.length === 0)) throw new RichTextInvalid(`${path}.marks`, 'a block takes no marks');
    const marks = inline ? richTextMarks(raw.marks, `${path}.marks`, marksAllowed) : undefined;

    if (type === 'text') {
        if (typeof raw.text !== 'string') throw new RichTextInvalid(`${path}.text`, 'a text node holds text');
        if (raw.attrs !== undefined || raw.content !== undefined) throw new RichTextInvalid(path, 'a text node holds only text and marks');
        const text = sanitizePlainText(raw.text);
        if (!text) return null; // nothing left: ProseMirror refuses an empty text node
        return marks ? { type, text, marks } : { type, text };
    }
    if (raw.text !== undefined) throw new RichTextInvalid(`${path}.text`, 'only a text node holds text');
    const attrs = richTextAttrs(type, raw.attrs, `${path}.attrs`, state);
    const content = richTextContent(type, raw.content, path, depth, state);
    if (type === 'agentMention' && !state.agents.has(attrs?.id as string)) return null; // checked, and not this text's to hold
    const out: ItemTextNode = { type };
    if (attrs) out.attrs = attrs;
    if (content.length > 0) out.content = content;
    if (marks) out.marks = marks;
    return out;
}

function richTextContent(type: ItemTextNodeName | 'doc', raw: unknown, path: string, depth: number, state: WalkState): ItemTextNode[] {
    const spec = ITEM_TEXT_NODES[type];
    if (raw === undefined || raw === null) raw = [];
    if (!Array.isArray(raw)) throw new RichTextInvalid(`${path}.content`, 'content must be a list');
    if (spec.content === 'none') {
        if (raw.length > 0) throw new RichTextInvalid(`${path}.content`, 'this node holds no content');
        return [];
    }
    const out: ItemTextNode[] = [];
    raw.forEach((child, i) => {
        const node = richTextNode(child, `${path === '' ? '' : `${path}.`}content[${i}]`, depth + 1, state, spec.marks);
        if (node) out.push(node);
    });
    const where = `${path === '' ? '' : `${path}.`}content`;
    const groupOf = (n: ItemTextNode) => ITEM_TEXT_NODES[n.type as ItemTextNodeName].group;
    switch (spec.content) {
        case 'block+':
            if (out.length === 0) throw new RichTextInvalid(where, 'needs at least one block');
            out.forEach((n, i) => {
                if (groupOf(n) !== 'block') throw new RichTextInvalid(`${where}[${i}]`, 'a block belongs here');
            });
            break;
        case 'inline*':
            out.forEach((n, i) => {
                if (groupOf(n) !== 'inline') throw new RichTextInvalid(`${where}[${i}]`, 'inline content belongs here');
            });
            break;
        case 'text*':
            out.forEach((n, i) => {
                if (n.type !== 'text') throw new RichTextInvalid(`${where}[${i}]`, 'only text belongs here');
            });
            break;
        case 'listItem+':
            if (out.length === 0) throw new RichTextInvalid(where, 'needs at least one list item');
            out.forEach((n, i) => {
                if (n.type !== 'listItem') throw new RichTextInvalid(`${where}[${i}]`, 'a list item belongs here');
            });
            break;
        case 'paragraph block*':
            if (out[0]?.type !== 'paragraph') throw new RichTextInvalid(where, 'a list item starts with a paragraph');
            out.forEach((n, i) => {
                if (groupOf(n) !== 'block') throw new RichTextInvalid(`${where}[${i}]`, 'a block belongs here');
            });
            break;
    }
    return out;
}

/**
 * The server's one door for the module's item text (Islestone's 4.1d and 4.1g;
 * its owner decisions 340 and 356): a page
 * comment's document, and since 4.1g a work item's description, an item
 * comment and an item template's description (and the documents the
 * converter makes from plain text, under `CONVERTED_ITEM_TEXT_LIMITS`).
 *
 * It parses the document against the item-text node set
 * (`./item-text.ts`, held equal to the editor's Tiptap schema by
 * its test) and REFUSES any node, mark, key or attribute the set does not
 * know, naming the path, rather than dropping it as the collaboration
 * server's projection does: a request is a form write a person can correct.
 * Every text node goes through `sanitizePlainText` (a node left empty is
 * dropped), every link through the page schemes (`isAllowedPageUri`) and
 * `sanitizeUrlText`; a mention names a person by id. An `agentMention` is kept
 * only for an agent the caller admits (`agents`): a comment names the one it
 * asks, and no other text names any, so elsewhere the node is dropped as an
 * empty text is (6.3d). It caps depth, nodes, people mentioned
 * and the serialised size. The projection (`plainText`) is computed from the
 * sanitised document, never taken from the client, and the document is
 * stored canonically: marks in the schema's order, attributes only where
 * they differ from their defaults, render-time link attributes dropped.
 */
export function sanitizeItemTextDocument(raw: unknown, limits: RichTextLimits = DEFAULT_ITEM_TEXT_LIMITS, agents: AgentAllowance = NO_AGENTS): RichTextResult {
    try {
        let size: number;
        try {
            size = JSON.stringify(raw)?.length ?? 0;
        } catch {
            throw new RichTextInvalid('', 'not a JSON document');
        }
        if (size > limits.maxJson) throw new RichTextInvalid('', `longer than ${limits.maxJson} characters`);
        if (!isPlainObject(raw)) throw new RichTextInvalid('', 'a document must be an object');
        for (const key of Object.keys(raw)) if (key !== 'type' && key !== 'content') throw new RichTextInvalid('', `unknown key ${key}`);
        if (raw.type !== 'doc') throw new RichTextInvalid('type', "a document's type is doc");
        const state: WalkState = { nodes: 0, mentions: new Set(), agents: new Set(), mayName: agents, maxNodes: limits.maxNodes };
        const content = richTextContent('doc', raw.content, '', 0, state);
        const document: ItemTextDocument = { type: 'doc', content };
        return { ok: true, document, plainText: itemTextPlainText(document), mentionIds: [...state.mentions], agentIds: [...state.agents] };
    } catch (err) {
        if (err instanceof RichTextInvalid) return { ok: false, refusal: { path: err.path || '(document)', problem: err.problem } };
        throw err;
    }
}
