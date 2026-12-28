'use client';

/**
 * ERP's takeover of a warehouse's stock (Inflect Business P25.2c). One person
 * counts what is there at a moment and prepares the opening; another
 * approves it, and from that moment ERP keeps the stock. What the other
 * system had promised to orders is taken over line by line, and an approval
 * says so outright.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import type { ErpStockAccess } from '@/app-layer/usecases/erp/inventory-screens';
import { erpPath, STOCK_DECISION_TONE } from '@/lib/erp/inventory-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { Facts, SheetSection } from '../_shared/RecordSheet';
import type { ActivationDetail, ActivationRow, BinRow, ErpPage, WarehouseRow } from '../_shared/stock-types';
import { useErpT, useMemberName } from '../_shared/use-erp-ui';
import { DecisionButtons } from './DecisionButtons';
import { DecisionModal, type Decision } from './DecisionModal';
import { OpeningModal } from './OpeningModal';
import { PreparedLines } from './PreparedLines';

export function OpeningSection({ warehouse, bins, access, onChanged }: {
    warehouse: WarehouseRow;
    bins: readonly BinRow[];
    access: ErpStockAccess;
    onChanged: () => void;
}) {
    const t = useErpT();
    const read = useTenantSWR<ErpPage<ActivationRow>>(erpPath('/erp/inventory/activations', { warehouseId: warehouse.id, limit: 20 }));
    const [shown, setShown] = useState<string | null>(null);
    const [preparing, setPreparing] = useState(false);
    const rows = read.data?.items ?? [];
    const waiting = rows.find((a) => a.status === 'PREPARED');
    const mayPrepare = access.manage && warehouse.status === 'ACTIVE' && warehouse.stockAuthority?.writer !== 'ERP' && Boolean(read.data) && !waiting;
    const openId = shown ?? waiting?.id ?? null;
    if (rows.length === 0 && !mayPrepare) return null;
    return (
        <SheetSection
            id="erp-inventory-openings"
            title={t('erp.inventory.openings')}
            hint={t('erp.inventory.openingsHint')}
            actions={
                mayPrepare ? (
                    <Button variant="secondary" size="sm" onClick={() => setPreparing(true)} id="erp-inventory-prepare-opening">
                        {t('erp.inventory.openingButton')}
                    </Button>
                ) : undefined
            }
        >
            <ol className="space-y-compact">
                {rows.map((a) => (
                    <ShadedRow as="li" key={a.id} padding="none" className="space-y-compact p-default" data-testid="erp-inventory-opening">
                        <div className="flex flex-wrap items-center justify-between gap-compact text-sm">
                            <span>{t('erp.inventory.openingAt', { at: formatDateTime(a.cutoverAt) })}</span>
                            <StatusBadge variant={STOCK_DECISION_TONE[a.status]} size="sm">{t(`erp.inventory.decisionStatus.${a.status}`)}</StatusBadge>
                        </div>
                        {a.id === openId ? (
                            <OpeningDetail
                                activationId={a.id}
                                access={access}
                                onChanged={() => {
                                    void read.mutate();
                                    onChanged();
                                }}
                            />
                        ) : (
                            <Button variant="ghost" size="sm" onClick={() => setShown(a.id)} id={`erp-inventory-opening-show-${a.id}`}>
                                {t('erp.inventory.openingShow')}
                            </Button>
                        )}
                    </ShadedRow>
                ))}
            </ol>
            {preparing && (
                <OpeningModal
                    warehouse={warehouse}
                    bins={bins}
                    onClose={() => setPreparing(false)}
                    onDone={() => {
                        setPreparing(false);
                        void read.mutate();
                    }}
                    onStale={() => void read.mutate()}
                />
            )}
        </SheetSection>
    );
}

function OpeningDetail({ activationId, access, onChanged }: { activationId: string; access: ErpStockAccess; onChanged: () => void }) {
    const t = useErpT();
    const memberName = useMemberName(t('erp.inventory.formerMember'));
    const read = useTenantSWR<ActivationDetail>(`/erp/inventory/activations/${activationId}`);
    const [decision, setDecision] = useState<Decision | null>(null);
    const [taken, setTaken] = useState(false);
    const a = read.data;
    if (!a) return <p className="text-sm text-content-muted">{t(read.error ? 'erp.inventory.loadFailed' : 'erp.inventory.loading')}</p>;
    const held = a.lines.filter((l) => l.externalReserved && l.externalReserved !== '0').map((l) => l.lineNo);
    const asksHeld = decision === 'APPROVE' && held.length > 0;
    return (
        <div className="space-y-default">
            <Facts
                rows={[
                    [t('erp.inventory.preparedBy'), memberName(a.preparedByUserId)],
                    [t('erp.inventory.preparedAt'), formatDateTime(a.preparedAt)],
                    ...(a.externalOutstandingRef ? ([[t('erp.inventory.outstandingRef'), a.externalOutstandingRef]] as const) : []),
                    ...(a.decidedAt ? ([[t('erp.inventory.decidedBy'), memberName(a.decidedByUserId)], [t('erp.inventory.decidedAt'), formatDateTime(a.decidedAt)]] as const) : []),
                ]}
            />
            {a.emptyOpening ? <p className="text-sm text-content-muted">{t('erp.inventory.openingEmpty')}</p> : <PreparedLines warehouseId={a.warehouseId} lines={a.lines} />}
            {a.status === 'PREPARED' && !a.can.approve && <p className="text-sm text-content-muted">{t('erp.inventory.secondPersonRule')}</p>}
            <DecisionButtons id="erp-inventory-opening" can={a.can} writesActive={access.writesActive} onDecide={(next) => { setTaken(false); setDecision(next); }} />
            {decision && (
                <DecisionModal
                    key={decision}
                    kind="activation"
                    path={`/erp/inventory/activations/${a.id}/decision`}
                    decision={decision}
                    contentHash={a.contentHash}
                    rest={asksHeld ? { acknowledgedLines: held } : undefined}
                    disabled={asksHeld && !taken}
                    onClose={() => setDecision(null)}
                    onStale={() => void read.mutate()}
                    onDone={() => {
                        setDecision(null);
                        void read.mutate();
                        onChanged();
                    }}
                >
                    {asksHeld && (
                        <label className="flex items-start gap-compact text-sm" htmlFor="erp-inventory-acknowledge">
                            <Checkbox id="erp-inventory-acknowledge" checked={taken} onCheckedChange={(v) => setTaken(v === true)} />
                            <span>{t('erp.inventory.acknowledge', { count: held.length, lines: held.join(', ') })}</span>
                        </label>
                    )}
                </DecisionModal>
            )}
        </div>
    );
}
