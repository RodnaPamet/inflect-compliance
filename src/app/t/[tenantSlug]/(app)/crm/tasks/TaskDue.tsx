'use client';

/**
 * When a CRM task is due (Inflect Business P05.2): a calendar day for a
 * date-only deadline, a day and a time for a timed one, "Overdue" beside
 * either once it has passed while the task is open. The server decides
 * overdue in the task's own zone; the screen never works it out again.
 */
import { StatusBadge } from '@/components/ui/status-badge';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { useCrmT } from '../_shared/use-crm-ui';
import type { CrmTaskRow } from './task-ui';

export function TaskDue({ task, id }: { task: Pick<CrmTaskRow, 'deadline' | 'overdue'>; id?: string }) {
    const t = useCrmT();
    const text =
        task.deadline === null
            ? t('crm.tasks.noDeadline')
            : task.deadline.kind === 'DATE'
              ? formatDate(task.deadline.on)
              : formatDateTime(task.deadline.at);
    return (
        <span className="inline-flex flex-wrap items-center gap-compact" id={id}>
            <span className={task.deadline === null ? 'text-content-muted' : 'whitespace-nowrap text-content-default'}>{text}</span>
            {task.overdue && (
                <StatusBadge variant="error" size="sm">
                    {t('crm.tasks.overdue')}
                </StatusBadge>
            )}
        </span>
    );
}
