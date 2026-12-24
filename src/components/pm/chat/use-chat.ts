'use client';

/**
 * Slack's reads and writes in the browser (Islestone modules A38d and A38e; Islestone's
 * `components/chat/data/use-chat.ts`, sub-phase 5.4a, same licensor; its ADR
 * 0022): Settings → Chat and a person's linked accounts. Reads go through
 * `useTenantSWR` at the routes' own paths, writes through `pmSend`.
 * "Disconnect", removing a member's link or a channel and "Unlink" go through the undo toast:
 * the page shows the change at once and the DELETE is sent when the window
 * closes. "Connect Slack" and "Link" answer Slack's URL, which the browser
 * navigates to. Nothing here decides who may write: the server does.
 */
import { useTranslations } from 'next-intl';
import { useCallback, useMemo } from 'react';
import { useSWRConfig } from 'swr';
import useSWRInfinite from 'swr/infinite';

import { leaveFor } from '@/components/pm/calendar-sync/navigate';
import { useToast, useToastWithUndo } from '@/components/ui/hooks';
import { apiGet } from '@/lib/api-client';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import type { ChatChannelData, ChatChannelsView, ChatConnectionData, ChatIdentityData, ChatIdentityPage, ChatSettingsView, MyChatAccount, MyChatAccountsView } from '@/lib/pm/chat/types';
import { ApiClientError, pmSend } from '@/lib/pm/data/api-client';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

export const CHAT_PATHS = {
    connections: '/pm/chat/connections',
    connection: (id: string) => `/pm/chat/connections/${encodeURIComponent(id)}`,
    linkedTo: (id: string) => `/pm/chat/connections/${encodeURIComponent(id)}/accounts`,
    channels: '/pm/chat/channels',
    channel: (id: string) => `/pm/chat/channels/${encodeURIComponent(id)}`,
    mine: '/pm/chat/accounts',
    link: '/pm/chat/accounts/link',
    account: (identityId: string) => `/pm/chat/accounts/${encodeURIComponent(identityId)}`,
} as const;

/** The refusal a person reads: the server's sentence, or `fallback`. */
const refusal = (err: unknown, fallback: string): string => (err instanceof ApiClientError && err.reason ? err.reason : fallback);

/** The connected Slack workspaces; nothing is read unless `enabled`. */
export const useChatSettings = (enabled: boolean) => useTenantSWR<ChatSettingsView>(enabled ? CHAT_PATHS.connections : null);
/** The Slack channels rules may post to (A38e), for whoever manages integrations; nothing is read unless `enabled`. */
export const useChatChannels = (enabled: boolean) => useTenantSWR<ChatChannelsView>(enabled ? CHAT_PATHS.channels : null);
/** The person's own accounts; nothing is read unless `enabled`. */
export const useMyChatAccounts = (enabled: boolean) => useTenantSWR<MyChatAccountsView>(enabled ? CHAT_PATHS.mine : null);

/** Who linked an account in one Slack workspace, a page at a time. Null reads nothing. */
export function useLinkedMembers(connectionId: string | null) {
    const apiUrl = useTenantApiUrl();
    const getKey = useCallback(
        (index: number, previous: ChatIdentityPage | null) => {
            if (!connectionId || (index > 0 && !previous?.nextCursor)) return null;
            const cursor = previous?.nextCursor ? `?cursor=${encodeURIComponent(previous.nextCursor)}` : '';
            return apiUrl(`${CHAT_PATHS.linkedTo(connectionId)}${cursor}`);
        },
        [apiUrl, connectionId],
    );
    const { data, error, isLoading, size, setSize, mutate } = useSWRInfinite<ChatIdentityPage>(getKey, (url: string) => apiGet<ChatIdentityPage>(url));
    const linked = useMemo(() => (data ?? []).flatMap((p) => p.identities), [data]);
    return { linked, hasMore: Boolean(data?.[data.length - 1]?.nextCursor), loadMore: () => void setSize(size + 1), isLoading, error, setPages: mutate };
}

export type SetLinkedPages = ReturnType<typeof useLinkedMembers>['setPages'];

export function useChatWrites() {
    const apiUrl = useTenantApiUrl();
    const { mutate } = useSWRConfig();
    const toast = useToast();
    const triggerUndo = useToastWithUndo();
    const t = useTranslations('modules.pm.chat.web');

    return useMemo(() => {
        const settingsKey = apiUrl(CHAT_PATHS.connections);
        const mineKey = apiUrl(CHAT_PATHS.mine);
        const channelsKey = apiUrl(CHAT_PATHS.channels);

        /** Leaves for the Slack URL a route answers, or answers the refusal. */
        const leaveThrough = async (path: string, body?: unknown): Promise<string | null> => {
            try {
                const { authorizeUrl } = await pmSend<{ authorizeUrl: string }>('POST', apiUrl(path), body);
                leaveFor(authorizeUrl);
                return null;
            } catch (err) {
                return refusal(err, t('failed'));
            }
        };

        /** A DELETE behind the undo toast: `show` before it, `putBack` on undo or a refusal, `reread` once it is settled. */
        const removeWithUndo = (message: string, path: string, { show, putBack, reread }: { show: () => void; putBack: () => unknown; reread: () => unknown }) => {
            show();
            triggerUndo({
                message,
                undoMessage: t('undo'),
                action: () => pmSend('DELETE', apiUrl(path)),
                undoAction: () => void putBack(),
                onCommit: () => void reread(),
                onError: (err) => {
                    putBack();
                    void reread();
                    toast.error(refusal(err, t('failed')));
                },
            });
        };

        return {
            connectSlack: () => leaveThrough(CHAT_PATHS.connections),
            link: (connectionId: string) => leaveThrough(CHAT_PATHS.link, { connectionId }),

            /** "Disconnect": shown as disconnecting at once. */
            disconnect(connection: ChatConnectionData) {
                const setState = (state: ChatConnectionData['state']) =>
                    mutate<ChatSettingsView>(settingsKey, (data) => data && { ...data, connections: data.connections.map((c) => (c.id === connection.id ? { ...c, state } : c)) }, { revalidate: false });
                removeWithUndo(t('disconnected', { name: connection.name }), CHAT_PATHS.connection(connection.id), {
                    show: () => void setState('DISCONNECTING'),
                    putBack: () => void setState(connection.state),
                    reread: () => mutate(settingsKey),
                });
            },

            /** "Remove" on a member's link, by whoever manages integrations: the row leaves at once. */
            removeLink(linked: ChatIdentityData, setPages: SetLinkedPages) {
                removeWithUndo(t('removedLink', { name: linked.name ?? t('formerMember') }), CHAT_PATHS.account(linked.id), {
                    show: () => void setPages((pages) => pages?.map((p) => ({ ...p, identities: p.identities.filter((i) => i.id !== linked.id) })), { revalidate: false }),
                    putBack: () => void setPages(),
                    reread: () => Promise.all([setPages(), mutate(settingsKey)]),
                });
            },

            /** "Remove" on a channel rules post to: the row leaves at once. */
            removeChannel(channel: ChatChannelData) {
                removeWithUndo(t('removedChannel', { name: `#${channel.name}` }), CHAT_PATHS.channel(channel.id), {
                    show: () => void mutate<ChatChannelsView>(channelsKey, (data) => data && { ...data, channels: data.channels.filter((c) => c.id !== channel.id) }, { revalidate: false }),
                    putBack: () => void mutate(channelsKey),
                    reread: () => mutate(channelsKey),
                });
            },

            /** "Unlink" one's own account. */
            unlink(account: MyChatAccount) {
                const own = account.identity;
                if (!own) return;
                const setIdentity = (identity: MyChatAccount['identity']) =>
                    mutate<MyChatAccountsView>(mineKey, (data) => data && { ...data, accounts: data.accounts.map((a) => (a.connectionId === account.connectionId ? { ...a, identity } : a)) }, { revalidate: false });
                removeWithUndo(t('unlinked', { name: account.name }), CHAT_PATHS.account(own.id), {
                    show: () => void setIdentity(null),
                    putBack: () => void setIdentity(own),
                    reread: () => mutate(mineKey),
                });
            },
        };
    }, [apiUrl, mutate, t, toast, triggerUndo]);
}
