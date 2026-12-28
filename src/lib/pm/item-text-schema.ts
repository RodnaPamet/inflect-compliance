/**
 * The PM module's item-text editor extensions (Islestone; module map, F2;
 * Islestone's owner decisions 340, 351, 354 and 368): what a work item's
 * description, an item or page comment and an item template's description
 * may hold, as Tiptap builds it.
 *
 * The same set is stated without Tiptap in `./item-text.ts`, which the
 * server's validator and the renderer read; `tests/unit/pm/item-text.test.ts`
 * holds the two equal. A change to the extensions here is a change to the
 * table there, in the same pull request. Routes never import this module: it
 * loads Tiptap.
 *
 * Tiptap's API comes through `@tiptap/react`, never `@tiptap/core`, so one
 * copy of the core is loaded. Copied from Islestone (`src/lib/pages/schema.ts`,
 * the item-text subset: `core(false)` and `PersonMention`), same licensor.
 */
import { Node, mergeAttributes, type Extensions } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Link from '@tiptap/extension-link';

import { isAllowedPageUri } from './link-uri';
import { isRefId } from './ref-id';

/** What an atom that names somebody by one `id`, never a name, shares: nothing in it is text, so a projection's plain text holds none of it. */
const NAMED_BY_ID = {
    group: 'inline',
    inline: true,
    atom: true,
    selectable: true,
    draggable: false,
    renderText: () => '',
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
} as const;

/** A person (decision 354). `data-person-mention` names it in HTML. */
export const PersonMention = Node.create({
    ...NAMED_BY_ID,
    name: 'personMention',
    parseHTML() {
        return [{ tag: 'span[data-person-mention]' }];
    },
    renderHTML({ HTMLAttributes }) {
        return ['span', mergeAttributes(HTMLAttributes, { 'data-person-mention': '' })];
    },
});

/**
 * The agent a work item's comment asks (6.3d). Item text's alone: a page's schema
 * does not hold it (`./pages/schema.ts`). `data-agent-mention` names it in HTML,
 * and without an id it is no agent.
 */
export const AgentMention = Node.create({
    ...NAMED_BY_ID,
    name: 'agentMention',
    parseHTML() {
        return [{ tag: 'span[data-agent-mention][data-id]' }];
    },
    renderHTML({ HTMLAttributes }) {
        return ['span', mergeAttributes(HTMLAttributes, { 'data-agent-mention': '' })];
    },
});

/** The hardened link mark, item text's and a page's: the module's schemes, no automatic opening, safe `rel`. */
export function hardenedLink() {
    return Link.configure({
        openOnClick: false,
        autolink: true,
        linkOnPaste: true,
        HTMLAttributes: { rel: 'noopener noreferrer nofollow', target: null },
        isAllowedUri: (url) => isAllowedPageUri(url),
        shouldAutoLink: (url) => isAllowedPageUri(url),
    });
}

/**
 * The item-text set: the core blocks with headings 1 to 3 and the hardened
 * link, person mentions and the agent a comment asks. The editor binds history
 * to Yjs on pages, so Tiptap's own undo is off, as Islestone has it; the
 * item-text editor, which holds its text itself, asks for it (`undo`).
 */
export function itemTextSchemaExtensions({ undo = false }: { undo?: boolean } = {}): Extensions {
    return [
        StarterKit.configure({
            heading: { levels: [1, 2, 3] },
            link: false,
            underline: false,
            ...(undo ? {} : { undoRedo: false }),
            trailingNode: false,
        }),
        hardenedLink(),
        PersonMention,
        AgentMention,
    ];
}
