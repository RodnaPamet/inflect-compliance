'use client';

/**
 * What a webhook and a delivery say about themselves (Islestone module A37d;
 * Islestone's `WebhooksSettings.tsx` and `WebhookDeliveryLog.tsx`, same
 * licensor): the state's badge, why a webhook is on hold, and what answered a
 * delivery or why nothing did. Never a receiver's answer beyond its status.
 */
import { useTranslations } from 'next-intl';

import { StatusBadge } from '@/components/ui/status-badge';
import { WEBHOOK_LIMITS, type WebhookData, type WebhookDeliveryFailureValue, type WebhookDeliveryStatusValue } from '@/lib/pm/webhooks/types';

export function WebhookStatus({ webhook }: { webhook: Pick<WebhookData, 'status' | 'heldAt'> }) {
    const t = useTranslations('modules.pm.webhooks');
    if (webhook.heldAt) {
        return (
            <StatusBadge variant="warning" icon={null}>
                {t('state.held')}
            </StatusBadge>
        );
    }
    return (
        <StatusBadge variant={webhook.status === 'ENABLED' ? 'success' : 'neutral'} icon={null}>
            {webhook.status === 'ENABLED' ? t('state.on') : t('state.off')}
        </StatusBadge>
    );
}

/** Why a webhook is on hold and what it did not send, or null. */
export function useHoldText(): (webhook: WebhookData) => string | null {
    const t = useTranslations('modules.pm.webhooks');
    return (webhook) => {
        if (!webhook.holdReason) return null;
        const why = t(`hold.${webhook.holdReason}`, { days: WEBHOOK_LIMITS.holdAfterDays, failures: WEBHOOK_LIMITS.holdAfterFailures });
        return webhook.heldEventCount > 0 ? `${why} ${t('heldEvents', { count: webhook.heldEventCount })}` : why;
    };
}

const DELIVERY_VARIANT: Record<WebhookDeliveryStatusValue, 'neutral' | 'info' | 'success' | 'error'> = {
    PENDING: 'neutral',
    SENDING: 'info',
    SUCCEEDED: 'success',
    FAILED: 'error',
    CANCELLED: 'neutral',
};

export function DeliveryStatusBadge({ status }: { status: WebhookDeliveryStatusValue }) {
    const t = useTranslations('modules.pm.webhooks');
    return (
        <StatusBadge variant={DELIVERY_VARIANT[status]} icon={null}>
            {t(`deliveryStatus.${status}`)}
        </StatusBadge>
    );
}

/** What answered, or why nothing did. */
export function useAnswerText(): (d: { httpStatus: number | null; failureCode: WebhookDeliveryFailureValue | null }) => string {
    const t = useTranslations('modules.pm.webhooks');
    return (d) => {
        if (d.httpStatus !== null) return t('failure.HTTP_STATUS', { status: d.httpStatus });
        return d.failureCode && d.failureCode !== 'HTTP_STATUS' ? t(`failure.${d.failureCode}`) : '—';
    };
}
