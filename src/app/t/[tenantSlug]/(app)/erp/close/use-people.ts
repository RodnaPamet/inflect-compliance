'use client';

/**
 * How a close names a person (Inflect Business P18): the reader as "you", a
 * member by name, and somebody who has left the workspace as just that.
 */
import { useCallback, useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { useTenantMembers } from '@/components/ui/user-combobox';
import { useTenantContext } from '@/lib/tenant-context-provider';

export function useClosePeople(userId: string | null) {
    const t = useTranslations('modules');
    const { tenantSlug } = useTenantContext();
    const { data } = useTenantMembers(tenantSlug);
    const names = useMemo(() => new Map((data ?? []).map((m) => [m.id, m.name || m.email])), [data]);
    return useCallback(
        (id: string | null): string => {
            if (id === null) return '—';
            if (id === userId) return t('erp.close.you');
            return names.get(id) ?? t('erp.close.someone');
        },
        [names, t, userId],
    );
}
