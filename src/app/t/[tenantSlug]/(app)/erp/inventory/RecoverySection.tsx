'use client';

/** Whether a warehouse's figures agree with its movements, and what about it is still open (Inflect Business P25.2c): what somebody putting it right reads. */
import Link from 'next/link';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { stockExceptionLabel, stockTransferLabel } from '@/lib/erp/stock-transfers';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { Facts, SheetSection } from '../_shared/RecordSheet';
import type { RecoveryWire } from '../_shared/stock-types';
import { useErpT } from '../_shared/use-erp-ui';

export function RecoverySection({ warehouseId }: { warehouseId: string }) {
    const t = useErpT();
    const { tenantSlug } = useTenantContext();
    const read = useTenantSWR<RecoveryWire>(`/erp/inventory/warehouses/${warehouseId}/recovery`);
    const r = read.data;
    const open = r
        ? [
              ...r.transfersIn.items.map((x) => ({ id: x.id, view: 'transfers', label: stockTransferLabel(x.transferNumber), text: t('erp.inventory.comingFrom', { warehouse: x.fromWarehouseCode }) })),
              ...r.transfersOut.items.map((x) => ({ id: x.id, view: 'transfers', label: stockTransferLabel(x.transferNumber), text: t('erp.inventory.goingTo', { warehouse: x.toWarehouseCode }) })),
              ...r.openExceptions.items.map((x) => ({
                  id: x.id, view: 'exceptions', label: stockExceptionLabel(x.exceptionNumber), text: t('erp.inventory.exceptionOn', { quantity: x.quantity, unit: x.unitCode, item: x.itemSku }),
              })),
          ]
        : [];
    const cut = Boolean(r && (r.transfersIn.truncated || r.transfersOut.truncated || r.openExceptions.truncated));
    return (
        <SheetSection id="erp-inventory-recovery" title={t('erp.inventory.recovery')} hint={t('erp.inventory.recoveryHint')}>
            {!r ? (
                <p className="text-sm text-content-muted">{t(read.error ? 'erp.inventory.loadFailed' : 'erp.inventory.loading')}</p>
            ) : (
                <>
                    <InlineNotice
                        variant={r.reconciliation.state === 'DIFFERENT' ? 'error' : r.reconciliation.state === 'RECONCILED' ? 'success' : 'info'}
                        id="erp-inventory-reconciliation"
                    >
                        {t(`erp.inventory.reconciliation.${r.reconciliation.state}`, { places: r.reconciliation.places, different: r.reconciliation.different })}
                    </InlineNotice>
                    <Facts
                        rows={[
                            [
                                t('erp.inventory.lastMovement'),
                                r.lastMovement ? (
                                    <Link href={`/t/${tenantSlug}/erp/inventory?view=movements&open=${r.lastMovement.id}`} className="text-content-emphasis hover:underline">
                                        {t('erp.inventory.movementNamed', { number: r.lastMovement.movementNumber })} · {formatDateTime(r.lastMovement.occurredAt)}
                                    </Link>
                                ) : null,
                            ],
                        ]}
                    />
                    {open.length === 0 ? (
                        <p className="text-sm text-content-muted">{t('erp.inventory.recoveryNothingOpen')}</p>
                    ) : (
                        <ol className="space-y-compact">
                            {open.map((o) => (
                                <ShadedRow as="li" key={o.id} className="flex flex-wrap items-baseline justify-between gap-compact text-sm">
                                    <Link href={`/t/${tenantSlug}/erp/inventory?view=${o.view}&open=${o.id}`} className="font-mono text-content-emphasis hover:underline">{o.label}</Link>
                                    <span className="text-content-muted">{o.text}</span>
                                </ShadedRow>
                            ))}
                        </ol>
                    )}
                    {cut && <p className="text-xs text-content-muted">{t('erp.inventory.recoveryCut')}</p>}
                </>
            )}
        </SheetSection>
    );
}
