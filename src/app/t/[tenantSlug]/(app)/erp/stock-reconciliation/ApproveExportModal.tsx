'use client';

/**
 * Approving an export (Inflect Business P26). The dialog shows what is
 * approved: the period, the warehouses, each file with its rows and totals,
 * and the hash of the list that names them all. It sends that hash, so
 * figures that moved after they were read are refused.
 */
import { useLocale, useTranslations } from 'next-intl';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { formatDate } from '@inflect/ui/lib/format-date';
import { controlText, stockControlKey, stockExportPath, type StockExportWire } from '@/lib/erp/costing/check-ui';
import { Facts } from '../_shared/RecordSheet';
import { CheckFormModal } from './CheckFormModal';
import { useStockCheckSend } from './use-check-send';

export function ApproveExportModal({
    item,
    alone,
    onClose,
    onStale,
    onDone,
}: {
    item: StockExportWire;
    /** The reader approves what they prepared themselves. */
    alone: boolean;
    onClose: () => void;
    onStale: () => void;
    onDone: () => void;
}) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const { saving, error, send } = useStockCheckSend(onStale);
    const submit = async () => {
        const sent = await send(`${stockExportPath(item.id)}/approve`, { expectedVersion: item.version, manifestSha256: item.manifestSha256 });
        if (sent.ok) onDone();
    };
    return (
        <CheckFormModal
            id="erp-stock-export-approve"
            title={t('erp.stockCheck.approve.title')}
            description={t('erp.stockCheck.approve.description')}
            confirmLabel={t('erp.stockCheck.approve.confirm')}
            size="lg"
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            {alone && (
                <InlineNotice variant="warning" id="erp-stock-export-approve-alone">
                    {t('erp.stockCheck.approve.alone')}
                </InlineNotice>
            )}
            <Facts
                rows={[
                    [t('erp.stockCheck.exports.colExport'), t('erp.stockCheck.exports.name', { code: item.exportCode, revision: item.revision })],
                    [t('erp.stockCheck.exports.period'), t('erp.stockCheck.dayRange', { from: formatDate(item.startsOn), to: formatDate(item.endsOn) })],
                    [t('erp.stockCheck.exports.warehouses'), item.warehouses.map((w) => w.code).join(', ')],
                    [t('erp.stockCheck.create.auditRef'), item.auditRef],
                    [t('erp.stockCheck.create.clientRef'), item.clientRef],
                    [t('erp.stockCheck.create.requestRef'), item.requestRef],
                ]}
            />
            <ul className="space-y-compact text-sm" id="erp-stock-export-approve-files">
                {item.files.map((f) => (
                    <ShadedRow as="li" key={f.kind} className="space-y-tight">
                        <p className="text-content-emphasis">
                            {t(`erp.stockCheck.file.${f.kind}`)} · {t('erp.stockCheck.exports.rows', { count: f.rows })}
                        </p>
                        <p className="break-words text-content-muted">
                            {Object.entries(f.controls)
                                .map(([name, value]) => `${t(`erp.stockCheck.control.${stockControlKey(name)}`)}: ${controlText(name, value, locale)}`)
                                .join(' · ')}
                        </p>
                    </ShadedRow>
                ))}
            </ul>
            <div className="space-y-tight text-sm">
                <p className="text-content-muted">{t('erp.stockCheck.exports.manifestHash')}</p>
                <p className="break-all font-mono text-xs text-content-emphasis" id="erp-stock-export-approve-hash">
                    {item.manifestSha256}
                </p>
            </div>
        </CheckFormModal>
    );
}
