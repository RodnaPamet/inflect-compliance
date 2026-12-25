'use client';

/**
 * Setting something aside (Inflect Business P18): withdrawing or rejecting an
 * asset or a change, or discarding a depreciation batch. Each is final and
 * keeps the record with its reason, from the server's closed list. It names
 * the version on screen, so what changed meanwhile is refused and read again.
 */
import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ASSET_CLOSE_REASONS } from '@/lib/erp/assets/register-ui';
import { AssetFormModal } from './AssetFormModal';
import { ChoiceField } from './fields';
import { useAssetSend } from './use-asset-send';

export type CloseAct = 'withdrawAsset' | 'rejectAsset' | 'withdrawChange' | 'rejectChange' | 'discardBatch';

export function CloseModal({
    act,
    path,
    expectedVersion,
    onClose,
    onStale,
    onDone,
}: {
    act: CloseAct;
    path: string;
    expectedVersion: number;
    onClose: () => void;
    onStale: () => void;
    onDone: () => void;
}) {
    const t = useTranslations('modules');
    const { saving, error, send } = useAssetSend(onStale);
    const [reason, setReason] = useState('');
    const options = useMemo(() => ASSET_CLOSE_REASONS.map((value) => ({ value, label: t(`erp.assetRegister.reason.${value}`) })), [t]);
    const submit = async () => {
        const sent = await send(path, { expectedVersion, closedCode: reason });
        if (sent.ok) onDone();
    };
    return (
        <AssetFormModal
            id="erp-asset-close"
            title={t(`erp.assetRegister.close.${act}.title`)}
            description={t(`erp.assetRegister.close.${act}.description`)}
            confirmLabel={t(`erp.assetRegister.close.${act}.confirm`)}
            destructive
            disabled={reason === ''}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            <ChoiceField id="erp-asset-close-reason" label={t('erp.assetRegister.close.reason')} options={options} value={reason} onChange={setReason} />
        </AssetFormModal>
    );
}
