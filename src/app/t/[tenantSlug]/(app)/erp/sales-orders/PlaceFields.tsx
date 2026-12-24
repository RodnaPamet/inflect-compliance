'use client';

/**
 * A place goods are held in or went out from, chosen with a tick and, unless
 * it is one serial number, a quantity (Inflect Business P25.3d2). The figure
 * beside the field is the most there is, in the item's own unit.
 */
import { useLocale, useTranslations } from 'next-intl';
import { formatDate } from '@inflect/ui/lib/format-date';
import { Checkbox } from '@/components/ui/checkbox';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { ShadedRow } from '@/components/ui/shaded-row';
import { decimalText } from './sales-orders-ui';

export interface PlaceChoice {
    chosen: boolean;
    quantity: string;
}

export function PlaceFields({
    id,
    itemText,
    binCode,
    lotCode,
    serialCode,
    expiryDay,
    most,
    unitCode,
    choice,
    onChange,
}: {
    id: string;
    itemText: string;
    binCode?: string;
    lotCode: string | null;
    serialCode: string | null;
    expiryDay?: string | null;
    most: string;
    unitCode: string;
    choice: PlaceChoice;
    onChange: (next: PlaceChoice) => void;
}) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const place = [
        binCode ? t('erp.salesOrders.place.bin', { code: binCode }) : null,
        lotCode ? t('erp.salesOrders.place.lot', { code: lotCode }) : null,
        serialCode ? t('erp.salesOrders.place.serial', { code: serialCode }) : null,
        expiryDay ? t('erp.salesOrders.place.expiry', { day: formatDate(expiryDay) }) : null,
    ].filter(Boolean).join(' · ');
    return (
        <ShadedRow as="li" className="space-y-compact text-sm">
            <label className="flex items-start gap-compact" htmlFor={id}>
                <Checkbox id={id} size="sm" checked={choice.chosen} onCheckedChange={(next) => onChange({ ...choice, chosen: next === true })} />
                <span className="min-w-0 break-words">
                    <span className="block font-medium text-content-default">{itemText}</span>
                    {place && <span className="block text-xs text-content-muted">{place}</span>}
                </span>
            </label>
            {serialCode === null && choice.chosen && (
                <FormField label={t('erp.salesOrders.place.quantity', { unit: unitCode })} description={t('erp.salesOrders.place.most', { quantity: decimalText(most, locale), unit: unitCode })}>
                    <Input
                        id={`${id}-quantity`}
                        inputMode="decimal"
                        autoComplete="off"
                        maxLength={24}
                        value={choice.quantity}
                        onChange={(e) => onChange({ ...choice, quantity: e.target.value })}
                    />
                </FormField>
            )}
        </ShadedRow>
    );
}
