'use client';

/**
 * ERP's second approver, the switch (Inflect Business P16.H). It starts off
 * and is turned on once, for good: the page says so before anything is sent,
 * and offers no way back. It also says how many people here can approve,
 * because with too few of them a correction can be left with nobody to give
 * the second approval.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Heading } from '@/components/ui/typography';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { erpSend } from '@/lib/erp/send-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { correctionApprovalOf, tooFewApprovers, type CorrectionApproval } from './correction-approval-ui';

type Notice = { variant: 'success' | 'error'; text: string };

export function CorrectionApprovalClient({ initial }: { initial: CorrectionApproval }) {
    const t = useTranslations('modules');
    const apiUrl = useTenantApiUrl();
    const [setting, setSetting] = useState<CorrectionApproval>(initial);
    const [confirming, setConfirming] = useState(false);
    const [notice, setNotice] = useState<Notice | null>(null);

    async function turnOn() {
        setNotice(null);
        const result = await erpSend<CorrectionApproval>(apiUrl('/admin/erp/correction-approval'), { permanent: true }, t('erp.settings.failed'));
        if (result.ok) {
            setSetting(correctionApprovalOf(result.body));
            setNotice({ variant: 'success', text: t('erp.settings.turnedOn') });
        } else {
            setNotice({ variant: 'error', text: result.message });
        }
    }

    return (
        <div className="space-y-section">
            <Card className="space-y-default">
                <div className="space-y-tight">
                    <Heading level={3}>{t(setting.required ? 'erp.settings.onHeading' : 'erp.settings.offHeading')}</Heading>
                    <p className="text-sm text-content-muted" id="erp-correction-approval-state">
                        {setting.required && setting.turnedOnAt
                            ? t('erp.settings.onBody', { when: formatDateTime(setting.turnedOnAt) })
                            : t('erp.settings.offBody')}
                    </p>
                    <p className="text-xs text-content-subtle">{t('erp.settings.scope')}</p>
                </div>
                <p className="text-sm text-content-default" id="erp-correction-approval-approvers">
                    {t('erp.settings.approvers', { count: setting.approvers })}
                </p>
                {tooFewApprovers(setting) && (
                    <InlineNotice variant="warning" id="erp-correction-approval-few">
                        {t(setting.required ? 'erp.settings.fewOn' : 'erp.settings.fewOff', { wanted: setting.approversWanted })}
                    </InlineNotice>
                )}
                {!setting.required && (
                    <div className="flex flex-wrap items-center gap-compact">
                        <Button variant="primary" onClick={() => setConfirming(true)} id="erp-correction-approval-turn-on">
                            {t('erp.settings.turnOn')}
                        </Button>
                        <span className="text-xs text-content-muted">{t('erp.settings.permanent')}</span>
                    </div>
                )}
            </Card>
            {notice && (
                <InlineNotice variant={notice.variant} id="erp-correction-approval-notice">
                    {notice.text}
                </InlineNotice>
            )}
            <ConfirmDialog
                showModal={confirming}
                setShowModal={setConfirming}
                tone="warning"
                title={t('erp.settings.confirmTitle')}
                description={
                    tooFewApprovers(setting)
                        ? t('erp.settings.confirmBodyFew', { count: setting.approvers, wanted: setting.approversWanted })
                        : t('erp.settings.confirmBody')
                }
                confirmLabel={t('erp.settings.confirm')}
                onConfirm={turnOn}
            />
        </div>
    );
}
