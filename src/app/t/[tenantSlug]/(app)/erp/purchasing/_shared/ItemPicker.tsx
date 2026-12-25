'use client';

/**
 * Choose an item by its code or name (Inflect Business P25.3d1). The stock
 * item list is searched on the server as the person types, so a catalogue of
 * any size is reachable; an archived item is not offered.
 */
import { useEffect, useMemo, useState } from 'react';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import type { PassedFieldProps } from './Picker';
import { usePurchasingT } from './use-purchasing-ui';

export interface PickedItem {
    id: string;
    sku: string;
    itemLabel: string;
    unit: { id: string; unitCode: string };
}

const SEARCH_DELAY_MS = 250;

export function ItemPicker({
    id,
    selected,
    onSelect,
    ...field
}: PassedFieldProps & {
    id: string;
    selected: { id: string; label: string } | null;
    onSelect: (item: PickedItem) => void;
}) {
    const t = usePurchasingT();
    const [open, setOpen] = useState(false);
    const [typed, setTyped] = useState('');
    const [term, setTerm] = useState('');

    useEffect(() => {
        const timer = setTimeout(() => setTerm(typed.trim()), SEARCH_DELAY_MS);
        return () => clearTimeout(timer);
    }, [typed]);

    const query = new URLSearchParams({ status: 'ACTIVE', limit: '50' });
    if (term) query.set('q', term);
    const read = useTenantSWR<{ items: PickedItem[] }>(open ? `/erp/inventory/items?${query.toString()}` : null);
    const options = useMemo<ComboboxOption<PickedItem>[]>(
        () => (read.data?.items ?? []).map((i) => ({ value: i.id, label: `${i.sku} · ${i.itemLabel}`, meta: i })),
        [read.data],
    );

    return (
        <Combobox<false, PickedItem>
            {...field}
            id={id}
            options={read.data || read.error ? options : undefined}
            selected={selected ? { value: selected.id, label: selected.label } : null}
            setSelected={(o) => {
                if (o?.meta) onSelect(o.meta);
            }}
            open={open}
            onOpenChange={setOpen}
            onSearchChange={setTyped}
            shouldFilter={false}
            placeholder={t('common.chooseItem')}
            searchPlaceholder={t('common.searchItems')}
            emptyState={read.error ? t('common.itemsFailed') : t('common.noItemFound')}
            matchTriggerWidth
            buttonProps={{ className: 'w-full' }}
            caret
        />
    );
}
