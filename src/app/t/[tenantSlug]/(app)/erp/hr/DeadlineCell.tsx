'use client';

/** A register deadline: its day, and how near it is in words and colour (Inflect Business P22.2). */
import { StatusBadge } from '@/components/ui/status-badge';
import type { DeadlineState } from '@/lib/erp/hr/wire';
import { formatDate } from '@inflect/ui/lib/format-date';
import { DEADLINE_VARIANT } from './hr-ui';
import { useHrT } from './use-hr-ui';

export function DeadlineCell({ dueOn, state }: { dueOn: string; state: DeadlineState | null }) {
    const t = useHrT();
    return (
        <span className="inline-flex flex-wrap items-center gap-tight">
            <span className="whitespace-nowrap">{formatDate(dueOn)}</span>
            {state && (
                <StatusBadge variant={DEADLINE_VARIANT[state]} size="sm">
                    {t(`erp.hr.deadlineState.${state}`)}
                </StatusBadge>
            )}
        </span>
    );
}
