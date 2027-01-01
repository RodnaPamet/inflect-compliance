'use client';

/**
 * Asking for the files of a period (Inflect Business P26), or for a new
 * revision of files already given. A revision keeps the period and the
 * warehouses it revises, because those are what makes the two comparable;
 * only the references may be written anew.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Checkbox } from '@/components/ui/checkbox';
import { InlineNotice } from '@/components/ui/inline-notice';
import { formatDate } from '@inflect/ui/lib/format-date';
import {
    costingSetupPath,
    EXPORT_REFS,
    exportFormBody,
    exportFormMissing,
    stockExportCreatePath,
    type CostingSetupWire,
    type StockExportForm,
    type StockExportWire,
} from '@/lib/erp/costing/check-ui';
import { newErpCommandId } from '@/lib/erp/ledger-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { DayField, TextField } from '../assets/fields';
import { Facts } from '../_shared/RecordSheet';
import { CheckFormModal } from './CheckFormModal';
import { useStockCheckSend } from './use-check-send';

const BLANK: StockExportForm = { startsOn: '', endsOn: '', warehouseIds: null, auditRef: '', clientRef: '', requestRef: '' };
const formOf = (e: StockExportWire): StockExportForm => ({
    startsOn: e.startsOn, endsOn: e.endsOn, warehouseIds: e.warehouseIds, auditRef: e.auditRef ?? '', clientRef: e.clientRef ?? '', requestRef: e.requestRef ?? '',
});

function WarehouseChoice({ bookId, chosen, onChange }: { bookId: string; chosen: readonly string[] | null; onChange: (next: string[] | null) => void }) {
    const t = useTranslations('modules');
    const setup = useTenantSWR<CostingSetupWire>(costingSetupPath(bookId));
    const warehouses = setup.data?.warehouses ?? [];
    const row = 'flex items-start gap-compact text-sm text-content-default';
    return (
        <div className="space-y-compact" role="group" aria-labelledby="erp-stock-export-warehouses-label">
            <p className="text-sm font-medium text-content-emphasis" id="erp-stock-export-warehouses-label">
                {t('erp.stockCheck.exports.warehouses')}
            </p>
            <label className={row} htmlFor="erp-stock-export-all">
                <Checkbox id="erp-stock-export-all" checked={chosen === null} onCheckedChange={(on) => onChange(on === true ? null : [])} />
                <span>{t('erp.stockCheck.create.allWarehouses')}</span>
            </label>
            {chosen !== null &&
                warehouses.map((w) => (
                    <label key={w.warehouseId} className={row} htmlFor={`erp-stock-export-w-${w.warehouseId}`}>
                        <Checkbox
                            id={`erp-stock-export-w-${w.warehouseId}`}
                            checked={chosen.includes(w.warehouseId)}
                            onCheckedChange={(on) => onChange(on === true ? [...chosen, w.warehouseId] : chosen.filter((id) => id !== w.warehouseId))}
                        />
                        <span>{w.warehouseCode}</span>
                    </label>
                ))}
            {chosen !== null && setup.error && <p className="text-sm text-content-error">{t('erp.stockCheck.create.warehousesFailed')}</p>}
        </div>
    );
}

export function CreateExportModal({
    bookId,
    today,
    revisionOf,
    onClose,
    onDone,
}: {
    bookId: string;
    today: string;
    revisionOf: StockExportWire | null;
    onClose: () => void;
    onDone: (created: StockExportWire) => void;
}) {
    const t = useTranslations('modules');
    const [form, setForm] = useState<StockExportForm>(revisionOf ? formOf(revisionOf) : BLANK);
    // One id for one content: a lost answer is asked for again under it, and changed fields are a new request.
    const [commandId, setCommandId] = useState(() => newErpCommandId('stock-export'));
    const { saving, error, send } = useStockCheckSend(onClose);
    const change = (next: Partial<StockExportForm>) => {
        setForm((had) => ({ ...had, ...next }));
        setCommandId(newErpCommandId('stock-export'));
    };
    const missing = exportFormMissing(form, today);
    const touched = form.startsOn !== '' && form.endsOn !== '';
    const submit = async () => {
        const sent = await send<StockExportWire>(stockExportCreatePath(bookId), exportFormBody(form, commandId, revisionOf?.id));
        if (sent.ok) onDone(sent.body);
    };
    return (
        <CheckFormModal
            id="erp-stock-export-form"
            title={revisionOf ? t('erp.stockCheck.create.reviseTitle', { code: revisionOf.exportCode }) : t('erp.stockCheck.create.title')}
            description={t(revisionOf ? 'erp.stockCheck.create.reviseDescription' : 'erp.stockCheck.create.description')}
            confirmLabel={t(revisionOf ? 'erp.stockCheck.create.reviseConfirm' : 'erp.stockCheck.create.confirm')}
            disabled={missing !== null}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            {revisionOf ? (
                <Facts
                    rows={[
                        [t('erp.stockCheck.exports.period'), t('erp.stockCheck.dayRange', { from: formatDate(form.startsOn), to: formatDate(form.endsOn) })],
                        [t('erp.stockCheck.exports.warehouses'), revisionOf.warehouses.map((w) => w.code).join(', ')],
                    ]}
                />
            ) : (
                <>
                    <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                        <DayField id="erp-stock-export-from" label={t('erp.stockCheck.create.from')} value={form.startsOn} onChange={(startsOn) => change({ startsOn })} />
                        <DayField id="erp-stock-export-to" label={t('erp.stockCheck.create.to')} value={form.endsOn} onChange={(endsOn) => change({ endsOn })} />
                    </div>
                    <WarehouseChoice bookId={bookId} chosen={form.warehouseIds} onChange={(warehouseIds) => change({ warehouseIds })} />
                </>
            )}
            {EXPORT_REFS.map((ref) => (
                <TextField
                    key={ref}
                    id={`erp-stock-export-${ref}`}
                    label={t(`erp.stockCheck.create.${ref}`)}
                    description={t(`erp.stockCheck.create.${ref}Desc`)}
                    value={form[ref]}
                    onChange={(value) => change({ [ref]: value })}
                />
            ))}
            {touched && missing && (
                <InlineNotice variant="info" id="erp-stock-export-missing">
                    {t(`erp.stockCheck.create.missing.${missing}`)}
                </InlineNotice>
            )}
        </CheckFormModal>
    );
}
