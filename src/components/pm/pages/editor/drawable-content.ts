/**
 * What of a stored page this release can draw (Islestone module A25c; the
 * module's own). A page saved by a later release may hold nodes this one's
 * schema lacks (`src/lib/pm/pages/schema-revision.ts`), and Tiptap answers a
 * document with one such node by drawing NOTHING, with a line in the console:
 * a full page told as an empty one. So the unknown is left out by itself, with
 * what is in it, and whoever draws the rest says so.
 */
import { getSchema, type JSONContent } from '@tiptap/react';

import { pageSchemaExtensions } from '@/lib/pm/pages/schema';

const EMPTY: JSONContent = { type: 'doc', content: [{ type: 'paragraph' }] };

let schema: ReturnType<typeof getSchema> | null = null;

export function drawableContent(stored: JSONContent): { content: JSONContent; leftOut: boolean } {
    const ours = (schema ??= getSchema(pageSchemaExtensions()));
    let leftOut = false;
    const known = <T extends { type?: string }>(list: T[], names: Record<string, unknown>): T[] => {
        const kept = list.filter((one) => one.type !== undefined && one.type in names);
        leftOut ||= kept.length < list.length;
        return kept;
    };
    const walk = (node: JSONContent): JSONContent => ({
        ...node,
        ...(node.marks && { marks: known(node.marks, ours.marks) }),
        ...(node.content && { content: known(node.content, ours.nodes).map(walk) }),
    });
    const content = walk(stored);
    try {
        ours.nodeFromJSON(content).check();
        return { content, leftOut };
    } catch {
        // What is left does not hold together (a table of nothing but unknown rows): nothing is drawn, and it is said.
        return { content: EMPTY, leftOut: true };
    }
}
