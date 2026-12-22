'use client';

/** Count an item in one more unit (Inflect Business P25.2c): so many of its own unit in one of the other. */
import { useState } from 'react';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { reduceRatio } from '@/lib/erp/quantity';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { ActModal } from '../_shared/ActModal';
import { SelectField } from '../_shared/SelectField';
import type { ItemRow } from '../_shared/stock-types';
import { useErpAct, useErpT } from '../_shared/use-erp-ui';

interface UnitRow {
    id: string;
    unitCode: string;
    unitLabel: string;
    active: boolean;
}

export function ItemUnitModal({ item, onClose, onDone }: { item: ItemRow; onClose: () => void; onDone: () => void }) {
    const t = useErpT();
    const act = useErpAct('erp-item-unit');
    const units = useTenantSWR<{ items: UnitRow[] }>('/erp/units');
    const [unitId, setUnitId] = useState('');
    const [amount, setAmount] = useState('');
    const [count, setCount] = useState('1');
    const options = (units.data?.items ?? []).filter((u) => u.active && u.id !== item.unit.id).map((u) => ({ value: u.id, label: `${u.unitCode} · ${u.unitLabel}` }));
    const unitCode = units.data?.items.find((u) => u.id === unitId)?.unitCode ?? t('erp.inventory.unit');
    async function save() {
        if (!unitId) return act.setError(t('erp.inventory.need.unit'));
        const whole = (text: string) => (/^\d{1,7}$/.test(text.trim()) ? Number(text.trim()) : 0);
        const ratio = reduceRatio(whole(amount), whole(count));
        if (!ratio) return act.setError(t('erp.inventory.need.ratio'));
        if (await act.send(`/erp/inventory/items/${item.id}/conversions`, { unitId, ...ratio })) onDone();
    }
    return (
        <ActModal id="erp-inventory-unit-form" title={t('erp.inventory.unitTitle', { item: item.sku })} description={t('erp.inventory.unitDesc', { unit: item.unit.unitCode })} confirm={t('erp.inventory.unitConfirm')} act={act} onConfirm={() => void save()} onClose={onClose}>
            <SelectField id="erp-inventory-unit-unit" label={t('erp.inventory.unit')} options={options} value={unitId} onChange={setUnitId} required search />
            <div className="grid grid-cols-1 gap-compact sm:grid-cols-2">
                <FormField label={t('erp.inventory.unitCount', { unit: unitCode })} required>
                    <Input id="erp-inventory-unit-count" inputMode="numeric" autoComplete="off" value={count} onChange={(e) => setCount(e.target.value)} maxLength={7} />
                </FormField>
                <FormField label={t('erp.inventory.unitAmount', { unit: item.unit.unitCode })} required>
                    <Input id="erp-inventory-unit-amount" inputMode="numeric" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} maxLength={7} />
                </FormField>
            </div>
        </ActModal>
    );
}
