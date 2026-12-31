'use client';

/**
 * Buy seats of one offer by card, as the organization's owner.
 *
 * The dialog asks one thing, how many seats, and says what a plan that counts
 * them changes: whoever has no seat loses the module. It starts at the seats
 * given and held for invitations, and warns below the ones given. Bought during
 * a trial, the plan is charged once the free days are over, and the dialog says
 * after which day. The price, the VAT and the card are on Stripe's own page, to
 * which the person goes from here; nothing is charged before they confirm there.
 */
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';

import { formatDate } from '@inflect/ui/lib/format-date';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';
import { NumberStepper } from '@/components/ui/number-stepper';
import { useOrgApiUrl } from '@/lib/org-context-provider';
import { MODULE_PLAN_BOUNDS } from '@/lib/billing/module-plans';
import type { ModuleOfferPlanView } from '@/app-layer/usecases/module-subscriptions';
import { goToStripe } from './modules-ui';

export function BuySeatsModal({
    plan,
    seatsGiven,
    seatsHeld,
    onClose,
}: {
    plan: ModuleOfferPlanView;
    /** The most seats that people have now of any module of the offer. */
    seatsGiven: number;
    /** The same with the seats held for invitations. */
    seatsHeld: number;
    onClose: () => void;
}) {
    const t = useTranslations('org.modules');
    const tm = useTranslations('modules');
    const apiUrl = useOrgApiUrl();
    const [seats, setSeats] = useState(Math.max(seatsHeld, MODULE_PLAN_BOUNDS.seats.min));
    const [sending, setSending] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const router = useRouter();

    // The browser's back button may bring this page back as it was left, on its way to Stripe.
    useEffect(() => {
        const back = (e: PageTransitionEvent) => {
            if (e.persisted) setSending(false);
        };
        window.addEventListener('pageshow', back);
        return () => window.removeEventListener('pageshow', back);
    }, []);

    async function pay() {
        setSending(true);
        setError(null);
        const refused = await goToStripe(apiUrl('/module-plans/checkout'), { offer: plan.offer, seats }, t('buy.failed'));
        if (refused === null) return;
        setError(refused);
        setSending(false);
        // A refusal means that the plans behind the dialog are no longer as they are shown.
        router.refresh();
    }

    const modules = plan.modules.map((m) => tm(`names.${m}`)).join(' · ');
    return (
        <Modal showModal setShowModal={(open) => (open ? null : onClose())} preventDefaultClose={sending}>
            <Modal.Header title={t('buy.title', { offer: t(`plans.offer.${plan.offer}`) })} />
            <Modal.Body>
                <div className="space-y-default" data-testid="org-module-buy-dialog" data-offer={plan.offer}>
                    <p className="text-sm text-content-default">{t('buy.body', { modules })}</p>
                    <div className="space-y-tight">
                        <p className="text-sm font-medium text-content-emphasis">{t('buy.seats')}</p>
                        <NumberStepper
                            id="org-module-buy-seats"
                            value={seats}
                            onChange={(n) => setSeats(Math.round(n))}
                            min={MODULE_PLAN_BOUNDS.seats.min}
                            max={MODULE_PLAN_BOUNDS.seats.max}
                            disabled={sending}
                            ariaLabel={t('buy.seats')}
                            decrementAriaLabel={t('buy.fewer')}
                            incrementAriaLabel={t('buy.more')}
                        />
                        <p className="text-xs text-content-muted">{t('buy.given', { count: seatsGiven })}</p>
                        <div role="status">
                            {seats < seatsGiven && (
                                <p className="text-xs text-content-warning" data-testid="org-module-buy-too-few">
                                    {t('buy.tooFew')}
                                </p>
                            )}
                        </div>
                    </div>
                    {plan.freeUntil && (
                        <p className="text-sm text-content-default" data-testid="org-module-buy-free">
                            {t('buy.free', { date: formatDate(new Date(plan.freeUntil)) })}
                        </p>
                    )}
                    <p className="text-sm text-content-muted">{t('buy.paymentNote')}</p>
                    {error && (
                        <p className="text-sm text-content-error" role="alert" data-testid="org-module-buy-error">
                            {error}
                        </p>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={sending}>
                        {t('buy.cancel')}
                    </Button>
                    <Button variant="primary" onClick={pay} disabled={sending} loading={sending} id="org-module-buy-submit">
                        {t('buy.confirm')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
