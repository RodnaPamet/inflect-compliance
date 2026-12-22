/**
 * A canvas read as text (Islestone module A29a; Islestone's `canvasDoc` in
 * `src/app-layer/usecases/page-version.ts`, sub-phase 4.1e, same licensor): its
 * shapes' texts in reading order, as a page document holding one list. It is
 * what a reader is shown when the drawing cannot be (the collaboration service
 * is away, the editor failed), the canvas's text alternative, and its Markdown
 * and print until A30 exports the drawing.
 *
 * One item a shape, its lines kept. Every text is a text node, so nothing a
 * shape holds becomes markup. Pure and client-safe.
 */
import type { PageJsonNode } from '../pages/markdown';
import type { PageKindValue } from '../pages/types';
import { canvasTexts } from './projection';
import type { CanvasContent, CanvasShapeRecord } from './schema';

/** The texts as a page document: a list, or an empty document. */
export function canvasTextDocument(texts: readonly string[]): PageJsonNode {
    const items = texts.map((text): PageJsonNode => {
        const lines = text.split('\n').flatMap((line, i): PageJsonNode[] => [...(i > 0 ? [{ type: 'hardBreak' }] : []), ...(line ? [{ type: 'text', text: line }] : [])]);
        return { type: 'listItem', content: [{ type: 'paragraph', content: lines }] };
    });
    return { type: 'doc', content: items.length > 0 ? [{ type: 'bulletList', content: items }] : [] };
}

/** The texts a stored canvas (`PageContent.contentJson`, validated when it was stored) holds, in reading order. */
export function storedCanvasTexts(content: CanvasContent): string[] {
    const shapes = content.records.filter((r): r is CanvasShapeRecord => r.typeName === 'shape');
    return canvasTexts(shapes, content.records.find((r) => r.typeName === 'page')?.id ?? null);
}

/** A page's stored projection as the document a reader is shown: a text page's own, a canvas's texts. `null`: nothing stored. */
export function storedDocumentOf(kind: PageKindValue, contentJson: string | null): Record<string, unknown> | null {
    if (contentJson === null) return null;
    const stored: unknown = JSON.parse(contentJson);
    return (kind === 'CANVAS' ? canvasTextDocument(storedCanvasTexts(stored as CanvasContent)) : stored) as Record<string, unknown>;
}
