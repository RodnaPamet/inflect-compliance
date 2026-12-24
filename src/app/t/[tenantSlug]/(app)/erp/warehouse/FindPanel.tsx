'use client';

/**
 * Finding goods by barcode (Inflect Business P25.2c): scan one and see what
 * it is, how much each warehouse has and in which bins it lies, the chosen
 * warehouse first. It changes nothing, so every reader of stock has it.
 */
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { erpPath, type StockFormItem } from '@/lib/erp/inventory-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl, useTenantContext } from '@/lib/tenant-context-provider';
import type { AvailabilityWire, BalanceRow, ErpPage } from '../_shared/stock-types';
import { useErpT } from '../_shared/use-erp-ui';
import { findCode } from './find-code';
import { ScanField } from './ScanField';

const PLACES = 50;
interface Found { item: StockFormItem; unitCode: string; barcode: string | null }

export function FindPanel({ warehouseId }: { warehouseId: string | null }) {
    const t = useErpT();
    const apiUrl = useTenantApiUrl();
    const [found, setFound] = useState<Found | null>(null);
    const [problem, setProblem] = useState<string | null>(null);
    async function scan(code: string) {
        const hit = await findCode(apiUrl, code);
        if (hit.ok) {
            setFound(hit);
            setProblem(null);
            return true;
        }
        setFound(null);
        setProblem(t(`erp.warehouseWork.problem.${hit.why}`, { code }));
        return false;
    }
    return (
        <div className="space-y-section" id="erp-find">
            <div className="space-y-default">
                <ScanField id="erp-find-scan" label={t('erp.warehouseWork.findLabel')} hint={t('erp.warehouseWork.findHint')} button={t('erp.warehouseWork.enter')} onScan={scan} />
                <p role="status" className="min-h-5 text-sm text-content-error" id="erp-find-note">{problem}</p>
            </div>
            {found && <FoundItem key={found.item.id} found={found} warehouseId={warehouseId} />}
        </div>
    );
}

function FoundItem({ found, warehouseId }: { found: Found; warehouseId: string | null }) {
    const t = useErpT();
    const { tenantSlug } = useTenantContext();
    const stock = useTenantSWR<AvailabilityWire>(erpPath('/erp/inventory/availability', { itemId: found.item.id }));
    const places = useTenantSWR<ErpPage<BalanceRow>>(erpPath('/erp/inventory/balances', { itemId: found.item.id, limit: PLACES }));
    const unit = stock.data?.item.unitCode ?? '';
    const amount = (quantity: string) => t('erp.inventory.amount', { quantity, unit });
    // The warehouse the clerk stands in comes first.
    const warehouses = useMemo(
        () => [...(stock.data?.warehouses ?? [])].sort((a, b) => Number(b.warehouseId === warehouseId) - Number(a.warehouseId === warehouseId)),
        [stock.data, warehouseId],
    );
    const failed = stock.error || places.error;
    return (
        <section className="space-y-default" aria-labelledby="erp-find-item" id="erp-find-result">
            <div className="space-y-tight">
                <Heading level={2} id="erp-find-item" className="break-words">{found.item.sku}</Heading>
                <p className="break-words text-sm text-content-default">{found.item.itemLabel}</p>
                {found.barcode && <p className="break-words text-sm text-content-muted">{t('erp.warehouseWork.findUnit', { barcode: found.barcode, unit: found.unitCode })}</p>}
                <Link href={`/t/${tenantSlug}/erp/inventory?view=stock&open=${found.item.id}`} className="text-sm text-content-emphasis hover:underline" id="erp-find-open">
                    {t('erp.warehouseWork.findOpen')}
                </Link>
            </div>
            {failed && <InlineNotice variant="error" id="erp-find-error">{t('erp.inventory.loadFailed')}</InlineNotice>}
            {!failed && (!stock.data || !places.data) && <p className="text-sm text-content-muted">{t('erp.inventory.loading')}</p>}
            <ul className="space-y-compact">
                {warehouses.map((w) => {
                    const here = (places.data?.items ?? []).filter((b) => b.warehouseId === w.warehouseId);
                    return (
                        <ShadedRow as="li" key={w.warehouseId} padding="none" className="space-y-compact p-default" data-testid="erp-find-warehouse">
                            <div className="flex flex-wrap items-center justify-between gap-compact">
                                <span className="min-w-0 break-words text-content-emphasis">{w.warehouseCode} · {w.warehouseLabel}</span>
                                {w.label === 'FROZEN' && (
                                    <StatusBadge variant="warning" size="sm">
                                        {w.confirmedAt ? t('erp.inventory.frozenConfirmed', { at: formatDateTime(w.confirmedAt) }) : t('erp.inventory.warehouseStatus.FROZEN')}
                                    </StatusBadge>
                                )}
                                {w.label === 'EXTERNAL' && <StatusBadge variant="neutral" size="sm">{t('erp.inventory.keptElsewhere')}</StatusBadge>}
                            </div>
                            {w.figures
                                ? <p className="text-sm text-content-default">{t('erp.warehouseWork.findFigures', { available: w.figures.available, onHand: w.figures.onHand, unit })}</p>
                                : <p className="text-sm text-content-muted">{t('erp.inventory.keptElsewhereHint')}</p>}
                            {here.length > 0 && (
                                <ul className="space-y-tight text-sm">
                                    {here.map((b) => (
                                        <li key={b.id} className="flex flex-wrap items-baseline justify-between gap-compact" data-testid="erp-find-place">
                                            <span className="min-w-0 break-words text-content-default">
                                                <span className="font-mono text-content-emphasis">{b.binUse === 'QUARANTINE' ? t('erp.inventory.binQuarantine', { bin: b.binCode }) : b.binCode}</span>
                                                {b.lotCode && (
                                                    <span className="block text-content-muted">
                                                        {b.expiryDay
                                                            ? t('erp.inventory.lotWithExpiry', { lot: b.lotCode, day: formatDate(b.expiryDay) })
                                                            : t('erp.inventory.lotNamed', { lot: b.lotCode })}
                                                    </span>
                                                )}
                                                {b.serialCode && <span className="block text-content-muted">{t('erp.inventory.serialNamed', { serial: b.serialCode })}</span>}
                                                {b.expired && <StatusBadge variant="error" size="sm">{t('erp.inventory.expired')}</StatusBadge>}
                                            </span>
                                            <span className="tabular-nums text-content-default">{amount(b.onHand)}</span>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </ShadedRow>
                    );
                })}
            </ul>
            {places.data?.nextCursor && <p className="text-sm text-content-muted">{t('erp.inventory.firstOnly', { count: PLACES })}</p>}
        </section>
    );
}
