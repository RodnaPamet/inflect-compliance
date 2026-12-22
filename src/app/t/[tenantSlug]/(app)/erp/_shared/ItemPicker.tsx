'use client';

/** An item picked by its code or name, searched on the server (Inflect Business P25.2c). */
import { useMemo, useState } from 'react';
import { Combobox } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { erpPath, type StockFormItem } from '@/lib/erp/inventory-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import type { ErpPage, ItemRow } from './stock-types';
import { useErpT } from './use-erp-ui';

export function ItemPicker({ id, value, onChange, required = false }: {
    id: string;
    value: StockFormItem | null;
    onChange: (item: StockFormItem | null) => void;
    required?: boolean;
}) {
    const t = useErpT();
    const [q, setQ] = useState('');
    const read = useTenantSWR<ErpPage<ItemRow>>(erpPath('/erp/inventory/items', { status: 'ACTIVE', q: q.trim().slice(0, 100), limit: 50 }));
    const items = useMemo(() => read.data?.items ?? [], [read.data]);
    const options = useMemo(() => items.map((i) => ({ value: i.id, label: `${i.sku} · ${i.itemLabel}` })), [items]);
    return (
        <FormField label={t('erp.inventory.item')} required={required}>
            <Combobox
                id={id}
                options={options}
                selected={value ? { value: value.id, label: `${value.sku} · ${value.itemLabel}` } : null}
                setSelected={(o) => onChange(items.find((i) => i.id === o?.value) ?? null)}
                onSearchChange={setQ}
                shouldFilter={false}
                loading={read.isLoading}
                matchTriggerWidth
                placeholder={t('erp.inventory.pickItem')}
                searchPlaceholder={t('erp.inventory.searchItems')}
                buttonProps={{ className: 'w-full' }}
                caret
            />
        </FormField>
    );
}
