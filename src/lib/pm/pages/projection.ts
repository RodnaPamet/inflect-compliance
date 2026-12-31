/**
 * A page's projections, built from its Yjs state on the server (Islestone
 * module A25, A26a; Islestone's `src/lib/pages/projection.ts`, sub-phases 4.1b
 * and 4.1c, same licensor; its ADR 0015 §2 and ADR 0005 §6.7, owner decision
 * 345).
 *
 * Any client can send any Yjs update, so nothing a client wrote is trusted:
 * the state is decoded into raw ProseMirror JSON (`@tiptap/y-tiptap`, which
 * reads the fragment without a schema), then walked against the shared page
 * schema (`./schema.ts`):
 *
 *   - a node or mark the schema does not know is dropped (an unknown node's
 *     own text is dropped with it), and so is an attribute it does not know;
 *   - a link whose target fails `isAllowedPageUri` (the sanitiser's schemes
 *     and same-origin paths) loses the mark, keeping its text;
 *   - attribute values are checked one by one: a heading's level 1 to 3 and
 *     its anchor ids, a callout's closed tone, a numbered list's start, a
 *     table cell's spans and widths, a code block's language dropped (plain
 *     code blocks only, decision 351);
 *   - a reference node (a person or work-item mention, a work-item embed, a
 *     page link; A26a) without a well-formed `id` is dropped;
 *   - nesting past `MAX_DEPTH` is dropped.
 *
 * What was dropped is COUNTED (`ProjectionDrops`) and the counts go in the
 * store's log line; the content never does. The walked document is then
 * built into a ProseMirror node over the schema and checked (`node.check()`):
 * a document whose structure the schema refuses produces NO projection
 * (`ok: false`), so an unvalidated projection is never stored. So does one that
 * states a later schema than this code's (`./schema-revision.ts`), whose nodes
 * would be dropped for no fault of theirs.
 *
 * `plainText` is the document's text, blocks separated by line breaks, for
 * search (A27).
 *
 * Server code (the collaboration server and its tests); pure: no database,
 * no clock.
 */
import * as Y from 'yjs';
import { getSchema, type JSONContent } from '@tiptap/react';
import type { Node as PMNode, Schema } from '@tiptap/pm/model';
import { prosemirrorJSONToYXmlFragment, yXmlFragmentToProsemirrorJSON } from '@tiptap/y-tiptap';

import { isAllowedPageUri } from '../link-uri';
import { isRefId } from '../ref-id';
import { HEADING_ID, PAGE_FRAGMENT, PAGE_IMAGE, isReferenceNode, normaliseCalloutTone, pageSchemaExtensions } from './schema';
import { pageRevisionStanding } from './schema-revision';

/**
 * What a projection is checked against beyond the schema (A32h): the page's own
 * embedded files, which the store path reads. Absent, an image needs only a
 * well-formed id.
 */
export interface ProjectionChecks {
    embeddedIds?: ReadonlySet<string>;
}

/** Deeper nesting than this is dropped: no page needs it, and it bounds the walk. */
export const MAX_DEPTH = 48;

const TITLE_MAX = 500;

export interface ProjectionDrops {
    nodes: number;
    marks: number;
    attributes: number;
    links: number;
}

export type Projection =
    | { ok: true; contentJson: JSONContent; plainText: string; drops: ProjectionDrops }
    | { ok: false; drops: ProjectionDrops; reason: 'SCHEMA_REFUSED' | 'NEWER_SCHEMA' };

let cached: Schema | null = null;

/** The page schema, built once from the shared extension list. */
export function pageSchema(): Schema {
    cached ??= getSchema(pageSchemaExtensions());
    return cached;
}

function emptyDrops(): ProjectionDrops {
    return { nodes: 0, marks: 0, attributes: 0, links: 0 };
}

type Attrs = Record<string, unknown>;

const isPrimitive = (v: unknown): v is string | number | boolean | null =>
    v === null || typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v));

const intIn = (v: unknown, min: number, max: number): number | undefined =>
    typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : undefined;

/**
 * One node's attributes, kept only when the schema knows the name and the
 * value passes its check. Returns the kept set; counts every refusal.
 */
function nodeAttrs(schema: Schema, type: string, raw: unknown, drops: ProjectionDrops): Attrs | undefined {
    if (raw === undefined || raw === null || typeof raw !== 'object') return undefined;
    const known = schema.nodes[type]?.spec.attrs ?? {};
    const out: Attrs = {};
    for (const [name, value] of Object.entries(raw as Attrs)) {
        if (!(name in known) || !isPrimitive(value)) {
            if (value !== null && value !== undefined) drops.attributes += 1;
            continue;
        }
        const checked = checkNodeAttr(type, name, value);
        if (checked === undefined) {
            if (value !== null) drops.attributes += 1;
            continue;
        }
        out[name] = checked;
    }
    return Object.keys(out).length > 0 ? out : undefined;
}

function checkNodeAttr(type: string, name: string, value: string | number | boolean | null): unknown {
    switch (`${type}.${name}`) {
        case 'heading.level':
            return intIn(value, 1, 3);
        case 'heading.id':
        case 'heading.data-toc-id':
            return typeof value === 'string' && HEADING_ID.test(value) ? value : undefined;
        case 'callout.tone':
            return normaliseCalloutTone(value);
        case 'orderedList.start':
            return intIn(value, 0, 100_000);
        case 'orderedList.type':
            return typeof value === 'string' && /^[1aAiI]$/.test(value) ? value : undefined;
        case 'personMention.id':
        case 'workItemMention.id':
        case 'workItemEmbed.id':
        case 'pageLink.id':
            return isRefId(value) ? value : undefined;
        case 'image.attachmentId':
            return isRefId(value) ? value : undefined;
        case 'codeBlock.language':
            return undefined; // plain code blocks only (decision 351)
        case 'tableCell.colspan':
        case 'tableCell.rowspan':
        case 'tableHeader.colspan':
        case 'tableHeader.rowspan':
            return intIn(value, 1, 100);
        case 'tableCell.align':
        case 'tableHeader.align':
            return value === 'left' || value === 'center' || value === 'right' ? value : undefined;
        default:
            return undefined;
    }
}

/** A cell's column widths: a short list of whole pixels, or nothing. */
function checkColwidth(raw: unknown): number[] | undefined {
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > 100) return undefined;
    const widths = raw.map((w) => intIn(w, 1, 10_000));
    return widths.every((w): w is number => w !== undefined) ? widths : undefined;
}

function walkMarks(schema: Schema, raw: unknown, drops: ProjectionDrops): JSONContent['marks'] | undefined {
    if (!Array.isArray(raw)) return undefined;
    const out: NonNullable<JSONContent['marks']> = [];
    for (const mark of raw) {
        const type = typeof mark?.type === 'string' ? mark.type : '';
        if (!schema.marks[type]) {
            drops.marks += 1;
            continue;
        }
        if (type === 'link') {
            const attrs = (mark.attrs ?? {}) as Attrs;
            if (!isAllowedPageUri(attrs.href)) {
                drops.links += 1;
                continue;
            }
            const kept: Attrs = { href: (attrs.href as string).trim() };
            if (typeof attrs.title === 'string' && attrs.title.length <= TITLE_MAX) kept.title = attrs.title;
            for (const name of Object.keys(attrs)) {
                if (name !== 'href' && name !== 'title' && name !== 'target' && name !== 'rel' && name !== 'class') drops.attributes += 1;
            }
            out.push({ type, attrs: kept });
            continue;
        }
        if (mark.attrs && typeof mark.attrs === 'object') {
            for (const value of Object.values(mark.attrs as Attrs)) if (value !== null && value !== undefined) drops.attributes += 1;
        }
        out.push({ type });
    }
    return out.length > 0 ? out : undefined;
}

function walkNode(schema: Schema, raw: unknown, depth: number, drops: ProjectionDrops, checks: ProjectionChecks): JSONContent | null {
    if (!raw || typeof raw !== 'object') return null;
    const node = raw as { type?: unknown; text?: unknown; attrs?: unknown; marks?: unknown; content?: unknown };
    const type = typeof node.type === 'string' ? node.type : '';
    if (!schema.nodes[type] || type === 'doc' || depth > MAX_DEPTH) {
        drops.nodes += 1;
        return null;
    }
    if (type === 'text') {
        if (typeof node.text !== 'string' || node.text.length === 0) return null;
        const marks = walkMarks(schema, node.marks, drops);
        return marks ? { type, text: node.text, marks } : { type, text: node.text };
    }
    const out: JSONContent = { type };
    const attrs = nodeAttrs(schema, type, node.attrs, drops);
    if ((type === 'tableCell' || type === 'tableHeader') && node.attrs && typeof node.attrs === 'object') {
        const widths = checkColwidth((node.attrs as Attrs).colwidth);
        if (widths) out.attrs = { ...(attrs ?? {}), colwidth: widths };
        else if (attrs) out.attrs = attrs;
    } else if (attrs) {
        out.attrs = attrs;
    }
    // A reference names its target by id or is nothing (ADR 0005 §6.3).
    if (isReferenceNode(type) && !isRefId(out.attrs?.id)) {
        drops.nodes += 1;
        return null;
    }
    // An image names one of the page's own embedded files or is nothing (A32h).
    if (type === PAGE_IMAGE) {
        const id = out.attrs?.attachmentId;
        if (!isRefId(id) || (checks.embeddedIds && !checks.embeddedIds.has(id))) {
            drops.nodes += 1;
            return null;
        }
        return { type, attrs: { attachmentId: id } };
    }
    if (Array.isArray(node.content)) {
        const content = walkChildren(schema, node.content, depth + 1, drops, checks);
        if (content.length > 0) out.content = content;
    }
    return out;
}

function walkChildren(schema: Schema, raw: readonly unknown[], depth: number, drops: ProjectionDrops, checks: ProjectionChecks): JSONContent[] {
    const out: JSONContent[] = [];
    for (const child of raw) {
        const walked = walkNode(schema, child, depth, drops, checks);
        if (walked) out.push(walked);
    }
    return out;
}

/** The text of a document: blocks on their own lines, hard breaks as line breaks. */
export function plainTextOf(doc: PMNode): string {
    return doc
        .textBetween(0, doc.content.size, '\n', (leaf) => (leaf.type.name === 'hardBreak' ? '\n' : ''))
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

/**
 * Walk raw ProseMirror JSON (from a fragment, or a request) against the page
 * schema and build the projections. Never throws on bad input.
 */
export function projectDocumentJson(raw: unknown, checks: ProjectionChecks = {}): Projection {
    const schema = pageSchema();
    const drops = emptyDrops();
    const rootContent = raw && typeof raw === 'object' && Array.isArray((raw as { content?: unknown }).content) ? ((raw as { content: unknown[] }).content) : [];
    const content = walkChildren(schema, rootContent, 1, drops, checks);
    const json: JSONContent = { type: 'doc', content: content.length > 0 ? content : [{ type: 'paragraph' }] };
    let node: PMNode;
    try {
        node = schema.nodeFromJSON(json);
        node.check();
    } catch {
        return { ok: false, drops, reason: 'SCHEMA_REFUSED' };
    }
    return { ok: true, contentJson: node.toJSON() as JSONContent, plainText: plainTextOf(node), drops };
}

/** The projections of a Yjs document's page fragment. */
export function projectDoc(doc: Y.Doc, checks: ProjectionChecks = {}): Projection {
    if (pageRevisionStanding(doc) === 'newer') return { ok: false, drops: emptyDrops(), reason: 'NEWER_SCHEMA' };
    return projectDocumentJson(yXmlFragmentToProsemirrorJSON(doc.getXmlFragment(PAGE_FRAGMENT)), checks);
}

/** The projections of an encoded Yjs state (an update from `Y.encodeStateAsUpdate`). */
export function projectState(state: Uint8Array, checks: ProjectionChecks = {}): Projection {
    const doc = new Y.Doc({ gc: true });
    try {
        Y.applyUpdate(doc, state);
        return projectDoc(doc, checks);
    } finally {
        doc.destroy();
    }
}

/**
 * Replace a live document's page content with `contentJson` (validated
 * first): the server-side write path's one transform (decision 361). The
 * write runs in one Yjs transaction. Returns `false`, writing
 * nothing, when the content does not project or the document is of a later
 * schema than this code's.
 */
export function replaceDocContent(doc: Y.Doc, contentJson: unknown): boolean {
    if (pageRevisionStanding(doc) === 'newer') return false;
    const projected = projectDocumentJson(contentJson);
    if (!projected.ok) return false;
    // y-tiptap's update diffs the fragment towards the target, in one
    // transaction: what is unchanged keeps its Yjs identity (and so the
    // carets and comment anchors on it).
    prosemirrorJSONToYXmlFragment(pageSchema(), projected.contentJson, doc.getXmlFragment(PAGE_FRAGMENT));
    return true;
}

/** At most this many of each kind of reference are read from one page (a bound on the store's writes). */
export const MAX_REFERENCES_PER_KIND = 500;

/** What a projection's content names, by kind, each id once, in document order. */
export interface PageReferences {
    people: string[];
    workItems: string[];
    pages: string[];
}

/**
 * The people, work items and pages a validated `contentJson` names (A26a): the
 * store's `PageItemMention` rows come from `workItems`. Bounded per kind.
 */
export function pageReferences(contentJson: JSONContent): PageReferences {
    const people = new Set<string>();
    const workItems = new Set<string>();
    const pages = new Set<string>();
    const add = (set: Set<string>, id: unknown) => {
        if (isRefId(id) && set.size < MAX_REFERENCES_PER_KIND) set.add(id);
    };
    const visit = (node: JSONContent, depth: number) => {
        if (depth > MAX_DEPTH) return;
        const id = node.attrs?.id;
        if (node.type === 'personMention') add(people, id);
        else if (node.type === 'workItemMention' || node.type === 'workItemEmbed') add(workItems, id);
        else if (node.type === 'pageLink') add(pages, id);
        for (const child of node.content ?? []) visit(child, depth + 1);
    };
    visit(contentJson, 0);
    return { people: [...people], workItems: [...workItems], pages: [...pages] };
}
