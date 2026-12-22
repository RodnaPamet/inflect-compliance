'use client';

/**
 * One transfer (Inflect Business P25.2c): per line what was sent, what
 * arrived, what is reported missing and what is still on its way. Arrivals
 * are taken in on "Warehouse work"; units that did not come are reported
 * missing here, which opens an exception somebody works on.
 */
import { useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { buttonVariants } from '@/components/ui/button-variants';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { STOCK_EXCEPTION_TONE, STOCK_TRANSFER_TONE } from '@/lib/erp/inventory-ui';
import { stockExceptionLabel, stockTransferLabel } from '@/lib/erp/stock-transfers';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { Facts, RecordSheet, SheetSection } from '../_shared/RecordSheet';
import type { TransferDetail } from '../_shared/stock-types';
import { useErpT, useMemberName } from '../_shared/use-erp-ui';
import { ReportMissingModal } from './ReportMissingModal';

export function TransferSheet({ transferId, writesActive, onClose, onChanged }: {
    transferId: string;
    writesActive: boolean;
    onClose: () => void;
    onChanged: () => void;
}) {
    const t = useErpT();
    const { tenantSlug } = useTenantContext();
    const memberName = useMemberName(t('erp.inventory.formerMember'));
    const read = useTenantSWR<TransferDetail>(`/erp/inventory/transfers/${transferId}`);
    const [missing, setMissing] = useState<TransferDetail['lines'][number] | null>(null);
    const d = read.data;
    return (
        <RecordSheet
            id="erp-inventory-transfer"
            title={d ? stockTransferLabel(d.transferNumber) : t('erp.inventory.transferHeading')}
            description={d ? t('erp.inventory.fromTo', { from: d.fromWarehouseCode, to: d.toWarehouseCode }) : undefined}
            failed={Boolean(read.error)}
            ready={Boolean(d)}
            onClose={onClose}
        >
            {d && (
                <>
                    <div className="flex flex-wrap items-center justify-between gap-compact">
                        <StatusBadge variant={STOCK_TRANSFER_TONE[d.status]}>{t(`erp.inventory.transferStatus.${d.status}`)}</StatusBadge>
                        {d.can.receive && writesActive && (
                            <Link href={`/t/${tenantSlug}/erp/warehouse?job=receive&transfer=${d.id}`} className={buttonVariants({ variant: 'secondary', size: 'sm' })} id="erp-inventory-receive-transfer">
                                {t('erp.inventory.receiveTransfer')}
                            </Link>
                        )}
                    </div>
                    <Facts
                        id="erp-inventory-transfer-facts"
                        rows={[
                            [t('erp.inventory.sentAt'), formatDateTime(d.dispatchedAt)],
                            [t('erp.inventory.recordedBy'), memberName(d.createdByUserId)],
                            [t('erp.inventory.documentRef'), d.documentRef],
                            [t('erp.inventory.completedAt'), d.completedAt ? formatDateTime(d.completedAt) : null],
                        ]}
                    />
                    <SheetSection id="erp-inventory-transfer-lines" title={t('erp.inventory.lines')}>
                        <ol className="space-y-compact">
                            {d.lines.map((line) => (
                                <ShadedRow as="li" key={line.id} padding="none" className="space-y-compact p-default text-sm" data-testid="erp-transfer-line">
                                    <div className="flex flex-wrap items-center justify-between gap-compact">
                                        <span className="min-w-0 space-x-2">
                                            <span className="font-mono text-content-emphasis">{line.itemSku}</span>
                                            {line.lotCode && <span className="text-content-muted">{t('erp.inventory.lotNamed', { lot: line.lotCode })}</span>}
                                            {line.serialCode && <span className="text-content-muted">{t('erp.inventory.serialNamed', { serial: line.serialCode })}</span>}
                                        </span>
                                        {d.can.reportMissing && writesActive && line.receivable !== '0' && (
                                            <Button variant="ghost" size="sm" onClick={() => setMissing(line)} id={`erp-report-missing-${line.lineNo}`}>
                                                {t('erp.inventory.reportMissing')}
                                            </Button>
                                        )}
                                    </div>
                                    <Facts
                                        rows={(['sent', 'arrived', 'returned', 'missing', 'writtenOff', 'receivable'] as const)
                                            .filter((k) => k === 'sent' || k === 'arrived' || k === 'receivable' || line[k] !== '0')
                                            .map((k) => [t(`erp.inventory.transferFigure.${k}`), t('erp.inventory.amount', { quantity: line[k], unit: line.unitCode })] as const)}
                                    />
                                </ShadedRow>
                            ))}
                        </ol>
                    </SheetSection>
                    {d.exceptions.length > 0 && (
                        <SheetSection id="erp-inventory-transfer-exceptions" title={t('erp.inventory.view.exceptions')}>
                            <ol className="space-y-compact">
                                {d.exceptions.map((e) => (
                                    <ShadedRow as="li" key={e.id} className="flex flex-wrap items-center justify-between gap-compact text-sm">
                                        <Link href={`/t/${tenantSlug}/erp/inventory?view=exceptions&open=${e.id}`} className="font-mono text-content-emphasis hover:underline">
                                            {stockExceptionLabel(e.exceptionNumber)}
                                        </Link>
                                        <span className="tabular-nums">{t('erp.inventory.amount', { quantity: e.quantity, unit: e.unitCode })}</span>
                                        <StatusBadge variant={STOCK_EXCEPTION_TONE[e.state]} size="sm">{t(`erp.inventory.exceptionState.${e.state}`)}</StatusBadge>
                                    </ShadedRow>
                                ))}
                            </ol>
                        </SheetSection>
                    )}
                    {missing && (
                        <ReportMissingModal
                            transferId={d.id}
                            line={missing}
                            onClose={() => setMissing(null)}
                            onStale={() => void read.mutate()}
                            onDone={() => {
                                setMissing(null);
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
