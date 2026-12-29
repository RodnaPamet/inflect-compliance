'use client';

/**
 * Pick another PM work item by its key or title (Islestone module A3;
 * Islestone's `WorkItemPicker.tsx`, same licensor): the list route's own `q`,
 * twenty at a time, never the loaded rows.
 */
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';

import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import type { WorkItemPage } from '@/lib/pm/work-items/types';

import { listQueryString } from './data/list-filters';
import { fieldProps, type PickerField } from './picker-field';

export function WorkItemPicker({
    excludeId,
    projectId,
    value,
    onChange,
    ...field
}: PickerField & {
    excludeId?: string;
    /** Only this project's items (a failed check's, A33c). */
    projectId?: string;
    value: { id: string; label: string } | null;
    onChange: (item: { id: string; label: string } | null) => void;
}) {
    const t = useTranslations('modules.pm.workItems');
    const [search, setSearch] = useState('');
    const { data, isLoading } = useTenantSWR<WorkItemPage>(`/pm/work-items?${listQueryString({ q: search, ...(projectId ? { projectId } : {}) }, { limit: '20' })}`);
    const options = useMemo<ComboboxOption[] | undefined>(() => data?.items.filter((i) => i.id !== excludeId).map((i) => ({ value: i.id, label: `${i.key} ${i.title}` })), [data, excludeId]);
    return (
        <Combobox
            {...fieldProps(field)}
            selected={value ? { value: value.id, label: value.label } : null}
            setSelected={(o) => onChange(o ? { id: o.value, label: String(o.label) } : null)}
            options={isLoading && !data ? undefined : options}
            onSearchChange={setSearch}
            shouldFilter={false}
            placeholder={t('detail.pickWorkItem')}
            searchPlaceholder={t('detail.searchWorkItems')}
            caret
        />
    );
}
