'use client';

/**
 * Send one command to a CRM conversation or to a reply written on one
 * (Inflect Business P08.2b): assign, link, unlink, close, reopen and share a
 * conversation; cancel a queued reply or record what became of one nobody
 * knows was sent. Each names the version the screen read. One changed
 * meanwhile is refused (409 `CRM_STALE_VERSION`) and the screen reads it
 * again, so a command never lands on something the person has not seen. A
 * command already in effect is answered as it is, so pressing twice records
 * one fact.
 *
 * Writing a reply is the reply box's own (`ReplyComposer.tsx`), because it
 * carries one command id per opening rather than a version.
 */
import { useCallback, useState } from 'react';
import { useToast } from '@/components/ui/hooks';
import { crmSend } from '@/lib/crm/send';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { useCrmT } from '../_shared/use-crm-ui';

export type ThreadCommand = 'assign' | 'link' | 'unlink' | 'close' | 'reopen' | 'share';
export type ReplyCommand = 'cancel' | 'resolve';

/** What each conversation command may carry besides the version. */
export type ThreadCommandExtra =
    | { assigneeUserId: string | null }
    | { accountId?: string | null; personId?: string | null }
    | Record<string, never>;

export interface ThreadCommands {
    send: (thread: { id: string; version: number }, command: ThreadCommand, extra?: ThreadCommandExtra) => Promise<boolean>;
    sendReply: (reply: { id: string; version: number }, command: ReplyCommand, extra?: { outcome: 'SENT' | 'NOT_SENT' }) => Promise<boolean>;
    /** The conversation or reply a command is on its way for, if any. */
    busyId: string | null;
}

export function useThreadCommands({ onSettled }: { onSettled: () => void }): ThreadCommands {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    const toast = useToast();
    const [busyId, setBusyId] = useState<string | null>(null);

    const post = useCallback(
        async (id: string, path: string, body: Record<string, unknown>, done: string): Promise<boolean> => {
            setBusyId(id);
            const result = await crmSend(apiUrl(path), 'POST', body, t('crm.inbox.command.failed'));
            setBusyId(null);
            if (result.ok) toast.success(done);
            else if (result.reason === 'CRM_STALE_VERSION') toast.error(t('crm.inbox.command.stale'));
            else toast.error(result.message);
            // Read again either way: after a refusal the screen shows the conversation as the server holds it.
            onSettled();
            return result.ok;
        },
        [apiUrl, t, toast, onSettled],
    );

    const send = useCallback<ThreadCommands['send']>(
        (thread, command, extra = {}) =>
            post(thread.id, `/crm/inbox/threads/${thread.id}/${command}`, { expectedVersion: thread.version, ...extra }, t(`crm.inbox.command.done.${command}`)),
        [post, t],
    );

    const sendReply = useCallback<ThreadCommands['sendReply']>(
        (reply, command, extra) =>
            post(reply.id, `/crm/inbox/replies/${reply.id}/${command}`, { expectedVersion: reply.version, ...(extra ?? {}) }, t(`crm.inbox.reply.done.${command}`)),
        [post, t],
    );

    return { send, sendReply, busyId };
}
