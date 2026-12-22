'use client';

/**
 * How a filing dialog sends a change (Inflect Business P19). A stale version
 * is handed to the page, which shows the record as it is now and asks again;
 * every other refusal is a sentence in the dialog.
 */
import { useCallback, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ApiClientError } from '@/lib/api-client';
import { filingRefusalKey } from '@/lib/erp/filing/filing-ui';
import { erpSend } from '@/lib/erp/send-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

export function useFilingRefusal(): (reason: string | null) => string {
    const t = useTranslations('modules');
    return useCallback((reason: string | null) => t(`erp.filings.refusal.${filingRefusalKey(reason)}`), [t]);
}

/** The reason a read was refused, when the server gave one. */
export function filingReadReason(error: unknown): string | null {
    const details = error instanceof ApiClientError ? error.details : null;
    const reason = details && typeof details === 'object' ? (details as { reason?: unknown }).reason : null;
    return typeof reason === 'string' ? reason : null;
}

const NO_REASONS: readonly string[] = [];

/** @param staleReasons what means "the page shows an older record", besides an older version. A constant of the caller's module. */
export function useFilingSend(onStale: () => void, staleReasons: readonly string[] = NO_REASONS) {
    const apiUrl = useTenantApiUrl();
    const refusal = useFilingRefusal();
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const send = useCallback(
        async <T,>(path: string, body: unknown, method: 'POST' | 'PUT' = 'POST'): Promise<T | null> => {
            setSaving(true);
            setError(null);
            const result = await erpSend<T>(apiUrl(path), body, '', method);
            setSaving(false);
            if (result.ok) return result.body;
            if (result.reason === 'ERP_STALE_VERSION' || (result.reason && staleReasons.includes(result.reason))) onStale();
            else setError(refusal(result.status === 0 ? 'NO_ANSWER' : result.reason));
            return null;
        },
        [apiUrl, onStale, refusal, staleReasons],
    );
    return { saving, error, setError, send };
}
