'use client';

/**
 * Putting a warehouse in the company's books (Inflect Business P26). It is
 * for good, so the dialog says so and the button waits until the person has
 * said they know.
 */
import { useState } from 'react';
import { Checkbox } from '@/components/ui/checkbox';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Label } from '@/components/ui/label';
import { costingBase, type CostingSetupWire } from '@/lib/erp/costing/value-ui';
import { ChoiceField } from '../assets/fields';
import { useErpT } from '../_shared/use-erp-ui';
import { useValueSend } from './use-value-send';
import { ValueFormModal } from './ValueFormModal';

export function AssignWarehouseModal({ bookId, bookName, free, onClose, onDone }: {
    bookId: string;
    bookName: string;
    free: CostingSetupWire['freeWarehouses'];
    onClose: () => void;
    onDone: (warehouseCode: string) => void;
}) {
    const t = useErpT();
    const [warehouseId, setWarehouseId] = useState('');
    const [known, setKnown] = useState(false);
    const { saving, error, send } = useValueSend(onClose);
    async function save() {
        const done = await send<{ warehouseCode: string }>(`${costingBase(bookId)}/warehouses`, { warehouseId });
        if (done) onDone(done.warehouseCode);
    }
    return (
        <ValueFormModal
            id="erp-cost-warehouse"
            title={t('erp.stockValue.setup.warehouse.title')}
            description={t('erp.stockValue.setup.warehouse.description', { book: bookName })}
            confirmLabel={t('erp.stockValue.setup.warehouse.confirm')}
            disabled={warehouseId === '' || !known}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void save()}
        >
            <ChoiceField
                id="erp-cost-warehouse-pick"
                label={t('erp.stockValue.col.warehouse')}
                value={warehouseId}
                onChange={setWarehouseId}
                options={free.map((w) => ({ value: w.id, label: `${w.warehouseCode} · ${w.warehouseLabel}` }))}
                search
            />
            <InlineNotice variant="warning" id="erp-cost-warehouse-final">{t('erp.stockValue.setup.warehouse.final')}</InlineNotice>
            <div className="flex items-start gap-compact">
                <Checkbox id="erp-cost-warehouse-known" size="sm" checked={known} onCheckedChange={(on) => setKnown(on === true)} />
                <Label htmlFor="erp-cost-warehouse-known">{t('erp.stockValue.setup.warehouse.known')}</Label>
            </div>
        </ValueFormModal>
    );
}
