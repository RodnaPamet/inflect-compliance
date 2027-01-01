'use client';

/**
 * Setting an export aside (Inflect Business P26): rejecting one that was not
 * approved, or withdrawing one that was. Each is final and keeps the record
 * with its reason, from the server's closed list, and names the version on
 * screen.
 */
import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { STOCK_CLOSED_CODES, stockExportPath, type StockExportWire } from '@/lib/erp/costing/check-ui';
import { ChoiceField } from '../assets/fields';
import { CheckFormModal } from './CheckFormModal';
import { useStockCheckSend } from './use-check-send';

export function CloseExportModal({
    act,
    item,
    onClose,
    onStale,
    onDone,
}: {
    act: 'reject' | 'withdraw';
    item: StockExportWire;
    onClose: () => void;
    onStale: () => void;
    onDone: () => void;
}) {
    const t = useTranslations('modules');
    const { saving, error, send } = useStockCheckSend(onStale);
    const [code, setCode] = useState('');
    const options = useMemo(() => STOCK_CLOSED_CODES.map((value) => ({ value, label: t(`erp.stockCheck.closedCode.${value}`) })), [t]);
    const submit = async () => {
        const sent = await send(`${stockExportPath(item.id)}/${act}`, { expectedVersion: item.version, closedCode: code });
        if (sent.ok) onDone();
    };
    return (
        <CheckFormModal
            id="erp-stock-export-close"
            title={t(`erp.stockCheck.close.${act}.title`)}
            description={t(`erp.stockCheck.close.${act}.description`)}
            confirmLabel={t(`erp.stockCheck.close.${act}.confirm`)}
            destructive
            disabled={code === ''}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            <ChoiceField id="erp-stock-export-close-code" label={t('erp.stockCheck.close.why')} options={options} value={code} onChange={setCode} />
        </CheckFormModal>
    );
}
