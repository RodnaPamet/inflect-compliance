/**
 * The PM module's saved views: the shape of `SavedView.configJson`,
 * validated on every write (Islestone module A5a; Islestone's
 * `src/lib/schemas/saved-view.ts`, same licensor, cut to what the module's
 * views have today: the work-item filters, the list's sorts (A5b), the
 * board's lanes, the list, board, timeline (A15) and calendar (A17) layouts).
 * The request schemas are `src/app-layer/schemas/pm/saved-view.schemas.ts`.
 *
 * A later area widens a list here when its views arrive (cycles A6,
 * milestones A7, waiting on A10).
 * A stored configuration that no longer parses reads as the defaults, never as
 * a failed list (`toSavedViewDto`), so a narrowing never breaks a page.
 *
 * Caps follow the filter presets inflect ships (64-character names) and
 * Teable's safety limits (bd8cfc054f521f6f9019f62dec2f9fcb1273ecec, MIT;
 * pattern only, as Islestone recorded). Client-safe.
 */
import { z } from 'zod';

import { isListOrder, LIST_SORTS } from './list-sorts';

/** The filter keys a view stores: the work-item filters (`filter-defs.ts`) or a field's `cf.<fieldId>`. */
export const VIEW_FILTER_KEYS = ['stateCategory', 'stateId', 'priority', 'typeId', 'labelId', 'assigneeId', 'projectId', 'cycleId', 'milestoneId', 'waitingOnId', 'reviewerId', 'delegate', 'goalId', 'initiativeId', 'due'] as const;

/** The named list orders a view stores (the list route's `order`); a field's `cf:<fieldId>` is accepted too. */
export const VIEW_ORDERS = LIST_SORTS;

/** The board's lanes a view stores (`LANE_BY_VALUES`, `board/board-model.ts`); a field's `cf:<fieldId>` too (A5c3). */
export const VIEW_LANES = ['none', 'assignee', 'priority', 'type', 'label', 'project', 'cycle', 'milestone', 'waitingOn'] as const;

const FIELD_LANE = /^cf:[A-Za-z0-9_-]{1,64}$/;

/** The layouts a view stores: every one the database's `ViewLayout` holds. */
export const SAVED_VIEW_LAYOUTS = ['LIST', 'BOARD', 'TIMELINE', 'CALENDAR'] as const;

/** The timeline's zoom levels (A15). */
export const TIMELINE_ZOOMS = ['day', 'week', 'month', 'quarter'] as const;

export const TimelineConfigSchema = z
    .object({
        zoom: z.enum(TIMELINE_ZOOMS),
        showCriticalPath: z.boolean(),
        showNoDates: z.boolean(),
    })
    .strict();

export const CalendarConfigSchema = z
    .object({
        showCycles: z.boolean(),
        showMilestones: z.boolean(),
    })
    .strict();

const FIELD_FILTER = /^cf\.[A-Za-z0-9_-]{1,64}$/;

export const FilterKey = z
    .string()
    .refine((k) => (VIEW_FILTER_KEYS as readonly string[]).includes(k) || FIELD_FILTER.test(k), 'Unknown filter.');

/** The filter system's state: key → selected values. */
export const SavedViewFiltersSchema = z
    .record(FilterKey, z.array(z.string().min(1).max(64)).max(100))
    .refine((r) => Object.keys(r).length <= 30, 'At most 30 filters.');

export const PmSavedViewConfigSchema = z
    .object({
        filters: SavedViewFiltersSchema.default({}),
        /** The search text. */
        q: z.string().max(200).optional(),
        sort: z
            .string()
            .max(70)
            .refine((o) => isListOrder(o), 'Unknown sort.')
            .default('manual'),
        direction: z.enum(['asc', 'desc']).optional(),
        /** The board's swimlanes. */
        laneBy: z
            .string()
            .max(70)
            .refine((l) => (VIEW_LANES as readonly string[]).includes(l) || FIELD_LANE.test(l), 'Unknown swimlanes.')
            .default('none'),
        /** The list's visible column ids, in order. */
        columns: z.array(z.string().min(1).max(70)).max(60).optional(),
        /** The timeline's settings (A15): its zoom, the critical path and the "No dates" list. */
        timeline: TimelineConfigSchema.optional(),
        /** The calendar's settings (A17): whether it shows cycles, and milestones and due dates. */
        calendar: CalendarConfigSchema.optional(),
    })
    .strict();

export type PmSavedViewConfig = z.infer<typeof PmSavedViewConfigSchema>;
