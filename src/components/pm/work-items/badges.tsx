'use client';

/**
 * The PM work-item views' badges: a state (its name, toned by its category),
 * a priority, where the item's review stands, and the agent it is handed to
 * (Islestone modules A3, A13d, 6.3b and 6.3c; Islestone's `badges.tsx`, same licensor).
 */
import { Bot } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { formatDate } from '@inflect/ui/lib/format-date';
import type { ReviewSummary } from '@/app-layer/domain/pm/review-steps';
import { StatusBadge } from '@/components/ui/status-badge';
import type { DelegateDoing } from '@/lib/pm/delegate/doing';
import type { DelegateGlance } from '@/lib/pm/delegate/types';
import type { MemberAway, WorkflowStateCategory, WorkItemPriority } from '@/lib/pm/work-items/types';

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

/** Beside a person's name: why nothing new is given to them (8.1d). A guest is told no reason, and sees the name alone. */
export function AwayBadge({ away }: { away: MemberAway | undefined }) {
    const tAccess = useTranslations('modules.pm.projectAccess');
    if (away === undefined || away === 'NOT_SAID') return null;
    return (
        <StatusBadge variant="neutral" icon={null} size="sm">
            {tAccess(away === 'NO_SEAT' ? 'noSeat' : 'away')}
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

const DELEGATE_VARIANT = { PENDING: 'neutral', ACTIVE: 'info', AWAITING_INPUT: 'warning' } as const;
const DOING_VARIANT = { STARTING: 'neutral', WORKING: 'info', WAITING_FOR_APPROVAL: 'warning', HELD_BY_GUARD: 'warning', PAUSED: 'warning', BUSY: 'neutral' } as const satisfies Record<DelegateDoing, string>;

/**
 * The agent an item is handed to (6.3b): its name and, while a session is live,
 * where that stands, in words. `doing` is what one that runs here is doing now
 * (6.3c), which the item's page knows and a list does not; it takes the
 * session's place.
 */
export function DelegateMark({ delegate, doing = null }: { delegate: DelegateGlance | null | undefined; doing?: DelegateDoing | null }) {
    const tDelegate = useTranslations('modules.pm.workItems');
    if (!delegate) return null;
    return (
        <span className="inline-flex max-w-full flex-wrap items-center gap-tight">
            <span className="inline-flex min-w-0 items-center gap-1">
                <Bot className="size-4 shrink-0 text-content-muted" aria-hidden="true" />
                <span className="wrap-anywhere">{delegate.name ?? tDelegate('delegateList.removedAgent')}</span>
            </span>
            {delegate.status && (
                <StatusBadge variant={doing ? DOING_VARIANT[doing] : DELEGATE_VARIANT[delegate.status]} icon={null} size="sm" tone="subtle">
                    {doing ? tDelegate(`delegate.run.${doing}`) : tDelegate(`delegateList.status.${delegate.status}`)}
                </StatusBadge>
            )}
        </span>
    );
}

/** The board card's: the agent's mark and the state's word while a session is live, its name for a screen reader; else nothing. */
export function DelegateCardBadge({ delegate }: { delegate: DelegateGlance | null | undefined }) {
    const tDelegateCard = useTranslations('modules.pm.workItems.delegateList');
    if (!delegate?.status) return null;
    return (
        <StatusBadge variant={DELEGATE_VARIANT[delegate.status]} icon={null} size="sm" tone="subtle">
            <Bot className="size-3 shrink-0" aria-hidden="true" />
            <span className="sr-only">{tDelegateCard('cardPrefix', { agent: delegate.name ?? tDelegateCard('removedAgent') })} </span>
            {tDelegateCard(`status.${delegate.status}`)}
        </StatusBadge>
    );
}
