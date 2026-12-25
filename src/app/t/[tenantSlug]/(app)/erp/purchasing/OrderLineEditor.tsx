'use client';

/**
 * One line of an order being written (Inflect Business P25.3d1): the item,
 * how much of it, in which unit and at what price. The supplier's terms fill
 * the unit and the price until somebody chooses otherwise, and are named
 * under the line with their minimum, which the server holds the order to.
 */
import { useState } from 'react';
import { useLocale } from 'next-intl';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Heading } from '@/components/ui/typography';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import {
    estimateLineMinor, purchaseMoneyText, quantityText, resolveOrderLine, unitPriceText, type OrderFormLine, type TermDefaults, type UnitChoice,
} from '@/lib/erp/purchasing-ui';
import { ItemPicker } from './_shared/ItemPicker';
import { Picker } from './_shared/Picker';
import { READ_FRESH, usePurchasingT } from './_shared/use-purchasing-ui';

interface ItemDetail {
    conversions: Array<{ active: boolean; unit: UnitChoice }>;
}

export function OrderLineEditor({
    line,
    index,
    term,
    currency,
    onChange,
    onRemove,
}: {
    line: OrderFormLine;
    index: number;
    term: TermDefaults | null;
    currency: string;
    onChange: (patch: Partial<OrderFormLine>) => void;
    /** Absent for the only line. */
    onRemove?: () => void;
}) {
    const t = usePurchasingT();
    const locale = useLocale();
    // The other units an item can be ordered in are read when somebody looks for them.
    const [unitsWanted, setUnitsWanted] = useState(false);
    const detail = useTenantSWR<ItemDetail>(unitsWanted && line.itemId ? `/erp/inventory/items/${line.itemId}` : null, READ_FRESH);

    const { unit, unitPrice } = resolveOrderLine(line, term, currency);
    const units = new Map<string, string>();
    for (const u of [
        line.baseUnit, unit, term ? { id: term.purchaseUnitId, unitCode: term.purchaseUnit.unitCode } : null,
        ...(detail.data?.conversions ?? []).filter((c) => c.active).map((c) => c.unit),
    ]) if (u) units.set(u.id, u.unitCode);
    const estimate = estimateLineMinor(line.quantity, unitPrice);
    const n = index + 1;

    return (
        <ShadedRow as="li" padding="none" className="space-y-compact p-default" data-testid="erp-purchase-line">
            <div className="flex items-center justify-between gap-compact">
                <Heading level={3}>{t('orderForm.line', { line: n })}</Heading>
                {onRemove && (
                    <Button variant="ghost" size="sm" onClick={onRemove} aria-label={t('orderForm.removeLine', { line: n })} id={`erp-purchase-line-remove-${index}`}>
                        {t('orderForm.remove')}
                    </Button>
                )}
            </div>
            <FormField label={t('field.item')} required>
                <ItemPicker
                    id={`erp-purchase-line-item-${index}`}
                    selected={line.itemId ? { id: line.itemId, label: line.itemLabel } : null}
                    onSelect={(item) => {
                        setUnitsWanted(false);
                        onChange({
                            itemId: item.id, itemLabel: `${item.sku} · ${item.itemLabel}`, baseUnit: { id: item.unit.id, unitCode: item.unit.unitCode },
                            unit: null, unitPrice: null, vatRateBp: null,
                        });
                    }}
                />
            </FormField>
            <div className="grid grid-cols-1 gap-compact md:grid-cols-3">
                <FormField label={t('field.quantity')} required>
                    <Input
                        id={`erp-purchase-line-quantity-${index}`}
                        inputMode="decimal"
                        autoComplete="off"
                        value={line.quantity}
                        onChange={(e) => onChange({ quantity: e.target.value })}
                        maxLength={24}
                    />
                </FormField>
                <FormField label={t('field.unit')} required>
                    <Picker
                        id={`erp-purchase-line-unit-${index}`}
                        options={[...units].map(([value, label]) => ({ value, label }))}
                        value={unit?.id ?? null}
                        onChange={(id) => {
                            // A price belongs to the unit it was given for.
                            if (id) onChange({ unit: { id, unitCode: units.get(id) ?? '' }, unitPrice: null });
                        }}
                        onOpen={() => setUnitsWanted(true)}
                        disabled={!line.itemId}
                    />
                </FormField>
                <FormField label={t('field.unitPrice')} required>
                    <Input
                        id={`erp-purchase-line-price-${index}`}
                        inputMode="decimal"
                        autoComplete="off"
                        value={unitPrice}
                        onChange={(e) => onChange({ unitPrice: e.target.value })}
                        maxLength={24}
                    />
                </FormField>
            </div>
            <div className="flex flex-wrap items-baseline justify-between gap-compact text-xs text-content-muted">
                <p id={`erp-purchase-line-terms-${index}`}>
                    {!line.itemId
                        ? t('orderForm.chooseItem')
                        : term
                          ? t('orderForm.terms', {
                                price: term.unitPrice === null ? t('common.pricesNotShown') : unitPriceText(term.unitPrice, term.currency, locale),
                                unit: term.purchaseUnit.unitCode,
                                minimum: quantityText(term.minQuantity, locale), days: term.leadTimeDays,
                            })
                          : t('orderForm.withoutTerms')}
                </p>
                {estimate !== null && (
                    <p className="whitespace-nowrap tabular-nums">{t('orderForm.lineEstimate', { amount: purchaseMoneyText(estimate, currency, locale) })}</p>
                )}
            </div>
        </ShadedRow>
    );
}
