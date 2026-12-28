'use client';

/**
 * One item's stock (Inflect Business P25.2c): its figures per warehouse,
 * where exactly it lies (bin, lot with its expiry day, serial number), what
 * is held for whom, and its latest movements. Every list is the server's
 * first page and says when there is more.
 */
import Link from 'next/link';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { erpPath } from '@/lib/erp/inventory-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { Facts, RecordSheet, SheetSection } from '../_shared/RecordSheet';
import type { AvailabilityWire, BalanceRow, ErpPage, MovementRow, ReservationRow } from '../_shared/stock-types';
import { useErpT } from '../_shared/use-erp-ui';

const LIST = 50;

export function ItemStockSheet({ itemId, onClose }: { itemId: string; onClose: () => void }) {
    const t = useErpT();
    const { tenantSlug } = useTenantContext();
    const stock = useTenantSWR<AvailabilityWire>(erpPath('/erp/inventory/availability', { itemId }));
    const balances = useTenantSWR<ErpPage<BalanceRow>>(erpPath('/erp/inventory/balances', { itemId, limit: LIST }));
    const held = useTenantSWR<ErpPage<ReservationRow>>(erpPath('/erp/inventory/reservations', { itemId, limit: LIST }));
    const moved = useTenantSWR<ErpPage<MovementRow>>(erpPath('/erp/inventory/movements', { itemId, limit: 10 }));
    const item = stock.data?.item;
    const unit = item?.unitCode ?? '';
    const amount = (quantity: string) => t('erp.inventory.amount', { quantity, unit });
    const more = (page: ErpPage<unknown> | undefined) =>
        page?.nextCursor ? <p className="text-xs text-content-muted">{t('erp.inventory.firstOnly', { count: page.items.length })}</p> : null;
    const none = (page: ErpPage<unknown> | undefined, failed: unknown, text: string) =>
        !page ? (
            <p className="text-sm text-content-muted">{t(failed ? 'erp.inventory.loadFailed' : 'erp.inventory.loading')}</p>
        ) : page.items.length === 0 ? (
            <p className="text-sm text-content-muted">{text}</p>
        ) : null;

    return (
        <RecordSheet
            id="erp-inventory-item-stock"
            title={item?.sku ?? t('erp.inventory.item')}
            description={item?.itemLabel}
            failed={Boolean(stock.error)}
            ready={Boolean(stock.data)}
            onClose={onClose}
        >
            <SheetSection id="erp-item-warehouses" title={t('erp.inventory.byWarehouse')}>
                <ol className="space-y-compact">
                    {(stock.data?.warehouses ?? []).map((w) => (
                        <ShadedRow as="li" key={w.warehouseId} padding="none" className="space-y-compact p-default" data-testid="erp-item-warehouse">
                            <div className="flex flex-wrap items-center justify-between gap-compact text-sm">
                                <span className="text-content-emphasis">{w.warehouseCode} · {w.warehouseLabel}</span>
                                {w.label === 'FROZEN' && (
                                    <StatusBadge variant="warning" size="sm">
                                        {w.confirmedAt ? t('erp.inventory.frozenConfirmed', { at: formatDateTime(w.confirmedAt) }) : t('erp.inventory.warehouseStatus.FROZEN')}
                                    </StatusBadge>
                                )}
                                {w.label === 'EXTERNAL' && <StatusBadge variant="neutral" size="sm">{t('erp.inventory.keptElsewhere')}</StatusBadge>}
                            </div>
                            {w.figures ? (
                                <Facts
                                    rows={[
                                        [t('erp.inventory.figure.onHand'), amount(w.figures.onHand)],
                                        [t('erp.inventory.figure.reserved'), amount(w.figures.reserved)],
                                        [t('erp.inventory.figure.available'), amount(w.figures.available)],
                                        [t('erp.inventory.figure.inTransit'), amount(w.inTransit ?? '0')],
                                        [t('erp.inventory.figure.quarantined'), amount(w.figures.quarantined)],
                                        [t('erp.inventory.figure.expired'), amount(w.figures.expired)],
                                    ]}
                                />
                            ) : (
                                <p className="text-sm text-content-muted">{t('erp.inventory.keptElsewhereHint')}</p>
                            )}
                        </ShadedRow>
                    ))}
                </ol>
            </SheetSection>

            <SheetSection id="erp-item-places" title={t('erp.inventory.places')}>
                {none(balances.data, balances.error, t('erp.inventory.placesNone'))}
                <ol className="space-y-compact">
                    {(balances.data?.items ?? []).map((b) => (
                        <ShadedRow as="li" key={b.id} className="flex flex-wrap items-baseline justify-between gap-compact text-sm" data-testid="erp-item-place">
                            <span className="min-w-0 space-x-2">
                                <span className="text-content-default">{b.warehouseCode} · {b.binUse === 'QUARANTINE' ? t('erp.inventory.binQuarantine', { bin: b.binCode }) : b.binCode}</span>
                                {b.lotCode && (
                                    <span className="text-content-muted">
                                        {b.expiryDay
                                            ? t('erp.inventory.lotWithExpiry', { lot: b.lotCode, day: formatDate(b.expiryDay) })
                                            : t('erp.inventory.lotNamed', { lot: b.lotCode })}
                                    </span>
                                )}
                                {b.serialCode && <span className="text-content-muted">{t('erp.inventory.serialNamed', { serial: b.serialCode })}</span>}
                                {b.expired && <StatusBadge variant="error" size="sm">{t('erp.inventory.expired')}</StatusBadge>}
                            </span>
                            <span className="whitespace-nowrap tabular-nums">{t('erp.inventory.onHandReserved', { onHand: amount(b.onHand), reserved: b.reserved })}</span>
                        </ShadedRow>
                    ))}
                </ol>
                {more(balances.data)}
            </SheetSection>

            <SheetSection id="erp-item-reservations" title={t('erp.inventory.reservations')}>
                {none(held.data, held.error, t('erp.inventory.reservationsNone'))}
                <ol className="space-y-compact">
                    {(held.data?.items ?? []).map((r) => (
                        <ShadedRow as="li" key={r.id} className="flex flex-wrap items-baseline justify-between gap-compact text-sm" data-testid="erp-item-reservation">
                            <span className="min-w-0 text-content-default">{r.orderReference ?? t(`erp.inventory.source.${r.sourceKind}`)}</span>
                            <span className="text-content-muted">{r.binCode}</span>
                            <span className="whitespace-nowrap tabular-nums">{amount(r.open)}</span>
                        </ShadedRow>
                    ))}
                </ol>
                {more(held.data)}
            </SheetSection>

            <SheetSection
                id="erp-item-movements"
                title={t('erp.inventory.recentMovements')}
            >
                {none(moved.data, moved.error, t('erp.inventory.movementsNone'))}
                <ol className="space-y-compact">
                    {(moved.data?.items ?? []).map((m) => (
                        <ShadedRow as="li" key={m.id} className="flex flex-wrap items-baseline justify-between gap-compact text-sm">
                            <Link href={`/t/${tenantSlug}/erp/inventory?view=movements&open=${m.id}`} className="text-content-emphasis hover:underline">
                                {t('erp.inventory.movementNamed', { number: m.movementNumber })}
                            </Link>
                            <span className="text-content-default">{t(`erp.inventory.movementKind.${m.kind}`)}</span>
                            <span className="whitespace-nowrap text-content-muted">{formatDateTime(m.occurredAt)}</span>
                        </ShadedRow>
                    ))}
                </ol>
            </SheetSection>
        </RecordSheet>
    );
}
