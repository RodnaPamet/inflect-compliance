'use client';

/**
 * The PM work-item views' badges: a state (its name, toned by its category)
 * and a priority (Islestone module A3; Islestone's `badges.tsx`, same
 * licensor; the review mark arrives with A13).
 */
import { useTranslations } from 'next-intl';

import { StatusBadge } from '@/components/ui/status-badge';
import type { WorkflowStateCategory, WorkItemPriority } from '@/lib/pm/work-items/types';

import { PRIORITY_BADGE, STATE_CATEGORY_BADGE } from './presentation';

export function StateBadge({ name, category }: { name: string | null | undefined; category: WorkflowStateCategory }) {
    const tState = useTranslations('modules.pm.workItems');
    const badge = STATE_CATEGORY_BADGE[category];
    return (
        <StatusBadge variant={badge.variant} icon={null} size="sm">
            {name ?? tState(badge.labelKey)}
        </StatusBadge>
    );
}

export function PriorityBadge({ priority }: { priority: WorkItemPriority }) {
    const tPriority = useTranslations('modules.pm.workItems');
    if (priority === 'NONE') return null;
    const badge = PRIORITY_BADGE[priority];
    return (
        <StatusBadge variant={badge.variant} icon={null} size="sm" tone="subtle">
            {tPriority(badge.labelKey)}
        </StatusBadge>
    );
}
