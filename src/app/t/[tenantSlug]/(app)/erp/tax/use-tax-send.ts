'use client';

/**
 * How every VAT and VIES dialog sends its change (Inflect Business P17):
 * one request at a time, a refusal turned into a sentence in the reader's
 * language (never the reason code), and a record that changed meanwhile
 * handed to the page, which reads it again and asks the person to act again.
 */
import { useCallback, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ApiClientError } from '@/lib/api-client';
import { erpSend } from '@/lib/erp/send-ui';
import { erpTaxPut, TAX_LINE_PROBLEMS, taxLineProblemsOf, taxRefusalKey } from '@/lib/erp/tax-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

/** A refusal's sentence, by its reason and details. */
export function useTaxRefusal() {
    const t = useTranslations('modules');
    return useCallback(
        (reason: string | null, details: Readonly<Record<string, unknown>> | null = null): string => {
            const problems = reason === 'ERP_TAX_CLASSIFICATION' ? taxLineProblemsOf(details) : [];
            if (problems.length === 0) return t(`erp.tax.refusal.${taxRefusalKey(reason)}`);
            return problems
                .map(({ lineNo, problem }) => {
                    const known = (TAX_LINE_PROBLEMS as readonly string[]).includes(problem);
                    const text = known ? t(`erp.tax.problem.${problem}`) : t('erp.tax.problem.generic');
                    return lineNo > 0 ? t('erp.tax.problemOnLine', { line: lineNo, text }) : text;
                })
                .join(' ');
        },
        [t],
    );
}

/** The reason a read was refused with, when the server gave one. */
export function taxReadReason(error: unknown): string | null {
    const details = error instanceof ApiClientError ? error.details : null;
    const reason = details && typeof details === 'object' ? (details as { reason?: unknown }).reason : null;
    return typeof reason === 'string' ? reason : null;
}

/** `staleReason` is the refusal that means the record on screen is an old one. */
export function useTaxSend(onStale: () => void, staleReason = 'ERP_STALE_VERSION') {
    const apiUrl = useTenantApiUrl();
    const refusal = useTaxRefusal();
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const send = useCallback(
        async <T,>(path: string, body: unknown, method: 'POST' | 'PUT' = 'POST'): Promise<T | null> => {
            setSaving(true);
            setError(null);
            const result = method === 'PUT' ? await erpTaxPut<T>(apiUrl(path), body, '') : await erpSend<T>(apiUrl(path), body, '');
            setSaving(false);
            if (result.ok) return result.body;
            if (result.reason === staleReason) onStale();
            // No answer at all: the same command may be sent again as it is.
            else setError(refusal(result.status === 0 ? 'NO_ANSWER' : result.reason, result.details));
            return null;
        },
        [apiUrl, onStale, staleReason, refusal],
    );
    return { saving, error, setError, send };
}
