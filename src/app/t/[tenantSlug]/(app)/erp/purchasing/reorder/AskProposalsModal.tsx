'use client';

/**
 * Ask what a warehouse needs (Inflect Business P25.3d1). The server reads the
 * stock and writes one suggestion for each item at or under its reorder
 * point; an item already suggested keeps the suggestion it has. The answer
 * stays on screen: how many are new, and which low items got none and why.
 */
import { useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Modal } from '@/components/ui/modal';
import type { ErpPurchasingDesk } from '@/app-layer/usecases/erp/purchasing-screens';
import type { requestErpReorderProposals } from '@/app-layer/usecases/erp/reorder-proposals';
import type { Wire } from '@/lib/erp/ledger-ui';
import { erpSend } from '@/lib/erp/send-ui';
import { useTenantApiUrl, useTenantHref } from '@/lib/tenant-context-provider';
import { Picker } from '../_shared/Picker';
import { usePurchasingT } from '../_shared/use-purchasing-ui';

type Answer = Wire<Awaited<ReturnType<typeof requestErpReorderProposals>>>;

export function AskProposalsModal({
    desk,
    open,
    onClose,
    onAsked,
}: {
    desk: Wire<ErpPurchasingDesk>;
    open: boolean;
    onClose: () => void;
    onAsked: () => void;
}) {
    const t = usePurchasingT();
    const apiUrl = useTenantApiUrl();
    const tenantHref = useTenantHref();
    const [warehouseId, setWarehouseId] = useState<string | null>(null);
    const [buyerUserId, setBuyerUserId] = useState<string | null>(desk.userId);
    const [answer, setAnswer] = useState<Answer | null>(null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [wasOpen, setWasOpen] = useState(false);

    if (open && !wasOpen) {
        setWasOpen(true);
        setWarehouseId(desk.warehouses.length === 1 ? desk.warehouses[0].id : null);
        setBuyerUserId(desk.userId);
        setAnswer(null);
        setError(null);
    }
    if (!open && wasOpen) setWasOpen(false);

    async function submit() {
        if (!warehouseId) {
            setError(t('ask.needWarehouse'));
            return;
        }
        setSaving(true);
        setError(null);
        const result = await erpSend<Answer>(
            apiUrl('/erp/purchasing/reorder-proposals'), { warehouseId, ...(buyerUserId ? { buyerUserId } : {}) }, t('common.actFailed'),
        );
        setSaving(false);
        if (!result.ok) {
            setError(result.message);
            return;
        }
        setAnswer(result.body);
        onAsked();
    }

    const title = t('ask.title');
    const description = t('ask.description');
    return (
        <Modal
            showModal={open}
            setShowModal={(next) => {
                if (!next && !saving) onClose();
            }}
            title={title}
            description={description}
        >
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <div className="space-y-default">
                    <FormField label={t('field.warehouse')} required>
                        <Picker
                            id="erp-reorder-ask-warehouse"
                            search
                            options={desk.warehouses.map((w) => ({ value: w.id, label: `${w.warehouseCode} · ${w.warehouseLabel}` }))}
                            value={warehouseId}
                            onChange={(next) => {
                                setWarehouseId(next);
                                setAnswer(null);
                            }}
                        />
                    </FormField>
                    <FormField label={t('ask.buyer')} description={t('ask.buyerHint')}>
                        <Picker
                            id="erp-reorder-ask-buyer"
                            search
                            options={desk.buyers.map((b) => ({ value: b.id, label: b.label }))}
                            value={buyerUserId}
                            onChange={setBuyerUserId}
                        />
                    </FormField>
                    {answer && (
                        <div className="space-y-compact" id="erp-reorder-ask-answer" role="status">
                            <InlineNotice variant={answer.created > 0 ? 'success' : 'info'}>
                                {answer.created === 0 ? t('ask.createdNone') : t('ask.created', { count: answer.created })}
                                {answer.more ? ` ${t('ask.more')}` : ''}
                            </InlineNotice>
                            {answer.skipped.length > 0 && (
                                <div className="space-y-tight text-sm">
                                    <p className="font-medium text-content-default">{t('ask.skipped')}</p>
                                    <ul className="space-y-tight" id="erp-reorder-ask-skipped">
                                        {answer.skipped.map((s) => (
                                            <li key={s.itemId} className="text-content-muted">
                                                <span className="text-content-default">{s.itemSku}</span>: {t(`skip.${s.code}`)}{' '}
                                                {s.purchaseOrderId && (
                                                    <Link href={tenantHref(`/erp/purchasing?order=${s.purchaseOrderId}`)} className="text-content-info hover:underline">
                                                        {t('ask.openOrder')}
                                                    </Link>
                                                )}
                                            </li>
                                        ))}
                                    </ul>
                                </div>
                            )}
                        </div>
                    )}
                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="erp-reorder-ask-error">
                            {error}
                        </p>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {answer ? t('common.done') : t('common.back')}
                    </Button>
                    <Button variant="primary" onClick={() => void submit()} disabled={saving} loading={saving} id="erp-reorder-ask-submit">
                        {t('ask.confirm')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
