/**
 * The work-item references a PM page holds (Islestone module A26a; Islestone's
 * `src/lib/work-items/refs.ts`, sub-phase 4.1c, same licensor; its owner
 * decision 353): the refs read's answer and an item's "Mentioned in pages".
 * Client-safe shapes and limits.
 */
import type { PageKindValue } from '../pages/types';
import type { ReviewSummary, WorkflowStateCategory } from './types';

/** At most this many ids in one refs read (`GET /pm/work-items/refs?ids=`). */
export const WORK_ITEM_REFS_MAX = 100;

/** At most this many pages in "Mentioned in pages" (`GET /pm/work-items/:id/pages`). */
export const MENTIONING_PAGES_MAX = 50;

/**
 * One chip: the item's current key, title, state, assignee, due date and
 * review mark; or `access: 'none'`, the same for a missing, deleted or
 * invisible item (a reader learns nothing from the difference).
 */
export type WorkItemRef =
    | {
          id: string;
          access: 'read';
          key: string;
          title: string;
          stateName: string;
          stateCategory: WorkflowStateCategory;
          assigneeId: string | null;
          /** `YYYY-MM-DD`, date-only. */
          dueDate: string | null;
          review: ReviewSummary | null;
      }
    | { id: string; access: 'none' };

/** A page that names an item, as the caller may read it. */
export interface MentioningPage {
    id: string;
    title: string;
    projectId: string | null;
    /** A text page, or a canvas (A30a). */
    kind: PageKindValue;
    /** When the page first named the item (ISO). */
    firstSeenAt: string;
}

export interface MentioningPages {
    pages: MentioningPage[];
    /** False when the caller does not read pages (`pm_pages.view`): the list is empty for them. */
    readsPages: boolean;
}

/** A refs read's query: the ids, comma-separated; `null` when there are too many or one is not an id. */
export function parseRefIds(raw: string | null | undefined, max: number): string[] | null {
    if (!raw) return [];
    const ids = [...new Set(raw.split(',').map((s) => s.trim()).filter(Boolean))];
    if (ids.length > max || ids.some((id) => !/^[A-Za-z0-9_-]{1,64}$/.test(id))) return null;
    return ids;
}
