/**
 * A canvas's own kind (Islestone module A34d; Islestone's
 * `src/lib/canvas/kind.ts`, sub-phase 4.6a, same licensor; its owner decision
 * 401): a whiteboard, or an electrical design, fixed when the canvas is made.
 * Free of the schema's validators, so a module that needs only the name (the
 * page reads, the collaboration usecases, a page's first load) does not load the
 * whole allowlist; `schema.ts` hands it on. Client-safe.
 */

/** `Page.canvasKind`, as stored. */
export const CANVAS_PAGE_KINDS = ['WHITEBOARD', 'ELECTRICAL_DESIGN'] as const;
export type CanvasPageKind = (typeof CANVAS_PAGE_KINDS)[number];

export const CANVAS_KINDS = ['whiteboard', 'electricalDesign'] as const;
export type CanvasKind = (typeof CANVAS_KINDS)[number];

/** `Page.canvasKind` as the canvas schema names it; a canvas with none stored is a whiteboard. */
export function canvasKindOf(stored: CanvasPageKind | null | undefined): CanvasKind {
    return stored === 'ELECTRICAL_DESIGN' ? 'electricalDesign' : 'whiteboard';
}

/** In a canvas's address: draw the solar single-line diagram on it while it is empty (Islestone's decision 412). */
export const CANVAS_STARTER_PARAM = 'starter=solar-sld';
