'use client';

/**
 * How a close names a person (Inflect Business P18): the reader as "you", a
 * member by name, and somebody who has left the workspace as just that. Inside
 * a sentence ("Signed by …") the reader's word has its own form, because
 * Bulgarian says "Вас" there and "Вие" on its own.
 */
import { useCallback, useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { useTenantMembers } from '@/components/ui/user-combobox';
import { useTenantContext } from '@/lib/tenant-context-provider';

export type ClosePersonName = (id: string | null, place?: 'alone' | 'by') => string;

export function useClosePeople(userId: string | null): ClosePersonName {
    const t = useTranslations('modules');
    const { tenantSlug } = useTenantContext();
    const { data } = useTenantMembers(tenantSlug);
    const names = useMemo(() => new Map((data ?? []).map((m) => [m.id, m.name || m.email])), [data]);
    return useCallback(
        (id: string | null, place: 'alone' | 'by' = 'alone'): string => {
            if (id === null) return '—';
            if (id === userId) return t(place === 'by' ? 'erp.close.byYou' : 'erp.close.you');
            // Until the members are read, nobody is said to have left.
            return names.get(id) ?? (data ? t('erp.close.someone') : '…');
        },
        [data, names, t, userId],
    );
}
