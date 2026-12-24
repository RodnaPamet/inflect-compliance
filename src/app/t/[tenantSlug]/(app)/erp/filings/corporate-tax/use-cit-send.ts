'use client';

/**
 * One change sent to the corporate tax API (Inflect Business P19), with every
 * refusal worded here. A version that moved on closes the dialog and reads
 * the year again; any other refusal keeps what was typed and says why.
 */
import { useCallback, useState } from 'react';
import { useTranslations } from 'next-intl';
import { CIT_REFUSED_FIELDS, citRefusalKey } from '@/lib/erp/cit/cit-ui';
import { erpSend } from '@/lib/erp/send-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

type Details = Readonly<Record<string, unknown>> | null;

/** A refusal's sentence, by its reason and the field or months it names. */
export function useCitRefusal() {
    const t = useTranslations('modules.erp.corporateTax');
    return useCallback(
        (reason: string | null, details: Details = null): string => {
            const base = t(`refusal.${citRefusalKey(reason)}`);
            const field = reason === 'ERP_FIELD_INVALID' ? CIT_REFUSED_FIELDS.find((f) => f === details?.field) : undefined;
            if (field) return t('refusedField', { field: t(`field.${field}`) });
            const months = Array.isArray(details?.periodCodes) ? details.periodCodes.filter((p): p is string => typeof p === 'string') : [];
            return months.length > 0 ? `${base} ${t('missingMonths', { months: months.join(', ') })}` : base;
        },
        [t],
    );
}

export function useCitSend(onStale: () => void) {
    const apiUrl = useTenantApiUrl();
    const refusal = useCitRefusal();
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const send = useCallback(
        async <T,>(path: string, body: unknown, method: 'POST' | 'PUT' = 'POST'): Promise<T | null> => {
            setSaving(true);
            setError(null);
            const result = await erpSend<T>(apiUrl(path), body, '', method);
            setSaving(false);
            if (result.ok) return result.body;
            if (result.reason === 'ERP_STALE_VERSION') {
                onStale();
                return null;
            }
            // No answer at all: the same command may be sent again as it is.
            setError(refusal(result.status === 0 ? 'NO_ANSWER' : result.reason, result.details));
            return null;
        },
        [apiUrl, onStale, refusal],
    );
    return { saving, error, setError, send };
}
