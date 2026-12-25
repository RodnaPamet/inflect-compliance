'use client';

/**
 * Write a purchase order, or change one that is still a draft (Inflect
 * Business P25.3d1). Nothing is sent to the supplier. The figures under the
 * lines are an estimate before VAT; the order's own are the server's, once it
 * is saved.
 *
 * A new order carries one command id for the whole opening, so sending it
 * again after a lost answer writes one order. A change names the version it
 * started from: somebody else's change is never written over.
 */
import { useState } from 'react';
import { useLocale } from 'next-intl';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import type { ErpPurchaseOrderDeskView, ErpPurchasingDesk } from '@/app-layer/usecases/erp/purchasing-screens';
import { newErpCommandId, type Wire } from '@/lib/erp/ledger-ui';
import {
    estimateLineMinor, PURCHASE_LINES_MAX, purchaseMoneyText, purchaseOrderBody, resolveOrderLine, type OrderFormLine,
} from '@/lib/erp/purchasing-ui';
import { erpSend } from '@/lib/erp/send-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { Picker } from './_shared/Picker';
import { usePurchasingT } from './_shared/use-purchasing-ui';
import { useSupplierTerms } from './_shared/use-supplier-terms';
import { OrderLineEditor } from './OrderLineEditor';

type OrderWire = Wire<ErpPurchaseOrderDeskView>;

function blankLine(): OrderFormLine {
    return { key: newErpCommandId('line'), itemId: '', itemLabel: '', baseUnit: null, quantity: '', unit: null, unitPrice: null, vatRateBp: null };
}

function linesOf(order: OrderWire): OrderFormLine[] {
    return order.lines.map((l) => ({
        ...blankLine(),
        itemId: l.itemId,
        itemLabel: `${l.item.sku} · ${l.item.itemLabel}`,
        baseUnit: l.item.unit ? { id: l.item.unit.id, unitCode: l.item.unit.unitCode } : null,
        quantity: l.quantityText,
        unit: l.unitId ? { id: l.unitId, unitCode: l.unitCode } : null,
        unitPrice: l.unitPrice,
        vatRateBp: l.vatRateBp,
    }));
}

interface Form {
    supplierId: string | null;
    warehouseId: string | null;
    currency: string;
    expectedDay: string;
    lines: OrderFormLine[];
    version: number;
    commandId: string;
}

function formOf(desk: Wire<ErpPurchasingDesk>, order: OrderWire | null): Form {
    const commandId = newErpCommandId('erp-purchase-order');
    if (order) {
        return {
            supplierId: order.supplierId, warehouseId: order.warehouseId, currency: order.currency, expectedDay: order.expectedDay,
            lines: linesOf(order), version: order.version, commandId,
        };
    }
    const only = desk.warehouses.length === 1 ? desk.warehouses[0].id : null;
    return { supplierId: null, warehouseId: only, currency: '', expectedDay: '', lines: [blankLine()], version: 0, commandId };
}

export function PurchaseOrderModal({
    desk,
    order,
    open,
    onClose,
    onDone,
    onStale,
}: {
    desk: Wire<ErpPurchasingDesk>;
    /** The draft being changed; null writes a new order. */
    order: OrderWire | null;
    open: boolean;
    onClose: () => void;
    onDone: (orderId: string) => void;
    onStale?: () => void;
}) {
    const t = usePurchasingT();
    const locale = useLocale();
    const apiUrl = useTenantApiUrl();
    const [form, setForm] = useState<Form>(() => formOf(desk, order));
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [wasOpen, setWasOpen] = useState(false);

    if (open && !wasOpen) {
        setWasOpen(true);
        setForm(formOf(desk, order));
        setError(null);
    }
    if (!open && wasOpen) setWasOpen(false);

    const terms = useSupplierTerms(open ? form.supplierId : null);
    const termOf = (itemId: string) => terms.byItem.get(itemId) ?? null;
    const resolved = form.lines.map((l) => ({ ...l, ...resolveOrderLine(l, termOf(l.itemId), form.currency) }));
    const estimates = resolved.map((l) => estimateLineMinor(l.quantity, l.unitPrice));
    const total = estimates.every((e): e is number => e !== null) ? estimates.reduce((a, b) => a + b, 0) : null;

    const suppliers = desk.suppliers.map((s) => ({ value: s.id, label: `${s.supplierNumber} · ${s.legalName}` }));
    // An order keeps a supplier or a warehouse that is no longer offered to new ones.
    if (order?.supplier && !suppliers.some((s) => s.value === order.supplierId)) {
        suppliers.push({ value: order.supplierId, label: `${order.supplier.supplierNumber} · ${order.supplier.legalName}` });
    }
    const warehouses = desk.warehouses.map((w) => ({ value: w.id, label: `${w.warehouseCode} · ${w.warehouseLabel}` }));

    function change(patch: Partial<Form>) {
        setForm((current) => ({ ...current, ...patch }));
    }
    function changeLine(key: string, patch: Partial<OrderFormLine>) {
        setForm((current) => ({ ...current, lines: current.lines.map((l) => (l.key === key ? { ...l, ...patch } : l)) }));
    }

    function chooseSupplier(supplierId: string | null) {
        const chosen = desk.suppliers.find((s) => s.id === supplierId);
        change({
            supplierId,
            currency: chosen?.currency ?? form.currency,
            // Another supplier's price is not this one's. A quantity already typed keeps the unit it was typed in.
            lines: resolved.map((l, i) => ({ ...form.lines[i], unit: l.quantity.trim() ? l.unit : null, unitPrice: null })),
        });
    }

    async function submit() {
        const built = purchaseOrderBody({ ...form, lines: resolved });
        if (!built.ok) {
            setError(t(`orderForm.need.${built.missing}`, { line: built.line ?? 0 }));
            return;
        }
        setSaving(true);
        setError(null);
        const failed = t('orderForm.failed');
        const result = order
            ? await erpSend<{ id: string }>(apiUrl(`/erp/purchasing/orders/${order.id}`), { expectedVersion: form.version, ...built.body }, failed, 'PUT')
            : await erpSend<{ order: { id: string } }>(apiUrl('/erp/purchasing/orders'), { commandId: form.commandId, ...built.body }, failed);
        setSaving(false);
        if (result.ok) {
            onDone(order ? order.id : (result.body as { order: { id: string } }).order.id);
            return;
        }
        setError(result.reason === 'ERP_STALE_VERSION' ? t('orderForm.stale') : result.message);
        if (result.status === 409) onStale?.();
    }

    const title = order ? t('orderForm.editTitle', { order: order.orderLabel }) : t('orderForm.newTitle');
    const description = t('orderForm.description');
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
                    <div className="grid grid-cols-1 gap-compact md:grid-cols-2">
                        <FormField label={t('field.supplier')} required>
                            <Picker id="erp-purchase-supplier" search options={suppliers} value={form.supplierId} onChange={chooseSupplier} />
                        </FormField>
                        <FormField label={t('field.warehouse')} required>
                            <Picker id="erp-purchase-warehouse" search options={warehouses} value={form.warehouseId} onChange={(warehouseId) => change({ warehouseId })} />
                        </FormField>
                        <FormField label={t('field.expectedDay')} required>
                            <DatePicker
                                id="erp-purchase-expected"
                                className="w-full"
                                align="start"
                                value={parseYMD(form.expectedDay)}
                                onChange={(next) => change({ expectedDay: toYMD(next) ?? '' })}
                            />
                        </FormField>
                        <FormField label={t('field.currency')} required>
                            <Input
                                id="erp-purchase-currency"
                                value={form.currency}
                                autoComplete="off"
                                autoCapitalize="characters"
                                maxLength={3}
                                onChange={(e) =>
                                    change({ currency: e.target.value.toUpperCase(), lines: form.lines.map((l) => ({ ...l, unitPrice: null })) })
                                }
                            />
                        </FormField>
                    </div>
                    {desk.moreSuppliers && <p className="text-xs text-content-muted">{t('common.moreSuppliers')}</p>}
                    {terms.failed && (
                        <InlineNotice variant="warning" id="erp-purchase-terms-failed">
                            {t('orderForm.termsFailed')}
                        </InlineNotice>
                    )}
                    <ol className="space-y-default" aria-label={t('orderForm.lines')}>
                        {form.lines.map((line, index) => (
                            <OrderLineEditor
                                key={line.key}
                                line={line}
                                index={index}
                                term={termOf(line.itemId)}
                                currency={form.currency}
                                onChange={(patch) => {
                                    const least = patch.itemId && line.quantity.trim() === '' ? termOf(patch.itemId)?.minQuantity : undefined;
                                    changeLine(line.key, least ? { ...patch, quantity: least } : patch);
                                }}
                                onRemove={form.lines.length > 1 ? () => change({ lines: form.lines.filter((l) => l.key !== line.key) }) : undefined}
                            />
                        ))}
                    </ol>
                    <div className="flex flex-wrap items-center justify-between gap-compact">
                        <Button
                            variant="secondary"
                            icon={<Plus />}
                            onClick={() => change({ lines: [...form.lines, blankLine()] })}
                            disabled={form.lines.length >= PURCHASE_LINES_MAX}
                            id="erp-purchase-add-line"
                        >
                            {t('orderForm.addLine')}
                        </Button>
                        <p className="text-sm tabular-nums text-content-muted" id="erp-purchase-estimate" aria-live="polite">
                            {total === null || !form.currency ? t('orderForm.estimatePending') : t('orderForm.estimate', { amount: purchaseMoneyText(total, form.currency, locale) })}
                        </p>
                    </div>
                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="erp-purchase-form-error">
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
                    <Button variant="primary" onClick={() => void submit()} disabled={saving} loading={saving} id="erp-purchase-save">
                        {t('orderForm.save')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
