'use client';

/**
 * One item of one warehouse in a month's stock check (Inflect Business P26):
 * how its quantity divides, and every record behind what is not simply
 * valued, each with what a person looks it up by.
 */
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge, type StatusBadgeVariant } from '@/components/ui/status-badge';
import { formatDate } from '@inflect/ui/lib/format-date';
import { closeMoney } from '@/lib/erp/close/close-ui';
import { stockEffectKey, stockHoldKey, type StockItemRecord, type StockItemRow } from '@/lib/erp/costing/check-ui';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { Facts, RecordSheet, SheetSection } from '../_shared/RecordSheet';

const KIND_VARIANT: Readonly<Record<StockItemRecord['recordKind'], StatusBadgeVariant>> = { VALUED_LATER: 'info', WAITING: 'warning', NOT_READ: 'warning', NOT_VALUED: 'error' };

export function ItemSheet({ item, currency, seesOrders, onClose }: { item: StockItemRow; currency: string; seesOrders: boolean; onClose: () => void }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const { tenantSlug } = useTenantContext();
    const inUnit = (quantity: string) => t('erp.stockCheck.inUnit', { quantity, unit: item.unitCode });
    const left = item.recordCount - item.records.length;
    /** The numbers a person knows the record by. */
    const names = (r: StockItemRecord): string[] =>
        [
            r.movementNumber !== null && t('erp.stockCheck.record.movement', { number: r.movementNumber }),
            r.correctionNumber !== null && t('erp.stockCheck.record.correction', { number: r.correctionNumber }),
            r.adjustmentNo !== null && t('erp.stockCheck.record.adjustment', { number: r.adjustmentNo }),
            r.entryNo !== null && t('erp.stockCheck.record.entry', { number: r.entryNo }),
        ].filter((name): name is string => typeof name === 'string');
    return (
        <RecordSheet id="erp-stock-check-item" title={t('erp.stockCheck.item.title', { sku: item.sku, warehouse: item.warehouseCode })} description={t('erp.stockCheck.item.description')} failed={false} ready onClose={onClose}>
            <Facts
                rows={[
                    [t('erp.stockCheck.item.onHand'), inUnit(item.journalQuantity)],
                    [t('erp.stockCheck.item.valued'), t('erp.stockCheck.item.valuedFor', { quantity: inUnit(item.valuedQuantity), amount: closeMoney(item.valueMinor, currency, locale) })],
                    [t('erp.stockCheck.item.late'), t('erp.stockCheck.item.valuedFor', { quantity: inUnit(item.lateQuantity), amount: closeMoney(item.lateMinor, currency, locale) })],
                    [t('erp.stockCheck.item.waiting'), inUnit(item.waitingQuantity)],
                    [t('erp.stockCheck.item.notRead'), inUnit(item.notReadQuantity)],
                    [t('erp.stockCheck.item.unexplained'), inUnit(item.unexplainedQuantity)],
                ]}
            />
            <SheetSection id="erp-stock-check-records" title={t('erp.stockCheck.record.heading')}>
                {item.records.length === 0 ? (
                    <p className="text-sm text-content-muted">{t('erp.stockCheck.record.empty')}</p>
                ) : (
                    <ul className="space-y-compact">
                        {item.records.map((r, at) => (
                            <ShadedRow as="li" key={`${r.recordKind}:${r.entryId ?? r.holdId ?? r.movementId ?? at}`} className="space-y-tight text-sm">
                                <div className="flex flex-wrap items-center gap-compact">
                                    <StatusBadge variant={KIND_VARIANT[r.recordKind]}>{t(`erp.stockCheck.recordKind.${r.recordKind}`)}</StatusBadge>
                                    <span className="tabular-nums text-content-emphasis">{inUnit(r.quantity)}</span>
                                    {r.amountMinor !== null && <span className="tabular-nums text-content-emphasis">{closeMoney(r.amountMinor, currency, locale)}</span>}
                                </div>
                                {r.effect && <p className="text-content-default">{t(`erp.stockCheck.effect.${stockEffectKey(r.effect)}`)}</p>}
                                {r.holdCode && <p className="text-content-default">{t(`erp.stockCheck.hold.${stockHoldKey(r.holdCode)}`)}</p>}
                                <p className="text-content-muted">
                                    {r.entryDay && r.entryDay !== r.occurredDay
                                        ? t('erp.stockCheck.record.days', { happened: formatDate(r.occurredDay), booked: formatDate(r.entryDay) })
                                        : t('erp.stockCheck.record.day', { happened: formatDate(r.occurredDay) })}
                                    {names(r).length > 0 && ` · ${names(r).join(' · ')}`}
                                </p>
                                {r.purchaseOrder &&
                                    (r.purchaseOrderId && seesOrders ? (
                                        <Link href={`/t/${tenantSlug}/erp/purchasing?order=${encodeURIComponent(r.purchaseOrderId)}`} className="font-medium text-content-info hover:underline">
                                            {r.purchaseOrder}
                                        </Link>
                                    ) : (
                                        <p className="text-content-muted">{r.purchaseOrder}</p>
                                    ))}
                            </ShadedRow>
                        ))}
                    </ul>
                )}
                {left > 0 && <p className="text-sm text-content-muted">{t('erp.stockCheck.more', { count: left })}</p>}
            </SheetSection>
        </RecordSheet>
    );
}
