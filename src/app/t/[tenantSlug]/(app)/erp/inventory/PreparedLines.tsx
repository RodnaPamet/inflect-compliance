'use client';

/** The lines of an opening count or a correction somebody prepared (Inflect Business P25.2c), named by item code and bin. */
import { useMemo } from 'react';
import { ShadedRow } from '@/components/ui/shaded-row';
import { formatDate } from '@inflect/ui/lib/format-date';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import type { ActivationDetail, CorrectionDetail, WarehouseDetail } from '../_shared/stock-types';
import { useErpT, useItemNames } from '../_shared/use-erp-ui';

type PreparedLine = ActivationDetail['lines'][number] | CorrectionDetail['lines'][number];

export function PreparedLines({ warehouseId, lines }: { warehouseId: string; lines: readonly PreparedLine[] }) {
    const t = useErpT();
    const items = useItemNames(useMemo(() => lines.map((l) => l.itemId), [lines]));
    const warehouse = useTenantSWR<WarehouseDetail>(`/erp/inventory/warehouses/${warehouseId}`);
    const bins = useMemo(() => new Map((warehouse.data?.bins ?? []).map((b) => [b.id, b.binCode])), [warehouse.data]);
    return (
        <ol className="space-y-compact">
            {lines.map((line) => {
                const item = items.get(line.itemId);
                const reserved = 'externalReserved' in line ? line.externalReserved : null;
                return (
                    <ShadedRow as="li" key={line.lineNo} className="flex flex-wrap items-baseline justify-between gap-compact text-sm" data-testid="erp-prepared-line">
                        <span className="min-w-0 space-x-2">
                            <span className="text-content-muted">{line.lineNo}</span>
                            <span className="font-mono text-content-emphasis">{item?.sku ?? '…'}</span>
                            <span className="text-content-muted">{bins.get(line.binId) ?? '…'}</span>
                            {line.lotCode && (
                                <span className="text-content-muted">
                                    {line.expiryDay
                                        ? t('erp.inventory.lotWithExpiry', { lot: line.lotCode, day: formatDate(line.expiryDay) })
                                        : t('erp.inventory.lotNamed', { lot: line.lotCode })}
                                </span>
                            )}
                            {line.serialCode && <span className="text-content-muted">{t('erp.inventory.serialNamed', { serial: line.serialCode })}</span>}
                        </span>
                        <span className="tabular-nums">{t('erp.inventory.amount', { quantity: line.quantity, unit: item?.unit.unitCode ?? '' })}</span>
                        {reserved && reserved !== '0' && (
                            <span className="w-full text-xs text-content-muted">{t('erp.inventory.externalReservedOf', { quantity: reserved, unit: item?.unit.unitCode ?? '' })}</span>
                        )}
                    </ShadedRow>
                );
            })}
        </ol>
    );
}
