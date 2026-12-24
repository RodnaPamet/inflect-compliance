'use client';

/** Say what became of missing units, and the bin the act names (Inflect Business P25.2c). */
import { useMemo, useState } from 'react';
import type { StockExceptionResolution } from '@/lib/erp/stock-transfers';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { ActModal } from '../_shared/ActModal';
import { SelectField } from '../_shared/SelectField';
import type { ExceptionRow, WarehouseDetail } from '../_shared/stock-types';
import { useErpAct, useErpT } from '../_shared/use-erp-ui';

export function ResolveExceptionModal({ exception, outcomes, onClose, onDone, onStale }: {
    exception: ExceptionRow;
    outcomes: readonly StockExceptionResolution[];
    onClose: () => void;
    onDone: () => void;
    onStale: () => void;
}) {
    const t = useErpT();
    const act = useErpAct('stock-resolve', onStale);
    const [outcome, setOutcome] = useState<string>(outcomes[0] ?? '');
    const [bin, setBin] = useState<{ warehouseId: string; id: string } | null>(null);
    // Units that never left go back where they were sent from; otherwise they are the destination's.
    const back = outcome === 'RETURNED_TO_SOURCE';
    const warehouseId = back ? exception.fromWarehouseId : exception.warehouseId;
    const warehouse = useTenantSWR<WarehouseDetail>(`/erp/inventory/warehouses/${warehouseId}`, { keepPreviousData: false });
    const bins = useMemo(
        () =>
            (warehouse.data?.bins ?? [])
                .filter((b) => b.active)
                .map((b) => ({ value: b.id, label: b.binUse === 'QUARANTINE' ? t('erp.inventory.binQuarantine', { bin: b.binCode }) : b.binCode })),
        [warehouse.data, t],
    );
    const binId = bin?.warehouseId === warehouseId ? bin.id : '';
    async function resolve() {
        if (!binId) return act.setError(t('erp.inventory.need.bin'));
        const answer = await act.send(`/erp/inventory/exceptions/${exception.id}/resolution`, { commandId: act.commandId, outcome, binId });
        if (answer) onDone();
    }
    return (
        <ActModal
            id="erp-inventory-resolution"
            title={t('erp.inventory.resolveTitle')}
            description={t('erp.inventory.exceptionOn', { quantity: exception.quantity, unit: exception.unitCode, item: exception.itemSku })}
            confirm={t('erp.inventory.resolveConfirm')}
            act={act}
            onConfirm={() => void resolve()}
            onClose={onClose}
        >
            <SelectField
                id="erp-inventory-outcome"
                label={t('erp.inventory.outcomeLabel')}
                options={outcomes.map((o) => ({ value: o, label: t(`erp.inventory.outcome.${o}`) }))}
                value={outcome}
                onChange={setOutcome}
                hint={outcome ? t(`erp.inventory.outcomeHint.${outcome}`) : undefined}
                required
            />
            <SelectField
                id="erp-inventory-outcome-bin"
                label={t('erp.inventory.binIn', { warehouse: back ? exception.fromWarehouseCode : exception.warehouseCode })}
                options={bins}
                value={binId}
                onChange={(id) => setBin({ warehouseId, id })}
                required
                search
            />
        </ActModal>
    );
}
