'use client';

/**
 * Client hooks the CRM screens share (Inflect Business P03.2b): the module's
 * translator, a member's display name by id, and a tenant link builder.
 */
import { useCallback, useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { useTenantMembers } from '@/components/ui/user-combobox';
import { useTenantContext, useTenantHref } from '@/lib/tenant-context-provider';

export type CrmTranslate = (key: string, values?: Record<string, unknown>) => string;

/** `modules` messages, read with dynamic keys (statuses, kinds, reasons). */
export function useCrmT(): CrmTranslate {
    const t = useTranslations('modules');
    return t as unknown as CrmTranslate;
}

/** A workspace page path: `/t/<slug>/<path>` (the shared tenant link builder). */
export function useCrmHref(): (path: string) => string {
    const tenantHref = useTenantHref();
    return useCallback((path: string) => tenantHref(path.startsWith('/') ? path : `/${path}`), [tenantHref]);
}

/**
 * A member's name (or address) by user id, from the workspace's assignable
 * roster. An id the roster does not hold reads as `fallback`, never as the id.
 */
export function useMemberName(fallback: string): (userId: string | null) => string | null {
    const { tenantSlug } = useTenantContext();
    const roster = useTenantMembers(tenantSlug);
    const byId = useMemo(() => {
        const map = new Map<string, string>();
        for (const m of roster.data ?? []) map.set(m.id, m.name?.trim() || m.email || fallback);
        return map;
    }, [roster.data, fallback]);
    return useCallback((userId: string | null) => (userId ? byId.get(userId) ?? fallback : null), [byId, fallback]);
}
