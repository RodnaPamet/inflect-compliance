'use client';

/**
 * Putting items in a cost class (Inflect Business P26), picked one after the
 * other. An item is in one class at most, and one whose stock was already
 * valued stays where it is: the server says so.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { ShadedRow } from '@/components/ui/shaded-row';
import { costClassPath, type CostClassRow } from '@/lib/erp/costing/value-ui';
import type { StockFormItem } from '@/lib/erp/inventory-ui';
import { ItemPicker } from '../_shared/ItemPicker';
import { useErpT } from '../_shared/use-erp-ui';
import { useValueSend } from './use-value-send';
import { ValueFormModal } from './ValueFormModal';

export function ClassItemsModal({ row, onClose, onDone }: { row: CostClassRow; onClose: () => void; onDone: (count: number) => void }) {
    const t = useErpT();
    const [items, setItems] = useState<readonly StockFormItem[]>([]);
    const { saving, error, send } = useValueSend(onClose);
    async function save() {
        const done = await send<{ added: number; moved: number }>(`${costClassPath(row.id)}/items`, { itemIds: items.map((i) => i.id) });
        if (done) onDone(done.added + done.moved);
    }
    return (
        <ValueFormModal
            id="erp-cost-class-items"
            title={t('erp.stockValue.setup.items.title', { label: row.label })}
            description={t('erp.stockValue.setup.items.description')}
            confirmLabel={t('erp.stockValue.setup.items.confirm')}
            disabled={items.length === 0}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void save()}
        >
            <ItemPicker id="erp-cost-class-item" value={null} onChange={(i) => { if (i) setItems((all) => (all.some((x) => x.id === i.id) || all.length >= 500 ? all : [...all, i])); }} />
            <ul className="space-y-tight" id="erp-cost-class-items-chosen">
                {items.map((i) => (
                    <ShadedRow as="li" key={i.id} className="flex flex-wrap items-center justify-between gap-compact text-sm">
                        <span className="min-w-0 break-words">{i.sku} · {i.itemLabel}</span>
                        <Button variant="ghost" size="sm" onClick={() => setItems((all) => all.filter((x) => x.id !== i.id))}>{t('erp.stockValue.setup.items.takeOut')}</Button>
                    </ShadedRow>
                ))}
            </ul>
        </ValueFormModal>
    );
}
