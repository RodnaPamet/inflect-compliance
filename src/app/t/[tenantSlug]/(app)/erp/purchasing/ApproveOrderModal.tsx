'use client';

/**
 * Approve an order (Inflect Business P25.3d1). The approval names the content
 * that was on screen when the dialog opened: an order changed since is
 * refused, never approved unread.
 */
import { useState } from 'react';
import { useLocale } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';
import type { ErpPurchaseOrderDeskView } from '@/app-layer/usecases/erp/purchasing-screens';
import type { Wire } from '@/lib/erp/ledger-ui';
import { purchaseMoneyText } from '@/lib/erp/purchasing-ui';
import { erpSend } from '@/lib/erp/send-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { usePurchasingT } from './_shared/use-purchasing-ui';

type OrderWire = Wire<ErpPurchaseOrderDeskView>;

export function ApproveOrderModal({
    order,
    open,
    onClose,
    onDone,
    onStale,
}: {
    order: OrderWire;
    open: boolean;
    onClose: () => void;
    onDone: () => void;
    onStale: () => void;
}) {
    const t = usePurchasingT();
    const locale = useLocale();
    const apiUrl = useTenantApiUrl();
    const [seen, setSeen] = useState<OrderWire>(order);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [wasOpen, setWasOpen] = useState(false);
    const money = (minor: number | null) => (minor === null ? t('common.pricesNotShown') : purchaseMoneyText(minor, seen.currency, locale));

    if (open && !wasOpen) {
        setWasOpen(true);
        setSeen(order);
        setError(null);
    }
    if (!open && wasOpen) setWasOpen(false);

    async function submit() {
        setSaving(true);
        setError(null);
        const result = await erpSend(
            apiUrl(`/erp/purchasing/orders/${seen.id}/approve`), { expectedVersion: seen.version, expectedContentHash: seen.contentHash }, t('common.actFailed'),
        );
        setSaving(false);
        if (result.ok) return onDone();
        const moved = result.reason === 'ERP_STALE_VERSION' || result.reason === 'ERP_PURCHASE_ORDER_CONTENT_CHANGED';
        setError(moved ? t('approve.changed') : result.message);
        if (result.status === 409) onStale();
    }

    const title = t('approve.title', { order: seen.orderLabel });
    const description = t('approve.description');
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
                <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-sm md:grid-cols-[auto_1fr]">
                    <dt className="text-content-muted">{t('field.supplier')}</dt>
                    <dd>{seen.supplier?.legalName ?? t('common.unknownSupplier')}</dd>
                    <dt className="text-content-muted">{t('field.lines')}</dt>
                    <dd>{seen.lineCount}</dd>
                    <dt className="text-content-muted">{t('field.net')}</dt>
                    <dd className="tabular-nums">{money(seen.netMinor)}</dd>
                    <dt className="text-content-muted">{t('field.gross')}</dt>
                    <dd className="font-semibold tabular-nums">{money(seen.grossMinor)}</dd>
                </dl>
                {error && (
                    <p className="pt-default text-sm text-content-error" role="alert" id="erp-purchase-approve-error">
                        {error}
                    </p>
                )}
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('common.back')}
                    </Button>
                    <Button variant="primary" onClick={() => void submit()} disabled={saving} loading={saving} id="erp-purchase-approve-confirm">
                        {t('approve.confirm')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
