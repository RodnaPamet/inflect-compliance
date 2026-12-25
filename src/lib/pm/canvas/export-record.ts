/**
 * What an export of a canvas's drawing is recorded as (Islestone module A30c):
 * shared by the editor, the route's schema and the usecase. Islestone records
 * none; here a drawing taken out of the app is an export like a page's Markdown
 * and print view (A27c).
 */

/** The files a canvas's drawing is exported as (Islestone's decision 384). */
export const CANVAS_EXPORT_FORMATS = ['png', 'svg'] as const;
/** An electrical design's tables, each a CSV file (A34e). */
export const CANVAS_EXPORT_TABLES = ['stringTable', 'billOfMaterials'] as const;
export const CANVAS_EXPORT_SCOPES = ['selection', 'canvas'] as const;

export interface CanvasDrawingExport {
    format: (typeof CANVAS_EXPORT_FORMATS)[number];
    /** The selected shapes, or every shape on the canvas. */
    scope: (typeof CANVAS_EXPORT_SCOPES)[number];
}
export interface CanvasTableExport {
    format: 'csv';
    scope: (typeof CANVAS_EXPORT_TABLES)[number];
}
export type CanvasExport = CanvasDrawingExport | CanvasTableExport;

const FILE_STEM_MAX = 60;

/**
 * The file's name from the canvas's title: its letters and digits in any script
 * (the browser names the file, so a Bulgarian title keeps its Cyrillic), lower
 * case, every other run of characters one hyphen; "canvas" when nothing is left.
 */
export function canvasFilename(title: string, format: CanvasExport['format']): string {
    const plain = title.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-');
    const stem = Array.from(plain.replace(/^-/, '')).slice(0, FILE_STEM_MAX).join('').replace(/-$/, '');
    return `${stem || 'canvas'}.${format}`;
}
