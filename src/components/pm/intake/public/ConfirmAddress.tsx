'use client';

/**
 * The requester's confirmation page body (Islestone module A9b2; Islestone's
 * `ConfirmAddress.tsx`, sub-phase 2.6b, same licensor; its owner decision
 * 89): a button that POSTs the emailed token. Opening the page confirms
 * nothing, because mail scanners follow links; a person pressing the button
 * does. A link that no longer works (`opens` false, the server's answer) gets
 * the sentence that says so and no button.
 */
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Heading } from '@/components/ui/typography';

export function ConfirmAddress({ token, opens }: { token: string; opens: boolean }) {
    const t = useTranslations('modules.pm.intake.publicConfirm');
    const [state, setState] = useState<'idle' | 'sending' | 'done' | 'invalid' | 'failed'>(opens ? 'idle' : 'invalid');

    const confirm = async () => {
        setState('sending');
        try {
            const res = await fetch('/api/pm-intake/confirm', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'omit',
                body: JSON.stringify({ token }),
            });
            setState(res.ok ? 'done' : res.status === 404 ? 'invalid' : 'failed');
        } catch {
            setState('failed');
        }
    };

    return (
        <section aria-labelledby="pm-intake-confirm-heading" className="space-y-default">
            <Heading level={1} id="pm-intake-confirm-heading">
                {t('heading')}
            </Heading>
            {state === 'done' ? (
                <p role="status" className="text-sm text-content-default">
                    {t('done')}
                </p>
            ) : state === 'invalid' ? (
                <p role="alert" className="text-sm text-content-error">
                    {t('invalid')}
                </p>
            ) : (
                <>
                    <p className="text-sm text-content-default">{t('body')}</p>
                    {state === 'failed' && (
                        <p role="alert" className="text-sm text-content-error">
                            {t('failed')}
                        </p>
                    )}
                    <Button type="button" variant="primary" loading={state === 'sending'} text={t('button')} onClick={() => void confirm()} />
                </>
            )}
        </section>
    );
}
