'use client';

/**
 * Write a sales order, or change one that is still a draft (Inflect Business
 * P25.3d2). The customer, the warehouse and every item are records of the
 * workspace. A price left empty takes the item's list price and a VAT rate
 * left empty the item's rate; the server prices the lines and adds them up,
 * so no total is worked out here. An edit names the version it read and
 * writes the whole order again.
 */
import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { stockDayOf } from '@/lib/erp/stock';
import { ActDialog } from './ActDialog';
import { RecordPicker } from './RecordPicker';
import { SalesOrderLineFields } from './SalesOrderLineFields';
import {
    blankSalesLine, customerPickerPath, OUTLET_LIST_PATH, salesFormOf, salesOrderContent, salesOrderPath, WAREHOUSE_LIST_PATH,
    type OutletPage, type Picked, type SalesOrderDetail, type SalesOrderForm, type SalesOrderFormLine,
} from './sales-orders-ui';
import { useOrderAct, type OrderActProps } from './use-order-act';

const LINES_MAX = 100;

const customerOption = (c: { id: string; legalName: string; customerNumber: string }): Picked => ({ value: c.id, label: `${c.legalName} · ${c.customerNumber}` });

function newForm(): SalesOrderForm {
    return { customer: null, warehouseId: null, outletId: null, customerOrderRef: '', orderedDay: stockDayOf(new Date()), lines: [blankSalesLine('line-1')] };
}

export function SalesOrderFormModal({ detail, ...act }: OrderActProps & { /** The draft to change; none writes a new order. */ detail?: SalesOrderDetail }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const { commandId, saving, error, setError, send } = useOrderAct(act, 'erp-sales-order');
    const [form, setForm] = useState<SalesOrderForm>(() => (detail ? salesFormOf(detail, locale) : newForm()));
    const [nextLine, setNextLine] = useState(2);
    const change = (patch: Partial<SalesOrderForm>) => setForm((now) => ({ ...now, ...patch }));
    const changeLine = (key: string, patch: Partial<SalesOrderFormLine>) =>
        setForm((now) => ({ ...now, lines: now.lines.map((l) => (l.key === key ? { ...l, ...patch } : l)) }));

    const warehouses = useTenantSWR<{ items: Array<{ id: string; warehouseCode: string; warehouseLabel: string; status: string }> }>(WAREHOUSE_LIST_PATH);
    const warehouseOptions: ComboboxOption[] = (warehouses.data?.items ?? [])
        .filter((w) => w.status !== 'ARCHIVED')
        .map((w) => ({ value: w.id, label: `${w.warehouseCode} · ${w.warehouseLabel}` }));
    const outlets = useTenantSWR<OutletPage>(OUTLET_LIST_PATH);
    const outletOptions: ComboboxOption[] = [
        { value: '', label: t('erp.salesOrders.form.withoutOutlet') },
        ...(outlets.data?.items ?? [])
            .filter((o) => o.status === 'ACTIVE' || o.id === form.outletId)
            .map((o) => ({ value: o.id, label: `${o.outletRef} · ${o.outletLabel}` })),
    ];

    function submit() {
        const built = salesOrderContent(form);
        if (!built.ok) {
            setError(t(`erp.salesOrders.form.need.${built.missing}`, { line: built.line }));
            return;
        }
        if (!detail) {
            void send('/erp/sales-orders', { ...built.content, commandId });
            return;
        }
        // Another customer brings their own currency; the same one keeps the order's.
        const currency = built.content.customerId === detail.order.customerId ? { currency: detail.order.currency } : {};
        void send(salesOrderPath(detail.order.id), { ...built.content, ...currency, expectedVersion: detail.order.version }, 'PUT');
    }

    const failed = (read: { error?: unknown; data?: unknown }) => (read.error && !read.data ? t('erp.salesOrders.loadFailed') : undefined);
    return (
        <ActDialog
            id="erp-sales-order-form"
            title={detail ? t('erp.salesOrders.form.editTitle', { order: detail.order.orderLabel }) : t('erp.salesOrders.form.newTitle')}
            description={detail ? t('erp.salesOrders.form.editDescription') : t('erp.salesOrders.form.description')}
            confirmLabel={detail ? t('erp.salesOrders.form.saveEdit') : t('erp.salesOrders.form.saveNew')}
            size="xl"
            saving={saving}
            error={error}
            onClose={act.onClose}
            onConfirm={submit}
        >
            <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                <FormField label={t('erp.salesOrders.field.customer')} required>
                    <RecordPicker
                        id="erp-sales-order-customer"
                        pathFor={customerPickerPath}
                        optionOf={customerOption}
                        selected={form.customer}
                        onSelect={(customer) => change({ customer })}
                        placeholder={t('erp.salesOrders.form.chooseCustomer')}
                        searchPlaceholder={t('erp.salesOrders.form.searchCustomers')}
                    />
                </FormField>
                <FormField label={t('erp.salesOrders.field.warehouse')} error={failed(warehouses)} required>
                    <Combobox
                        id="erp-sales-order-warehouse"
                        options={warehouses.data ? warehouseOptions : undefined}
                        selected={warehouseOptions.find((o) => o.value === form.warehouseId) ?? null}
                        setSelected={(o) => change({ warehouseId: o?.value ?? null })}
                        placeholder={t('erp.salesOrders.form.chooseWarehouse')}
                        matchTriggerWidth
                        buttonProps={{ className: 'w-full' }}
                        caret
                    />
                </FormField>
                <FormField label={t('erp.salesOrders.field.orderedDay')} required>
                    <DatePicker
                        id="erp-sales-order-day"
                        className="w-full"
                        align="start"
                        value={parseYMD(form.orderedDay)}
                        onChange={(next) => change({ orderedDay: toYMD(next) ?? '' })}
                    />
                </FormField>
                <FormField label={t('erp.salesOrders.field.customerOrderRef')} description={t('erp.salesOrders.form.customerOrderRefDesc')}>
                    <Input
                        id="erp-sales-order-reference"
                        autoComplete="off"
                        maxLength={100}
                        value={form.customerOrderRef}
                        onChange={(e) => change({ customerOrderRef: e.target.value })}
                    />
                </FormField>
                <FormField label={t('erp.salesOrders.field.outlet')} description={t('erp.salesOrders.form.outletDesc')} error={failed(outlets)}>
                    <Combobox
                        id="erp-sales-order-outlet"
                        options={outlets.data ? outletOptions : undefined}
                        selected={outletOptions.find((o) => o.value === (form.outletId ?? '')) ?? null}
                        setSelected={(o) => change({ outletId: o?.value || null })}
                        matchTriggerWidth
                        buttonProps={{ className: 'w-full' }}
                        caret
                    />
                </FormField>
            </div>
            <ol className="space-y-compact" id="erp-sales-order-lines">
                {form.lines.map((line, index) => (
                    <SalesOrderLineFields
                        key={line.key}
                        line={line}
                        lineNo={index + 1}
                        onChange={(patch) => changeLine(line.key, patch)}
                        onRemove={form.lines.length > 1 ? () => change({ lines: form.lines.filter((l) => l.key !== line.key) }) : undefined}
                    />
                ))}
            </ol>
            <Button
                variant="secondary"
                icon={<Plus />}
                disabled={form.lines.length >= LINES_MAX}
                onClick={() => {
                    change({ lines: [...form.lines, blankSalesLine(`line-${nextLine}`)] });
                    setNextLine(nextLine + 1);
                }}
                id="erp-sales-order-add-line"
            >
                {t('erp.salesOrders.form.addLine')}
            </Button>
        </ActDialog>
    );
}
