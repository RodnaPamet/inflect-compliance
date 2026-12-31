'use client';

/**
 * One CRM task beside the list or the board (Inflect Business P05.2): its
 * account, status, deadline, assignee and description. A person who may work
 * it starts, completes, reopens or cancels it, moves its deadline to another
 * day, or hands it on (a sales manager to anyone; anybody else to
 * themselves). Every change is a task command naming the version the sheet
 * read, and the sheet reads the task again after each one, so it always
 * shows the task as the server holds it. Each command leaves its fact on the
 * account's timeline.
 */
import { useEffect } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Sheet } from '@/components/ui/sheet';
import { StatusBadge } from '@/components/ui/status-badge';
import { UserCombobox } from '@/components/ui/user-combobox';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { useCrmHref, useCrmT } from '../_shared/use-crm-ui';
import { TaskDue } from './TaskDue';
import { TASK_STATUS_VARIANT, taskRowOf, type CrmTaskRow } from './task-ui';
import type { TaskCommands } from './use-task-commands';

export function TaskSheet({
    taskId,
    refreshToken,
    mayAssign,
    assigneeName,
    commands,
    onClose,
}: {
    taskId: string;
    /** Changes whenever a command on any task settles, so the sheet reads its task again. */
    refreshToken: number;
    /** Holds `crm.team_manage`: may hand a task to anyone. */
    mayAssign: boolean;
    assigneeName: (userId: string | null) => string | null;
    commands: TaskCommands;
    onClose: () => void;
}) {
    const t = useCrmT();
    const href = useCrmHref();
    const { tenantSlug, userId } = useTenantContext();
    const { data, error, mutate } = useTenantSWR<Parameters<typeof taskRowOf>[0]>(`/crm/tasks/${taskId}`);

    useEffect(() => {
        if (refreshToken > 0) void mutate();
    }, [refreshToken, mutate]);

    const task: CrmTaskRow | null = data ? taskRowOf(data) : null;
    const title = task?.title ?? t('crm.tasks.sheet.loading');
    const busy = task !== null && commands.busyId === task.id;
    const open = task !== null && (task.status === 'TO_DO' || task.status === 'IN_PROGRESS');

    return (
        <Sheet open onOpenChange={(next) => !next && onClose()} size="md" title={title}>
            <Sheet.Header title={title} description={task ? task.accountName : undefined} />
            <Sheet.Body>
                <div className="space-y-section" id="crm-task-sheet" data-testid="crm-task-sheet">
                    {error && !data && (
                        <InlineNotice variant="error" id="crm-task-sheet-error">
                            {t('crm.tasks.sheet.loadFailed')}
                        </InlineNotice>
                    )}
                    {!data && !error && <p className="text-sm text-content-muted">{t('crm.tasks.sheet.loading')}</p>}
                    {task && (
                        <>
                            {task.canWork && (
                                <div className="flex flex-wrap gap-compact" id="crm-task-sheet-commands">
                                    {task.status === 'TO_DO' && (
                                        <Button variant="secondary" size="sm" disabled={busy} onClick={() => void commands.send(task, 'start')} id="crm-task-sheet-start">
                                            {t('crm.tasks.command.start')}
                                        </Button>
                                    )}
                                    {open && (
                                        <Button variant="secondary" size="sm" disabled={busy} onClick={() => void commands.send(task, 'complete')} id="crm-task-sheet-complete">
                                            {t('crm.tasks.command.complete')}
                                        </Button>
                                    )}
                                    {!open && (
                                        <Button variant="secondary" size="sm" disabled={busy} onClick={() => void commands.send(task, 'reopen')} id="crm-task-sheet-reopen">
                                            {t('crm.tasks.command.reopen')}
                                        </Button>
                                    )}
                                    {open && (
                                        <Button variant="secondary" size="sm" disabled={busy} onClick={() => void commands.send(task, 'cancel')} id="crm-task-sheet-cancel">
                                            {t('crm.tasks.command.cancel')}
                                        </Button>
                                    )}
                                    {!mayAssign && task.assigneeUserId !== userId && !task.private && (
                                        <Button
                                            variant="secondary"
                                            size="sm"
                                            disabled={busy}
                                            onClick={() => void commands.send(task, 'reassign', { assigneeUserId: userId })}
                                            id="crm-task-sheet-take"
                                        >
                                            {t('crm.tasks.command.take')}
                                        </Button>
                                    )}
                                </div>
                            )}
                            <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-sm md:grid-cols-[auto_1fr] md:items-center">
                                <dt className="text-content-muted">{t('crm.tasks.field.account')}</dt>
                                <dd>
                                    <Link href={href(`crm/accounts/${task.accountId}`)} className="text-content-info hover:underline" id="crm-task-sheet-account">
                                        {task.accountName}
                                    </Link>
                                </dd>
                                <dt className="text-content-muted">{t('crm.tasks.field.status')}</dt>
                                <dd className="flex flex-wrap items-center gap-compact">
                                    <StatusBadge variant={TASK_STATUS_VARIANT[task.status]} size="sm">
                                        {t(`crm.tasks.status.${task.status}`)}
                                    </StatusBadge>
                                    {task.private && <span className="text-xs text-content-muted">{t('crm.tasks.privateHint')}</span>}
                                </dd>
                                <dt className="text-content-muted">{t('crm.tasks.field.due')}</dt>
                                <dd className="space-y-tight">
                                    <TaskDue task={task} id="crm-task-sheet-due" />
                                    {task.canWork && open && (
                                        <DatePicker
                                            id="crm-task-sheet-reschedule"
                                            aria-label={t('crm.tasks.sheet.reschedule')}
                                            className="w-full md:w-64"
                                            clearable
                                            align="start"
                                            disabled={busy}
                                            placeholder={t('crm.tasks.sheet.reschedule')}
                                            value={task.deadline?.kind === 'DATE' ? parseYMD(task.deadline.on) : null}
                                            onChange={(next) => {
                                                const on = toYMD(next);
                                                const current = task.deadline?.kind === 'DATE' ? task.deadline.on : null;
                                                if (on === current) return;
                                                void commands.send(task, 'reschedule', { deadline: on ? { kind: 'DATE', on } : null });
                                            }}
                                        />
                                    )}
                                </dd>
                                <dt className="text-content-muted">{t('crm.tasks.field.assignee')}</dt>
                                <dd>
                                    {task.canWork && mayAssign && !task.private ? (
                                        <UserCombobox
                                            tenantSlug={tenantSlug}
                                            seatsOf="CRM"
                                            id="crm-task-sheet-assignee"
                                            selectedId={task.assigneeUserId}
                                            disabled={busy}
                                            placeholder={t('crm.tasks.unassigned')}
                                            onChange={(next) => {
                                                if (next !== task.assigneeUserId) void commands.send(task, 'reassign', { assigneeUserId: next });
                                            }}
                                        />
                                    ) : (
                                        <span id="crm-task-sheet-assignee-name">{assigneeName(task.assigneeUserId) ?? t('crm.tasks.unassigned')}</span>
                                    )}
                                </dd>
                                <dt className="text-content-muted">{t('crm.tasks.field.createdBy')}</dt>
                                <dd>{assigneeName(task.createdByUserId) ?? t('crm.common.unknownMember')}</dd>
                                {task.completedAt && (
                                    <>
                                        <dt className="text-content-muted">{t('crm.tasks.field.completedAt')}</dt>
                                        <dd>{formatDateTime(task.completedAt)}</dd>
                                    </>
                                )}
                            </dl>
                            {task.description && (
                                <p className="whitespace-pre-wrap break-words text-sm text-content-default" id="crm-task-sheet-description">
                                    {task.description}
                                </p>
                            )}
                        </>
                    )}
                </div>
            </Sheet.Body>
        </Sheet>
    );
}
