/**
 * Client-safe shapes of the electrical design reads (Islestone module A34a;
 * Islestone's `src/lib/electrical/types.ts`, sub-phase 4.6a, same licensor).
 */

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
