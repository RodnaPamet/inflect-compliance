'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { QrCode } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { Heading } from '@/components/ui/typography';
import { finishPhonePasskey, startPhonePasskey, type PhonePasskeyUse } from '@/lib/auth/passkey-client';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { TotpQrCode } from './TotpQrCode';

const REFUSALS = ['NOT_YET', 'WRONG_NUMBER', 'START_AGAIN'] as const;
type Refusal = (typeof REFUSALS)[number];

function refusalIn(body: unknown): Refusal | null {
    const reason = (body as { reason?: unknown } | null)?.reason;
    return REFUSALS.find((known) => known === reason) ?? null;
}

/**
 * A passkey on the person's phone, by a QR code this page draws itself, so it
 * shows in every browser (`usecases/passkey-phone.ts` says why the number goes
 * from the phone to here). A refusal that is not about the code or the number
 * is the page's to tell.
 */
export function PhonePasskey({
    use,
    disabled,
    onDone,
    onRefused,
}: {
    use: PhonePasskeyUse;
    disabled: boolean;
    onDone: () => Promise<void>;
    onRefused: (body: unknown, status: number) => void;
}) {
    const t = useTranslations('mfa.phonePasskey');
    const apiUrl = useTenantApiUrl();
    const [link, setLink] = useState<{ token: string; url: string } | null>(null);
    const [number, setNumber] = useState('');
    const [refusal, setRefusal] = useState<Refusal | null>(null);
    const [busy, setBusy] = useState(false);

    const close = () => {
        setLink(null);
        setNumber('');
        setRefusal(null);
    };

    const run = async (work: () => Promise<void>) => {
        setBusy(true);
        try {
            await work();
        } catch {
            onRefused(null, 0);
        } finally {
            setBusy(false);
        }
    };

    const showCode = () =>
        run(async () => {
            close();
            const started = await startPhonePasskey(apiUrl, use);
            if (started.ok) setLink({ token: started.token, url: started.url });
            else if (!started.refusal.ok && started.refusal.why === 'refused') {
                onRefused(started.refusal.body, started.refusal.status);
            }
        });

    const submitNumber = () =>
        run(async () => {
            if (!link) return;
            setRefusal(null);
            const outcome = await finishPhonePasskey(apiUrl, use, { token: link.token, number });
            if (outcome.ok) {
                close();
                await onDone();
                return;
            }
            if (outcome.why !== 'refused') return;
            const known = refusalIn(outcome.body);
            if (known) {
                setRefusal(known);
                if (known !== 'NOT_YET') setNumber('');
            } else {
                close();
                onRefused(outcome.body, outcome.status);
            }
        });

    if (!link) {
        return (
            <Button
                variant="secondary"
                onClick={() => void showCode()}
                disabled={disabled || busy}
                className="w-full justify-center"
                id="mfa-phone-passkey-btn"
                icon={<QrCode className="w-4 h-4" />}
            >
                {busy ? t('starting') : t('use')}
            </Button>
        );
    }

    const over = refusal === 'START_AGAIN';
    return (
        <div
            className="space-y-default rounded-lg border border-border-subtle p-4 text-center"
            data-testid="mfa-phone-passkey"
        >
            <Heading level={2}>{t('title')}</Heading>
            <p className="text-sm text-content-muted">{t('body')}</p>
            {!over && (
                // White in both themes: scanners read dark modules on a light ground.
                <div className="flex justify-center">
                    <div className="bg-white p-4 rounded-lg">
                        <TotpQrCode value={link.url} alt={t('qrAlt')} />
                    </div>
                </div>
            )}
            {refusal && (
                <InlineNotice variant="error" data-testid="mfa-phone-passkey-error">
                    {t(`refused.${refusal}`)}
                </InlineNotice>
            )}
            {over ? (
                <Button variant="secondary" onClick={() => void showCode()} disabled={busy} className="w-full justify-center">
                    {t('newCode')}
                </Button>
            ) : (
                <form
                    className="flex flex-col items-center gap-default"
                    onSubmit={(event) => {
                        event.preventDefault();
                        if (number.length === 6 && !busy) void submitNumber();
                    }}
                >
                    <FormField label={t('numberLabel')} className="w-full sm:w-56">
                        <Input
                            type="text"
                            inputMode="numeric"
                            maxLength={6}
                            placeholder="000000"
                            value={number}
                            onChange={(event) => setNumber(event.target.value.replace(/\D/g, '').slice(0, 6))}
                            className="text-center text-2xl font-mono tracking-[0.4em] py-3"
                            id="mfa-phone-passkey-number"
                            autoComplete="off"
                        />
                    </FormField>
                    <Button
                        type="submit"
                        variant="secondary"
                        disabled={busy || number.length !== 6}
                        className="w-full justify-center"
                        id="mfa-phone-passkey-confirm"
                    >
                        {busy ? t('confirming') : t('confirm')}
                    </Button>
                </form>
            )}
            <Button variant="ghost" size="sm" onClick={close} disabled={busy} className="w-full justify-center">
                {t('cancel')}
            </Button>
        </div>
    );
}
