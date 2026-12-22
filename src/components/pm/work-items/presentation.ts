/**
 * How the PM work-item views show a state's category and an item's priority
 * (Islestone module A3; Islestone's `src/lib/work-items/presentation.ts`, same
 * licensor): the badge variant and the catalogue key of each label. A
 * `Record` over each enum, so `tsc` fails when a value is added without one.
 */
import type { WorkflowStateCategory, WorkItemPriority } from '@/lib/pm/work-items/types';

export type BadgeVariant = 'neutral' | 'info' | 'success' | 'warning' | 'error';

export const STATE_CATEGORY_BADGE: Record<WorkflowStateCategory, { variant: BadgeVariant; labelKey: string }> = {
    BACKLOG: { variant: 'neutral', labelKey: 'category.BACKLOG' },
    UNSTARTED: { variant: 'neutral', labelKey: 'category.UNSTARTED' },
    STARTED: { variant: 'info', labelKey: 'category.STARTED' },
    DONE: { variant: 'success', labelKey: 'category.DONE' },
    CANCELLED: { variant: 'warning', labelKey: 'category.CANCELLED' },
};

export const PRIORITY_ORDER: readonly WorkItemPriority[] = ['URGENT', 'HIGH', 'MEDIUM', 'LOW', 'NONE'];

export const PRIORITY_BADGE: Record<WorkItemPriority, { variant: BadgeVariant; labelKey: string }> = {
    URGENT: { variant: 'error', labelKey: 'priority.URGENT' },
    HIGH: { variant: 'warning', labelKey: 'priority.HIGH' },
    MEDIUM: { variant: 'info', labelKey: 'priority.MEDIUM' },
    LOW: { variant: 'neutral', labelKey: 'priority.LOW' },
    NONE: { variant: 'neutral', labelKey: 'priority.NONE' },
};

/** Closed categories end an item's life cycle. */
export function isClosed(category: WorkflowStateCategory): boolean {
    return category === 'DONE' || category === 'CANCELLED';
}
