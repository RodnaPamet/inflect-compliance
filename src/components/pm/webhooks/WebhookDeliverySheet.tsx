'use client';

/**
 * One delivery in a sheet, with its attempts and the payload it carries, and
 * "Send again every failed delivery" of a window (Islestone module A37d;
 * Islestone's `WebhookDeliveryLog.tsx`, same licensor). Loaded when opened.
 */
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { SettingsFormModal } from '@/components/pm/settings/SettingsFormModal';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/hooks';
import { Sheet } from '@/components/ui/sheet';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { WEBHOOK_LIMITS } from '@/lib/pm/webhooks/types';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { Heading } from '@inflect/ui/components/ui/typography';

import { useDelivery, useWebhookWrites } from './use-webhooks';
import { DeliveryStatusBadge, useAnswerText } from './webhook-text';

export function WebhookDeliverySheet({ deliveryId, onClose, onSendAgain, busy }: { deliveryId: string; onClose: () => void; onSendAgain: (id: string) => void; busy: string | null }) {
    const t = useTranslations('modules.pm.webhooks');
    const { data: delivery, error } = useDelivery(deliveryId);
    const answerText = useAnswerText();
    const title = t('delivery.title');
    return (
        <Sheet open onOpenChange={(next: boolean) => !next && onClose()} title={title} size="lg">
            <Sheet.Header title={title} />
            <Sheet.Body>
                <div className="space-y-section" data-testid="pm-webhook-delivery">
                    {error && !delivery && (
                        <p role="alert" className="text-sm text-content-error">
                            {t('delivery.missing')}
                        </p>
                    )}
                    {!delivery && !error && <p className="text-sm text-content-muted">{t('loading')}</p>}
                    {delivery && (
                        <>
                            <div className="space-y-default">
                                <div className="flex flex-wrap items-center gap-tight">
                                    <DeliveryStatusBadge status={delivery.status} />
                                    <span className="text-sm text-content-muted">{answerText(delivery)}</span>
                                </div>
                                <dl className="grid grid-cols-1 gap-tight text-sm sm:grid-cols-[max-content_1fr] sm:gap-x-default">
                                    <dt className="text-content-muted">{t('delivery.id')}</dt>
                                    <dd className="break-all font-mono text-xs">{delivery.deliveryKey}</dd>
                                    <dt className="text-content-muted">{t('log.event')}</dt>
                                    <dd className="font-mono text-xs">{delivery.type}</dd>
                                    <dt className="text-content-muted">{t('delivery.cause')}</dt>
                                    <dd>{t(`cause.${delivery.cause}`)}</dd>
                                    <dt className="text-content-muted">{t('delivery.occurred')}</dt>
                                    <dd>{formatDateTime(delivery.occurredAt)}</dd>
                                    {delivery.nextAttemptAt && (
                                        <>
                                            <dt className="text-content-muted">{t('delivery.next')}</dt>
                                            <dd>{formatDateTime(delivery.nextAttemptAt)}</dd>
                                        </>
                                    )}
                                </dl>
                                {delivery.sendAgain && <Button variant="secondary" loading={busy === delivery.id} text={t('log.sendAgain')} onClick={() => onSendAgain(delivery.id)} />}
                            </div>
                            <section aria-labelledby="pm-webhook-delivery-attempts" className="space-y-tight">
                                <Heading level={2} id="pm-webhook-delivery-attempts">
                                    {t('log.attempts')}
                                </Heading>
                                {delivery.attempts.length === 0 && <p className="text-sm text-content-muted">{t('delivery.attemptsEmpty')}</p>}
                                <ol className="divide-y divide-border-subtle text-sm">
                                    {delivery.attempts.map((a) => (
                                        <li key={a.attemptNumber} className="flex flex-wrap items-center justify-between gap-tight py-2">
                                            <span>{t('delivery.attempt', { n: a.attemptNumber, when: formatDateTime(a.startedAt) })}</span>
                                            <span className="text-content-muted">{a.elapsedMs === null ? answerText(a) : t('delivery.answered', { answer: answerText(a), ms: a.elapsedMs })}</span>
                                        </li>
                                    ))}
                                </ol>
                            </section>
                            <section aria-labelledby="pm-webhook-delivery-payload" className="space-y-tight">
                                <Heading level={2} id="pm-webhook-delivery-payload">
                                    {t('delivery.payload')}
                                </Heading>
                                {delivery.unseen ? (
                                    <p className="text-sm text-content-muted">{t('delivery.unseen')}</p>
                                ) : (
                                    <pre tabIndex={0} aria-labelledby="pm-webhook-delivery-payload" className="max-h-96 overflow-auto rounded-md border border-border-subtle bg-bg-subtle p-tight font-mono text-xs">
                                        {JSON.stringify(delivery.payload, null, 2)}
                                    </pre>
                                )}
                            </section>
                        </>
                    )}
                </div>
            </Sheet.Body>
        </Sheet>
    );
}

const WINDOW_DAYS = { day: 1, week: 7, month: WEBHOOK_LIMITS.logDays } as const;
type WindowKey = keyof typeof WINDOW_DAYS;
const DAY_MS = 86_400_000;

export function SendFailedAgainDialog({ webhookId, onClose, onSent }: { webhookId: string; onClose: () => void; onSent: () => void }) {
    const t = useTranslations('modules.pm.webhooks');
    const toast = useToast();
    const writes = useWebhookWrites();
    const [chosen, setChosen] = useState<WindowKey>('day');
    const submit = async () => {
        const now = Date.now();
        const result = await writes.sendFailedAgain(webhookId, { from: new Date(now - WINDOW_DAYS[chosen] * DAY_MS).toISOString(), to: new Date(now + 60_000).toISOString() });
        if ('refusal' in result) return result.refusal;
        if (result.queued === 0) toast.info(t('log.batchNone'));
        else toast.success(t('log.batchQueued', { count: result.queued }));
        onSent();
        return null;
    };
    return (
        <SettingsFormModal
            open
            onOpenChange={(v) => !v && onClose()}
            title={t('log.batch')}
            description={t('log.batchHint', { max: WEBHOOK_LIMITS.sendAgainMax })}
            submitLabel={t('log.sendAgain')}
            onSubmit={submit}
        >
            <ToggleGroup
                ariaLabel={t('log.batchWindow')}
                size="sm"
                options={[
                    { value: 'day', label: t('log.lastDay') },
                    { value: 'week', label: t('log.lastWeek') },
                    { value: 'month', label: t('log.lastMonth') },
                ]}
                selected={chosen}
                selectAction={(v) => setChosen(v as WindowKey)}
            />
        </SettingsFormModal>
    );
}
