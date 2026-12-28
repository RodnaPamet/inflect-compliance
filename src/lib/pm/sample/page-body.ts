/**
 * The sample project's page as a stored body (Islestone module 8.2): its Yjs
 * state and the two projections kept beside it.
 *
 * A page's content is written by the collaboration server alone, which projects
 * any state over the editor's schema because any client can send any state. This
 * body is the product's own text, so no client is trusted here: it is built from
 * plain headings, paragraphs and lists with links to items by id, by hand,
 * because a route's graph may not load the editor
 * (`tests/guards/pm-page-content-write-seam.test.ts`).
 * `tests/unit/pm-sample-project-page.test.ts` holds the projections written here
 * to the ones the server would make of the same state.
 */
import * as Y from 'yjs';

import type { SampleItemKey, SampleLine, SamplePageBlock } from './plan';

/** `PAGE_FRAGMENT` and `PAGE_SCHEMA_REVISION` of `src/lib/pm/pages/schema.ts`, which loads the editor; the test above holds them equal. */
const FRAGMENT = 'default';
const REVISION = 3;

export interface PageStartingBody {
    /** The encoded Yjs state, base64. */
    yjsState: string;
    stateBytes: number;
    contentJson: string;
    plainText: string;
    schemaRevision: number;
    /** The work items it names. */
    workItemIds: readonly string[];
}

interface JsonNode {
    type: string;
    attrs?: Record<string, string | number>;
    content?: JsonNode[];
    text?: string;
}

const HEADING_LEVEL = 2;

export function samplePageBody(blocks: readonly SamplePageBlock[], itemIds: Readonly<Record<SampleItemKey, string>>): PageStartingBody {
    const named = new Set<string>();
    const paragraph = (line: SampleLine): JsonNode => ({
        type: 'paragraph',
        content: line.map((part) => {
            if (typeof part === 'string') return { type: 'text', text: part };
            named.add(itemIds[part.item]);
            return { type: 'workItemMention', attrs: { id: itemIds[part.item] } };
        }),
    });
    const lines: string[] = [];
    const content = blocks.map((block, at): JsonNode => {
        if ('heading' in block) {
            lines.push(block.heading);
            // The anchor the table of contents would give it on the first opening, so opening the page changes nothing.
            const anchor = `sample-${at}`;
            return { type: 'heading', attrs: { id: anchor, 'data-toc-id': anchor, level: HEADING_LEVEL }, content: [{ type: 'text', text: block.heading }] };
        }
        if ('paragraph' in block) {
            lines.push(textOf(block.paragraph));
            return paragraph(block.paragraph);
        }
        lines.push(...block.list.map(textOf));
        return { type: 'bulletList', content: block.list.map((line) => ({ type: 'listItem', content: [paragraph(line)] })) };
    });

    const doc = new Y.Doc();
    try {
        doc.transact(() => doc.getXmlFragment(FRAGMENT).insert(0, content.map(toYjs)));
        const state = Y.encodeStateAsUpdate(doc);
        return {
            yjsState: Buffer.from(state).toString('base64'),
            stateBytes: state.byteLength,
            contentJson: JSON.stringify({ type: 'doc', content }),
            plainText: lines.join('\n'),
            schemaRevision: REVISION,
            workItemIds: [...named],
        };
    } finally {
        doc.destroy();
    }
}

/** A line's text: a named item is no text, as in every projection. */
const textOf = (line: SampleLine): string => line.map((part) => (typeof part === 'string' ? part : '')).join('');

function toYjs(node: JsonNode): Y.XmlElement | Y.XmlText {
    if (node.type === 'text') return new Y.XmlText(node.text);
    // Attributes are values here, not only strings: a heading's level is a number.
    const element = new Y.XmlElement<Record<string, string | number>>(node.type);
    for (const [name, value] of Object.entries(node.attrs ?? {})) element.setAttribute(name, value);
    if (node.content) element.insert(0, node.content.map(toYjs));
    return element as unknown as Y.XmlElement;
}
