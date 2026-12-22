'use client';

/**
 * The lines of an opening count or a correction (Inflect Business P25.2c):
 * an item, the bin, and then what the item's own rule asks for: a quantity,
 * a lot with its expiry day, or one serial number. Quantities are in the
 * item's base unit, which the label names.
 */
import { useMemo, useRef } from 'react';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Heading } from '@/components/ui/typography';
import { blankStockLine, type StockFormLine } from '@/lib/erp/inventory-ui';
import { ItemPicker } from './ItemPicker';
import { SelectField } from './SelectField';
import type { BinRow } from './stock-types';
import { useErpT } from './use-erp-ui';

const LINES_MAX = 200;

export function StockLineEditor({ id, form, lines, bins, onChange }: {
    id: string;
    form: 'OPENING' | 'CORRECTION';
    lines: StockFormLine[];
    bins: readonly BinRow[];
    onChange: (next: StockFormLine[]) => void;
}) {
    const t = useErpT();
    const made = useRef(lines.length);
    const binOptions = useMemo(
        () => bins.filter((b) => b.active).map((b) => ({ value: b.id, label: b.binUse === 'QUARANTINE' ? t('erp.inventory.binQuarantine', { bin: b.binCode }) : b.binCode })),
        [bins, t],
    );
    const directions = (['OUT', 'IN'] as const).map((d) => ({ value: d, label: t(`erp.inventory.direction.${d}`) }));
    const change = (key: string, patch: Partial<StockFormLine>) => onChange(lines.map((l) => (l.key === key ? { ...l, ...patch } : l)));

    return (
        <div className="space-y-default">
            <ol className="space-y-default" aria-label={t('erp.inventory.lines')}>
                {lines.map((line, index) => {
                    const { item } = line;
                    const tracking = item?.stockRule.tracking ?? 'NONE';
                    const asksExpiry = tracking === 'LOT' && item?.stockRule.expiryTracked && (form === 'OPENING' || line.direction === 'IN');
                    return (
                        <ShadedRow as="li" key={line.key} padding="none" className="space-y-compact p-default" data-testid={`${id}-line`}>
                            <div className="flex flex-wrap items-center justify-between gap-compact">
                                <Heading level={3}>{t('erp.inventory.lineHeading', { line: index + 1 })}</Heading>
                                {lines.length > 1 && (
                                    <Button variant="ghost" size="sm" onClick={() => onChange(lines.filter((l) => l.key !== line.key))} id={`${id}-remove-${index}`}>
                                        {t('erp.inventory.removeLine', { line: index + 1 })}
                                    </Button>
                                )}
                            </div>
                            <ItemPicker id={`${id}-item-${index}`} value={item} onChange={(next) => change(line.key, { item: next, lotCode: '', expiryDay: '', serialCode: '' })} required />
                            <div className="grid grid-cols-1 gap-compact sm:grid-cols-2">
                                <SelectField id={`${id}-bin-${index}`} label={t('erp.inventory.bin')} options={binOptions} value={line.binId} onChange={(binId) => change(line.key, { binId })} required search />
                                {form === 'CORRECTION' && (
                                    <SelectField id={`${id}-direction-${index}`} label={t('erp.inventory.directionLabel')} options={directions} value={line.direction} onChange={(d) => change(line.key, { direction: d === 'IN' ? 'IN' : 'OUT' })} required />
                                )}
                                {tracking === 'SERIAL' ? (
                                    <FormField label={t('erp.inventory.serial')} required>
                                        <Input id={`${id}-serial-${index}`} value={line.serialCode} onChange={(e) => change(line.key, { serialCode: e.target.value })} maxLength={64} autoComplete="off" />
                                    </FormField>
                                ) : (
                                    <FormField label={item ? t('erp.inventory.quantityIn', { unit: item.unit.unitCode }) : t('erp.inventory.quantity')} required>
                                        <Input id={`${id}-quantity-${index}`} inputMode="decimal" autoComplete="off" value={line.quantity} onChange={(e) => change(line.key, { quantity: e.target.value })} maxLength={24} />
                                    </FormField>
                                )}
                                {tracking === 'LOT' && (
                                    <FormField label={t('erp.inventory.lot')} required>
                                        <Input id={`${id}-lot-${index}`} value={line.lotCode} onChange={(e) => change(line.key, { lotCode: e.target.value })} maxLength={64} autoComplete="off" />
                                    </FormField>
                                )}
                                {asksExpiry && (
                                    <FormField label={t('erp.inventory.expiry')} required>
                                        <DatePicker id={`${id}-expiry-${index}`} className="w-full" align="start" value={parseYMD(line.expiryDay)} onChange={(next) => change(line.key, { expiryDay: toYMD(next) ?? '' })} />
                                    </FormField>
                                )}
                                {form === 'OPENING' && (
                                    <FormField label={t('erp.inventory.externalReserved')} description={t('erp.inventory.externalReservedHint')}>
                                        <Input id={`${id}-reserved-${index}`} inputMode="decimal" autoComplete="off" value={line.externalReserved} onChange={(e) => change(line.key, { externalReserved: e.target.value })} maxLength={24} />
                                    </FormField>
                                )}
                            </div>
                        </ShadedRow>
                    );
                })}
            </ol>
            <Button
                variant="secondary"
                icon={<Plus />}
                disabled={lines.length >= LINES_MAX}
                onClick={() => {
                    made.current += 1;
                    onChange([...lines, blankStockLine(`line-${made.current}`)]);
                }}
                id={`${id}-add-line`}
            >
                {t('erp.inventory.addLine')}
            </Button>
        </div>
    );
}
