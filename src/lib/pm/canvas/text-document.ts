/**
 * A canvas read as text (Islestone module A29a, A30a; Islestone's `canvasDoc`
 * in `src/app-layer/usecases/page-version.ts`, sub-phase 4.1e, same licensor):
 * its shapes in reading order, as a page document holding one list. It is what
 * a reader is shown when the drawing cannot be (the collaboration service is
 * away, the editor failed), the canvas's text alternative, and its Markdown and
 * print.
 *
 * One item a shape, its lines kept. Every text is a text node, so nothing a
 * shape holds becomes markup. A work item shape is a page's own work-item chip
 * (its id alone), so what it says is read for each reader and "No access" where
 * they may not see it; Islestone leaves it out. Pure and client-safe.
 */
import type { PageJsonNode } from '../pages/markdown';
import type { PageKindValue } from '../pages/types';
import { canvasReadingOrder } from './projection';
import { shapeText, WORK_ITEM_SHAPE_TYPE, type CanvasContent, type CanvasShapeRecord } from './schema';

/** What a shape is in a list, or nothing for one that says nothing. */
function shapeNodes(shape: CanvasShapeRecord): PageJsonNode[] {
    if (shape.type === WORK_ITEM_SHAPE_TYPE) return [{ type: 'workItemMention', attrs: { id: shape.props.workItemId } }];
    const text = shapeText(shape).trim();
    return text ? text.split('\n').flatMap((line, i): PageJsonNode[] => [...(i > 0 ? [{ type: 'hardBreak' }] : []), ...(line ? [{ type: 'text', text: line }] : [])]) : [];
}

/** A stored canvas (`PageContent.contentJson`, validated when it was stored) as a page document: a list, or an empty document. */
export function canvasTextDocument(content: CanvasContent): PageJsonNode {
    const shapes = content.records.filter((r): r is CanvasShapeRecord => r.typeName === 'shape');
    const items = canvasReadingOrder(shapes, content.records.find((r) => r.typeName === 'page')?.id ?? null)
        .map(shapeNodes)
        .filter((nodes) => nodes.length > 0)
        .map((nodes): PageJsonNode => ({ type: 'listItem', content: [{ type: 'paragraph', content: nodes }] }));
    return { type: 'doc', content: items.length > 0 ? [{ type: 'bulletList', content: items }] : [] };
}

/** A page's stored projection as the document a reader is shown: a text page's own, a canvas's list. `null`: nothing stored. */
export function storedDocumentOf(kind: PageKindValue, contentJson: string | null): Record<string, unknown> | null {
    if (contentJson === null) return null;
    const stored: unknown = JSON.parse(contentJson);
    return (kind === 'CANVAS' ? canvasTextDocument(stored as CanvasContent) : stored) as Record<string, unknown>;
}
