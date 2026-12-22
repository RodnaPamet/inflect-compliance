'use client';

/**
 * One stock movement (Inflect Business P25.2c): what it moved, where and for
 * which record. Undoing it prepares a correction that takes back exactly
 * these lines; somebody else approves it, and only then does stock move.
 */
import { useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import type { ErpStockAccess } from '@/app-layer/usecases/erp/inventory-screens';
import { isReversibleMovement } from '@/lib/erp/inventory-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { Facts, RecordSheet, SheetSection } from '../_shared/RecordSheet';
import type { MovementDetail } from '../_shared/stock-types';
import { useErpT, useMemberName } from '../_shared/use-erp-ui';
import { ReverseMovementModal } from './ReverseMovementModal';

export function MovementSheet({ movementId, access, onClose }: { movementId: string; access: ErpStockAccess; onClose: () => void }) {
    const t = useErpT();
    const { tenantSlug } = useTenantContext();
    const memberName = useMemberName(t('erp.inventory.formerMember'));
    const read = useTenantSWR<MovementDetail>(`/erp/inventory/movements/${movementId}`);
    const [undoing, setUndoing] = useState(false);
    const [prepared, setPrepared] = useState<string | null>(null);
    const m = read.data;
    const other = (id: string | null, label: string) =>
        id ? <Link className="text-content-emphasis hover:underline" href={`/t/${tenantSlug}/erp/inventory?view=movements&open=${id}`}>{label}</Link> : null;

    return (
        <RecordSheet
            id="erp-inventory-movement"
            title={m ? t('erp.inventory.movementNamed', { number: m.movementNumber }) : t('erp.inventory.movementHeading')}
            description={m ? t(`erp.inventory.movementKind.${m.kind}`) : undefined}
            failed={Boolean(read.error)}
            ready={Boolean(m)}
            onClose={onClose}
        >
            {m && (
                <>
                    <Facts
                        id="erp-inventory-movement-facts"
                        rows={[
                            [t('erp.inventory.warehouse'), m.warehouseCode],
                            [t('erp.inventory.happened'), formatDateTime(m.occurredAt)],
                            [t('erp.inventory.recorded'), formatDateTime(m.recordedAt)],
                            [t('erp.inventory.comesFrom'), t(`erp.inventory.source.${m.sourceKind}`)],
                            [t('erp.inventory.orderReference'), m.orderReference],
                            [t('erp.inventory.documentRef'), m.documentRef],
                            [t('erp.inventory.recordedBy'), memberName(m.createdByUserId)],
                            ...(m.approvedByUserId ? ([[t('erp.inventory.approvedBy'), memberName(m.approvedByUserId)]] as const) : []),
                            ...(m.reversesMovementId ? ([[t('erp.inventory.undoes'), other(m.reversesMovementId, t('erp.inventory.openMovement'))]] as const) : []),
                            ...(m.reversedByMovementId ? ([[t('erp.inventory.undoneBy'), other(m.reversedByMovementId, t('erp.inventory.openMovement'))]] as const) : []),
                        ]}
                    />
                    {prepared && (
                        <InlineNotice variant="success" id="erp-inventory-reversal-prepared" title={t('erp.inventory.reversalPrepared')}>
                            <Link className="text-content-emphasis hover:underline" href={`/t/${tenantSlug}/erp/inventory?view=corrections&open=${prepared}`}>
                                {t('erp.inventory.openCorrection')}
                            </Link>
                        </InlineNotice>
                    )}
                    <SheetSection
                        id="erp-inventory-movement-lines"
                        title={t('erp.inventory.lines')}
                        actions={
                            access.manage && access.writesActive && isReversibleMovement(m) && !prepared ? (
                                <Button variant="secondary" size="sm" onClick={() => setUndoing(true)} id="erp-inventory-reverse">
                                    {t('erp.inventory.reverse')}
                                </Button>
                            ) : undefined
                        }
                    >
                        <ol className="space-y-compact">
                            {m.lines.map((line) => (
                                <ShadedRow as="li" key={line.id} className="flex flex-wrap items-baseline justify-between gap-compact text-sm" data-testid="erp-movement-line">
                                    <span className="min-w-0 space-x-2">
                                        <span className="font-mono text-content-emphasis">{line.itemSku}</span>
                                        <span className="text-content-muted">{line.binCode}</span>
                                        {line.lotCode && <span className="text-content-muted">{t('erp.inventory.lotNamed', { lot: line.lotCode })}</span>}
                                        {line.serialCode && <span className="text-content-muted">{t('erp.inventory.serialNamed', { serial: line.serialCode })}</span>}
                                    </span>
                                    <span className="flex flex-wrap gap-x-3 tabular-nums">
                                        <span>{t('erp.inventory.onHandChange', { quantity: line.onHandDelta, unit: line.unitCode })}</span>
                                        {line.reservedDelta !== '0' && (
                                            <span className="text-content-muted">{t('erp.inventory.reservedChange', { quantity: line.reservedDelta, unit: line.unitCode })}</span>
                                        )}
                                    </span>
                                </ShadedRow>
                            ))}
                        </ol>
                    </SheetSection>
                    {undoing && (
                        <ReverseMovementModal
                            movement={m}
                            onClose={() => setUndoing(false)}
                            onDone={(correctionId) => {
                                setUndoing(false);
                                setPrepared(correctionId);
                            }}
                            onStale={() => void read.mutate()}
                        />
                    )}
                </>
            )}
        </RecordSheet>
    );
}
