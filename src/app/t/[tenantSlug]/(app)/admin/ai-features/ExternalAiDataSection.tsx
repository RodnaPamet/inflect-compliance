'use client';

/**
 * "Business data and external AI": the workspace's confirmation that data read
 * from its business systems may be sent to an external model.
 *
 * It is an act with an author and a date, not a preference: the server records
 * who confirmed it and when, an agent run that would make the transfer is
 * refused without it, and it can be withdrawn. So both directions ask first and
 * say what they change, and the section shows whose confirmation is in force.
 *
 * Reads and writes `/admin/security-settings/external-ai-acknowledgement`
 * (`admin.manage`; the write also takes a signed-in person, never an API key).
 * The page renders it for a holder of that key only.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { formatDateTime } from '@inflect/ui/lib/format-date';

import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { ErrorState } from '@/components/ui/error-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { SettingRow } from '@/components/layout/SettingRow';
import { apiRefusalMessage } from '@/lib/api-error';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

const PATH = '/admin/security-settings/external-ai-acknowledgement';

/** The response of the GET. */
export interface ExternalAiDataPayload {
    acknowledged: boolean;
    acknowledgedAt: string | null;
    /** Null while nothing is confirmed, and when that person has left. */
    acknowledgedBy: string | null;
}

export function ExternalAiDataSection() {
    const t = useTranslations('admin.externalAiData');
    const apiUrl = useTenantApiUrl();
    /** What the open dialog would record; null while no dialog is open. */
    const [asking, setAsking] = useState<boolean | null>(null);
    const [failed, setFailed] = useState<string | null>(null);
    const { data, error, mutate } = useTenantSWR<ExternalAiDataPayload>(PATH);

    if (error && !data) {
        return (
            <section id="external-ai-data" data-testid="external-ai-data">
                <ErrorState title={t('loadFailed')} onRetry={() => { void mutate(); }} />
            </section>
        );
    }
    if (!data) return null;

    async function record(acknowledged: boolean) {
        setFailed(null);
        try {
            const res = await fetch(apiUrl(PATH), {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ acknowledged }),
            });
            if (!res.ok) {
                const body: unknown = res.status >= 500 ? null : await res.json().catch(() => null);
                setFailed(apiRefusalMessage(body, t('saveFailedBody')));
                return;
            }
            await mutate().catch(() => undefined);
        } catch {
            setFailed(t('saveFailedBody'));
        }
    }

    const { acknowledged, acknowledgedAt, acknowledgedBy } = data;

    return (
        <section id="external-ai-data" data-testid="external-ai-data">
            <Card className="space-y-default p-6">
                <SettingRow
                    title={<Heading level={2}>{t('title')}</Heading>}
                    titleAdornment={
                        <StatusBadge variant={acknowledged ? 'info' : 'neutral'}>
                            <span data-testid="external-ai-data-state">
                                {acknowledged ? t('confirmed') : t('notConfirmed')}
                            </span>
                        </StatusBadge>
                    }
                    description={t('description')}
                    control={
                        <Button
                            variant="secondary"
                            onClick={() => { setFailed(null); setAsking(!acknowledged); }}
                            data-testid="external-ai-data-change"
                        >
                            {acknowledged ? t('withdraw') : t('confirm')}
                        </Button>
                    }
                />

                <p className="text-sm text-content-default" data-testid="external-ai-data-detail">
                    {acknowledged ? t('stateConfirmed') : t('stateNotConfirmed')}
                    {acknowledged && acknowledgedAt && (
                        <>
                            {' '}
                            {acknowledgedBy
                                ? t('confirmedBy', { person: acknowledgedBy, date: formatDateTime(acknowledgedAt) })
                                : t('confirmedByFormer', { date: formatDateTime(acknowledgedAt) })}
                        </>
                    )}
                </p>

                {failed && (
                    <InlineNotice variant="error" title={t('saveFailedHeading')}>
                        <span data-testid="external-ai-data-save-failed">{failed}</span>
                    </InlineNotice>
                )}
            </Card>

            {asking !== null && (
                <ConfirmDialog
                    showModal
                    setShowModal={() => setAsking(null)}
                    // Sending data out is the consequential direction.
                    tone={asking ? 'warning' : 'info'}
                    title={asking ? t('confirmDialogTitle') : t('withdrawDialogTitle')}
                    description={asking ? t('confirmDialogBody') : t('withdrawDialogBody')}
                    confirmLabel={asking ? t('confirm') : t('withdraw')}
                    onConfirm={() => record(asking)}
                />
            )}
        </section>
    );
}
