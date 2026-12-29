'use client';

/** One line of the sales order form (Inflect Business P25.3d2): the item, how much of it, in which unit, and at what price and VAT rate. */
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Heading } from '@/components/ui/typography';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { RecordPicker } from './RecordPicker';
import { itemPickerPath, type Picked, type SalesOrderFormLine } from './sales-orders-ui';

interface ItemUnits {
    item: { unit: { id: string; unitCode: string } };
    conversions: Array<{ unitId: string; active: boolean; unit: { unitCode: string } }>;
}

const itemOption = (i: { id: string; sku: string; itemLabel: string }): Picked => ({ value: i.id, label: `${i.sku} · ${i.itemLabel}` });

export function SalesOrderLineFields({
    line,
    lineNo,
    onChange,
    onRemove,
}: {
    line: SalesOrderFormLine;
    lineNo: number;
    onChange: (patch: Partial<SalesOrderFormLine>) => void;
    /** Absent for the only line: an order has at least one. */
    onRemove?: () => void;
}) {
    const t = useTranslations('modules');
    const read = useTenantSWR<ItemUnits>(line.item ? `/erp/inventory/items/${line.item.value}` : null);
    const base = read.data?.item.unit;
    const units: ComboboxOption[] = base
        ? [
              { value: base.id, label: base.unitCode },
              ...(read.data?.conversions ?? []).filter((c) => c.active && c.unitId !== base.id).map((c) => ({ value: c.unitId, label: c.unit.unitCode })),
          ]
        : [];
    const selectedUnit = units.find((u) => u.value === (line.unitId ?? base?.id)) ?? null;
    return (
        <ShadedRow as="li" className="space-y-compact">
            <div className="flex flex-wrap items-center justify-between gap-compact">
                <Heading level={3}>{t('erp.salesOrders.form.lineHeading', { line: lineNo })}</Heading>
                {onRemove && (
                    <Button variant="ghost" size="sm" onClick={onRemove}>
                        {t('erp.salesOrders.form.removeLine', { line: lineNo })}
                    </Button>
                )}
            </div>
            <FormField label={t('erp.salesOrders.field.item')} required>
                <RecordPicker
                    id={`erp-sales-order-item-${lineNo}`}
                    pathFor={itemPickerPath}
                    optionOf={itemOption}
                    selected={line.item}
                    // Another item is counted, priced and taxed in its own way.
                    onSelect={(item) => onChange({ item, unitId: null, unitPrice: '', vatPercent: '' })}
                    placeholder={t('erp.salesOrders.form.chooseItem')}
                    searchPlaceholder={t('erp.salesOrders.form.searchItems')}
                />
            </FormField>
            <div className="grid grid-cols-1 gap-compact sm:grid-cols-2 lg:grid-cols-4">
                <FormField label={t('erp.salesOrders.field.quantity')} required>
                    <Input
                        id={`erp-sales-order-quantity-${lineNo}`}
                        inputMode="decimal"
                        autoComplete="off"
                        maxLength={24}
                        value={line.quantity}
                        onChange={(e) => onChange({ quantity: e.target.value })}
                    />
                </FormField>
                <FormField label={t('erp.salesOrders.field.unit')} error={read.error && !read.data ? t('erp.salesOrders.loadFailed') : undefined}>
                    <Combobox
                        hideSearch
                        id={`erp-sales-order-unit-${lineNo}`}
                        options={units}
                        selected={selectedUnit}
                        setSelected={(o) => onChange({ unitId: o?.value ?? null })}
                        placeholder={t('erp.salesOrders.form.chooseItemFirst')}
                        disabled={!base}
                        matchTriggerWidth
                        buttonProps={{ className: 'w-full' }}
                        caret
                    />
                </FormField>
                <FormField label={t('erp.salesOrders.field.unitPrice')} description={t('erp.salesOrders.form.unitPriceDesc')}>
                    <Input
                        id={`erp-sales-order-price-${lineNo}`}
                        inputMode="decimal"
                        autoComplete="off"
                        maxLength={24}
                        value={line.unitPrice}
                        onChange={(e) => onChange({ unitPrice: e.target.value })}
                    />
                </FormField>
                <FormField label={t('erp.salesOrders.field.vatPercent')} description={t('erp.salesOrders.form.vatPercentDesc')}>
                    <Input
                        id={`erp-sales-order-vat-${lineNo}`}
                        inputMode="decimal"
                        autoComplete="off"
                        maxLength={6}
                        value={line.vatPercent}
                        onChange={(e) => onChange({ vatPercent: e.target.value })}
                    />
                </FormField>
            </div>
        </ShadedRow>
    );
}
