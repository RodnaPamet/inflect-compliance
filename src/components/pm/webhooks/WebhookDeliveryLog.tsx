'use client';

/**
 * A webhook's delivery log (Islestone module A37d; Islestone's
 * `WebhookDeliveryLog.tsx`, sub-phase 5.2c, same licensor; its owner decision
 * 658): the last 30 days, newest first, filtered by status, a page at a time and
 * read again while shown. A row says when, the event, the status, the attempts
 * and what answered; it opens the delivery (`?delivery=<id>`) with its attempts
 * and the payload it carries. "Send again" is offered as the server says of each
 * delivery, "Send again every failed delivery" over a window, and "Send test"
 * while the webhook is on.
 */
import { useTranslations } from 'next-intl';
import dynamic from 'next/dynamic';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useMemo, useState } from 'react';

import { EntityListPage } from '@/components/layout/EntityListPage';
import type { PageHeaderBack } from '@/components/layout/PageHeader';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/hooks';
import { createColumns } from '@/components/ui/table';
import { TableTitleButton } from '@/components/ui/table-title-cell';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { WEBHOOK_LIMITS, type WebhookDeliveryData, type WebhookDeliveryStatusValue } from '@/lib/pm/webhooks/types';
import { useModuleIsReadOnly } from '@/lib/tenant-context-provider';
import { formatDateTime } from '@inflect/ui/lib/format-date';

import { useDeliveryLog, useWebhook, useWebhookWrites } from './use-webhooks';
import { DeliveryStatusBadge, useAnswerText, useHoldText, WebhookStatus } from './webhook-text';

const WebhookDeliverySheet = dynamic(() => import('./WebhookDeliverySheet').then((m) => m.WebhookDeliverySheet), { ssr: false });
const SendFailedAgainDialog = dynamic(() => import('./WebhookDeliverySheet').then((m) => m.SendFailedAgainDialog), { ssr: false });

const STATUSES: readonly WebhookDeliveryStatusValue[] = ['PENDING', 'SENDING', 'SUCCEEDED', 'FAILED', 'CANCELLED'];

export interface WebhookDeliveryLogProps {
    webhookId: string;
    /** `pm_integrations.manage`, asked on the server; without it nothing is read. */
    canManage: boolean;
    back?: PageHeaderBack;
}

export function WebhookDeliveryLog({ webhookId, canManage, back }: WebhookDeliveryLogProps) {
    const t = useTranslations('modules.pm.webhooks');
    const tSettings = useTranslations('modules.pm.settings');
    const readOnlyNow = useModuleIsReadOnly('PM');
    const router = useRouter();
    const pathname = usePathname();
    const searchParams = useSearchParams();
    const toast = useToast();
    const [status, setStatus] = useState<WebhookDeliveryStatusValue | 'ALL'>('ALL');
    const { data: webhook, error: webhookError } = useWebhook(canManage ? webhookId : null);
    const { items, error, isLoading, hasMore, loadMore, reread } = useDeliveryLog(canManage ? webhookId : null, status === 'ALL' ? null : status);
    const writes = useWebhookWrites();
    const answerText = useAnswerText();
    const holdText = useHoldText();
    const [busy, setBusy] = useState<string | null>(null);
    const [batch, setBatch] = useState(false);
    const hold = webhook ? holdText(webhook) : null;

    const openId = searchParams?.get('delivery') ?? null;
    const open = useCallback(
        (id: string | null) => {
            const params = new URLSearchParams(searchParams?.toString() ?? '');
            if (id) params.set('delivery', id);
            else params.delete('delivery');
            const query = params.toString();
            router.replace(query ? `${pathname}?${query}` : (pathname ?? ''), { scroll: false });
        },
        [pathname, router, searchParams],
    );

    const run = useCallback(
        async (what: string, send: () => Promise<string | null>, done: string) => {
            setBusy(what);
            const refused = await send();
            setBusy(null);
            if (refused) toast.error(refused);
            else toast.success(done);
            reread();
        },
        [toast, reread],
    );
    const sendAgain = useCallback((id: string) => void run(id, () => writes.sendAgain(webhookId, id), t('log.sentAgain')), [run, writes, webhookId, t]);

    const columns = useMemo(
        () =>
            createColumns<WebhookDeliveryData>([
                {
                    id: 'when',
                    header: t('log.when'),
                    cell: ({ row }) => (
                        <TableTitleButton onClick={() => open(row.original.id)}>
                            {formatDateTime(row.original.createdAt)}
                        </TableTitleButton>
                    ),
                },
                { id: 'event', header: t('log.event'), cell: ({ row }) => <code className="text-xs">{row.original.type}</code> },
                { id: 'status', header: t('log.status'), cell: ({ row }) => <DeliveryStatusBadge status={row.original.status} /> },
                { id: 'attempts', header: t('log.attempts'), cell: ({ row }) => row.original.attemptCount },
                { id: 'answer', header: t('log.answer'), cell: ({ row }) => answerText(row.original) },
                {
                    id: 'actions',
                    header: t('log.actions'),
                    cell: ({ row }) =>
                        row.original.sendAgain ? (
                            <Button
                                variant="secondary"
                                size="sm"
                                loading={busy === row.original.id}
                                text={t('log.sendAgain')}
                                aria-label={t('log.sendAgainNamed', { when: formatDateTime(row.original.createdAt) })}
                                onClick={() => sendAgain(row.original.id)}
                            />
                        ) : null,
                },
            ]),
        [t, open, answerText, busy, sendAgain],
    );

    return (
        <EntityListPage<WebhookDeliveryData>
            header={{
                title: webhook ? t('log.title', { name: webhook.name }) : t('openLog'),
                description: webhook ? (
                    <span className="flex flex-wrap items-center gap-tight">
                        <WebhookStatus webhook={webhook} />
                        <span className="break-all font-mono">{webhook.urlMasked}</span>
                        <span>{t('log.kept', { days: WEBHOOK_LIMITS.logDays })}</span>
                    </span>
                ) : canManage ? undefined : readOnlyNow ? (
                    tSettings('unseenWhileReadOnly')
                ) : (
                    t('managersOnly')
                ),
                back,
                actions: webhook ? (
                    <span className="flex flex-wrap items-center gap-tight">
                        {webhook.status === 'ENABLED' && !webhook.heldAt && (
                            <Button variant="secondary" loading={busy === 'test'} text={t('sendTest')} onClick={() => void run('test', () => writes.sendTest(webhook), t('log.testQueued'))} />
                        )}
                        <Button variant="secondary" text={t('log.batch')} onClick={() => setBatch(true)} />
                    </span>
                ) : undefined,
            }}
            kpis={
                <div className="space-y-tight">
                    {hold && <p className="text-sm text-content-warning">{hold}</p>}
                    <ToggleGroup
                        ariaLabel={t('log.statusFilter')}
                        size="sm"
                        options={[{ value: 'ALL', label: t('log.statusAll') }, ...STATUSES.map((s) => ({ value: s, label: t(`deliveryStatus.${s}`) }))]}
                        selected={status}
                        selectAction={(v) => setStatus(v as WebhookDeliveryStatusValue | 'ALL')}
                    />
                </div>
            }
            table={{
                data: items,
                columns,
                loading: isLoading,
                error: error || webhookError ? t('log.loadFailed') : undefined,
                getRowId: (r) => r.id,
                selectionEnabled: false,
                emptyState: t('log.empty'),
                resourceName: (plural: boolean) => (plural ? t('log.resourcePlural') : t('log.resource')),
                'data-testid': 'pm-webhook-deliveries-table',
            }}
            tableFooter={hasMore ? <Button variant="secondary" text={t('log.loadMore')} onClick={loadMore} /> : undefined}
        >
            {canManage && openId && <WebhookDeliverySheet deliveryId={openId} onClose={() => open(null)} onSendAgain={sendAgain} busy={busy} />}
            {batch && <SendFailedAgainDialog webhookId={webhookId} onClose={() => setBatch(false)} onSent={reread} />}
        </EntityListPage>
    );
}
