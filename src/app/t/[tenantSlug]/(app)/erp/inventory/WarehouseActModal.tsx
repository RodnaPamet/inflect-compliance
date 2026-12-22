'use client';

/**
 * The acts on a whole warehouse (Inflect Business P25.2c): freeze it, lift a
 * freeze, give its stock back to another system, archive it or bring it
 * back. Each says what follows from it before it is done, and names the
 * version on screen.
 */
import { useState } from 'react';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { ERP_WAREHOUSE_FREEZE_CODES } from '@/lib/erp/stock-transfers';
import { ActModal } from '../_shared/ActModal';
import { SelectField } from '../_shared/SelectField';
import type { WarehouseRow } from '../_shared/stock-types';
import { useErpAct, useErpT } from '../_shared/use-erp-ui';

export type WarehouseAct = 'freeze' | 'unfreeze' | 'handBack' | 'archive' | 'restore';

export function WarehouseActModal({ act: kind, warehouse, onClose, onDone, onStale }: {
    act: WarehouseAct;
    warehouse: WarehouseRow;
    onClose: () => void;
    onDone: () => void;
    onStale: () => void;
}) {
    const t = useErpT();
    const act = useErpAct('erp-warehouse-act', onStale);
    const [freezeCode, setFreezeCode] = useState('');
    const [system, setSystem] = useState('');
    const base = `/erp/inventory/warehouses/${warehouse.id}`;
    const expectedVersion = warehouse.version;
    async function run() {
        if (kind === 'freeze' && !freezeCode) return act.setError(t('erp.inventory.need.reason'));
        const answer =
            kind === 'freeze' ? await act.send(`${base}/freeze`, { expectedVersion, freezeCode })
            : kind === 'unfreeze' ? await act.send(`${base}/unfreeze`, { expectedVersion })
            : kind === 'handBack' ? await act.send(`${base}/hand-back`, { authorityId: warehouse.stockAuthority?.id, ...(system.trim() ? { externalSystem: system.trim() } : {}) })
            : await act.send(base, { expectedVersion, status: kind === 'archive' ? 'ARCHIVED' : 'ACTIVE' }, 'PATCH');
        if (answer) onDone();
    }
    return (
        <ActModal
            id="erp-inventory-warehouse-act"
            title={t(`erp.inventory.warehouseAct.${kind}.title`, { warehouse: warehouse.warehouseCode })}
            description={t(`erp.inventory.warehouseAct.${kind}.desc`)}
            confirm={t(`erp.inventory.warehouseAct.${kind}.confirm`)}
            act={act}
            onConfirm={() => void run()}
            onClose={onClose}
        >
            {kind === 'freeze' && (
                <SelectField
                    id="erp-inventory-freeze-code"
                    label={t('erp.inventory.reason')}
                    options={ERP_WAREHOUSE_FREEZE_CODES.map((c) => ({ value: c, label: t(`erp.inventory.freezeCode.${c}`) }))}
                    value={freezeCode}
                    onChange={setFreezeCode}
                    required
                />
            )}
            {kind === 'handBack' && (
                <FormField label={t('erp.inventory.externalSystem')} description={t('erp.inventory.handBackSystemHint')}>
                    <Input id="erp-inventory-hand-back-system" value={system} onChange={(e) => setSystem(e.target.value)} maxLength={80} autoComplete="off" />
                </FormField>
            )}
        </ActModal>
    );
}
