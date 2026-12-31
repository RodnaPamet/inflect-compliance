'use client';

/**
 * One offer on the organization's modules page (Inflect Business P12.3a):
 * its modules, the organization's subscription to it with its dates, seats
 * and any held payment, and, for an owner where the server's refusal is null
 * and no plan exists, "Start trial". Anybody else is told why not.
 *
 * Where a card can pay, an owner is offered "Buy by card" exactly where the
 * payment route would open Stripe's page, and "Manage payment" for a plan that a
 * card pays for, whether or not anything can be bought.
 */
import { useTranslations } from 'next-intl';
import { formatDate } from '@inflect/ui/lib/format-date';

import { Button } from '@/components/ui/button';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import type { ModuleOfferPlanView } from '@/app-layer/usecases/module-subscriptions';
import { SUBSCRIPTION_STATUS_BADGE } from './modules-ui';

export function ModuleOfferRow({
    plan,
    canStartTrials,
    canBuy,
    onStartTrial,
    onBuy,
    onManagePayment,
    openingPortal = false,
}: {
    plan: ModuleOfferPlanView;
    canStartTrials: boolean;
    /** An owner, where a card can pay. */
    canBuy: boolean;
    onStartTrial: () => void;
    onBuy: () => void;
    /** Absent for whoever may not pay. */
    onManagePayment?: () => void;
    openingPortal?: boolean;
}) {
    const t = useTranslations('org.modules');
    const tm = useTranslations('modules');
    const sub = plan.subscription;
    const mayStart = plan.trialRefusal === null;

    return (
        <ShadedRow
            as="li"
            data-testid={`org-module-plan-${plan.offer}`}
            data-status={sub?.status ?? 'NONE'}
        >
            <div className="flex flex-wrap items-center gap-compact">
                <span className="font-medium text-content-emphasis">{t(`plans.offer.${plan.offer}`)}</span>
                {sub ? (
                    <StatusBadge variant={SUBSCRIPTION_STATUS_BADGE[sub.status]} size="sm">
                        {t(`plans.status.${sub.status}`)}
                    </StatusBadge>
                ) : (
                    <StatusBadge variant="neutral" size="sm">{t('plans.noSubscription')}</StatusBadge>
                )}
                <span className="ml-auto flex flex-wrap gap-compact">
                    {mayStart && canStartTrials && (
                        <Button
                            variant="secondary"
                            size="sm"
                            onClick={onStartTrial}
                            id={`org-module-plan-${plan.offer}-trial`}
                        >
                            {t('plans.startTrial')}
                        </Button>
                    )}
                    {canBuy && plan.checkoutRefusal === null && (
                        <Button variant="secondary" size="sm" onClick={onBuy} id={`org-module-plan-${plan.offer}-buy`}>
                            {t('plans.buy')}
                        </Button>
                    )}
                    {onManagePayment && plan.paidByCard && (
                        <Button
                            variant="secondary"
                            size="sm"
                            onClick={onManagePayment}
                            loading={openingPortal}
                            disabled={openingPortal}
                            id={`org-module-plan-${plan.offer}-payment`}
                        >
                            {t('plans.managePayment')}
                        </Button>
                    )}
                </span>
            </div>
            <p className="mt-1 text-xs text-content-muted">
                {plan.modules.map((m) => tm(`names.${m}`)).join(' · ')}
            </p>
            {sub && (
                <ul className="mt-1 space-y-tight text-xs text-content-default">
                    {sub.status === 'TRIALING' && sub.trialEndsAt && (
                        <li>{t('plans.trialEnds', { date: formatDate(new Date(sub.trialEndsAt)) })}</li>
                    )}
                    {sub.graceEndsAt && (sub.status === 'TRIALING' || sub.status === 'PAST_DUE') && (
                        <li>{t('plans.graceEnds', { date: formatDate(new Date(sub.graceEndsAt)) })}</li>
                    )}
                    {sub.status === 'ENDED' && sub.endedAt && (
                        <li>{t('plans.ended', { date: formatDate(new Date(sub.endedAt)) })}</li>
                    )}
                    {sub.status === 'ENDED' && sub.exportUntil && (
                        <li>{t('plans.exportUntil', { date: formatDate(new Date(sub.exportUntil)) })}</li>
                    )}
                    <li>
                        {sub.seats === null ? t('plans.seatsUnlimited') : t('plans.seats', { count: sub.seats })}
                    </li>
                    {sub.paymentHeldSince && (
                        <li data-testid={`org-module-plan-${plan.offer}-payment-held`}>
                            {t('plans.paymentHeld', { date: formatDate(new Date(sub.paymentHeldSince)) })}
                        </li>
                    )}
                </ul>
            )}
            {!sub && !mayStart && plan.trialRefusal && (
                <p className="mt-1 text-xs text-content-muted" data-testid={`org-module-plan-${plan.offer}-refusal`}>
                    {t(`plans.trialRefusal.${plan.trialRefusal}`)}
                </p>
            )}
            {!sub && mayStart && !canStartTrials && (
                <p className="mt-1 text-xs text-content-muted" data-testid={`org-module-plan-${plan.offer}-owner-only`}>
                    {t('plans.ownerOnly')}
                </p>
            )}
        </ShadedRow>
    );
}
