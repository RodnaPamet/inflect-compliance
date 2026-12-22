/**
 * The canvas schema's upgrade path (Islestone module A30a; Islestone's
 * `src/lib/canvas/schema-upgrade.ts`, sub-phase 4.2c, same licensor; its owner
 * decision 387).
 *
 * The collaboration server runs `upgradeCanvasDoc` on every canvas document it
 * loads, before any client syncs it, so a document is never written by two
 * revisions. Each step carries a document from one revision to the next:
 *
 *   - 1 to 2: revision 2 adds the work item shape and changes nothing else, so
 *     every record of revision 1 is one of revision 2 as it stands. tldraw's
 *     serialised store schema changes with it (the new shape type is one more
 *     migration sequence) and nothing here holds tldraw code to state it, so
 *     the step takes the stored one away; the first client to write states its
 *     own (`yjs-binding.ts`). A tab still on revision 1 then opens the canvas
 *     read-only, "saved by a newer version of the app".
 *
 * A document with no revision (never written) is left alone, and so is one at a
 * revision this code does not know: its clients read it, and write once they
 * are reloaded. A Yjs document in, changed in one transaction with the
 * caller's origin.
 */
import type * as Y from 'yjs';

import { CANVAS_META_MAP, CANVAS_META_REVISION, CANVAS_META_TLDRAW_SCHEMA, CANVAS_SCHEMA_REVISION } from './schema';

/** The steps, by the revision they start from. Each leaves every record of the old revision valid at the new one. */
const STEPS: Readonly<Partial<Record<number, (meta: Y.Map<unknown>) => void>>> = {
    1: (meta) => {
        meta.delete(CANVAS_META_TLDRAW_SCHEMA);
        meta.set(CANVAS_META_REVISION, 2);
    },
};

/** Carry a canvas document to `CANVAS_SCHEMA_REVISION`; `null` when it was there, empty, or past what this code knows. */
export function upgradeCanvasDoc(doc: Y.Doc, origin?: unknown): { from: number; to: number } | null {
    const meta = doc.getMap<unknown>(CANVAS_META_MAP);
    const from = meta.get(CANVAS_META_REVISION);
    if (typeof from !== 'number' || !Number.isInteger(from) || from >= CANVAS_SCHEMA_REVISION) return null;
    let at = from;
    doc.transact(() => {
        for (let step = STEPS[at]; step && at < CANVAS_SCHEMA_REVISION; step = STEPS[at]) {
            step(meta);
            at += 1;
        }
    }, origin);
    return at === from ? null : { from, to: at };
}
