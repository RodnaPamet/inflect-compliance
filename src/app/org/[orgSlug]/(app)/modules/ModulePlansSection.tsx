'use client';

/**
 * "Plans" and "What each module allows now" on the organization's modules
 * page (Inflect Business P12.3a).
 *
 * ═══ WHAT IS OFFERED IS THE SERVER'S ═══
 *
 * Every offer comes with the server's own `trialRefusal` and the page's
 * `canStartTrials`: an owner is offered "Start trial" exactly where the
 * trial route would start one, and anybody else is told why not, in the
 * page's own words keyed by the refusal. Nothing is decided here.
 *
 * ═══ NO PAYMENT IS TAKEN HERE ═══
 *
 * Paid checkout is off until its terms are approved (U07), so the section
 * says plans are bought through the provider, and a self-hosted installation
 * says every module it holds is open in full with no plan. With checkout on,
 * an owner goes from here to Stripe's own pages. Coming back from a payment
 * (`paymentDone`) says that it is being confirmed: the plan is the server's to
 * show, once Stripe has told it.
 *
 * The terms below the plans are eligibility only: a workspace still uses a
 * module only where its switch, further down, is on.
 */
import { useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';

import { Card } from '@/components/ui/card';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import type { OrgModuleSeatSummary } from '@/app-layer/usecases/module-seats';
import type { ModuleOfferPlanView, OrganizationModulePlansView } from '@/app-layer/usecases/module-subscriptions';
import type { ModuleOfferId } from '@/lib/billing/module-plans';
import { useOrgApiUrl } from '@/lib/org-context-provider';
import { ACCESS_BADGE, PHASE_BADGE, goToStripe } from './modules-ui';
import { ModuleOfferRow } from './ModuleOfferRow';
import { StartTrialModal } from './StartTrialModal';

/** The dialog to buy seats, loaded when it is first opened: it brings the seat counter along, and the page opens without it. */
const BuySeatsModal = dynamic(() => import('./BuySeatsModal').then((m) => m.BuySeatsModal), { ssr: false });

export function ModulePlansSection({
    plans,
    seats = [],
    paymentDone = false,
}: {
    plans: OrganizationModulePlansView;
    /** The seats given and held now, by module: where a purchase starts counting. */
    seats?: readonly Pick<OrgModuleSeatSummary, 'module' | 'claimed' | 'reserved'>[];
    paymentDone?: boolean;
}) {
    const t = useTranslations('org.modules');
    const tm = useTranslations('modules');
    const router = useRouter();
    const [trialOffer, setTrialOffer] = useState<ModuleOfferId | null>(null);
    const [started, setStarted] = useState<ModuleOfferId | null>(null);
    const [buying, setBuying] = useState<ModuleOfferPlanView | null>(null);
    const [paid, setPaid] = useState(paymentDone);
    const [portalError, setPortalError] = useState<string | null>(null);
    const [openingPortal, setOpeningPortal] = useState(false);
    const apiUrl = useOrgApiUrl();
    const selfHosted = plans.billingMode === 'SELFHOSTED';

    // The notice is said once: `?payment=done` left in the address would say it again at every reload.
    useEffect(() => {
        if (paymentDone) window.history.replaceState(null, '', window.location.pathname);
    }, [paymentDone]);

    async function managePayment() {
        setPortalError(null);
        setOpeningPortal(true);
        const refused = await goToStripe(apiUrl('/module-plans/portal'), undefined, t('plans.managePaymentFailed'));
        // The button is free again on the way out too: the back button may bring this page back as it was left.
        setOpeningPortal(false);
        if (refused === null) return;
        setPortalError(refused);
        router.refresh();
    }

    /** The most of any module of the offer: one plan's seats are for each of its modules. */
    const most = (plan: ModuleOfferPlanView, count: (s: (typeof seats)[number]) => number) =>
        Math.max(0, ...seats.filter((s) => plan.modules.includes(s.module)).map(count));

    return (
        <Card data-testid="org-module-plans">
            <div className="space-y-default">
                <div>
                    <Heading level={2} className="mb-1">{t('plans.title')}</Heading>
                    <p className="text-sm text-content-muted">{t('plans.description')}</p>
                </div>

                {selfHosted ? (
                    <InlineNotice variant="info" icon={null}>
                        <span data-testid="org-module-plans-self-hosted">{t('plans.selfHosted')}</span>
                    </InlineNotice>
                ) : (
                    plans.paidCheckout === 'OFF' && (
                        <InlineNotice variant="info" icon={null}>
                            <span data-testid="org-module-plans-checkout-off">{t('plans.checkoutOff')}</span>
                        </InlineNotice>
                    )
                )}

                {started && (
                    <InlineNotice variant="success" icon={null} onDismiss={() => setStarted(null)}>
                        <span data-testid="org-module-plans-trial-started">
                            {t('plans.trialStarted', { offer: t(`plans.offer.${started}`) })}
                        </span>
                    </InlineNotice>
                )}

                {paid && (
                    <InlineNotice variant="info" icon={null} onDismiss={() => setPaid(false)}>
                        <span data-testid="org-module-plans-payment-done">{t('plans.paymentDone')}</span>
                    </InlineNotice>
                )}
                {portalError && (
                    <InlineNotice variant="error" icon={null} onDismiss={() => setPortalError(null)}>
                        <span data-testid="org-module-plans-portal-error">{portalError}</span>
                    </InlineNotice>
                )}

                <ul className="space-y-default">
                    {plans.offers.map((plan) => (
                        <ModuleOfferRow
                            key={plan.offer}
                            plan={plan}
                            canStartTrials={plans.canStartTrials}
                            canBuy={plans.canPay && plans.paidCheckout === 'AVAILABLE'}
                            onStartTrial={() => setTrialOffer(plan.offer)}
                            onBuy={() => setBuying(plan)}
                            onManagePayment={plans.canPay ? managePayment : undefined}
                            openingPortal={openingPortal}
                        />
                    ))}
                </ul>

                {plans.terms.length > 0 && (
                    <div className="space-y-compact" data-testid="org-module-terms">
                        <Heading level={3}>{t('terms.title')}</Heading>
                        <p className="text-sm text-content-muted">{t('terms.description')}</p>
                        <ul className="space-y-compact">
                            {plans.terms.map((term) => (
                                <ShadedRow
                                    as="li"
                                    key={term.module}
                                    data-testid={`org-module-term-${term.module}`}
                                    data-access={term.access}
                                >
                                    <div className="flex flex-wrap items-center gap-compact">
                                        <span className="font-medium text-content-emphasis">
                                            {tm(`names.${term.module}`)}
                                        </span>
                                        <StatusBadge variant={ACCESS_BADGE[term.access]} size="sm">
                                            {t(`terms.access.${term.access}`)}
                                        </StatusBadge>
                                    </div>
                                    <p className="mt-1 text-xs text-content-muted">
                                        <StatusBadge variant={PHASE_BADGE[term.phase]} size="sm" tone="subtle">
                                            {t(`terms.phase.${term.phase}`)}
                                        </StatusBadge>
                                        {term.exportOpen && (
                                            <span className="ml-2" data-testid={`org-module-term-${term.module}-export`}>
                                                {t('terms.exportOpen')}
                                            </span>
                                        )}
                                    </p>
                                </ShadedRow>
                            ))}
                        </ul>
                    </div>
                )}
            </div>

            {trialOffer && (
                <StartTrialModal
                    offer={trialOffer}
                    trialDays={plans.trial.trialDays}
                    graceDays={plans.trial.graceDays}
                    onClose={() => setTrialOffer(null)}
                    onStarted={(offer) => {
                        setTrialOffer(null);
                        setStarted(offer);
                        router.refresh();
                    }}
                />
            )}
            {buying && (
                <BuySeatsModal
                    plan={buying}
                    seatsGiven={most(buying, (s) => s.claimed)}
                    seatsHeld={most(buying, (s) => s.claimed + s.reserved)}
                    onClose={() => setBuying(null)}
                />
            )}
        </Card>
    );
}
