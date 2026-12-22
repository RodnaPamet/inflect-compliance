/**
 * The page editor's schema, shared by the browser and the collaboration
 * server (Islestone module A25; Islestone's `src/lib/pages/schema.ts`,
 * sub-phase 4.1b, same licensor; its owner decisions 345 and 351).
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
 *   - **Links** keep only the sanitiser's schemes (`http`, `https`, `mailto`,
 *     `tel`) and same-origin paths (`isAllowedPageUri`): the link extension
 *     calls it when it renders, parses and pastes, so a link another client
 *     wrote with another scheme is neither rendered nor followed, and the
 *     server's projection drops the mark (`./projection.ts`).
 *
 * Person mentions, work-item chips and embeds and page links join with A26,
 * images with A32; each raises `PAGE_SCHEMA_REVISION`. Adding a node needs no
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

import { hardenedLink } from '../item-text-schema';

/** The node set's revision. Bump with any change to the extensions below. */
export const PAGE_SCHEMA_REVISION = 1;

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
    ];
}
