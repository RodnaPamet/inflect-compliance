'use client';

/**
 * One change sent from the year-end page (Inflect Business P35), with every
 * refusal worded here. A version that moved on closes the dialog and reads
 * the year again; any other refusal keeps what was typed and says why.
 */
import { useCallback, useState } from 'react';
import { useTranslations } from 'next-intl';
import { erpSend } from '@/lib/erp/send-ui';
import { statementCodeKey } from '@/lib/erp/statements/statements-ui';
import { YEAR_END_REFUSALS, YEAR_END_REREAD } from '@/lib/erp/year-end/year-end-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

export function useYearEndSend({ onStale, onReread }: { onStale: () => void; onReread: () => void }) {
    const t = useTranslations('modules.erp.yearEnd');
    const apiUrl = useTenantApiUrl();
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const send = useCallback(
        async <T,>(path: string, body: unknown): Promise<T | null> => {
            setSaving(true);
            setError(null);
            const result = await erpSend<T>(apiUrl(path), body, '', 'POST');
            setSaving(false);
            if (result.ok) return result.body;
            if (result.reason === 'ERP_STALE_VERSION') {
                onStale();
                return null;
            }
            // No answer at all: the same command may be sent again as it is.
            setError(t(`refusal.${statementCodeKey(YEAR_END_REFUSALS, result.status === 0 ? 'NO_ANSWER' : result.reason)}`));
            if (result.reason && YEAR_END_REREAD.has(result.reason)) onReread();
            return null;
        },
        [apiUrl, onStale, onReread, t],
    );
    return { saving, error, send };
}
