'use client';

/**
 * Units missing on a transfer (Inflect Business P25.2c). They are found,
 * turned out never to have left, or are written off; a write-off is offered
 * only to an approver other than whoever reported them (`can.writeOff`).
 */
import { useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { StatusBadge } from '@/components/ui/status-badge';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { STOCK_EXCEPTION_TONE } from '@/lib/erp/inventory-ui';
import { stockExceptionLabel, stockTransferLabel, type StockExceptionResolution } from '@/lib/erp/stock-transfers';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { Facts, RecordSheet } from '../_shared/RecordSheet';
import type { ExceptionRow } from '../_shared/stock-types';
import { useErpT, useMemberName } from '../_shared/use-erp-ui';
import { ResolveExceptionModal } from './ResolveExceptionModal';

export function ExceptionSheet({ exceptionId, writesActive, onClose, onChanged }: {
    exceptionId: string;
    writesActive: boolean;
    onClose: () => void;
    onChanged: () => void;
}) {
    const t = useErpT();
    const { tenantSlug } = useTenantContext();
    const memberName = useMemberName(t('erp.inventory.formerMember'));
    const read = useTenantSWR<ExceptionRow>(`/erp/inventory/exceptions/${exceptionId}`);
    const [resolving, setResolving] = useState(false);
    const e = read.data;
    const outcomes: StockExceptionResolution[] = e ? [...(e.can.resolve ? (['FOUND', 'RETURNED_TO_SOURCE'] as const) : []), ...(e.can.writeOff ? (['WRITTEN_OFF'] as const) : [])] : [];
    return (
        <RecordSheet
            id="erp-inventory-exception"
            title={e ? stockExceptionLabel(e.exceptionNumber) : t('erp.inventory.exceptionHeading')}
            description={e ? t('erp.inventory.exceptionOn', { quantity: e.quantity, unit: e.unitCode, item: e.itemSku }) : undefined}
            failed={Boolean(read.error)}
            ready={Boolean(e)}
            onClose={onClose}
        >
            {e && (
                <>
                    <div className="flex flex-wrap items-center justify-between gap-compact">
                        <StatusBadge variant={STOCK_EXCEPTION_TONE[e.state]}>
                            {e.outcome ? t(`erp.inventory.outcome.${e.outcome}`) : t(`erp.inventory.exceptionState.${e.state}`)}
                        </StatusBadge>
                        {writesActive && outcomes.length > 0 && (
                            <Button variant="secondary" size="sm" onClick={() => setResolving(true)} id="erp-inventory-resolve">
                                {t('erp.inventory.resolve')}
                            </Button>
                        )}
                    </div>
                    {e.state === 'OPEN' && !e.can.writeOff && <p className="text-sm text-content-muted">{t('erp.inventory.writeOffRule')}</p>}
                    <Facts
                        rows={[
                            [
                                t('erp.inventory.transferColumn'),
                                <Link key="transfer" href={`/t/${tenantSlug}/erp/inventory?view=transfers&open=${e.transferId}`} className="font-mono text-content-emphasis hover:underline">
                                    {stockTransferLabel(e.transferNumber)}
                                </Link>,
                            ],
                            [t('erp.inventory.route'), t('erp.inventory.fromTo', { from: e.fromWarehouseCode, to: e.warehouseCode })],
                            ...(e.lotCode ? ([[t('erp.inventory.lot'), e.lotCode]] as const) : []),
                            ...(e.serialCode ? ([[t('erp.inventory.serial'), e.serialCode]] as const) : []),
                            [t('erp.inventory.reportedBy'), memberName(e.reportedByUserId)],
                            [t('erp.inventory.reportedAt'), formatDateTime(e.reportedAt)],
                            ...(e.resolvedAt
                                ? ([[t('erp.inventory.resolvedBy'), memberName(e.resolvedByUserId)], [t('erp.inventory.resolvedAt'), formatDateTime(e.resolvedAt)]] as const)
                                : []),
                            ...(e.taskId
                                ? ([[t('erp.inventory.task'), <Link key="task" href={`/t/${tenantSlug}/tasks/${e.taskId}`} className="text-content-emphasis hover:underline">{t('erp.inventory.openTask')}</Link>]] as const)
                                : []),
                        ]}
                    />
                    {resolving && (
                        <ResolveExceptionModal
                            exception={e}
                            outcomes={outcomes}
                            onClose={() => setResolving(false)}
                            onStale={() => void read.mutate()}
                            onDone={() => {
                                setResolving(false);
                                void read.mutate();
                                onChanged();
                            }}
                        />
                    )}
                </>
            )}
        </RecordSheet>
    );
}
