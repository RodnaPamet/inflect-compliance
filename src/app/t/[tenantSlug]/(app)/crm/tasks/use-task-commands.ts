'use client';

/**
 * Send one command to a CRM task (Inflect Business P05.2): start, complete,
 * reopen, cancel, reassign or reschedule, always naming the version the
 * screen read. A task changed meanwhile is refused (409 `CRM_STALE_VERSION`)
 * and the screen reads it again, so a command never lands on a task the
 * person has not seen. A command the task has already had is answered as it
 * is, so pressing twice records one fact.
 */
import { useCallback, useState } from 'react';
import { useToast } from '@/components/ui/hooks';
import { crmSend } from '@/lib/crm/send';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { useCrmT } from '../_shared/use-crm-ui';
import type { CrmTaskRow } from './task-ui';

export type TaskCommand = 'start' | 'complete' | 'reopen' | 'cancel' | 'reassign' | 'reschedule';

/** What each command may carry besides the version. */
export type TaskCommandExtra =
    | { assigneeUserId: string | null }
    | { deadline: { kind: 'DATE'; on: string } | null }
    | Record<string, never>;

export interface TaskCommands {
    send: (task: Pick<CrmTaskRow, 'id' | 'version'>, command: TaskCommand, extra?: TaskCommandExtra) => Promise<boolean>;
    /** The task a command is on its way for, if any. */
    busyId: string | null;
}

export function useTaskCommands({ onSettled }: { onSettled: () => void }): TaskCommands {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    const toast = useToast();
    const [busyId, setBusyId] = useState<string | null>(null);

    const send = useCallback<TaskCommands['send']>(
        async (task, command, extra = {}) => {
            setBusyId(task.id);
            const result = await crmSend(
                apiUrl(`/crm/tasks/${task.id}/${command}`),
                'POST',
                { expectedVersion: task.version, ...extra },
                t('crm.tasks.command.failed'),
            );
            setBusyId(null);
            if (result.ok) toast.success(t(`crm.tasks.command.done.${command}`));
            else if (result.reason === 'CRM_STALE_VERSION') toast.error(t('crm.tasks.command.stale'));
            else toast.error(result.message);
            // Read again either way: after a refusal the screen shows the task as the server holds it.
            onSettled();
            return result.ok;
        },
        [apiUrl, t, toast, onSettled],
    );

    return { send, busyId };
}
