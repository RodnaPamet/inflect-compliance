import { getDateFormatters } from '@/lib/i18n/date-format-server';
import { getTranslations } from 'next-intl/server';
import prisma from '@/lib/prisma';
import { BillingActions } from './BillingActions';
import { BillingEventLog } from './BillingEventLog';
import { getBillingMode } from '@/lib/billing/entitlements';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { PageBreadcrumbs } from '@/components/layout/PageBreadcrumbs';
import { BackAffordance } from '@/components/nav/BackAffordance';
import { cardVariants } from '@/components/ui/card-variants';
import { cn } from '@inflect/ui/lib/cn';
import { gateAdminPage } from '../_lib/admin-page-gate';

export const dynamic = 'force-dynamic';

/**
 * Admin-only billing overview page.
 * Shows current plan, status, renewal date, trial info, upgrade/manage actions, and event history.
 *
 * Gated here, before any read (`admin.view` + `admin.manage`, the key the
 * billing-event route holds): the admin layout is a client component and cannot
 * keep the plan and event history out of the payload. See
 * `../_lib/admin-page-requirements.ts`.
 */
export default async function BillingPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams?: Promise<{ billing?: string | string[] }>;
}) {
    const gate = await gateAdminPage('/admin/billing', params);
    if (!gate.allowed) return gate.forbidden;
    const { ctx, tenantSlug } = gate;
    const t = await getTranslations('admin');
    const { formatDate } = await getDateFormatters();

    const tenant = await prisma.tenant.findUnique({
        where: { id: ctx.tenantId },
        select: { name: true },
    });

    // Fetch billing account
    const billingAccount = await prisma.billingAccount.findUnique({
        where: { tenantId: ctx.tenantId },
    });

    const billingMode = getBillingMode();
    // Self-hosted: every workspace resolves to ENTERPRISE (no limits), whatever
    // the billing row says — show the plan the entitlements actually apply.
    const plan = billingMode === 'SELFHOSTED' ? 'ENTERPRISE' : (billingAccount?.plan ?? 'FREE');
    // Stripe returns here after checkout with ?billing=success|canceled.
    const returnParam = (await searchParams)?.billing;
    const checkoutReturn = Array.isArray(returnParam) ? returnParam[0] : returnParam;
    const status = billingAccount?.status ?? 'ACTIVE';
    const periodEnd = billingAccount?.currentPeriodEnd;
    const trialEnd = billingAccount?.trialEndsAt;
    const hasSubscription = !!billingAccount?.stripeSubscriptionId;
    const isTrialing = status === 'TRIALING' && trialEnd;

    // Compute trial days remaining
    let trialDaysRemaining: number | null = null;
    if (isTrialing && trialEnd) {
        // Server component — Date.now() runs once per request server-side,
        // not in a React render cycle. Lint can't distinguish server from client.
        // eslint-disable-next-line react-hooks/purity
        const diffMs = new Date(trialEnd).getTime() - Date.now();
        trialDaysRemaining = Math.max(0, Math.ceil(diffMs / (1000 * 60 * 60 * 24)));
    }

    // Fetch recent billing events
    const recentEvents = await prisma.billingEvent.findMany({
        where: { tenantId: ctx.tenantId },
        orderBy: { createdAt: 'desc' },
        take: 10,
        select: {
            id: true,
            type: true,
            stripeEventId: true,
            createdAt: true,
        },
    });

    return (
        <div className="space-y-page animate-fadeIn">
            <BackAffordance />
            {/* Header */}
            <div>
                <PageBreadcrumbs
                    items={[
                        { label: t('crumb.dashboard'), href: `/t/${tenantSlug}/dashboard` },
                        { label: t('crumb.admin'), href: `/t/${tenantSlug}/admin` },
                        { label: t('crumb.billing') },
                    ]}
                    className="mb-1"
                />
                <Heading level={1}>{t('billing.title')}</Heading>
                <p className="text-sm text-content-muted mt-1">
                    {t.rich('billing.description', {
                        name: tenant?.name ?? tenantSlug,
                        em: (c) => <span className="text-content-emphasis font-medium">{c}</span>,
                    })}
                </p>
            </div>

            {checkoutReturn === 'success' && (
                <InlineNotice variant="success" title={t('billing.checkoutSuccessTitle')} id="billing-checkout-success">
                    {t('billing.checkoutSuccessBody')}
                </InlineNotice>
            )}
            {checkoutReturn === 'canceled' && (
                <InlineNotice variant="info" title={t('billing.checkoutCanceledTitle')} id="billing-checkout-canceled">
                    {t('billing.checkoutCanceledBody')}
                </InlineNotice>
            )}

            {/* Trial banner */}
            {isTrialing && trialDaysRemaining !== null && (
                <div className={cn(cardVariants({ density: 'compact' }), 'border', trialDaysRemaining <= 3 ? 'border-border-error bg-bg-error' : 'border-border-warning bg-bg-warning')} id="trial-banner">
                    <div className="flex items-center justify-between">
                        <div>
                            <p className={`text-sm font-semibold ${trialDaysRemaining <= 3 ? 'text-content-error' : 'text-content-warning'}`}>
                                {trialDaysRemaining === 0
                                    ? t('billing.trialExpiresToday')
                                    : t('billing.trialDaysLeft', { count: trialDaysRemaining })}
                            </p>
                            <p className="text-xs text-content-muted mt-0.5">
                                {t('billing.trialEndsOn', { date: formatDate(trialEnd) })}
                            </p>
                        </div>
                        {/* A trial of a subscription has bought already: its checkout is refused. */}
                        {billingMode === 'SAAS' && !hasSubscription && (
                            <BillingActions plan="PRO" tenantSlug={tenantSlug} />
                        )}
                    </div>
                </div>
            )}

            {/* Current Plan Card */}
            <section className={cardVariants()}>
                <Heading level={2} className="mb-4">{t('billing.currentPlan')}</Heading>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-default">
                    <div>
                        <p className="text-xs text-content-subtle uppercase tracking-wider mb-1">{t('billing.plan')}</p>
                        <StatusBadge variant={plan === 'ENTERPRISE' ? 'warning' :
                            plan === 'PRO' ? 'info' :
                            plan === 'TRIAL' ? 'neutral' :
                            'neutral'} className="text-sm" id="billing-plan-badge">
                            {t(`billing.planName.${plan}`)}
                        </StatusBadge>
                    </div>
                    <div>
                        <p className="text-xs text-content-subtle uppercase tracking-wider mb-1">{t('billing.status')}</p>
                        <StatusBadge variant={status === 'ACTIVE' ? 'info' :
                            status === 'TRIALING' ? 'warning' :
                            status === 'PAST_DUE' ? 'error' :
                            status === 'CANCELED' ? 'error' :
                            'neutral'} className="text-sm" id="billing-status-badge">
                            {t(`billing.statusName.${status}`)}
                        </StatusBadge>
                    </div>
                    <div>
                        <p className="text-xs text-content-subtle uppercase tracking-wider mb-1">{t('billing.renewal')}</p>
                        <p className="text-sm text-content-emphasis">
                            {periodEnd ? formatDate(periodEnd) : '—'}
                        </p>
                    </div>
                    <div>
                        <p className="text-xs text-content-subtle uppercase tracking-wider mb-1">{t('billing.trialEnds')}</p>
                        <p className="text-sm text-content-emphasis">
                            {trialEnd ? (
                                <>
                                    {formatDate(trialEnd)}
                                    {trialDaysRemaining !== null && (
                                        <span className={`ml-1 text-xs ${trialDaysRemaining <= 3 ? 'text-content-error' : 'text-content-warning'}`}>
                                            ({t('billing.daysLeftShort', { count: trialDaysRemaining })})
                                        </span>
                                    )}
                                </>
                            ) : '—'}
                        </p>
                    </div>
                </div>

                {/* Past due warning */}
                {status === 'PAST_DUE' && (
                    <InlineNotice
                        variant="error"
                        className="mt-4"
                        title={t('billing.paymentIssue')}
                    >
                        {t('billing.paymentIssueBody')}
                    </InlineNotice>
                )}
            </section>

            {/* Self-hosted banner — billing UI is decorative in this mode.
                Stripe is not configured (STRIPE_SECRET_KEY unset), so plan
                limits resolve to ENTERPRISE for every tenant and the
                Stripe-backed buttons would 403 with "billing_unavailable". */}
            {billingMode === 'SELFHOSTED' && (
                <div
                    className={cn(cardVariants({ density: 'compact' }), 'border border-border-warning bg-bg-warning')}
                    id="billing-self-hosted-banner"
                >
                    <p className="text-sm font-semibold text-content-warning">
                        {t('billing.selfHosted')}
                    </p>
                    <p className="text-xs text-content-muted mt-1">
                        {t('billing.selfHostedBody')}
                    </p>
                </div>
            )}

            {/* Upgrade Options */}
            {billingMode === 'SAAS' && (plan === 'FREE' || plan === 'TRIAL') && (
                <section>
                    <Heading level={2} className="mb-4">{t('billing.upgrade')}</Heading>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-default">
                        <div className={cn(cardVariants(), 'border border-[var(--brand-default)]/30 hover:border-[var(--brand-default)]/60 transition')}>
                            <div className="flex items-center justify-between mb-3">
                                <Heading level={3}>{t('billing.planName.PRO')}</Heading>
                                <StatusBadge variant="info">{t('billing.recommended')}</StatusBadge>
                            </div>
                            <ul className="text-sm text-content-muted space-y-1 mb-4">
                                <li>{t('billing.proFeature1')}</li>
                                <li>{t('billing.proFeature2')}</li>
                                <li>{t('billing.proFeature3')}</li>
                                <li>{t('billing.proFeature4')}</li>
                            </ul>
                            <BillingActions plan="PRO" tenantSlug={tenantSlug} />
                        </div>
                        <div className={cn(cardVariants(), 'border border-purple-500/30 hover:border-purple-500/60 transition')}>
                            <div className="flex items-center justify-between mb-3">
                                <Heading level={3}>{t('billing.planName.ENTERPRISE')}</Heading>
                                <StatusBadge variant="warning">{t('billing.premium')}</StatusBadge>
                            </div>
                            <ul className="text-sm text-content-muted space-y-1 mb-4">
                                <li>{t('billing.entFeature1')}</li>
                                <li>{t('billing.entFeature2')}</li>
                                <li>{t('billing.entFeature3')}</li>
                                <li>{t('billing.entFeature4')}</li>
                            </ul>
                            <BillingActions plan="ENTERPRISE" tenantSlug={tenantSlug} />
                        </div>
                    </div>
                </section>
            )}

            {/* Manage Subscription */}
            {billingMode === 'SAAS' && hasSubscription && (
                <section>
                    <Heading level={2} className="mb-4">{t('billing.manageSubscription')}</Heading>
                    <div className={cardVariants()}>
                        <p className="text-sm text-content-muted mb-4">
                            {t('billing.manageSubscriptionBody')}
                        </p>
                        <BillingActions portal tenantSlug={tenantSlug} />
                    </div>
                </section>
            )}

            {/* Billing Event History */}
            <section>
                <Heading level={2} className="mb-4">{t('billing.recentActivity')}</Heading>
                <BillingEventLog
                    events={recentEvents.map(e => ({
                        id: e.id,
                        type: e.type,
                        stripeEventId: e.stripeEventId,
                        createdAt: e.createdAt.toISOString(),
                    }))}
                />
            </section>
        </div>
    );
}
