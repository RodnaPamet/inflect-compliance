/**
 * The canvas schema's upgrade path (Islestone module A30a, A34d, A32h; Islestone's
 * `src/lib/canvas/schema-upgrade.ts`, sub-phases 4.2c and 4.6a, same licensor;
 * its owner decision 387).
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
 *   - 2 to 3: revision 3 adds an electrical design's four shapes, the terminal
 *     binding and what the document record's `meta` may hold, and changes nothing
 *     else, so every record of revision 2 stands. tldraw's store schema changes
 *     with it, so the step takes the stored one away as the first does. Every
 *     canvas stored before it is a whiteboard, so none holds an electrical record
 *     to carry. It is Islestone's revisions 4 to 10 in one.
 *   - 3 to 4 (A32h): revision 4 adds images, tldraw's own image shape and asset,
 *     whose migration sequences tldraw's schema always held, so the stored one
 *     stays. Every record of revision 3 is one of revision 4 as it stands. A tab
 *     still on revision 3, which would drop an image, opens the canvas read-only.
 *   - 4 to 5 (#6913): revision 5 lets an array layout name the equipment library's
 *     entry its module was copied from. A prop adds no migration sequence, so the
 *     stored tldraw schema stays, and every record of revision 4 stands. A tab
 *     still on revision 4, which would drop such a layout, opens the canvas read-only.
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
    2: (meta) => {
        meta.delete(CANVAS_META_TLDRAW_SCHEMA);
        meta.set(CANVAS_META_REVISION, 3);
    },
    3: (meta) => void meta.set(CANVAS_META_REVISION, 4),
    4: (meta) => void meta.set(CANVAS_META_REVISION, 5),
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
