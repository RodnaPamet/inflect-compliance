/**
 * What a canvas offers its viewer beyond drawing (Islestone module A30a, A30c;
 * Islestone's `canvas.policies.ts`, sub-phases 4.2c and 4.2d, same licensor; its
 * owner decisions 377, 381, 384 and 392 to 394). A canvas is a page, so it has no key of its
 * own: these are the predicates the usecases and routes assert, combined,
 * asked on the server and handed to the editor, never a key in a component.
 *
 *   - `placeItems`: putting a work item shape on the canvas is an edit of it
 *     (`pm_pages.edit`, which the collaboration server decides); finding the
 *     item and drawing its card read work items and their configuration.
 *   - `createWorkItems`: the route's `pm_work_items.create` as well.
 *   - `addDependencies`: the relation is the items', so the relation route's
 *     `pm_work_items.edit`, whatever the canvas takes.
 *   - `tidyUp`: an edit of the canvas alone, whoever reads work items.
 *   - `export`: whoever reads the canvas may take its drawing out, recorded.
 *
 * An archived project's canvas takes no write (409 `PROJECT_ARCHIVED`).
 */
import type { CanvasAffordances } from '@/lib/pm/canvas/work-items';

import { mayEditPages, mayReadPages, type PageViewer } from './page';
import { mayReadWorkConfig } from './work-config';
import { mayCreateWorkItem, mayEditWorkItems, mayReadWorkItems } from './work-item';

export function canvasAffordances(ctx: PageViewer, opts: { archived?: boolean } = {}): CanvasAffordances {
    const reads = mayReadWorkItems(ctx) && mayReadWorkConfig(ctx);
    const writable = !opts.archived && mayEditPages(ctx);
    return {
        placeItems: reads && writable,
        createWorkItems: reads && writable && mayCreateWorkItem(ctx),
        addDependencies: reads && mayEditWorkItems(ctx),
        tidyUp: writable,
        export: mayReadPages(ctx),
    };
}
