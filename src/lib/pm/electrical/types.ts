/**
 * Client-safe shapes of the electrical design reads (Islestone module A34a;
 * Islestone's `src/lib/electrical/types.ts`, sub-phase 4.6a, same licensor).
 */
import type { AttachmentData } from '@/lib/pm/files/attachments';

/** Settings → Electrical design (decision 411): the switch and its version (`0` while no row is saved). */
export interface ElectricalDesignSettingsData {
    enabled: boolean;
    version: number;
}

/**
 * The canvas kinds "New canvas" offers (decision 401), asked on the server:
 * a whiteboard always, an electrical design and the "Solar single-line
 * diagram" starter (decision 412) while the setting is on.
 */
export interface CanvasKindOffer {
    electricalDesign: boolean;
}

/** An electrical design's documentation pack PDF (A34j; Islestone's decision 408), as its Tables view reads it. */
export interface ElectricalPackPdfData {
    /** The live PDF, read like every file of the canvas; null while none was made, or it is withheld. */
    pdf: AttachmentData | null;
    /** There is one, and it names a work item that not everybody who reads the canvas may see now: it is given to nobody, and can be made again. */
    withheld?: true;
    /** The drawing was stored after it, or an underlay it drew, or could not draw yet, has changed. */
    stale: boolean;
    /** Whether the reader may ask for one now, asked on the server. */
    viewer: { request: boolean };
}
