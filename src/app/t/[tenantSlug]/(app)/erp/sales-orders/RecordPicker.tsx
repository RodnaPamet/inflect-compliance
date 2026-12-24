'use client';

/**
 * Choose one record by typing part of its name or code (Inflect Business
 * P25.3d2). The server searches, so a workspace with more records than one
 * page is still searched whole; what was chosen keeps the name it was chosen
 * by when the search moves on.
 */
import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import type { Picked } from './sales-orders-ui';

/** Typing pauses this long before the server is asked. */
const SEARCH_PAUSE_MS = 250;

export function RecordPicker<T>({
    id,
    pathFor,
    optionOf,
    selected,
    onSelect,
    placeholder,
    searchPlaceholder,
}: {
    id: string;
    pathFor: (term: string) => string;
    optionOf: (record: T) => Picked;
    selected: Picked | null;
    onSelect: (next: Picked | null) => void;
    placeholder: string;
    searchPlaceholder: string;
}) {
    const t = useTranslations('modules');
    const [typed, setTyped] = useState('');
    const [term, setTerm] = useState('');
    useEffect(() => {
        const timer = setTimeout(() => setTerm(typed), SEARCH_PAUSE_MS);
        return () => clearTimeout(timer);
    }, [typed]);
    const read = useTenantSWR<{ items: T[] }>(pathFor(term));
    const options: ComboboxOption[] | undefined = useMemo(() => read.data?.items.map(optionOf), [read.data, optionOf]);
    return (
        <>
            <Combobox
                id={id}
                options={read.error ? [] : options}
                selected={selected}
                setSelected={(o) => onSelect(o ? { value: o.value, label: String(o.label) } : null)}
                shouldFilter={false}
                onSearchChange={setTyped}
                placeholder={placeholder}
                searchPlaceholder={searchPlaceholder}
                matchTriggerWidth
                buttonProps={{ className: 'w-full' }}
                caret
            />
            {read.error && (
                <p className="text-xs text-content-error" role="alert">
                    {t('erp.salesOrders.loadFailed')}
                </p>
            )}
        </>
    );
}
