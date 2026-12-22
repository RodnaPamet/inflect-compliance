'use client';

/** Add a warehouse, or give one another name (Inflect Business P25.2c). A new one's stock is kept by the other system until ERP takes it over. */
import { useState } from 'react';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { ActModal } from '../_shared/ActModal';
import type { WarehouseRow } from '../_shared/stock-types';
import { useErpAct, useErpT } from '../_shared/use-erp-ui';

export function WarehouseModal({ warehouse, onClose, onDone, onStale }: {
    /** The warehouse that is renamed; absent for a new one. */
    warehouse?: Pick<WarehouseRow, 'id' | 'warehouseCode' | 'warehouseLabel' | 'version'>;
    onClose: () => void;
    onDone: (warehouseId: string) => void;
    onStale?: () => void;
}) {
    const t = useErpT();
    const act = useErpAct('erp-warehouse', onStale);
    const [code, setCode] = useState('');
    const [label, setLabel] = useState(warehouse?.warehouseLabel ?? '');
    const [system, setSystem] = useState('');
    const words = warehouse ? 'rename' : 'add';
    async function save() {
        if ((!warehouse && !code.trim()) || !label.trim()) return act.setError(t('erp.inventory.need.warehouseNames'));
        const answer = warehouse
            ? await act.send<Pick<WarehouseRow, 'id'>>(`/erp/inventory/warehouses/${warehouse.id}`, { expectedVersion: warehouse.version, warehouseLabel: label.trim() }, 'PATCH')
            : await act.send<Pick<WarehouseRow, 'id'>>('/erp/inventory/warehouses', {
                  warehouseCode: code.trim(), warehouseLabel: label.trim(), ...(system.trim() ? { externalSystem: system.trim() } : {}),
              });
        if (answer) onDone(answer.id);
    }
    return (
        <ActModal
            id="erp-inventory-warehouse-form"
            title={t(`erp.inventory.warehouseForm.${words}.title`)}
            description={t(`erp.inventory.warehouseForm.${words}.desc`)}
            confirm={t(`erp.inventory.warehouseForm.${words}.confirm`)}
            act={act}
            onConfirm={() => void save()}
            onClose={onClose}
        >
            {!warehouse && (
                <FormField label={t('erp.inventory.warehouseCode')} description={t('erp.inventory.codeHint')} required>
                    <Input id="erp-inventory-warehouse-code" value={code} onChange={(e) => setCode(e.target.value)} maxLength={20} autoComplete="off" />
                </FormField>
            )}
            <FormField label={t('erp.inventory.warehouseLabel')} required>
                <Input id="erp-inventory-warehouse-label" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={120} autoComplete="off" />
            </FormField>
            {!warehouse && (
                <FormField label={t('erp.inventory.externalSystem')} description={t('erp.inventory.externalSystemHint')}>
                    <Input id="erp-inventory-warehouse-system" value={system} onChange={(e) => setSystem(e.target.value)} maxLength={80} autoComplete="off" />
                </FormField>
            )}
        </ActModal>
    );
}
