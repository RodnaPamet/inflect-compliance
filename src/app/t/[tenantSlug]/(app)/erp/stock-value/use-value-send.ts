'use client';

/**
 * How every dialog of the stock value page sends its change (Inflect Business
 * P26): one request at a time, a refusal turned into a sentence in the
 * reader's language (never the reason code), and a record that changed
 * meanwhile handed to the page, which reads it again and asks the person to
 * act again.
 */
import { useCallback, useRef, useState } from 'react';
import { formatDate } from '@inflect/ui/lib/format-date';
import { stockValueRefusalFacts, stockValueRefusalKey } from '@/lib/erp/costing/value-ui';
import { newErpCommandId } from '@/lib/erp/ledger-ui';
import { erpSend } from '@/lib/erp/send-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { useErpT } from '../_shared/use-erp-ui';

type Details = Readonly<Record<string, unknown>> | null;

/** A refusal's sentence by its reason, with the account, day or version it is about when the server named one. */
export function useValueRefusal() {
    const t = useErpT();
    return useCallback(
        (reason: string | null, details: Details = null): string => {
            const facts = stockValueRefusalFacts(details);
            return [
                t(`erp.stockValue.refusal.${stockValueRefusalKey(reason)}`),
                facts.accountCode && t('erp.stockValue.refusalFact.account', { account: facts.accountCode }),
                facts.day && t('erp.stockValue.refusalFact.day', { day: formatDate(facts.day) }),
                facts.revision !== null && t('erp.stockValue.refusalFact.revision', { number: facts.revision }),
            ].filter(Boolean).join(' ');
        },
        [t],
    );
}

/** `onStale` is told when the record on screen is an old one. */
export function useValueSend(onStale: () => void) {
    const apiUrl = useTenantApiUrl();
    const refusal = useValueRefusal();
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const send = useCallback(
        async <T,>(path: string, body: unknown, method: 'POST' | 'PATCH' = 'POST'): Promise<T | null> => {
            setSaving(true);
            setError(null);
            const result = await erpSend<T>(apiUrl(path), body, '', method);
            setSaving(false);
            if (result.ok) return result.body;
            const reason = result.status === 0 ? 'NO_ANSWER' : result.reason;
            if (reason === 'ERP_STALE_VERSION') onStale();
            else setError(refusal(reason, result.details));
            return null;
        },
        [apiUrl, onStale, refusal],
    );
    return { saving, error, send };
}

/** The body with its command id: the same id while the same change is sent again, a new one for a changed change. */
export function useCommand(prefix: string) {
    const held = useRef<{ key: string; id: string } | null>(null);
    return useCallback(
        <B extends object>(body: B): B & { commandId: string } => {
            const key = JSON.stringify(body);
            if (held.current?.key !== key) held.current = { key, id: newErpCommandId(prefix) };
            return { ...body, commandId: held.current.id };
        },
        [prefix],
    );
}
