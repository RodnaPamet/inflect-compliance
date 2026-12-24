'use client';

/**
 * The PM work-item views' badges: a state (its name, toned by its category),
 * a priority, and where the item's review stands (Islestone modules A3 and
 * A13d; Islestone's `badges.tsx`, same licensor).
 */
import { useTranslations } from 'next-intl';

import { formatDate } from '@inflect/ui/lib/format-date';
import type { ReviewSummary } from '@/app-layer/domain/pm/review-steps';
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

const REVIEW_VARIANT = { planned: 'neutral', open: 'info', signedOff: 'success', returned: 'warning', withdrawn: 'neutral' } as const;

/**
 * Where the item's review stands (A13d): "Signed off", "Returned", the open
 * step with how many reviewers it still waits on and its due day. Nothing when
 * the item has no review. `compact` is the board card's: the state's word only.
 */
export function ReviewBadge({ review, compact = false }: { review: ReviewSummary | null | undefined; compact?: boolean }) {
    const tReview = useTranslations('modules.pm.workItems.review.summary');
    if (!review) return null;
    const { state, step } = review;
    const parts = state !== 'open' ? [tReview(state)] : compact || !step ? [tReview('open')] : [tReview('openStep', { step: step.name, count: step.pendingCount }), ...(step.dueOn ? [tReview('dueOn', { date: formatDate(step.dueOn) })] : [])];
    return (
        <StatusBadge variant={REVIEW_VARIANT[state]} icon={null} size="sm" tone="subtle">
            {compact ? tReview('cardMark', { state: parts[0]! }) : parts.join(' · ')}
        </StatusBadge>
    );
}
