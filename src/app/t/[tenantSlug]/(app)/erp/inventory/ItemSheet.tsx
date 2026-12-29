'use client';

/**
 * One item as stock (Inflect Business P25.2c): how it is tracked, the units
 * it is counted in and what each is worth in its own unit, and the barcodes
 * a scan finds it by. A unit or a barcode is taken out of use, never changed:
 * another figure is a new one.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import type { ErpStockAccess } from '@/app-layer/usecases/erp/inventory-screens';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { Facts, RecordSheet, SheetSection } from '../_shared/RecordSheet';
import type { ItemDetail } from '../_shared/stock-types';
import { useErpAct, useErpT } from '../_shared/use-erp-ui';
import { ItemBarcodeModal } from './ItemBarcodeModal';
import { ItemRuleModal } from './ItemRuleModal';
import { ItemUnitModal } from './ItemUnitModal';

export function ItemSheet({ itemId, access, onClose, onChanged }: {
    itemId: string;
    access: ErpStockAccess;
    onClose: () => void;
    onChanged: () => void;
}) {
    const t = useErpT();
    const read = useTenantSWR<ItemDetail>(`/erp/inventory/items/${itemId}`);
    const [doing, setDoing] = useState<'rule' | 'unit' | 'barcode' | null>(null);
    const item = read.data?.item;
    const conversions = read.data?.conversions ?? [];
    const barcodes = read.data?.barcodes ?? [];
    const mayChange = access.manage && item?.status === 'ACTIVE' && item.itemKind === 'GOODS';
    const unitCodes = new Map([...(item ? [[item.unit.id, item.unit.unitCode] as const] : []), ...conversions.map((c) => [c.unitId, c.unit.unitCode] as const)]);
    const reread = () => void read.mutate();
    const refresh = () => {
        setDoing(null);
        reread();
        onChanged();
    };

    return (
        <RecordSheet id="erp-inventory-item" title={item?.sku ?? t('erp.inventory.item')} description={item?.itemLabel} failed={Boolean(read.error)} ready={Boolean(item)} onClose={onClose}>
            {item && (
                <>
                    {item.status !== 'ACTIVE' && <StatusBadge variant="neutral">{t(`erp.inventory.itemStatus.${item.status}`)}</StatusBadge>}
                    <SheetSection
                        id="erp-inventory-item-rule"
                        title={t('erp.inventory.tracking')}
                        hint={t('erp.inventory.trackingHint')}
                        actions={mayChange ? (
                            <Button variant="secondary" size="sm" onClick={() => setDoing('rule')} id="erp-inventory-item-set-rule">{t('erp.inventory.ruleChange')}</Button>
                        ) : undefined}
                    >
                        <Facts
                            rows={[
                                [t('erp.inventory.tracking'), t(`erp.inventory.trackingKind.${item.stockRule.tracking}`)],
                                ...(item.stockRule.tracking === 'LOT'
                                    ? ([[t('erp.inventory.expiry'), t(item.stockRule.expiryTracked ? 'erp.inventory.expiryKept' : 'erp.inventory.expiryNotKept')]] as const)
                                    : []),
                                [t('erp.inventory.baseUnit'), `${item.unit.unitCode} · ${item.unit.unitLabel}`],
                            ]}
                        />
                    </SheetSection>
                    <SheetSection
                        id="erp-inventory-item-units"
                        title={t('erp.inventory.units')}
                        hint={t('erp.inventory.unitsHint', { unit: item.unit.unitCode })}
                        actions={mayChange && access.units ? (
                            <Button variant="secondary" size="sm" onClick={() => setDoing('unit')} id="erp-inventory-item-add-unit">{t('erp.inventory.unitConfirm')}</Button>
                        ) : undefined}
                    >
                        {conversions.length === 0 && <p className="text-sm text-content-muted">{t('erp.inventory.unitsNone')}</p>}
                        <ol className="space-y-compact">
                            {conversions.map((c) => (
                                <PartRow
                                    key={c.id}
                                    name={c.unit.unitCode}
                                    text={c.denominator === 1
                                        ? t('erp.inventory.unitWorth', { unit: c.unit.unitCode, amount: String(c.numerator), base: item.unit.unitCode })
                                        : t('erp.inventory.unitWorthRatio', { count: String(c.denominator), unit: c.unit.unitCode, amount: String(c.numerator), base: item.unit.unitCode })}
                                    active={c.active}
                                    path={access.manage ? `/erp/inventory/conversions/${c.id}/retire` : null}
                                    onChanged={reread}
                                />
                            ))}
                        </ol>
                    </SheetSection>
                    <SheetSection
                        id="erp-inventory-item-barcodes"
                        title={t('erp.inventory.barcodes')}
                        hint={t('erp.inventory.barcodesHint')}
                        actions={mayChange ? (
                            <Button variant="secondary" size="sm" onClick={() => setDoing('barcode')} id="erp-inventory-item-add-barcode">{t('erp.inventory.barcodeConfirm')}</Button>
                        ) : undefined}
                    >
                        {barcodes.length === 0 && <p className="text-sm text-content-muted">{t('erp.inventory.barcodesNone')}</p>}
                        <ol className="space-y-compact">
                            {barcodes.map((b) => (
                                <PartRow
                                    key={b.id}
                                    name={b.barcode}
                                    text={t('erp.inventory.barcodeUnit', { barcode: b.barcode, unit: unitCodes.get(b.unitId) ?? '—' })}
                                    active={b.active}
                                    path={access.manage ? `/erp/inventory/item-barcodes/${b.id}/retire` : null}
                                    onChanged={reread}
                                />
                            ))}
                        </ol>
                    </SheetSection>
                    {doing === 'rule' && <ItemRuleModal item={item} onClose={() => setDoing(null)} onDone={refresh} onStale={reread} />}
                    {doing === 'unit' && <ItemUnitModal item={item} onClose={() => setDoing(null)} onDone={refresh} />}
                    {doing === 'barcode' && <ItemBarcodeModal item={item} units={conversions.filter((c) => c.active).map((c) => c.unit)} onClose={() => setDoing(null)} onDone={refresh} />}
                </>
            )}
        </RecordSheet>
    );
}

/** A unit or a barcode, and taking it out of use; one still needed stays, which the server says. */
function PartRow({ name, text, active, path, onChanged }: { name: string; text: string; active: boolean; path: string | null; onChanged: () => void }) {
    const t = useErpT();
    const act = useErpAct('erp-item-part', onChanged);
    async function retire() {
        if (path && (await act.send(path, {}))) onChanged();
    }
    return (
        <ShadedRow as="li" className="flex flex-wrap items-center justify-between gap-compact text-sm" data-testid="erp-inventory-item-part">
            <span className="min-w-0 break-words text-content-emphasis">{text}</span>
            {active ? path && (
                <Button variant="ghost" size="sm" onClick={() => void retire()} disabled={act.saving} aria-label={t('erp.inventory.partRetireNamed', { name })}>
                    {t('erp.inventory.partRetire')}
                </Button>
            ) : (
                <StatusBadge variant="neutral" size="sm">{t('erp.inventory.partRetired')}</StatusBadge>
            )}
            {act.error && <p className="w-full text-xs text-content-error" role="alert">{act.error}</p>}
        </ShadedRow>
    );
}
