'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Fingerprint } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Heading } from '@/components/ui/typography';
import { answerPhoneLink, browserHasPasskeys, openPhoneLink, type PhoneLink } from '@/lib/auth/passkey-client';

type State =
    | { step: 'opening' | 'over' | 'openFailed' | 'noPasskeys' }
    | { step: 'ready'; link: PhoneLink; message: string | null }
    | { step: 'done'; number: string };

/**
 * Where the QR code for a passkey leads, on the person's phone. Nobody is
 * signed in here: the secret in the address's fragment says whose link it is,
 * and the page ends at a number to type on the computer that showed the code.
 */
export default function PhonePasskeyPage() {
    const t = useTranslations('mfa.phonePasskey');
    const tMfa = useTranslations('mfa');
    const [state, setState] = useState<State>({ step: 'opening' });
    const [busy, setBusy] = useState(false);

    /** Read the link, afresh each time: its challenge is spent by one answer. */
    const open = useCallback(async (message: string | null = null) => {
        if (!browserHasPasskeys()) return setState({ step: 'noPasskeys' });
        try {
            const link = await openPhoneLink(window.location.hash.slice(1));
            setState(link ? { step: 'ready', link, message } : { step: 'over' });
        } catch {
            setState({ step: 'openFailed' });
        }
    }, []);

    // eslint-disable-next-line react-hooks/set-state-in-effect
    useEffect(() => { void open(); }, [open]);

    const go = async (link: PhoneLink) => {
        setBusy(true);
        try {
            const answer = await answerPhoneLink(window.location.hash.slice(1), link);
            if ('number' in answer) return setState({ step: 'done', number: answer.number });
            await open(
                tMfa(
                    answer.why === 'refused'
                        ? 'passkeyFailed'
                        : answer.why === 'alreadyAdded'
                          ? 'passkeyAlreadyAdded'
                          : 'passkeyCancelled',
                ),
            );
        } catch {
            setState({ step: 'openFailed' });
        } finally {
            setBusy(false);
        }
    };

    return (
        <main className="min-h-screen flex items-center justify-center bg-bg-page p-4">
            <Card className="w-full max-w-md space-y-default text-center">
                <Heading level={1}>{title()}</Heading>
                {body()}
            </Card>
        </main>
    );

    function title() {
        if (state.step === 'done') return t('doneTitle');
        if (state.step === 'over') return t('overTitle');
        return t(state.step === 'ready' && state.link.purpose === 'enroll' ? 'pageEnroll' : 'pageChallenge');
    }

    function body() {
        switch (state.step) {
            case 'opening':
                return <p role="status" className="text-sm text-content-muted">{t('opening')}</p>;
            case 'ready': {
                const { link, message } = state;
                const adding = link.purpose === 'enroll';
                const whose = { email: link.email, workspace: link.workspace };
                return (
                    <>
                        <p className="text-sm text-content-muted break-words">
                            {t(adding ? 'pageEnrollBody' : 'pageChallengeBody', whose)}
                        </p>
                        {message && <InlineNotice variant="error">{message}</InlineNotice>}
                        <Button
                            variant="primary"
                            onClick={() => void go(link)}
                            disabled={busy}
                            className="w-full justify-center"
                            id="phone-passkey-go"
                            icon={<Fingerprint className="w-4 h-4" />}
                        >
                            {busy ? t('busy') : t(adding ? 'enrollGo' : 'challengeGo')}
                        </Button>
                    </>
                );
            }
            case 'done':
                return (
                    <>
                        <p
                            className="font-mono text-4xl tracking-[0.3em] text-content-emphasis"
                            data-testid="phone-passkey-number"
                        >
                            {state.number}
                        </p>
                        <p className="text-sm text-content-muted">{t('doneBody')}</p>
                    </>
                );
            case 'over':
                return <p className="text-sm text-content-muted">{t('overBody')}</p>;
            case 'noPasskeys':
                return <InlineNotice variant="warning">{t('browserWithout')}</InlineNotice>;
            case 'openFailed':
                return (
                    <>
                        <InlineNotice variant="error">{t('openFailed')}</InlineNotice>
                        <Button variant="secondary" onClick={() => void open()} className="w-full justify-center">
                            {t('tryAgain')}
                        </Button>
                    </>
                );
        }
    }
}
