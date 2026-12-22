'use client';

/**
 * Start a trial of one offer, as the organization's owner (Inflect Business
 * P12.3a over the P12.2d route).
 *
 * The dialog says what the trial is before anything is sent: how long it
 * runs, the grace after it, that the modules then turn read only until a plan
 * is bought, and that no payment is taken. ONE command id is minted per
 * opening and kept across retries, so a second click after a lost answer
 * replays the first trial (`duplicate`) instead of asking for another; a new
 * opening is a new command. A refusal is the server's sentence.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';
import { apiErrorMessage } from '@/lib/api-error';
import { useOrgApiUrl } from '@/lib/org-context-provider';
import type { ModuleOfferId } from '@/lib/billing/module-plans';
import { newTrialCommandId } from './modules-ui';

export function StartTrialModal({
    offer,
    trialDays,
    graceDays,
    onClose,
    onStarted,
}: {
    offer: ModuleOfferId;
    trialDays: number;
    graceDays: number;
    onClose: () => void;
    onStarted: (offer: ModuleOfferId) => void;
}) {
    const t = useTranslations('org.modules');
    const apiUrl = useOrgApiUrl();
    // One command per opening: a retry of this dialog repeats it.
    const [commandId] = useState<string>(() => newTrialCommandId());
    const [sending, setSending] = useState(false);
    const [error, setError] = useState<string | null>(null);

    async function start() {
        setSending(true);
        setError(null);
        try {
            const res = await fetch(apiUrl('/module-plans/trials'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ offer, commandId }),
            });
            const body = await res.json().catch(() => ({}));
            if (!res.ok) {
                setError(apiErrorMessage(body, t('trial.failed')));
                return;
            }
            onStarted(offer);
        } catch {
            setError(t('trial.failed'));
        } finally {
            setSending(false);
        }
    }

    const offerName = t(`plans.offer.${offer}`);
    return (
        <Modal showModal setShowModal={(open) => (open ? null : onClose())}>
            <Modal.Header title={t('trial.title', { offer: offerName })} />
            <Modal.Body>
                <div className="space-y-default" data-testid="org-module-trial-dialog" data-offer={offer}>
                    <p className="text-sm text-content-default">
                        {t('trial.body', { trialDays, graceDays })}
                    </p>
                    <p className="text-sm text-content-muted">{t('trial.paymentNote')}</p>
                    {error && (
                        <p className="text-sm text-content-error" role="alert" data-testid="org-module-trial-error">
                            {error}
                        </p>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={sending}>
                        {t('trial.cancel')}
                    </Button>
                    <Button
                        variant="primary"
                        onClick={start}
                        disabled={sending}
                        loading={sending}
                        id="org-module-trial-submit"
                    >
                        {t('trial.confirm')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
