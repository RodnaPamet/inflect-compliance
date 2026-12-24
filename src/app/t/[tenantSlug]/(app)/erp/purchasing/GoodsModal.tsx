'use client';

/**
 * Receive goods against an order from the desk, or send some of them back
 * (Inflect Business P25.3d1). A line left empty does not move, and nothing is
 * filled in for the person: what is written is what was counted. A lot, an
 * expiry day and serial numbers are asked for where the item is kept by them,
 * and one line can be split between lots or bins.
 *
 * The command id is the opening's: sending again after a lost answer books
 * the goods once.
 */
import { useState } from 'react';
import { useLocale } from 'next-intl';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Textarea } from '@/components/ui/textarea';
import { Heading } from '@/components/ui/typography';
import type { ErpPurchaseOrderDeskView } from '@/app-layer/usecases/erp/purchasing-screens';
import { newErpCommandId, type Wire } from '@/lib/erp/ledger-ui';
import { goodsBody, isPositiveQuantity, quantityText, serialCodesOf, type GoodsFormLine } from '@/lib/erp/purchasing-ui';
import { erpSend } from '@/lib/erp/send-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { Picker } from './_shared/Picker';
import { usePurchasingT } from './_shared/use-purchasing-ui';

type OrderWire = Wire<ErpPurchaseOrderDeskView>;
type OrderLineWire = OrderWire['lines'][number];
type Row = GoodsFormLine & { key: string };
export type GoodsKind = 'receive' | 'return';

/** The lines this act can still move goods on. */
function movable(kind: GoodsKind, order: OrderWire): OrderLineWire[] {
    return order.lines.filter((l) => isPositiveQuantity(kind === 'receive' ? l.remainingQuantity : l.keptQuantity));
}

function rowOf(line: OrderLineWire): Row {
    return {
        key: newErpCommandId('row'), orderLineId: line.id, tracking: line.item.tracking, expiryTracked: line.item.expiryTracked,
        quantity: '', unitId: line.item.unit?.id ?? '', binId: '', lotCode: '', expiryDay: '', serials: '',
    };
}

export function GoodsModal({
    kind,
    order,
    open,
    onClose,
    onDone,
    onStale,
}: {
    kind: GoodsKind;
    order: OrderWire;
    open: boolean;
    onClose: () => void;
    onDone: () => void;
    onStale: () => void;
}) {
    const t = usePurchasingT();
    const locale = useLocale();
    const apiUrl = useTenantApiUrl();
    const [rows, setRows] = useState<Row[]>([]);
    const [documentRef, setDocumentRef] = useState('');
    const [commandId, setCommandId] = useState('');
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [wasOpen, setWasOpen] = useState(false);

    if (open && !wasOpen) {
        setWasOpen(true);
        setRows(movable(kind, order).map(rowOf));
        setDocumentRef('');
        setCommandId(newErpCommandId(`erp-purchase-${kind}`));
        setError(null);
    }
    if (!open && wasOpen) setWasOpen(false);

    const warehouse = useTenantSWR<{ bins: Array<{ id: string; binCode: string; binUse: string; active: boolean }> }>(
        open ? `/erp/inventory/warehouses/${order.warehouseId}` : null,
    );
    const bins = (warehouse.data?.bins ?? [])
        .filter((b) => b.active)
        .map((b) => ({ value: b.id, label: b.binUse === 'QUARANTINE' ? t('goods.quarantineBin', { bin: b.binCode }) : b.binCode }));
    // A warehouse with one bin leaves nothing to choose.
    const onlyBin = bins.length === 1 ? bins[0].value : '';
    const lineOf = new Map(order.lines.map((l) => [l.id, l]));
    const filled = rows.map((r) => ({ ...r, binId: r.binId || onlyBin }));

    function change(key: string, patch: Partial<Row>) {
        setRows((current) => current.map((r) => (r.key === key ? { ...r, ...patch } : r)));
    }
    function split(key: string, line: OrderLineWire) {
        setRows((current) => current.flatMap((r) => (r.key === key ? [r, { ...rowOf(line), unitId: r.unitId }] : [r])));
    }

    async function submit() {
        const built = goodsBody(kind, { documentRef, lines: filled }, commandId);
        if (!built.ok) {
            setError(t(`goods.need.${built.missing}`, { line: built.line ?? 0 }));
            return;
        }
        setSaving(true);
        setError(null);
        const act = kind === 'receive' ? 'receipts' : 'supplier-returns';
        const result = await erpSend(apiUrl(`/erp/purchasing/orders/${order.id}/${act}`), built.body, t('common.actFailed'));
        setSaving(false);
        if (result.ok) return onDone();
        const remaining = result.details?.remaining;
        const lineNo = result.details?.lineNo;
        setError(
            result.reason === 'ERP_PURCHASE_ORDER_OVER_RECEIPT' && typeof remaining === 'string' && typeof lineNo === 'number'
                ? t('goods.overReceipt', { line: lineNo, remaining: quantityText(remaining, locale) })
                : result.message,
        );
        if (result.status === 409) onStale();
    }

    const title = t(`goods.${kind}.title`, { order: order.orderLabel });
    const description = t(`goods.${kind}.description`);
    const serialsLabel = (text: string): string => {
        const count = serialCodesOf(text).length;
        return count === 0 ? t('goods.serialsNone') : t('goods.serialsCount', { count });
    };

    return (
        <Modal
            showModal={open}
            setShowModal={(next) => {
                if (!next && !saving) onClose();
            }}
            title={title}
            description={description}
            size="lg"
        >
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <div className="space-y-default">
                    <FormField label={t(`goods.${kind}.documentRef`)}>
                        <Input id="erp-goods-document" value={documentRef} onChange={(e) => setDocumentRef(e.target.value)} maxLength={100} />
                    </FormField>
                    {warehouse.error && (
                        <InlineNotice variant="error" id="erp-goods-bins-failed">
                            {t('goods.binsFailed')}
                        </InlineNotice>
                    )}
                    <ol className="space-y-default" aria-label={t('field.lines')}>
                        {filled.map((row, index) => {
                            const line = lineOf.get(row.orderLineId);
                            if (!line) return null;
                            const bySerial = row.tracking === 'SERIAL';
                            const baseUnit = line.item.unit;
                            const units = [
                                ...(baseUnit ? [{ value: baseUnit.id, label: baseUnit.unitCode }] : []),
                                ...(line.unitId && line.unitId !== baseUnit?.id ? [{ value: line.unitId, label: line.unitCode }] : []),
                            ];
                            const most = kind === 'receive' ? line.remainingQuantity : line.keptQuantity;
                            const repeated = filled.filter((r) => r.orderLineId === row.orderLineId).length > 1;
                            return (
                                <ShadedRow as="li" key={row.key} padding="none" className="space-y-compact p-default" data-testid="erp-goods-line">
                                    <div className="flex flex-wrap items-start justify-between gap-compact">
                                        <div className="min-w-0">
                                            <Heading level={3}>{t('goods.line', { line: index + 1, item: `${line.item.sku} · ${line.item.itemLabel}` })}</Heading>
                                            <p className="text-xs text-content-muted">
                                                {t(`goods.${kind}.most`, { quantity: quantityText(most, locale), unit: baseUnit?.unitCode ?? '' })}
                                            </p>
                                        </div>
                                        {repeated ? (
                                            <Button
                                                variant="ghost"
                                                size="sm"
                                                onClick={() => setRows((current) => current.filter((r) => r.key !== row.key))}
                                                id={`erp-goods-remove-${index}`}
                                            >
                                                {t('orderForm.remove')}
                                            </Button>
                                        ) : null}
                                    </div>
                                    {bySerial ? (
                                        <FormField label={t('goods.serials')} description={serialsLabel(row.serials)}>
                                            <Textarea id={`erp-goods-serials-${index}`} rows={3} value={row.serials} onChange={(e) => change(row.key, { serials: e.target.value })} />
                                        </FormField>
                                    ) : (
                                        <div className="grid grid-cols-1 gap-compact md:grid-cols-2">
                                            <FormField label={t('field.quantity')}>
                                                <Input
                                                    id={`erp-goods-quantity-${index}`}
                                                    inputMode="decimal"
                                                    autoComplete="off"
                                                    value={row.quantity}
                                                    onChange={(e) => change(row.key, { quantity: e.target.value })}
                                                    maxLength={24}
                                                />
                                            </FormField>
                                            <FormField label={t('field.unit')}>
                                                <Picker id={`erp-goods-unit-${index}`} options={units} value={row.unitId} onChange={(unitId) => change(row.key, { unitId: unitId ?? row.unitId })} />
                                            </FormField>
                                        </div>
                                    )}
                                    <div className="grid grid-cols-1 gap-compact md:grid-cols-3">
                                        <FormField label={t(`goods.${kind}.bin`)}>
                                            <Picker id={`erp-goods-bin-${index}`} search options={bins} value={row.binId} onChange={(binId) => change(row.key, { binId: binId ?? '' })} />
                                        </FormField>
                                        {row.tracking === 'LOT' && (
                                            <FormField label={t('goods.lot')}>
                                                <Input
                                                    id={`erp-goods-lot-${index}`}
                                                    autoComplete="off"
                                                    value={row.lotCode}
                                                    onChange={(e) => change(row.key, { lotCode: e.target.value })}
                                                    maxLength={64}
                                                />
                                            </FormField>
                                        )}
                                        {kind === 'receive' && row.expiryTracked && (
                                            <FormField label={t('goods.expiry')}>
                                                <DatePicker
                                                    id={`erp-goods-expiry-${index}`}
                                                    className="w-full"
                                                    align="start"
                                                    value={parseYMD(row.expiryDay)}
                                                    onChange={(next) => change(row.key, { expiryDay: toYMD(next) ?? '' })}
                                                />
                                            </FormField>
                                        )}
                                    </div>
                                    <Button variant="ghost" size="sm" onClick={() => split(row.key, line)} id={`erp-goods-split-${index}`}>
                                        {t('goods.split')}
                                    </Button>
                                </ShadedRow>
                            );
                        })}
                    </ol>
                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="erp-goods-error">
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
                    <Button variant="primary" onClick={() => void submit()} disabled={saving} loading={saving} id="erp-goods-submit">
                        {t(`goods.${kind}.confirm`)}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
