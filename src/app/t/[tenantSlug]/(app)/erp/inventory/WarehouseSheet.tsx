'use client';

/**
 * One warehouse (Inflect Business P25.2c): who keeps its stock and since
 * when, a freeze and why, its opening counts, its bins and, while ERP keeps
 * it, whether its figures agree with its movements and what is still open.
 * Each act is offered as the server would take it.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import type { ErpStockAccess } from '@/app-layer/usecases/erp/inventory-screens';
import { WAREHOUSE_STATUS_TONE } from '@/lib/erp/inventory-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { Facts, RecordSheet, SheetSection } from '../_shared/RecordSheet';
import type { BinRow, WarehouseDetail } from '../_shared/stock-types';
import { useErpAct, useErpT, useMemberName } from '../_shared/use-erp-ui';
import { BinModal } from './BinModal';
import { OpeningSection } from './OpeningSection';
import { RecoverySection } from './RecoverySection';
import { WarehouseActModal, type WarehouseAct } from './WarehouseActModal';
import { WarehouseModal } from './WarehouseModal';
import { writerText } from './writer-text';

export function WarehouseSheet({ warehouseId, access, onClose, onChanged }: {
    warehouseId: string;
    access: ErpStockAccess;
    onClose: () => void;
    onChanged: () => void;
}) {
    const t = useErpT();
    const memberName = useMemberName(t('erp.inventory.formerMember'));
    const read = useTenantSWR<WarehouseDetail>(`/erp/inventory/warehouses/${warehouseId}`);
    const [doing, setDoing] = useState<WarehouseAct | 'rename' | 'bin' | null>(null);
    const w = read.data?.warehouse;
    const writer = w?.stockAuthority?.writer;
    const refresh = () => {
        setDoing(null);
        void read.mutate();
        onChanged();
    };
    // What the server would take: who may, then what the warehouse's own state allows.
    const offered: (WarehouseAct | 'rename')[] = !w ? [] : [
        ...(access.manage && w.status === 'ACTIVE' && writer === 'ERP' ? (['freeze'] as const) : []),
        ...(access.approve && w.status === 'FROZEN' && w.frozenByUserId !== access.userId ? (['unfreeze'] as const) : []),
        ...(access.approve && w.status === 'ACTIVE' && writer === 'ERP' ? (['handBack'] as const) : []),
        ...(access.manage ? (['rename'] as const) : []),
        ...(access.manage && w.status === 'ACTIVE' && writer !== 'ERP' ? (['archive'] as const) : []),
        ...(access.manage && w.status === 'ARCHIVED' ? (['restore'] as const) : []),
    ];

    return (
        <RecordSheet
            id="erp-inventory-warehouse"
            title={w?.warehouseCode ?? t('erp.inventory.warehouse')}
            description={w?.warehouseLabel}
            failed={Boolean(read.error)}
            ready={Boolean(w)}
            onClose={onClose}
        >
            {w && (
                <>
                    <StatusBadge variant={WAREHOUSE_STATUS_TONE[w.status]}>{t(`erp.inventory.warehouseStatus.${w.status}`)}</StatusBadge>
                    {w.status === 'FROZEN' && (
                        <InlineNotice variant="warning" id="erp-inventory-frozen" title={w.freezeCode ? t(`erp.inventory.freezeCode.${w.freezeCode}`) : undefined}>
                            {t('erp.inventory.frozenBy', { who: memberName(w.frozenByUserId) ?? t('erp.inventory.formerMember'), at: w.frozenAt ? formatDateTime(w.frozenAt) : '—' })}
                            {access.approve && w.frozenByUserId === access.userId && <> {t('erp.inventory.freezeSecondPerson')}</>}
                        </InlineNotice>
                    )}
                    <Facts
                        id="erp-inventory-warehouse-facts"
                        rows={[
                            [t('erp.inventory.stockKeptBy'), writerText(t, w.stockAuthority)],
                            [t('erp.inventory.since'), w.stockAuthority ? formatDateTime(w.stockAuthority.validFrom) : null],
                            ...(w.lastUnfrozenAt && w.status !== 'FROZEN' ? ([[t('erp.inventory.lastUnfrozen'), formatDateTime(w.lastUnfrozenAt)]] as const) : []),
                        ]}
                    />
                    {offered.length > 0 && (
                        <div className="flex flex-wrap gap-compact" id="erp-inventory-warehouse-acts">
                            {offered.map((act) => (
                                <Button key={act} variant="secondary" size="sm" onClick={() => setDoing(act)} id={`erp-inventory-warehouse-${act}`}>
                                    {act === 'rename' ? t('erp.inventory.rename') : t(`erp.inventory.warehouseAct.${act}.button`)}
                                </Button>
                            ))}
                        </div>
                    )}
                    <OpeningSection warehouse={w} bins={read.data?.bins ?? []} access={access} onChanged={refresh} />
                    <SheetSection
                        id="erp-inventory-bins"
                        title={t('erp.inventory.bins')}
                        hint={t('erp.inventory.binsHint')}
                        actions={
                            access.manage && w.status !== 'ARCHIVED' ? (
                                <Button variant="secondary" size="sm" onClick={() => setDoing('bin')} id="erp-inventory-new-bin">
                                    {t('erp.inventory.binConfirm')}
                                </Button>
                            ) : undefined
                        }
                    >
                        {(read.data?.bins ?? []).length === 0 && <p className="text-sm text-content-muted">{t('erp.inventory.binsNone')}</p>}
                        <ol className="space-y-compact">
                            {(read.data?.bins ?? []).map((bin) => (
                                <BinItem key={bin.id} bin={bin} mayChange={access.manage} onChanged={() => void read.mutate()} />
                            ))}
                        </ol>
                    </SheetSection>
                    {writer === 'ERP' && w.status !== 'ARCHIVED' && <RecoverySection warehouseId={w.id} />}
                    {doing === 'rename' && <WarehouseModal warehouse={w} onClose={() => setDoing(null)} onDone={refresh} onStale={() => void read.mutate()} />}
                    {doing === 'bin' && <BinModal warehouseId={w.id} onClose={() => setDoing(null)} onDone={refresh} />}
                    {doing && doing !== 'rename' && doing !== 'bin' && (
                        <WarehouseActModal key={doing} act={doing} warehouse={w} onClose={() => setDoing(null)} onDone={refresh} onStale={() => void read.mutate()} />
                    )}
                </>
            )}
        </RecordSheet>
    );
}

/** A bin, and taking it out of use or back; one that holds stock stays in use, which the server says. */
function BinItem({ bin, mayChange, onChanged }: { bin: BinRow; mayChange: boolean; onChanged: () => void }) {
    const t = useErpT();
    const act = useErpAct('erp-bin-use', onChanged);
    async function change() {
        if (await act.send(`/erp/inventory/bins/${bin.id}`, { expectedVersion: bin.version, active: !bin.active }, 'PATCH')) onChanged();
    }
    return (
        <ShadedRow as="li" className="flex flex-wrap items-center justify-between gap-compact text-sm" data-testid="erp-inventory-bin">
            <span className="flex min-w-0 flex-wrap items-center gap-tight">
                <span className="font-mono text-content-emphasis">{bin.binCode}</span>
                {bin.binUse === 'QUARANTINE' && <StatusBadge variant="warning" size="sm">{t('erp.inventory.binUse.QUARANTINE')}</StatusBadge>}
                {!bin.active && <StatusBadge variant="neutral" size="sm">{t('erp.inventory.binRetired')}</StatusBadge>}
            </span>
            {mayChange && (
                <Button variant="ghost" size="sm" onClick={() => void change()} disabled={act.saving} aria-label={t(bin.active ? 'erp.inventory.binRetireNamed' : 'erp.inventory.binUseAgainNamed', { bin: bin.binCode })}>
                    {t(bin.active ? 'erp.inventory.binRetire' : 'erp.inventory.binUseAgain')}
                </Button>
            )}
            {act.error && <p className="w-full text-xs text-content-error" role="alert">{act.error}</p>}
        </ShadedRow>
    );
}
