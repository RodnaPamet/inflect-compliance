'use client';

/**
 * Write a reply on a conversation (Inflect Business P08.2b). The reply is
 * queued, not sent: the send job asks again, when it sends, whether the
 * author still works the conversation, whether the mailbox may still send
 * and whether the customer has asked not to be written to, and the reply
 * shows here with what became of it. It goes to the sender of the latest
 * message received, from the conversation's mailbox; nobody chooses the
 * address.
 *
 * One command id per draft, kept across retries of the same text, so a
 * reply sent twice is queued once; changing the text after a try takes a
 * new one.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/components/ui/hooks';
import { crmSend } from '@/lib/crm/send';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { useCrmT } from '../_shared/use-crm-ui';
import { newReplyCommandId } from './inbox-ui';

/** The server's own cap on a reply's text (`CRM_MAIL_REPLY_BODY_MAX`). */
const REPLY_MAX = 20_000;

export function ReplyComposer({ threadId, onQueued }: { threadId: string; onQueued: () => void }) {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    const toast = useToast();
    const [text, setText] = useState('');
    const [commandId, setCommandId] = useState<string>(newReplyCommandId);
    const [tried, setTried] = useState(false);
    const [sending, setSending] = useState(false);
    const [error, setError] = useState<string | null>(null);

    function edit(next: string) {
        setText(next);
        // A changed text is another reply: it takes a new command id.
        if (tried) {
            setCommandId(newReplyCommandId());
            setTried(false);
        }
    }

    async function send() {
        if (!text.trim()) {
            setError(t('crm.inbox.reply.needText'));
            return;
        }
        setSending(true);
        setError(null);
        setTried(true);
        const result = await crmSend(apiUrl(`/crm/inbox/threads/${threadId}/replies`), 'POST', { body: text, commandId }, t('crm.inbox.reply.failed'));
        setSending(false);
        if (!result.ok) {
            setError(result.message);
            return;
        }
        toast.success(t('crm.inbox.reply.queued'));
        setText('');
        setCommandId(newReplyCommandId());
        setTried(false);
        onQueued();
    }

    return (
        <div className="space-y-compact" id="crm-inbox-reply-box">
            <FormField label={t('crm.inbox.reply.label')} description={t('crm.inbox.reply.hint')}>
                <Textarea id="crm-inbox-reply-text" value={text} onChange={(e) => edit(e.target.value)} rows={5} maxLength={REPLY_MAX} disabled={sending} />
            </FormField>
            {error && (
                <p className="text-sm text-content-error" role="alert" id="crm-inbox-reply-error">
                    {error}
                </p>
            )}
            <div className="flex justify-end">
                <Button variant="primary" onClick={() => void send()} disabled={sending} loading={sending} id="crm-inbox-reply-send">
                    {t('crm.inbox.reply.send')}
                </Button>
            </div>
        </div>
    );
}
