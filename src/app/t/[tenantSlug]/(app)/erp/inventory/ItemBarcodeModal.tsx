'use client';

/** Give an item a barcode (Inflect Business P25.2c), for one of its units: a scanner may type it into the field. */
import { useState } from 'react';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { parseBarcode } from '@/lib/erp/barcode';
import { ActModal } from '../_shared/ActModal';
import { SelectField } from '../_shared/SelectField';
import type { ItemRow } from '../_shared/stock-types';
import { useErpAct, useErpT } from '../_shared/use-erp-ui';

export function ItemBarcodeModal({ item, units, onClose, onDone }: {
    item: ItemRow;
    units: readonly { id: string; unitCode: string }[];
    onClose: () => void;
    onDone: () => void;
}) {
    const t = useErpT();
    const act = useErpAct('erp-item-barcode');
    const [barcode, setBarcode] = useState('');
    const [unitId, setUnitId] = useState(item.unit.id);
    async function save() {
        const parsed = parseBarcode(barcode);
        if (!parsed.ok) return act.setError(t(parsed.failure === 'CHECK_DIGIT' ? 'erp.inventory.need.barcodeDigit' : 'erp.inventory.need.barcode'));
        if (await act.send(`/erp/inventory/items/${item.id}/barcodes`, { barcode: barcode.trim(), unitId })) onDone();
    }
    return (
        <ActModal id="erp-inventory-barcode-form" title={t('erp.inventory.barcodeTitle', { item: item.sku })} description={t('erp.inventory.barcodeDesc')} confirm={t('erp.inventory.barcodeConfirm')} act={act} onConfirm={() => void save()} onClose={onClose}>
            <FormField label={t('erp.inventory.barcode')} required>
                <Input id="erp-inventory-barcode-code" value={barcode} onChange={(e) => setBarcode(e.target.value)} maxLength={80} autoComplete="off" />
            </FormField>
            <SelectField
                id="erp-inventory-barcode-unit"
                label={t('erp.inventory.unit')}
                hint={t('erp.inventory.barcodeUnitHint')}
                options={[item.unit, ...units].map((u) => ({ value: u.id, label: u.unitCode }))}
                value={unitId}
                onChange={(v) => setUnitId(v || item.unit.id)}
                required
            />
        </ActModal>
    );
}
