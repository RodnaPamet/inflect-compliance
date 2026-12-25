/**
 * A canvas as a PNG or SVG file, made in the browser (Islestone module A30c;
 * Islestone's `components/canvas/export/canvas-export.ts`, sub-phase 4.2d, same
 * licensor, adapted from this repository's
 * `src/lib/processes/tldraw-canvas-export.ts`; its owner decision 384): the
 * selection or the whole canvas, light or dark, with that theme's background
 * under it. No PDF and no clipboard.
 *
 * tldraw draws the shapes and embeds this app's own font files; what the process
 * canvas does with the result (the background, the download) is its own code,
 * shared. A work item's card is drawn as this reader may see it (A30a).
 *
 * The export is recorded before the file is made (`recordCanvasExport`), and the answer names the file: what cannot be recorded
 * is not handed out. An empty canvas asks nothing.
 *
 * Loaded with `import()` when a person exports; it names no tldraw, the editor
 * is typed by what is called on it.
 */
import { blobToDataUrl, downloadDataUrl, EXPORT_BG_DARK, EXPORT_BG_LIGHT, EXPORT_PADDING } from '@/lib/processes/canvas-export-shared';
import { compositeOntoBackground, EmptyCanvasExportError, injectBackgroundRect } from '@/lib/processes/tldraw-canvas-export';

import type { CanvasDrawingExport } from './export-record';

export { EmptyCanvasExportError };

interface DrawOptions {
    background: boolean;
    padding: number;
    darkMode: boolean;
}
/** The editor, as far as an export calls it. */
export interface ExportEditorLike {
    getCurrentPageShapes(): Array<{ id: string }>;
    getSelectedShapeIds(): string[];
    getSvgString(shapes: never, options: DrawOptions): Promise<{ svg: string } | undefined>;
    toImage(shapes: never, options: DrawOptions & { format: 'png' }): Promise<{ blob: Blob }>;
}

/** Export and download the selection, or the whole canvas when nothing is selected. `record` answers the file's name. */
export async function exportCanvas(
    editor: ExportEditorLike,
    { format, theme }: Pick<CanvasDrawingExport, 'format'> & { theme: 'light' | 'dark' },
    record: (made: CanvasDrawingExport) => Promise<{ filename: string }>,
): Promise<void> {
    const selected = editor.getSelectedShapeIds();
    const ids = (selected.length > 0 ? selected : editor.getCurrentPageShapes().map((s) => s.id)) as never[];
    if (ids.length === 0) throw new EmptyCanvasExportError();
    const { filename } = await record({ format, scope: selected.length > 0 ? 'selection' : 'canvas' });
    const background = theme === 'dark' ? EXPORT_BG_DARK : EXPORT_BG_LIGHT;
    const options: DrawOptions = { background: false, padding: EXPORT_PADDING, darkMode: theme === 'dark' };
    if (format === 'svg') {
        const drawn = await editor.getSvgString(ids as never, options);
        if (!drawn) throw new EmptyCanvasExportError();
        downloadDataUrl(`data:image/svg+xml;utf8,${encodeURIComponent(injectBackgroundRect(drawn.svg, background))}`, filename);
        return;
    }
    const { blob } = await editor.toImage(ids as never, { ...options, format });
    downloadDataUrl(await blobToDataUrl(await compositeOntoBackground(blob, background)), filename);
}
