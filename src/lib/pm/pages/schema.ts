/**
 * The page editor's schema, shared by the browser and the collaboration
 * server (Islestone module A25, A26a; Islestone's `src/lib/pages/schema.ts`,
 * sub-phases 4.1b and 4.1c, same licensor; its owner decisions 345, 351, 353
 * and 354).
 *
 * One list of Tiptap extensions defines every node, mark and attribute a page
 * may hold. The editor (`src/components/pm/pages/editor/`) adds only what
 * draws or binds (node views, Collaboration, carets, the placeholder, the
 * slash menu); the collaboration server builds its ProseMirror schema from
 * the same list (`getSchema`), so a node the browser can write is a node the
 * server can project, and nothing else is.
 *
 *   - **Blocks** (decision 351, option B): paragraphs, headings 1 to 3,
 *     bullet and numbered lists, quote, a plain code block, divider, table,
 *     hard break; the marks bold, italic, strike, inline code and link;
 *     toggles (Tiptap's `details`, open state never stored: `persist: false`),
 *     callouts (the module's own `callout` node with a closed `tone`) and a
 *     table of contents (the module's `tableOfContents` node, computed when
 *     shown, never stored as text). Headings carry the `id` / `data-toc-id`
 *     attributes the table-of-contents extension gives them.
 *   - **References** (Islestone's ADR 0005 §6.3): a person mention
 *     (`personMention`, item text's own node), a work-item chip
 *     (`workItemMention`), a work-item embed (`workItemEmbed`, a block) and a
 *     page link (`pageLink`), each storing an `id` and nothing else. What a
 *     reader sees is read each time under what they may see
 *     (`GET /pm/work-items/refs`, `GET /pm/pages/refs`), so a chip shows the
 *     current name, key, title or state, and what a reader may not see reads
 *     "No access". A person mention is recorded only as the write of the person
 *     whose client inserted it (the collaboration server's store path).
 *   - **Links** keep only the sanitiser's schemes (`http`, `https`, `mailto`,
 *     `tel`) and same-origin paths (`isAllowedPageUri`): the link extension
 *     calls it when it renders, parses and pastes, so a link another client
 *     wrote with another scheme is neither rendered nor followed, and the
 *     server's projection drops the mark (`./projection.ts`).
 *
 * An image (A32h, Islestone's 4.4c) names one of the page's own embedded files by
 * id. `PAGE_SCHEMA_REVISION` is 3 since it. Adding a node needs no
 * change to a stored state. The projections record the revision they were
 * built with (`PageContent.schemaRevision`).
 *
 * Item text (descriptions, comments) is its own smaller set,
 * `src/lib/pm/item-text-schema.ts`.
 *
 * Client-safe: no React of its own, no server import. Tiptap's API is reached
 * through `@tiptap/react`, never a direct `@tiptap/core`: tldraw brings a
 * Tiptap 2, which an import of `@tiptap/core` could resolve to.
 */
import { Node, mergeAttributes, type Extensions } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { TableKit } from '@tiptap/extension-table';
import { Details, DetailsContent, DetailsSummary } from '@tiptap/extension-details';
import { TableOfContents } from '@tiptap/extension-table-of-contents';

import { PersonMention, hardenedLink } from '../item-text-schema';
import { isRefId } from '../ref-id';

/** The node set's revision. Bump with any change to the extensions below. */
export const PAGE_SCHEMA_REVISION = 3;

/** The Yjs fragment a page's content lives in (Collaboration's default). */
export const PAGE_FRAGMENT = 'default';

/** A callout's tone: a closed set (decision 351). An unknown tone reads as `info`. */
export const CALLOUT_TONES = ['info', 'success', 'warning', 'danger'] as const;
export type CalloutTone = (typeof CALLOUT_TONES)[number];

export function normaliseCalloutTone(raw: unknown): CalloutTone {
    return typeof raw === 'string' && (CALLOUT_TONES as readonly string[]).includes(raw) ? (raw as CalloutTone) : 'info';
}

/** A heading's anchor id, as the table of contents writes it: a uuid-like token. */
export const HEADING_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The module's callout: block content under a tone (decision 351). */
export const Callout = Node.create({
    name: 'callout',
    group: 'block',
    content: 'block+',
    defining: true,
    addAttributes() {
        return {
            tone: {
                default: 'info',
                parseHTML: (el: HTMLElement) => normaliseCalloutTone(el.getAttribute('data-tone')),
                renderHTML: (attrs: { tone?: unknown }) => ({ 'data-tone': normaliseCalloutTone(attrs.tone) }),
            },
        };
    },
    parseHTML() {
        return [{ tag: 'div[data-callout]' }];
    },
    renderHTML({ HTMLAttributes }) {
        return ['div', mergeAttributes(HTMLAttributes, { 'data-callout': '' }), 0];
    },
});

/**
 * The module's table of contents: a block with no content of its own. Its
 * list is computed from the page's headings each time it is drawn (the
 * editor's node view) or exported (A27), never stored as text.
 */
export const TableOfContentsBlock = Node.create({
    name: 'tableOfContents',
    group: 'block',
    atom: true,
    selectable: true,
    draggable: false,
    parseHTML() {
        return [{ tag: 'div[data-table-of-contents]' }];
    },
    renderHTML({ HTMLAttributes }) {
        return ['div', mergeAttributes(HTMLAttributes, { 'data-table-of-contents': '' })];
    },
});

/**
 * The table-of-contents extension, which gives headings their anchor ids and
 * keeps the list of headings the `tableOfContents` node draws. Renamed so its
 * extension name does not collide with the node's (the stored name is the
 * node's; an extension's name is never stored). Its storage is
 * `editor.storage.headingAnchors`.
 */
export const HeadingAnchors = TableOfContents.extend({ name: 'headingAnchors' });

/** The reference nodes, by name: each stores `id` alone (ADR 0005 §6.3). */
export const REFERENCE_NODES = ['personMention', 'workItemMention', 'workItemEmbed', 'pageLink'] as const;
export type ReferenceNode = (typeof REFERENCE_NODES)[number];

export function isReferenceNode(name: string): name is ReferenceNode {
    return (REFERENCE_NODES as readonly string[]).includes(name);
}

/**
 * A reference node: an atom holding one `id` (a work item's or a page's),
 * never a key or a title. `data-*` names it in HTML; nothing in it is text, so
 * a projection's plain text holds none of it.
 */
function referenceNode(name: Exclude<ReferenceNode, 'personMention'>, tag: 'span' | 'div', block: boolean) {
    const marker = `data-${name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
    return Node.create({
        name,
        group: block ? 'block' : 'inline',
        inline: !block,
        atom: true,
        selectable: true,
        draggable: block,
        addAttributes() {
            return {
                id: {
                    default: null,
                    parseHTML: (el: HTMLElement) => {
                        const id = el.getAttribute('data-id');
                        return isRefId(id) ? id : null;
                    },
                    renderHTML: (attrs: { id?: unknown }) => (isRefId(attrs.id) ? { 'data-id': attrs.id } : {}),
                },
            };
        },
        parseHTML() {
            return [{ tag: `${tag}[${marker}]` }];
        },
        renderHTML({ HTMLAttributes }) {
            return [tag, mergeAttributes(HTMLAttributes, { [marker]: '' })];
        },
        renderText() {
            return '';
        },
    });
}

/** A work item as an inline chip, by id (decision 353). */
export const WorkItemMention = referenceNode('workItemMention', 'span', false);
/** A work item as a block, by id (decision 353). */
export const WorkItemEmbed = referenceNode('workItemEmbed', 'div', true);
/** Another page, by id: shown with its current title. */
export const PageLink = referenceNode('pageLink', 'span', false);

/** The image node's name, as the document stores it. */
export const PAGE_IMAGE = 'image';

/**
 * An image in a page (A32h; Islestone's decision 457, its ADR 0005 §6.7): a block
 * atom that names one embedded file of the same page by id and holds nothing
 * else. No `src`, `alt` or `title` is ever stored or parsed, so no URL and no
 * `data:` URI enters a page through it: a pasted `<img>` is not one. The browser
 * draws the file's preview copy from the page's own route; the collaboration
 * server drops a node whose id is not one of the page's embedded files. Nothing
 * in it is text. Islestone extends Tiptap's image node and replaces all of it;
 * this one is written out, so no package is added.
 */
export const PageImage = Node.create({
    name: PAGE_IMAGE,
    group: 'block',
    atom: true,
    selectable: true,
    draggable: true,
    addAttributes() {
        return {
            attachmentId: {
                default: null,
                parseHTML: (el: HTMLElement) => {
                    const id = el.getAttribute('data-attachment-id');
                    return isRefId(id) ? id : null;
                },
                renderHTML: (attrs: { attachmentId?: unknown }) => (isRefId(attrs.attachmentId) ? { 'data-attachment-id': attrs.attachmentId } : {}),
            },
        };
    },
    parseHTML() {
        return [{ tag: 'figure[data-page-image]' }];
    },
    renderHTML({ HTMLAttributes }) {
        return ['figure', mergeAttributes(HTMLAttributes, { 'data-page-image': '' })];
    },
    renderText() {
        return '';
    },
});

/** Every node, mark and attribute a page may hold (decision 351). The editor binds history to Yjs, so Tiptap's own undo is off. */
export function pageSchemaExtensions(): Extensions {
    return [
        StarterKit.configure({
            heading: { levels: [1, 2, 3] },
            link: false,
            underline: false,
            undoRedo: false,
            trailingNode: false,
        }),
        hardenedLink(),
        TableKit.configure({ table: { resizable: false } }),
        Details.configure({ persist: false }),
        DetailsSummary,
        DetailsContent,
        HeadingAnchors.configure({ anchorTypes: ['heading'] }),
        TableOfContentsBlock,
        Callout,
        PersonMention,
        WorkItemMention,
        WorkItemEmbed,
        PageLink,
        PageImage,
    ];
}
