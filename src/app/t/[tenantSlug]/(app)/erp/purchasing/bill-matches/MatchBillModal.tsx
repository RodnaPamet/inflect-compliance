'use client';

/**
 * Compare an approved bill with its order (Inflect Business P25.3d1). The
 * person types each line as the bill prints it, quantity and amount without
 * VAT, and leaves out the lines it does not name: the figures start empty on
 * purpose, because a comparison filled in from the order would agree with it.
 * The server decides whether they agree.
 */
import { useState } from 'react';
import { useLocale } from 'next-intl';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { ShadedRow } from '@/components/ui/shaded-row';
import type {
    ErpBillToMatch, ErpPurchaseOrderDeskView, ErpPurchaseOrderListRow, ErpPurchasingDesk,
} from '@/app-layer/usecases/erp/purchasing-screens';
import { newErpCommandId, type Wire } from '@/lib/erp/ledger-ui';
import {
    billMatchBody, matchFormNetMinor, MATCHABLE_ORDER_STATUSES, purchaseMoneyText, purchaseOrderListPath, quantityText,
} from '@/lib/erp/purchasing-ui';
import { erpSend } from '@/lib/erp/send-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { Picker } from '../_shared/Picker';
import type { ErpPage } from '../_shared/use-erp-list';
import { READ_FRESH, usePurchasingT } from '../_shared/use-purchasing-ui';

type OrderWire = Wire<ErpPurchaseOrderDeskView>;
/** What was typed for a line, by the order line's id. */
type Typed = Record<string, { quantity: string; net: string }>;

export function MatchBillModal({
    desk,
    start,
    onClose,
    onDone,
    onStale,
}: {
    desk: Wire<ErpPurchasingDesk>;
    start: { billId: string | null; purchaseOrderId: string | null };
    onClose: () => void;
    onDone: (matchId: string) => void;
    onStale: () => void;
}) {
    const t = usePurchasingT();
    const locale = useLocale();
    const apiUrl = useTenantApiUrl();
    const [billId, setBillId] = useState(start.billId);
    const [purchaseOrderId, setPurchaseOrderId] = useState(start.purchaseOrderId);
    const [reviewerUserId, setReviewerUserId] = useState<string | null>(null);
    const [typed, setTyped] = useState<Typed>({});
    const [commandId] = useState(() => newErpCommandId('erp-bill-match'));
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const orderText = (o: { orderLabel: string; netMinor: number | null; currency: string }) =>
        o.netMinor === null ? o.orderLabel : `${o.orderLabel} · ${purchaseMoneyText(o.netMinor, o.currency, locale)}`;

    const bills = useTenantSWR<{ items: Array<Wire<ErpBillToMatch>>; more: boolean }>('/erp/purchasing/bills-to-match');
    const bill = bills.data?.items.find((b) => b.id === billId) ?? null;
    const orders = useTenantSWR<ErpPage<Wire<ErpPurchaseOrderListRow>>>(bill ? purchaseOrderListPath({ supplier: bill.supplierId }) : null, READ_FRESH);
    const orderOptions = (orders.data?.items ?? [])
        .filter((o) => MATCHABLE_ORDER_STATUSES.includes(o.status) && o.currency === bill?.currency)
        .map((o) => ({ value: o.id, label: orderText(o) }));
    const { data: order } = useTenantSWR<OrderWire>(purchaseOrderId ? `/erp/purchasing/orders/${purchaseOrderId}` : null, READ_FRESH);
    // The order a comparison is made again with stays offered however old it is.
    if (order && !orderOptions.some((o) => o.value === order.id)) {
        orderOptions.push({ value: order.id, label: orderText(order) });
    }

    const lines = (order?.lines ?? []).map((l) => ({
        purchaseOrderLineId: l.id, quantity: typed[l.id]?.quantity ?? '', net: typed[l.id]?.net ?? '',
    }));
    const typedNet = matchFormNetMinor(lines);

    function type(lineId: string, patch: Partial<{ quantity: string; net: string }>) {
        setTyped((current) => ({ ...current, [lineId]: { ...(current[lineId] ?? { quantity: '', net: '' }), ...patch } }));
    }

    async function submit() {
        const built = billMatchBody({ billId: bill?.id ?? null, purchaseOrderId: order?.id ?? null, expectedRevision: bill?.match?.revision ?? 0, lines, reviewerUserId }, commandId);
        if (!built.ok) {
            setError(t(`match.need.${built.missing}`, { line: built.line ?? 0 }));
            return;
        }
        setSaving(true);
        setError(null);
        const result = await erpSend<{ match: { id: string } }>(apiUrl('/erp/purchasing/bill-matches'), built.body, t('common.actFailed'));
        setSaving(false);
        if (result.ok) return onDone(result.body.match.id);
        setError(result.reason === 'ERP_STALE_VERSION' ? t('match.stale') : result.message);
        if (result.status === 409) {
            void bills.mutate();
            onStale();
        }
    }

    const title = t('match.title');
    const description = t('match.description');
    return (
        <Modal
            showModal
            setShowModal={(next) => {
                if (!next && !saving) onClose();
            }}
            size="lg"
            title={title}
            description={description}
        >
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <div className="space-y-default">
                    <FormField label={t('matches.bill')} required description={bills.error ? t('match.billsFailed') : bills.data?.more ? t('match.moreBills') : undefined}>
                        <Picker
                            id="erp-bill-match-bill"
                            search
                            options={(bills.data?.items ?? []).map((b) => ({
                                value: b.id,
                                label: [b.billNumber ?? t('matches.unnamedBill'), b.supplier?.legalName ?? t('common.unknownSupplier'),
                                    b.netMinor !== null && b.currency ? purchaseMoneyText(b.netMinor, b.currency, locale) : null].filter(Boolean).join(' · '),
                            }))}
                            value={billId}
                            onChange={(next) => {
                                setBillId(next);
                                setPurchaseOrderId(null);
                                setTyped({});
                            }}
                        />
                    </FormField>
                    {bills.data && bills.data.items.length === 0 && (
                        <p className="text-sm text-content-muted" id="erp-bill-match-no-bills">
                            {t('match.nothingWaits')}
                        </p>
                    )}
                    {bill && (
                        <FormField
                            label={t('field.order')}
                            required
                            description={orders.data && orderOptions.length === 0 ? t('match.withoutOrder') : orders.data?.nextCursor ? t('match.moreOrders') : undefined}
                        >
                            <Picker
                                id="erp-bill-match-order"
                                search
                                options={orderOptions}
                                value={purchaseOrderId}
                                onChange={(next) => {
                                    setPurchaseOrderId(next);
                                    setTyped({});
                                }}
                            />
                        </FormField>
                    )}
                    {bill && order && (
                        <>
                            <p className="text-sm text-content-muted">{t('match.asPrinted')}</p>
                            <ol className="space-y-compact" id="erp-bill-match-form-lines">
                                {order.lines.map((l) => (
                                    <ShadedRow as="li" key={l.id} className="space-y-compact text-sm" data-testid="erp-bill-match-form-line">
                                        <p className="min-w-0 break-words text-content-default">
                                            {l.item.itemLabel}
                                            <span className="block text-xs text-content-muted">
                                                {t('match.lineOrdered', {
                                                    ordered: quantityText(l.quantityText, locale),
                                                    unit: l.unitCode,
                                                    kept: quantityText(l.keptQuantity, locale),
                                                    base: l.item.unit?.unitCode ?? '',
                                                })}
                                            </span>
                                        </p>
                                        <div className="grid grid-cols-2 gap-compact">
                                            <FormField label={t('match.quantity', { unit: l.unitCode })}>
                                                <Input
                                                    id={`erp-bill-match-quantity-${l.lineNo}`}
                                                    inputMode="decimal"
                                                    autoComplete="off"
                                                    maxLength={24}
                                                    value={typed[l.id]?.quantity ?? ''}
                                                    onChange={(e) => type(l.id, { quantity: e.target.value })}
                                                />
                                            </FormField>
                                            <FormField label={t('match.net', { currency: order.currency })}>
                                                <Input
                                                    id={`erp-bill-match-net-${l.lineNo}`}
                                                    inputMode="decimal"
                                                    autoComplete="off"
                                                    maxLength={16}
                                                    value={typed[l.id]?.net ?? ''}
                                                    onChange={(e) => type(l.id, { net: e.target.value })}
                                                />
                                            </FormField>
                                        </div>
                                    </ShadedRow>
                                ))}
                            </ol>
                            {bill.netMinor !== null && (
                                <p className="text-sm text-content-default" id="erp-bill-match-sum" aria-live="polite">
                                    {t('match.sum', {
                                        typed: typedNet === null ? '—' : purchaseMoneyText(typedNet, order.currency, locale),
                                        bill: purchaseMoneyText(bill.netMinor, order.currency, locale),
                                    })}
                                </p>
                            )}
                            <FormField label={t('match.reviewer')} description={t('match.reviewerHint')}>
                                <Picker
                                    id="erp-bill-match-reviewer"
                                    search
                                    options={desk.approvers.filter((p) => p.id !== desk.userId).map((p) => ({ value: p.id, label: p.label }))}
                                    value={reviewerUserId}
                                    onChange={setReviewerUserId}
                                />
                            </FormField>
                        </>
                    )}
                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="erp-bill-match-form-error">
                            {error}
                        </p>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('common.back')}
                    </Button>
                    <Button variant="primary" onClick={() => void submit()} disabled={saving} loading={saving} id="erp-bill-match-save">
                        {t('match.confirm')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
