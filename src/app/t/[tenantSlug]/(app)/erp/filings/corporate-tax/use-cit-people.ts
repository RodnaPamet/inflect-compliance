'use client';

/** How the page names who stated something (Inflect Business P19): the reader as "you", a member by name, anybody else as a former member. */
import { useCallback, useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { useTenantMembers } from '@/components/ui/user-combobox';

export function useCitPeople(tenantSlug: string, userId: string): (id: string | null) => string {
    const t = useTranslations('modules.erp.corporateTax');
    const { data } = useTenantMembers(tenantSlug);
    const names = useMemo(() => new Map((data ?? []).map((m) => [m.id, m.name || m.email])), [data]);
    return useCallback(
        (id: string | null): string => {
            if (id === null) return '—';
            if (id === userId) return t('people.you');
            // Until the members are read, nobody is called a former one.
            return names.get(id) ?? (data ? t('people.someone') : '…');
        },
        [data, names, t, userId],
    );
}
