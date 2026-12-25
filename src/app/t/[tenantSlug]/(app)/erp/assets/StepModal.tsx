'use client';

/**
 * One step forward (Inflect Business P18): submitting an asset for approval,
 * or approving an asset, a change or a month's depreciation. Each names the
 * version on screen, so what changed meanwhile is refused and read again. The
 * day of the entry is asked only where approving an asset moves its cost from
 * one account to another; left empty, the server dates it the first day the
 * purchase was both acquired and posted. Approving one's own work says first
 * that it will be marked.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { InlineNotice } from '@/components/ui/inline-notice';
import { AssetFormModal } from './AssetFormModal';
import { DayField } from './fields';
import { useAssetSend } from './use-asset-send';

export type StepAct = 'submitAsset' | 'approveAsset' | 'approveChange' | 'approveBatch';

export function StepModal({
    act,
    path,
    expectedVersion,
    alone = false,
    asksEntryDate = false,
    onClose,
    onStale,
    onRefused,
    onDone,
}: {
    act: StepAct;
    path: string;
    expectedVersion: number;
    /** The reader approves what they prepared themselves. */
    alone?: boolean;
    asksEntryDate?: boolean;
    onClose: () => void;
    onStale: () => void;
    /** Told of any other refusal, which stays on screen here. */
    onRefused?: (reason: string | null) => void;
    onDone: () => void;
}) {
    const t = useTranslations('modules');
    const { saving, error, send } = useAssetSend(onStale);
    const [entryDate, setEntryDate] = useState('');
    const submit = async () => {
        const sent = await send(path, { expectedVersion, ...(asksEntryDate && entryDate ? { entryDate } : {}) });
        if (sent.ok) onDone();
        else if (sent.reason !== 'ERP_STALE_VERSION') onRefused?.(sent.reason);
    };
    return (
        <AssetFormModal
            id="erp-asset-step"
            title={t(`erp.assetRegister.step.${act}.title`)}
            description={t(`erp.assetRegister.step.${act}.description`)}
            confirmLabel={t(`erp.assetRegister.step.${act}.confirm`)}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            {alone && (
                <InlineNotice variant="warning" id="erp-asset-step-alone">
                    {t('erp.assetRegister.approveAlone')}
                </InlineNotice>
            )}
            {asksEntryDate && (
                <DayField
                    id="erp-asset-step-entry-date"
                    label={t('erp.assetRegister.step.entryDate')}
                    description={t('erp.assetRegister.step.entryDateHint')}
                    required={false}
                    value={entryDate}
                    onChange={setEntryDate}
                />
            )}
        </AssetFormModal>
    );
}
