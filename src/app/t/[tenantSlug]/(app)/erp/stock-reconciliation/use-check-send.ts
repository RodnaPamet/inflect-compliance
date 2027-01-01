'use client';

/**
 * How every dialog of the stock check page sends its change (Inflect Business
 * P26): one request at a time, a refusal turned into a sentence in the
 * reader's language (never the reason code), and a record that changed
 * meanwhile handed to the page, which reads it again and asks the person to
 * act again.
 */
import { useCallback, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ApiClientError } from '@/lib/api-client';
import { stockCheckRefusalKey } from '@/lib/erp/costing/check-ui';
import { erpSend } from '@/lib/erp/send-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

/** A refusal's sentence, by its reason. */
export function useStockCheckRefusal() {
    const t = useTranslations('modules');
    return useCallback((reason: string | null): string => t(`erp.stockCheck.refusal.${stockCheckRefusalKey(reason)}`), [t]);
}

/** The reason a read was refused with, when the server gave one. */
export function readRefusalOf(error: unknown): string | null {
    const details = error instanceof ApiClientError && error.details && typeof error.details === 'object' ? (error.details as Record<string, unknown>) : null;
    return details && typeof details.reason === 'string' ? details.reason : null;
}

/** `onStale` is told when the record on screen is an old one. */
export function useStockCheckSend(onStale: () => void) {
    const apiUrl = useTenantApiUrl();
    const refusal = useStockCheckRefusal();
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const send = useCallback(
        async <T,>(path: string, body: unknown): Promise<{ ok: true; body: T } | { ok: false }> => {
            setSaving(true);
            setError(null);
            const result = await erpSend<T>(apiUrl(path), body, '');
            setSaving(false);
            if (result.ok) return { ok: true, body: result.body };
            // The version and the content on screen are both what a person read: either one moving means reading again.
            if (result.reason === 'ERP_STALE_VERSION' || result.reason === 'ERP_CONTENT_CHANGED') onStale();
            // No answer at all: the same command may be sent again as it is.
            else setError(refusal(result.status === 0 ? 'NO_ANSWER' : result.reason));
            return { ok: false };
        },
        [apiUrl, onStale, refusal],
    );
    return { saving, error, send };
}
