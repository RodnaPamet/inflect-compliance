'use client';

/**
 * Pick a PM page by its title, in any tree the reader may read (Islestone
 * module A26c; Islestone's "Link to page" and "Link a page", sub-phase 4.1c,
 * same licensor): the search route's own answer, never the loaded rows.
 */
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';

import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { PAGE_SEARCH_MIN } from '@/lib/pm/pages/types';

import { usePageSearch } from './use-pages';

export function PagePicker({ id, value, onChange, label, placeholder }: { id?: string; value: { id: string; label: string } | null; onChange: (page: { id: string; label: string } | null) => void; label: string; placeholder?: string }) {
    const tPick = useTranslations('modules.pm.pages.picker');
    const [search, setSearch] = useState('');
    const { data, isLoading } = usePageSearch(search, null);
    const options = useMemo<ComboboxOption[]>(() => (data?.pages ?? []).map((p) => ({ value: p.id, label: p.title })), [data]);
    const short = search.trim().length < PAGE_SEARCH_MIN;
    return (
        <Combobox
            id={id}
            selected={value ? { value: value.id, label: value.label } : null}
            setSelected={(o) => onChange(o ? { id: o.value, label: String(o.label) } : null)}
            options={!short && isLoading ? undefined : options}
            emptyState={short ? tPick('type') : tPick('none')}
            onSearchChange={setSearch}
            shouldFilter={false}
            placeholder={placeholder ?? tPick('placeholder')}
            searchPlaceholder={tPick('search')}
            caret
            buttonProps={{ 'aria-label': label }}
        />
    );
}
