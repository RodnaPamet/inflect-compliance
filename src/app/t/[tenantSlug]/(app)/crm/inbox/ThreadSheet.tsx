'use client';

/**
 * One conversation beside the inbox (Inflect Business P08.2b): its messages,
 * oldest first, the replies written here and their fate, who works it and
 * which customer it is about. Every button is offered as the server's read
 * says (`can`), and every change is a command naming the version the sheet
 * read; the sheet reads the conversation again after each one, so it always
 * shows it as the server holds it.
 *
 * Linking and unlinking change only CRM's association: the mail itself, at
 * the provider and in CRM, stays as it is.
 */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Sheet } from '@/components/ui/sheet';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { UserCombobox } from '@/components/ui/user-combobox';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { useCrmHref, useCrmT } from '../_shared/use-crm-ui';
import { CancelReplyDialog } from './CancelReplyDialog';
import { LinkThreadModal } from './LinkThreadModal';
import { MAIL_REPLY_STATUS_VARIANT, MAIL_THREAD_STATUS_VARIANT, type CrmMailReplyRow, type CrmMailThreadDetailRow } from './inbox-ui';
import { ReplyComposer } from './ReplyComposer';
import { ResolveReplyModal } from './ResolveReplyModal';
import { UnlinkThreadDialog } from './UnlinkThreadDialog';
import type { ThreadCommands } from './use-thread-commands';

export function ThreadSheet({
    threadId,
    refreshToken,
    memberName,
    commands,
    onSettled,
    onClose,
}: {
    threadId: string;
    /** Changes whenever a command settles, so the sheet reads its conversation again. */
    refreshToken: number;
    memberName: (userId: string | null) => string | null;
    commands: ThreadCommands;
    /** Called after the reply box queued a reply, so the list and the sheet read again. */
    onSettled: () => void;
    onClose: () => void;
}) {
    const t = useCrmT();
    const href = useCrmHref();
    const { tenantSlug, userId } = useTenantContext();
    const { data, error, mutate } = useTenantSWR<CrmMailThreadDetailRow>(`/crm/inbox/threads/${threadId}`);
    const [linking, setLinking] = useState(false);
    const [unlinking, setUnlinking] = useState(false);
    const [cancelling, setCancelling] = useState<CrmMailReplyRow | null>(null);
    const [cancelOpen, setCancelOpen] = useState(false);
    const [resolving, setResolving] = useState<CrmMailReplyRow | null>(null);

    useEffect(() => {
        if (refreshToken > 0) void mutate();
    }, [refreshToken, mutate]);

    const thread = data ?? null;
    const title = thread ? thread.subject ?? t('crm.inbox.noSubject') : t('crm.inbox.sheet.loading');
    const busy = thread !== null && commands.busyId === thread.id;

    return (
        <Sheet open onOpenChange={(next) => !next && onClose()} size="lg" title={title}>
            <Sheet.Header title={title} description={thread ? thread.connectionLabel : undefined} />
            <Sheet.Body>
                <div className="space-y-section" id="crm-inbox-sheet" data-testid="crm-inbox-sheet">
                    {error && !data && (
                        <InlineNotice variant="error" id="crm-inbox-sheet-error">
                            {t('crm.inbox.sheet.loadFailed')}
                        </InlineNotice>
                    )}
                    {!data && !error && <p className="text-sm text-content-muted">{t('crm.inbox.sheet.loading')}</p>}
                    {thread && (
                        <>
                            {thread.visibility === 'PRIVATE' && (
                                <InlineNotice variant="warning" id="crm-inbox-sheet-private">
                                    {t(`crm.inbox.privateReason.${thread.privateReason ?? 'AMBIGUOUS_SENDER'}`)}
                                </InlineNotice>
                            )}
                            {thread.connectionRevoked && (
                                <InlineNotice variant="info" id="crm-inbox-sheet-revoked">
                                    {t('crm.inbox.sheet.revoked')}
                                </InlineNotice>
                            )}

                            <div className="flex flex-wrap gap-compact" id="crm-inbox-sheet-commands">
                                {thread.can.take && (
                                    <Button
                                        variant="secondary"
                                        size="sm"
                                        disabled={busy}
                                        onClick={() => void commands.send(thread, 'assign', { assigneeUserId: userId })}
                                        id="crm-inbox-sheet-take"
                                    >
                                        {t('crm.inbox.command.take')}
                                    </Button>
                                )}
                                {thread.assigneeUserId !== null && thread.assigneeUserId === userId && (
                                    <Button
                                        variant="secondary"
                                        size="sm"
                                        disabled={busy}
                                        onClick={() => void commands.send(thread, 'assign', { assigneeUserId: null })}
                                        id="crm-inbox-sheet-leave"
                                    >
                                        {t('crm.inbox.command.leave')}
                                    </Button>
                                )}
                                {thread.can.link && (
                                    <Button variant="secondary" size="sm" disabled={busy} onClick={() => setLinking(true)} id="crm-inbox-sheet-link">
                                        {t('crm.inbox.command.link')}
                                    </Button>
                                )}
                                {thread.can.unlink && (
                                    <Button variant="secondary" size="sm" disabled={busy} onClick={() => setUnlinking(true)} id="crm-inbox-sheet-unlink">
                                        {t('crm.inbox.command.unlink')}
                                    </Button>
                                )}
                                {thread.can.share && (
                                    <Button variant="secondary" size="sm" disabled={busy} onClick={() => void commands.send(thread, 'share')} id="crm-inbox-sheet-share">
                                        {t('crm.inbox.command.share')}
                                    </Button>
                                )}
                                {thread.can.close && (
                                    <Button variant="secondary" size="sm" disabled={busy} onClick={() => void commands.send(thread, 'close')} id="crm-inbox-sheet-close">
                                        {t('crm.inbox.command.close')}
                                    </Button>
                                )}
                                {thread.can.reopen && (
                                    <Button variant="secondary" size="sm" disabled={busy} onClick={() => void commands.send(thread, 'reopen')} id="crm-inbox-sheet-reopen">
                                        {t('crm.inbox.command.reopen')}
                                    </Button>
                                )}
                            </div>

                            <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-sm md:grid-cols-[auto_1fr] md:items-center">
                                <dt className="text-content-muted">{t('crm.inbox.field.status')}</dt>
                                <dd className="flex flex-wrap items-center gap-compact">
                                    <StatusBadge variant={MAIL_THREAD_STATUS_VARIANT[thread.status]} size="sm">
                                        {t(`crm.inbox.status.${thread.status}`)}
                                    </StatusBadge>
                                    {thread.visibility === 'PRIVATE' && (
                                        <StatusBadge variant="warning" size="sm">
                                            {t('crm.inbox.privateBadge')}
                                        </StatusBadge>
                                    )}
                                </dd>
                                <dt className="text-content-muted">{t('crm.inbox.field.assignee')}</dt>
                                <dd>
                                    {thread.can.assignOthers ? (
                                        <UserCombobox
                                            tenantSlug={tenantSlug}
                                            seatsOf="CRM"
                                            id="crm-inbox-sheet-assignee"
                                            selectedId={thread.assigneeUserId}
                                            disabled={busy}
                                            placeholder={t('crm.inbox.unassigned')}
                                            onChange={(next) => {
                                                if (next !== thread.assigneeUserId) void commands.send(thread, 'assign', { assigneeUserId: next });
                                            }}
                                        />
                                    ) : (
                                        <span id="crm-inbox-sheet-assignee-name">{memberName(thread.assigneeUserId) ?? t('crm.inbox.unassigned')}</span>
                                    )}
                                </dd>
                                <dt className="text-content-muted">{t('crm.inbox.field.account')}</dt>
                                <dd id="crm-inbox-sheet-account">
                                    {thread.account ? (
                                        <Link href={href(`crm/accounts/${thread.account.id}`)} className="text-content-info hover:underline">
                                            {thread.account.name}
                                        </Link>
                                    ) : (
                                        <span className="text-content-muted">{t('crm.inbox.notLinked')}</span>
                                    )}
                                </dd>
                                <dt className="text-content-muted">{t('crm.inbox.field.person')}</dt>
                                <dd id="crm-inbox-sheet-person">
                                    {thread.person ? (
                                        <Link href={href(`crm/people/${thread.person.id}`)} className="text-content-info hover:underline">
                                            {thread.person.name}
                                        </Link>
                                    ) : (
                                        <span className="text-content-muted">{t('crm.inbox.notLinked')}</span>
                                    )}
                                </dd>
                                {thread.linkedOutOfSight && (
                                    <dd className="text-xs text-content-muted md:col-span-2">{t('crm.inbox.linkedOutOfSightHint')}</dd>
                                )}
                                <dt className="text-content-muted">{t('crm.inbox.field.started')}</dt>
                                <dd>{formatDateTime(thread.firstMessageAt)}</dd>
                            </dl>

                            <section className="space-y-default" aria-labelledby="crm-inbox-messages-heading">
                                <Heading level={3} id="crm-inbox-messages-heading">
                                    {t('crm.inbox.messagesHeading', { count: thread.messageCount })}
                                </Heading>
                                {thread.messagesTruncated && (
                                    <InlineNotice variant="info" id="crm-inbox-messages-truncated">
                                        {t('crm.inbox.messagesTruncated', { count: thread.messages.length })}
                                    </InlineNotice>
                                )}
                                <ul className="space-y-compact" id="crm-inbox-messages">
                                    {thread.messages.map((m) => (
                                        <ShadedRow as="li" padding="none" key={m.id} className="space-y-tight px-3 py-2 text-sm">
                                            <p className="flex flex-wrap items-center gap-x-2 text-xs text-content-muted">
                                                <span className="font-medium text-content-default">
                                                    {t(m.direction === 'INBOUND' ? 'crm.inbox.message.from' : 'crm.inbox.message.sentFrom', { address: m.sender })}
                                                </span>
                                                <span>{t('crm.inbox.message.to', { addresses: m.recipients.join(', ') })}</span>
                                                <span>{formatDateTime(m.sentAt)}</span>
                                            </p>
                                            {m.subject && m.subject !== thread.subject && <p className="font-medium text-content-default">{m.subject}</p>}
                                            {m.body !== null ? (
                                                <p className="whitespace-pre-wrap break-words text-content-default">{m.body}</p>
                                            ) : (
                                                <p className="text-xs text-content-muted">
                                                    {m.bodyRemovedAt ? t('crm.inbox.message.bodyRemoved', { when: formatDateTime(m.bodyRemovedAt) }) : t('crm.inbox.message.bodyNotKept')}
                                                </p>
                                            )}
                                        </ShadedRow>
                                    ))}
                                </ul>
                            </section>

                            <section className="space-y-default" aria-labelledby="crm-inbox-replies-heading">
                                <Heading level={3} id="crm-inbox-replies-heading">
                                    {t('crm.inbox.reply.heading')}
                                </Heading>
                                {thread.repliesTruncated && (
                                    <InlineNotice variant="info" id="crm-inbox-replies-truncated">
                                        {t('crm.inbox.reply.truncated', { count: thread.replies.length })}
                                    </InlineNotice>
                                )}
                                {thread.replies.length > 0 && (
                                    <ul className="space-y-compact" id="crm-inbox-replies">
                                        {thread.replies.map((r) => (
                                            <ShadedRow as="li" padding="none" key={r.id} className="space-y-tight px-3 py-2 text-sm" id={`crm-inbox-reply-${r.id}`}>
                                                <p className="flex flex-wrap items-center gap-x-2 text-xs text-content-muted">
                                                    <StatusBadge variant={MAIL_REPLY_STATUS_VARIANT[r.status]} size="sm">
                                                        {t(`crm.inbox.reply.status.${r.status}`)}
                                                    </StatusBadge>
                                                    <span>{t('crm.inbox.message.to', { addresses: r.recipient })}</span>
                                                    <span>
                                                        {t('crm.inbox.reply.byWhen', {
                                                            who: memberName(r.authorUserId) ?? t('crm.common.unknownMember'),
                                                            when: formatDateTime(r.createdAt),
                                                        })}
                                                    </span>
                                                </p>
                                                {r.outcomeCode && <p className="text-xs text-content-muted">{t(`crm.inbox.reply.outcome.${r.outcomeCode}`)}</p>}
                                                {r.deliveryState === 'FAILED' && (
                                                    <p className="text-xs text-content-error">{t('crm.inbox.reply.deliveryFailed')}</p>
                                                )}
                                                {r.body !== null ? (
                                                    <p className="whitespace-pre-wrap break-words text-content-default">{r.body}</p>
                                                ) : (
                                                    <p className="text-xs text-content-muted">{t('crm.inbox.message.bodyNotKept')}</p>
                                                )}
                                                {(r.can.cancel || r.can.resolve) && (
                                                    <div className="flex flex-wrap gap-compact">
                                                        {r.can.cancel && (
                                                            <Button
                                                                variant="secondary"
                                                                size="sm"
                                                                disabled={commands.busyId === r.id}
                                                                onClick={() => {
                                                                    setCancelling(r);
                                                                    setCancelOpen(true);
                                                                }}
                                                                id={`crm-inbox-reply-${r.id}-cancel`}
                                                            >
                                                                {t('crm.inbox.reply.cancel')}
                                                            </Button>
                                                        )}
                                                        {r.can.resolve && (
                                                            <Button
                                                                variant="secondary"
                                                                size="sm"
                                                                disabled={commands.busyId === r.id}
                                                                onClick={() => setResolving(r)}
                                                                id={`crm-inbox-reply-${r.id}-resolve`}
                                                            >
                                                                {t('crm.inbox.reply.resolve')}
                                                            </Button>
                                                        )}
                                                    </div>
                                                )}
                                            </ShadedRow>
                                        ))}
                                    </ul>
                                )}
                                {thread.can.reply ? (
                                    <ReplyComposer threadId={thread.id} onQueued={onSettled} />
                                ) : (
                                    thread.status === 'OPEN' && (
                                        <p className="text-xs text-content-muted" id="crm-inbox-reply-unavailable">
                                            {t('crm.inbox.reply.unavailable')}
                                        </p>
                                    )
                                )}
                            </section>

                            <LinkThreadModal
                                open={linking}
                                thread={thread}
                                onClose={() => setLinking(false)}
                                onLink={async (link) => {
                                    const ok = await commands.send(thread, 'link', link);
                                    if (ok) setLinking(false);
                                    return ok;
                                }}
                            />
                            <UnlinkThreadDialog
                                open={unlinking}
                                setOpen={setUnlinking}
                                onConfirm={async () => {
                                    await commands.send(thread, 'unlink');
                                }}
                            />
                            <CancelReplyDialog
                                open={cancelOpen}
                                setOpen={setCancelOpen}
                                onConfirm={async () => {
                                    if (cancelling) await commands.sendReply(cancelling, 'cancel');
                                }}
                            />
                            <ResolveReplyModal
                                reply={resolving}
                                onClose={() => setResolving(null)}
                                onResolve={async (outcome) => {
                                    if (!resolving) return false;
                                    const ok = await commands.sendReply(resolving, 'resolve', { outcome });
                                    if (ok) setResolving(null);
                                    return ok;
                                }}
                            />
                        </>
                    )}
                </div>
            </Sheet.Body>
        </Sheet>
    );
}
