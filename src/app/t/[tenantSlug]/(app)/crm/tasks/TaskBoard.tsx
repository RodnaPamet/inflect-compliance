'use client';

/**
 * The task board (Inflect Business P05.2): To do, In progress and Done, each
 * holding the tasks the list read, in the list's order. The board and the
 * list are one read under one set of filters, so a task is on the board
 * exactly when it is in the list, under the same id. A cancelled task is on
 * no column.
 *
 * A card's buttons are the task commands themselves (start, complete,
 * reopen), each naming the version the list read; everything else is in the
 * task's sheet.
 */
import { Heading } from '@/components/ui/typography';
import { cn } from '@inflect/ui/lib/cn';
import { Button } from '@/components/ui/button';
import { ShadedRow } from '@/components/ui/shaded-row';
import { TextButton } from '@/components/ui/text-link';
import { useCrmT } from '../_shared/use-crm-ui';
import { TaskDue } from './TaskDue';
import { TASK_BOARD_COLUMNS, tasksByColumn, type CrmTaskRow } from './task-ui';
import type { TaskCommands } from './use-task-commands';

export interface TaskBoardProps {
    tasks: readonly CrmTaskRow[];
    /** More tasks than the board shows: the columns then say so. */
    partial: boolean;
    selectedId: string | null;
    assigneeName: (userId: string | null) => string | null;
    commands: TaskCommands;
    onOpen: (taskId: string) => void;
}

export function TaskBoard({ tasks, partial, selectedId, assigneeName, commands, onOpen }: TaskBoardProps) {
    const t = useCrmT();
    const byColumn = tasksByColumn(tasks);
    return (
        <div className="space-y-default">
            {partial && <p className="text-xs text-content-muted">{t('crm.tasks.board.partial')}</p>}
            <div className="grid grid-cols-1 gap-default md:grid-cols-3" id="crm-tasks-board" data-testid="crm-tasks-board">
                {TASK_BOARD_COLUMNS.map((status) => {
                    const cards = byColumn[status];
                    return (
                        <section
                            key={status}
                            aria-labelledby={`crm-tasks-column-${status}-title`}
                            data-testid={`crm-tasks-column-${status}`}
                            className="flex flex-col gap-compact rounded-lg bg-bg-muted p-3"
                        >
                            <header className="flex items-center justify-between gap-compact">
                                <Heading level={3} id={`crm-tasks-column-${status}-title`}>
                                    {t(`crm.tasks.status.${status}`)}
                                </Heading>
                                <span className="text-xs tabular-nums text-content-muted" id={`crm-tasks-column-${status}-count`}>
                                    {cards.length}
                                </span>
                            </header>
                            {cards.length === 0 ? (
                                <p className="text-xs text-content-muted">{t('crm.tasks.board.emptyColumn')}</p>
                            ) : (
                                <ul className="flex flex-col gap-compact" aria-label={t('crm.tasks.board.cards', { status: t(`crm.tasks.status.${status}`) })}>
                                    {cards.map((task) => (
                                        <TaskCard
                                            key={task.id}
                                            task={task}
                                            selected={task.id === selectedId}
                                            assigneeName={assigneeName}
                                            commands={commands}
                                            onOpen={onOpen}
                                        />
                                    ))}
                                </ul>
                            )}
                        </section>
                    );
                })}
            </div>
        </div>
    );
}

function TaskCard({
    task,
    selected,
    assigneeName,
    commands,
    onOpen,
}: {
    task: CrmTaskRow;
    selected: boolean;
    assigneeName: (userId: string | null) => string | null;
    commands: TaskCommands;
    onOpen: (taskId: string) => void;
}) {
    const t = useCrmT();
    const busy = commands.busyId === task.id;
    const open = task.status === 'TO_DO' || task.status === 'IN_PROGRESS';
    return (
        <ShadedRow
            as="li"
            selected={selected}
            data-testid={`crm-task-card-${task.id}`}
            data-status={task.status}
            aria-busy={busy || undefined}
            className={cn('space-y-tight text-sm', busy && 'opacity-70')}
        >
            <TextButton className="text-left font-medium" onClick={() => onOpen(task.id)} id={`crm-task-open-${task.id}`}>
                {task.title}
            </TextButton>
            <p className="break-words text-content-muted">{task.accountName}</p>
            <dl className="grid grid-cols-[auto_1fr] gap-x-2 text-xs text-content-muted">
                <dt>{t('crm.tasks.field.due')}</dt>
                <dd>
                    <TaskDue task={task} />
                </dd>
                <dt>{t('crm.tasks.field.assignee')}</dt>
                <dd className="break-words">{assigneeName(task.assigneeUserId) ?? t('crm.tasks.unassigned')}</dd>
            </dl>
            {task.canWork && (
                <div className="flex flex-wrap gap-compact">
                    {task.status === 'TO_DO' && (
                        <Button variant="secondary" size="xs" disabled={busy} onClick={() => void commands.send(task, 'start')} id={`crm-task-start-${task.id}`}>
                            {t('crm.tasks.command.start')}
                        </Button>
                    )}
                    {open && (
                        <Button variant="secondary" size="xs" disabled={busy} onClick={() => void commands.send(task, 'complete')} id={`crm-task-complete-${task.id}`}>
                            {t('crm.tasks.command.complete')}
                        </Button>
                    )}
                    {task.status === 'DONE' && (
                        <Button variant="secondary" size="xs" disabled={busy} onClick={() => void commands.send(task, 'reopen')} id={`crm-task-reopen-${task.id}`}>
                            {t('crm.tasks.command.reopen')}
                        </Button>
                    )}
                </div>
            )}
        </ShadedRow>
    );
}
