'use client';

/**
 * Hooks the purchasing screens share (Inflect Business P25.3d1): their
 * translator, a member's name by id, the open record kept in the URL, and a
 * dialog's state from one opening to the next.
 */
import { useCallback, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useTenantMembers } from '@/components/ui/user-combobox';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { MEMBER_NAME_LOADING } from '../../_shared/use-erp-ui';

export type PurchasingTranslate = (key: string, values?: Record<string, unknown>) => string;

/**
 * For a read that depends on a choice in the same dialog. The shared hook
 * keeps the last answer on screen while the next is read, which here would be
 * another item's units or another order's lines under the new choice.
 */
export const READ_FRESH = { keepPreviousData: false } as const;

/** The purchasing messages, read with dynamic keys (statuses, codes, flags). */
export function usePurchasingT(): PurchasingTranslate {
    const t = useTranslations('modules.erp.purchasing');
    return t as unknown as PurchasingTranslate;
}

/** A member's name, or address, by user id; somebody no longer in the workspace reads as `fallback`, once the roster has answered. */
export function useMemberName(fallback: string): (userId: string | null) => string {
    const { tenantSlug } = useTenantContext();
    const roster = useTenantMembers(tenantSlug);
    const byId = useMemo(
        () => new Map((roster.data ?? []).map((m) => [m.id, m.name?.trim() || m.email || fallback])),
        [roster.data, fallback],
    );
    const unnamed = roster.data === undefined && !roster.error ? MEMBER_NAME_LOADING : fallback;
    return useCallback((userId: string | null) => (userId ? (byId.get(userId) ?? unnamed) : fallback), [byId, fallback, unnamed]);
}

/** The record open beside a list, kept in the URL without a navigation so a reload or a shared link opens it again. */
export function useOpenRecord(param: string, initial: string | null): [string | null, (id: string | null) => void] {
    const [openId, setOpenId] = useState<string | null>(initial);
    const open = useCallback(
        (id: string | null) => {
            setOpenId(id);
            const url = new URL(window.location.href);
            if (id) url.searchParams.set(param, id);
            else url.searchParams.delete(param);
            window.history.replaceState(window.history.state, '', url.toString());
        },
        [param],
    );
    return [openId, open];
}
