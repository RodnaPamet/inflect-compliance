'use client';

/**
 * The PM settings' webhooks, their reads and writes in the browser (Islestone
 * module A37d; Islestone's `use-webhooks.ts`, sub-phase 5.2c, same licensor).
 * Reads go through the tenant SWR cache at the routes' own paths; a change
 * names the version it was read at (`If-Match`). Deleting goes through the
 * undo toast: the webhook leaves the list at once and the DELETE is sent when
 * the window closes. A create or "Replace secret" answers the signing secret,
 * which the page shows once and keeps nowhere else.
 *
 * Nothing here decides who may write: the page receives that from the server,
 * and each delivery its `sendAgain`.
 */
import { useTranslations } from 'next-intl';
import { useCallback, useMemo } from 'react';
import { useSWRConfig } from 'swr';
import useSWRInfinite from 'swr/infinite';

import { useToast, useToastWithUndo } from '@/components/ui/hooks';
import { apiGet } from '@/lib/api-client';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { ApiClientError, pmSend } from '@/lib/pm/data/api-client';
import type { WebhookData, WebhookDeliveryDetail, WebhookDeliveryPage, WebhookDeliveryStatusValue, WebhookListResponse, WebhookStatusValue, WebhookWithSecret } from '@/lib/pm/webhooks/types';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

export const WEBHOOK_PATHS = {
    list: '/pm/webhooks',
    one: (id: string) => `/pm/webhooks/${encodeURIComponent(id)}`,
    secret: (id: string) => `/pm/webhooks/${encodeURIComponent(id)}/secret`,
    test: (id: string) => `/pm/webhooks/${encodeURIComponent(id)}/test`,
    deliveries: (id: string) => `/pm/webhooks/${encodeURIComponent(id)}/deliveries`,
    sendFailedAgain: (id: string) => `/pm/webhooks/${encodeURIComponent(id)}/send-again`,
    delivery: (id: string) => `/pm/webhook-deliveries/${encodeURIComponent(id)}`,
    sendAgain: (id: string) => `/pm/webhook-deliveries/${encodeURIComponent(id)}/send-again`,
} as const;

const DELIVERY_PAGE_SIZE = 50;
/** How often a shown delivery log is read again: no change notice carries a delivery. */
const DELIVERY_LOG_REFRESH_MS = 15_000;

export interface WebhookBody {
    name: string;
    url: string;
    eventNames: string[];
    /** `null`: the whole workspace. */
    projectId: string | null;
}

export type WithSecret = { created: WebhookWithSecret } | { refusal: string };

const refusal = (err: unknown, fallback: string): string => (err instanceof ApiClientError && err.reason ? err.reason : fallback);

export const useWebhooks = (enabled: boolean) => useTenantSWR<WebhookListResponse>(enabled ? WEBHOOK_PATHS.list : null);
/** One webhook with its whole URL: the edit form, and the log's heading. */
export const useWebhook = (id: string | null) => useTenantSWR<WebhookData>(id ? WEBHOOK_PATHS.one(id) : null);
/** One delivery with its attempts and its payload. */
export const useDelivery = (id: string | null) => useTenantSWR<WebhookDeliveryDetail>(id ? WEBHOOK_PATHS.delivery(id) : null);

function deliveryLogPath(webhookId: string, status: WebhookDeliveryStatusValue | null, cursor: string | null): string {
    const params = new URLSearchParams({ limit: String(DELIVERY_PAGE_SIZE) });
    if (status) params.set('status', status);
    if (cursor) params.set('cursor', cursor);
    return `${WEBHOOK_PATHS.deliveries(webhookId)}?${params.toString()}`;
}

/** A webhook's delivery log, newest first, a page at a time ("Load more"), read again while it is shown. */
export function useDeliveryLog(webhookId: string | null, status: WebhookDeliveryStatusValue | null) {
    const apiUrl = useTenantApiUrl();
    const getKey = useCallback(
        (index: number, previous: WebhookDeliveryPage | null) => {
            if (!webhookId || (index > 0 && !previous?.pageInfo.nextCursor)) return null;
            return apiUrl(deliveryLogPath(webhookId, status, index === 0 ? null : previous!.pageInfo.nextCursor));
        },
        [apiUrl, webhookId, status],
    );
    const { data, error, isLoading, size, setSize, mutate } = useSWRInfinite<WebhookDeliveryPage, ApiClientError | Error>(getKey, (url: string) => apiGet<WebhookDeliveryPage>(url), {
        revalidateFirstPage: true,
        revalidateOnFocus: true,
        refreshInterval: DELIVERY_LOG_REFRESH_MS,
    });
    const items = useMemo(() => (data ?? []).flatMap((p) => p.items), [data]);
    return {
        items,
        error,
        isLoading,
        hasMore: data?.at(-1)?.pageInfo.hasNextPage ?? false,
        loadMore: () => void setSize(size + 1),
        reread: () => void mutate(),
    };
}

export function useWebhookWrites() {
    const apiUrl = useTenantApiUrl();
    const { mutate } = useSWRConfig();
    const toast = useToast();
    const triggerUndo = useToastWithUndo();
    const t = useTranslations('modules.pm.webhooks');

    return useMemo(() => {
        const listKey = apiUrl(WEBHOOK_PATHS.list);
        const reread = (id?: string) => Promise.all([mutate(listKey), ...(id ? [mutate(apiUrl(WEBHOOK_PATHS.one(id)))] : [])]);
        const setList = (change: (data: WebhookListResponse | undefined) => WebhookListResponse | undefined) => mutate<WebhookListResponse>(listKey, change, { revalidate: false });
        const withSecret = async (path: string, body?: WebhookBody, id?: string): Promise<WithSecret> => {
            try {
                const created = await pmSend<WebhookWithSecret>('POST', apiUrl(path), body);
                await reread(id);
                return { created };
            } catch (err) {
                return { refusal: refusal(err, t('failed')) };
            }
        };
        /** Send, then read again; a refusal answers its sentence. */
        const save = async (webhookId: string, send: () => Promise<unknown>): Promise<string | null> => {
            try {
                await send();
                return null;
            } catch (err) {
                return refusal(err, t('failed'));
            } finally {
                await reread(webhookId);
            }
        };
        return {
            /** Add a webhook: its signing secret to show once, or the refusal. */
            create: (body: WebhookBody) => withSecret(WEBHOOK_PATHS.list, body),
            /** "Replace secret": the new secret to show once, or the refusal. */
            replaceSecret: (webhook: WebhookData) => withSecret(WEBHOOK_PATHS.secret(webhook.id), undefined, webhook.id),
            update: (webhook: WebhookData, body: Partial<WebhookBody> & { status?: WebhookStatusValue }) =>
                save(webhook.id, () => pmSend('PATCH', apiUrl(WEBHOOK_PATHS.one(webhook.id)), body, { ifMatch: webhook.version })),
            sendTest: (webhook: WebhookData) => save(webhook.id, () => pmSend('POST', apiUrl(WEBHOOK_PATHS.test(webhook.id)))),
            sendAgain: (webhookId: string, deliveryId: string) => save(webhookId, () => pmSend('POST', apiUrl(WEBHOOK_PATHS.sendAgain(deliveryId)))),
            /** Every failed delivery of a window, sent again: how many, or the refusal. */
            async sendFailedAgain(webhookId: string, window: { from: string; to: string }): Promise<{ queued: number } | { refusal: string }> {
                try {
                    return await pmSend<{ queued: number }>('POST', apiUrl(WEBHOOK_PATHS.sendFailedAgain(webhookId)), window);
                } catch (err) {
                    return { refusal: refusal(err, t('failed')) };
                }
            },
            remove(webhook: WebhookData) {
                let before: WebhookListResponse | undefined;
                void setList((data) => {
                    before = data;
                    return data && { ...data, webhooks: data.webhooks.filter((w) => w.id !== webhook.id) };
                });
                triggerUndo({
                    message: t('deleted', { name: webhook.name }),
                    undoMessage: t('undo'),
                    action: () => pmSend('DELETE', apiUrl(WEBHOOK_PATHS.one(webhook.id))),
                    undoAction: () => void setList(() => before),
                    onCommit: () => void reread(),
                    onError: (err) => {
                        void setList(() => before).then(() => reread());
                        toast.error(refusal(err, t('failed')));
                    },
                });
            },
        };
    }, [apiUrl, mutate, t, toast, triggerUndo]);
}
