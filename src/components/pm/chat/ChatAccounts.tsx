'use client';

/**
 * A person's linked accounts (Islestone module A38d; Islestone's
 * `ChatAccounts.tsx`, sub-phase 5.4a, same licensor; its ADR 0022 and owner
 * decisions 704 and 705): what a link lets Slack do as them, and for each Slack
 * workspace this workspace connected, "Link" (signing in with Slack) or "Unlink"
 * (through the undo toast). The page is shown only to who may link an account;
 * `open` is the deployment's switch, and closed it reads nothing. `outcome` is
 * how the sign-in ended, for whoever just came back from Slack.
 */
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { DashboardLayout } from '@/components/layout/DashboardLayout';
import type { PageHeaderBack } from '@/components/layout/PageHeader';
import { Button } from '@/components/ui/button';
import type { MyChatAccount } from '@/lib/pm/chat/types';
import { Card } from '@inflect/ui/components/ui/card';
import { Heading } from '@inflect/ui/components/ui/typography';
import { formatDateTime } from '@inflect/ui/lib/format-date';

import { useChatWrites, useMyChatAccounts } from './use-chat';

const OUTCOMES = ['linked', 'declined', 'failed', 'refused', 'in_use', 'already_linked', 'not_connected', 'read_only'] as const;

export function ChatAccounts({ open, outcome, back }: { open: boolean; outcome: string | null; back?: PageHeaderBack }) {
    const t = useTranslations('modules.pm.chat.accounts');
    const { data, error, isLoading } = useMyChatAccounts(open);
    const writes = useChatWrites();
    const [linking, setLinking] = useState<string | null>(null);
    const [refused, setRefused] = useState<string | null>(null);
    const shown = OUTCOMES.find((o) => o === outcome);

    const link = async (connectionId: string) => {
        setLinking(connectionId);
        setRefused(await writes.link(connectionId));
        setLinking(null);
    };

    return (
        <DashboardLayout header={{ title: t('title'), description: t('description'), back }} data-testid="pm-chat-accounts">
            {!open && <p className="text-sm text-content-muted">{t('closed')}</p>}
            {open && shown && (
                <p role="status" className="text-sm text-content-emphasis">
                    {t(`outcome.${shown}`)}
                </p>
            )}
            {(error || refused) && (
                <p role="alert" className="text-sm text-content-error">
                    {refused ?? t('loadFailed')}
                </p>
            )}
            {open && (
                <Card as="section" aria-labelledby="pm-chat-accounts-what" className="space-y-tight">
                    <Heading level={2} id="pm-chat-accounts-what">
                        {t('whatHeading')}
                    </Heading>
                    <ul className="list-disc space-y-tight pl-5 text-sm">
                        <li>{t('whatCreate')}</li>
                        <li>{t('whatPreview')}</li>
                        <li>{t('whatElse')}</li>
                    </ul>
                </Card>
            )}
            {isLoading && <p className="text-sm text-content-muted">{t('loading')}</p>}
            {data && data.accounts.length === 0 && <p className="text-sm text-content-muted">{t('empty')}</p>}
            {data?.accounts.map((account) => <AccountCard key={account.connectionId} account={account} busy={linking !== null} linking={linking === account.connectionId} onLink={() => void link(account.connectionId)} onUnlink={() => writes.unlink(account)} />)}
        </DashboardLayout>
    );
}

function AccountCard({ account, busy, linking, onLink, onUnlink }: { account: MyChatAccount; busy: boolean; linking: boolean; onLink: () => void; onUnlink: () => void }) {
    const t = useTranslations('modules.pm.chat.accounts');
    const headingId = `pm-chat-account-${account.connectionId}`;
    const { name, identity } = account;
    const connected = account.state === 'CONNECTED';

    return (
        <Card as="section" aria-labelledby={headingId} className="space-y-tight" data-testid="pm-chat-account">
            <Heading level={2} id={headingId}>
                {t('slackWorkspace', { name })}
            </Heading>
            {identity && <p className="text-sm">{t('linkedSince', { when: formatDateTime(identity.linkedAt) })}</p>}
            {!connected && <p className="text-sm text-content-muted">{t('stopped')}</p>}
            {connected && !identity && <p className="text-sm text-content-muted">{t('unlinkedState')}</p>}
            {identity && <Button variant="secondary" text={t('unlink')} aria-label={t('unlinkOf', { name })} onClick={onUnlink} />}
            {connected && !identity && <Button variant="secondary" disabled={busy && !linking} loading={linking} text={t('link')} aria-label={t('linkOf', { name })} onClick={onLink} />}
        </Card>
    );
}
