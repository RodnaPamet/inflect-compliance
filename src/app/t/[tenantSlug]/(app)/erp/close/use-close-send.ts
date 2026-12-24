'use client';

/**
 * How every month-close dialog sends its change (Inflect Business P18): one
 * request at a time, a refusal turned into a sentence in the reader's
 * language (never the reason code), and a record that changed meanwhile
 * handed to the page, which reads it again and asks the person to act again.
 */
import { useCallback, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ApiClientError } from '@/lib/api-client';
import { closeRefusalKey, closeRefusalNames } from '@/lib/erp/close/close-ui';
import { erpSend } from '@/lib/erp/send-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

/** A refusal's sentence, with the accounts, currencies or month it names. */
export function useCloseRefusal() {
    const t = useTranslations('modules');
    return useCallback(
        (reason: string | null, details: Readonly<Record<string, unknown>> | null = null): string => {
            const said = t(`erp.close.refusal.${closeRefusalKey(reason)}`);
            const names = closeRefusalNames(details);
            return names.length > 0 ? `${said} ${t('erp.close.refusalNames', { names: names.join(', ') })}` : said;
        },
        [t],
    );
}

/** The reason a read was refused with, when the server gave one. */
export function closeReadReason(error: unknown): string | null {
    const details = error instanceof ApiClientError ? error.details : null;
    const reason = details && typeof details === 'object' ? (details as { reason?: unknown }).reason : null;
    return typeof reason === 'string' ? reason : null;
}

export function useCloseSend(onStale: () => void) {
    const apiUrl = useTenantApiUrl();
    const refusal = useCloseRefusal();
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const send = useCallback(
        async <T,>(path: string, body: unknown, method: 'POST' | 'PUT' = 'POST'): Promise<T | null> => {
            setSaving(true);
            setError(null);
            const result = await erpSend<T>(apiUrl(path), body, '', method);
            setSaving(false);
            if (result.ok) return result.body;
            if (result.reason === 'ERP_STALE_VERSION') onStale();
            // No answer at all: the same command may be sent again as it is.
            else setError(refusal(result.status === 0 ? 'NO_ANSWER' : result.reason, result.details));
            return null;
        },
        [apiUrl, onStale, refusal],
    );
    return { saving, error, setError, send };
}
