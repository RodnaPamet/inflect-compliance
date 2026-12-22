'use client';

/**
 * Prepares a month's depreciation (Inflect Business P18): a line per
 * component for accounting and one for tax, worked out by the server from the
 * register. Nothing is posted until another person approves the batch.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { InlineNotice } from '@/components/ui/inline-notice';
import { preparablePeriods, type AssetPeriod, type DepreciationRunRow } from '@/lib/erp/assets/register-ui';
import { newErpCommandId } from '@/lib/erp/ledger-ui';
import { AssetFormModal } from './AssetFormModal';
import { ChoiceField } from './fields';
import { useAssetSend } from './use-asset-send';

export function PrepareBatchModal({
    bookId,
    periods,
    lastPosted,
    onClose,
    onDone,
}: {
    bookId: string;
    periods: readonly AssetPeriod[];
    lastPosted: string | null;
    onClose: () => void;
    onDone: (runId: string) => void;
}) {
    const t = useTranslations('modules');
    const { codes, first } = preparablePeriods(periods, lastPosted);
    const [commandId] = useState(() => newErpCommandId('erp-depreciation'));
    const [periodCode, setPeriodCode] = useState(first);
    const { saving, error, send } = useAssetSend(onClose);
    const submit = async () => {
        const sent = await send<DepreciationRunRow>(`/erp/books/${bookId}/depreciation`, { commandId, periodCode });
        if (sent.ok) onDone(sent.body.id);
    };
    return (
        <AssetFormModal
            id="erp-depreciation-prepare"
            title={t('erp.assetRegister.depreciation.prepareTitle')}
            description={t('erp.assetRegister.depreciation.prepareDescription')}
            confirmLabel={t('erp.assetRegister.depreciation.prepareConfirm')}
            disabled={periodCode === ''}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            <ChoiceField
                id="erp-depreciation-period"
                label={t('erp.assetRegister.depreciation.month')}
                description={t('erp.assetRegister.depreciation.monthHint')}
                options={codes.map((value) => ({ value, label: value }))}
                value={periodCode}
                onChange={setPeriodCode}
            />
            <InlineNotice variant="info">{t('erp.assetRegister.depreciation.taxNotPosted')}</InlineNotice>
        </AssetFormModal>
    );
}
