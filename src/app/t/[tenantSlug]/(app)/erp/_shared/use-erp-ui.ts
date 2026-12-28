'use client';

/**
 * Client hooks the stock screens share (Inflect Business P25.2c): the
 * module's translator, a member's name by id, one act with its command id,
 * and the names of the items a prepared document lists by id.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useTenantMembers } from '@/components/ui/user-combobox';
import { apiGet } from '@/lib/api-client';
import { erpPath, INVENTORY_OPTIONS_LIMIT, stockRefusalKey } from '@/lib/erp/inventory-ui';
import { newErpCommandId } from '@/lib/erp/ledger-ui';
import { erpSend, type ErpSendResult } from '@/lib/erp/send-ui';
import { useTenantApiUrl, useTenantContext } from '@/lib/tenant-context-provider';
import type { ErpPage, ItemRow } from './stock-types';

export type ErpTranslate = (key: string, values?: Record<string, unknown>) => string;

/** `modules` messages, read with dynamic keys (statuses, kinds, reasons). */
export function useErpT(): ErpTranslate {
    const t = useTranslations('modules');
    return t as unknown as ErpTranslate;
}

/** What a name reads as while the roster is on its way: nobody is called a former member before it has answered. */
export const MEMBER_NAME_LOADING = '…';

/** A member's name by user id; one the roster does not hold reads as `fallback`, never as the id. */
export function useMemberName(fallback: string): (userId: string | null) => string | null {
    const { tenantSlug } = useTenantContext();
    const roster = useTenantMembers(tenantSlug);
    const byId = useMemo(() => new Map((roster.data ?? []).map((m) => [m.id, m.name?.trim() || m.email || fallback])), [roster.data, fallback]);
    const unnamed = roster.data === undefined && !roster.error ? MEMBER_NAME_LOADING : fallback;
    return useCallback((userId: string | null) => (userId ? byId.get(userId) ?? unnamed : null), [byId, unnamed]);
}

/** What a refusal says: the screens' own sentence for the ones a clerk meets, else the server's. */
export function refusalText(t: ErpTranslate, refusal: Extract<ErpSendResult<unknown>, { ok: false }>): string {
    const key = stockRefusalKey(refusal.reason);
    if (!key) return refusal.message;
    const sku = refusal.details?.itemSku;
    return t(key, { item: typeof sku === 'string' ? sku : t('erp.stockRefusal.thisItem') });
}

export interface ErpAct {
    /** The command this opening sends; the same one when it is sent again. */
    commandId: string;
    saving: boolean;
    error: string | null;
    setError: (message: string | null) => void;
    /** Send the change; null when it was refused, the reason being in `error`. */
    send: <T>(path: string, body: unknown, method?: 'POST' | 'PUT' | 'PATCH') => Promise<T | null>;
}

/**
 * One act of one opening of a form. Its command id is made once and kept
 * across retries, so an answer that was lost replays the first one. A
 * refusal keeps what was typed; one that says the record moved also asks
 * `onStale` to read it again, and the person acts again.
 */
export function useErpAct(prefix: string, onStale?: () => void): ErpAct {
    const t = useErpT();
    const apiUrl = useTenantApiUrl();
    const [commandId] = useState(() => newErpCommandId(prefix));
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    async function send<T>(path: string, body: unknown, method: 'POST' | 'PUT' | 'PATCH' = 'POST'): Promise<T | null> {
        setSaving(true);
        setError(null);
        const result = await erpSend<T>(apiUrl(path), body, t('erp.stockRefusal.unanswered'), method);
        setSaving(false);
        if (result.ok) return result.body;
        setError(refusalText(t, result));
        if (result.status === 409) onStale?.();
        return null;
    }
    return { commandId, saving, error, setError, send };
}

/** The items a document names by id only, read once each; an unread one is simply absent. */
export function useItemNames(ids: readonly string[]): ReadonlyMap<string, ItemRow> {
    const apiUrl = useTenantApiUrl();
    const wanted = useMemo(() => [...new Set(ids)].sort().join(','), [ids]);
    const [names, setNames] = useState<ReadonlyMap<string, ItemRow>>(new Map());
    useEffect(() => {
        if (!wanted) return;
        let current = true;
        const all = wanted.split(',');
        const parts: string[][] = [];
        for (let i = 0; i < all.length; i += INVENTORY_OPTIONS_LIMIT) parts.push(all.slice(i, i + INVENTORY_OPTIONS_LIMIT));
        Promise.all(parts.map((part) => apiGet<ErpPage<ItemRow>>(apiUrl(erpPath('/erp/inventory/items', { ids: part.join(','), limit: INVENTORY_OPTIONS_LIMIT })))))
            .then((pages) => {
                if (current) setNames(new Map(pages.flatMap((p) => p.items).map((i) => [i.id, i])));
            })
            .catch(() => undefined);
        return () => {
            current = false;
        };
    }, [wanted, apiUrl]);
    return names;
}
