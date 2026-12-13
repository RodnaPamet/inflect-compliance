'use client';

/**
 * The account's next follow-up (Inflect Business P05.2): the earliest open
 * task on the account that the reader may see, as the server chose it, with
 * a way to add another. A task on a private account is its owner's alone, so
 * another reader sees none here. Opening the task lands on the task page
 * with its sheet open.
 */
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { useCrmHref, useCrmT, useMemberName } from '../../_shared/use-crm-ui';
import { TaskDue } from '../../tasks/TaskDue';
import { TaskFormModal } from '../../tasks/TaskFormModal';
import { TASK_STATUS_VARIANT, type CrmTaskRow } from '../../tasks/task-ui';

export function AccountNextTask({
    account,
    task,
    mayCreate,
    mayAssign,
}: {
    account: { id: string; name: string };
    task: CrmTaskRow | null;
    /** May add a task on this account (`crm.accounts_manage`, and its owner for a private one). */
    mayCreate: boolean;
    /** May give a new task to someone else. */
    mayAssign: boolean;
}) {
    const t = useCrmT();
    const href = useCrmHref();
    const router = useRouter();
    const assigneeName = useMemberName(t('crm.common.unknownMember'));
    const [creating, setCreating] = useState(false);

    return (
        <Card className="space-y-compact" data-testid="crm-account-next-task">
            <div className="flex flex-wrap items-center justify-between gap-compact">
                <Heading level={3}>{t('crm.tasks.next.title')}</Heading>
                {mayCreate && (
                    <Button variant="secondary" size="sm" icon={<Plus />} onClick={() => setCreating(true)} id="crm-account-task-new">
                        {t('crm.tasks.newTask')}
                    </Button>
                )}
            </div>
            {task ? (
                <div className="space-y-tight text-sm" id="crm-account-next-task-row">
                    <Link
                        href={href(`crm/tasks?when=open&who=team&task=${encodeURIComponent(task.id)}`)}
                        className="font-medium text-content-info hover:underline"
                        id="crm-account-next-task-open"
                    >
                        {task.title}
                    </Link>
                    <div className="flex flex-wrap items-center gap-compact text-content-muted">
                        <StatusBadge variant={TASK_STATUS_VARIANT[task.status]} size="sm">
                            {t(`crm.tasks.status.${task.status}`)}
                        </StatusBadge>
                        <TaskDue task={task} id="crm-account-next-task-due" />
                        <span>{assigneeName(task.assigneeUserId) ?? t('crm.tasks.unassigned')}</span>
                    </div>
                </div>
            ) : (
                <p className="text-sm text-content-muted" id="crm-account-next-task-none">
                    {t('crm.tasks.next.none')}
                </p>
            )}
            <TaskFormModal
                open={creating}
                account={account}
                mayAssign={mayAssign}
                onClose={() => setCreating(false)}
                onDone={() => {
                    setCreating(false);
                    router.refresh();
                }}
            />
        </Card>
    );
}
