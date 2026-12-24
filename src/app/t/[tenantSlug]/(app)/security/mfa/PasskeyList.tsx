'use client';

import { useTranslations } from 'next-intl';
import { Fingerprint, Trash2 } from 'lucide-react';
import { formatDate } from '@inflect/ui/lib/format-date';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Heading } from '@/components/ui/typography';

/** One of the caller's passkeys, as GET …/security/mfa/enroll answers it. */
export interface PasskeyRow {
    id: string;
    createdAt: string;
    lastUsedAt: string | null;
    synced: boolean;
    madeOn: string;
    usableHere: boolean;
}

/** `onRemove` is null when the last factor may not be removed. */
export function PasskeyList({
    passkeys,
    onRemove,
    busy,
}: {
    passkeys: PasskeyRow[];
    onRemove: ((id: string) => void) | null;
    busy: boolean;
}) {
    const t = useTranslations('mfa');
    return (
        <Card className="space-y-default" data-testid="mfa-passkeys">
            <Heading level={2}>{t('passkeysTitle')}</Heading>
            <ul className="divide-y divide-border-subtle">
                {passkeys.map((passkey) => (
                    <li key={passkey.id} className="flex flex-wrap items-center justify-between gap-tight py-3">
                        <div className="flex items-start gap-tight">
                            <Fingerprint className="w-4 h-4 mt-0.5 shrink-0 text-content-muted" aria-hidden="true" />
                            <div>
                                <p className="text-sm text-content-emphasis">
                                    {t('passkeyAddedOn', { date: formatDate(passkey.createdAt) })}
                                </p>
                                <p className="text-xs text-content-muted">
                                    {passkey.lastUsedAt
                                        ? t('passkeyLastUsed', { date: formatDate(passkey.lastUsedAt) })
                                        : t('passkeyNeverUsed')}
                                    {' · '}
                                    {t(passkey.synced ? 'passkeySynced' : 'passkeyDeviceOnly')}
                                </p>
                                {!passkey.usableHere && (
                                    <p className="text-xs text-content-warning">
                                        {t('passkeyWorksOn', { host: passkey.madeOn })}
                                    </p>
                                )}
                            </div>
                        </div>
                        {onRemove && (
                            <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => onRemove(passkey.id)}
                                disabled={busy}
                                icon={<Trash2 className="w-4 h-4" />}
                            >
                                {t('removePasskey')}
                            </Button>
                        )}
                    </li>
                ))}
            </ul>
        </Card>
    );
}
