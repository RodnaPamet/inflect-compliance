'use client';

/**
 * How every fixed-asset dialog sends its change (Inflect Business P18): one
 * request at a time, a refusal turned into a sentence in the reader's
 * language (never the reason code), and a record that changed meanwhile
 * handed to the page, which reads it again and asks the person to act again.
 */
import { useCallback, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { formatDate } from '@inflect/ui/lib/format-date';
import { ApiClientError } from '@/lib/api-client';
import { apiErrorMessage } from '@/lib/api-error';
import { assetMoney, assetRefusalFacts, assetRefusalKey, percentText } from '@/lib/erp/assets/register-ui';
import { erpRefusalReasonOf, erpSend, type ErpSendResult } from '@/lib/erp/send-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

type Details = Readonly<Record<string, unknown>> | null;

/** The register is kept in the book's one currency. */
export const ASSET_MONEY = 'EUR';

/** A refusal's sentence, by its reason, with the figure or month it is about when the server named one. */
export function useAssetRefusal() {
    const t = useTranslations('modules');
    const locale = useLocale();
    return useCallback(
        (reason: string | null, details: Details = null): string => {
            const said = t(`erp.assetRegister.refusal.${assetRefusalKey(reason)}`);
            const facts = assetRefusalFacts(details);
            const more = [
                facts.remainingMinor !== null && t('erp.assetRegister.refusalFact.remaining', { amount: assetMoney(facts.remainingMinor, ASSET_MONEY, locale) }),
                facts.earliest !== null && /^\d{4}-\d{2}-\d{2}$/.test(facts.earliest) && t('erp.assetRegister.refusalFact.earliest', { day: formatDate(facts.earliest) }),
                facts.periodCode !== null && t('erp.assetRegister.refusalFact.period', { period: facts.periodCode }),
                facts.accountCode !== null && t('erp.assetRegister.refusalFact.account', { account: facts.accountCode }),
                facts.capBp !== null && t('erp.assetRegister.refusalFact.cap', { rate: percentText(facts.capBp, locale) }),
            ].filter((x): x is string => typeof x === 'string');
            return [said, ...more].join(' ');
        },
        [t, locale],
    );
}

function detailsOf(body: unknown): Details {
    const error = body && typeof body === 'object' ? (body as { error?: unknown }).error : null;
    const details = error && typeof error === 'object' ? (error as { details?: unknown }).details : null;
    return details && typeof details === 'object' && !Array.isArray(details) ? (details as Record<string, unknown>) : null;
}

/** The reason and details a read was refused with, when the server gave them. */
export function assetReadRefusal(error: unknown): { reason: string; details: Details } | null {
    const details = error instanceof ApiClientError && error.details && typeof error.details === 'object' ? (error.details as Record<string, unknown>) : null;
    return details && typeof details.reason === 'string' ? { reason: details.reason, details } : null;
}

/** A class is the one record here that is changed in place. */
async function sendPatch<T>(url: string, body: unknown): Promise<ErpSendResult<T>> {
    try {
        const res = await fetch(url, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        const parsed: unknown = await res.json().catch(() => null);
        if (!res.ok) return { ok: false, message: apiErrorMessage(parsed, ''), status: res.status, reason: erpRefusalReasonOf(parsed), details: detailsOf(parsed) };
        return { ok: true, body: parsed as T };
    } catch {
        return { ok: false, message: '', status: 0, reason: null, details: null };
    }
}

/** `onStale` is told when the record on screen is an old one. */
export function useAssetSend(onStale: () => void) {
    const apiUrl = useTenantApiUrl();
    const refusal = useAssetRefusal();
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const send = useCallback(
        async <T,>(path: string, body: unknown, method: 'POST' | 'PATCH' = 'POST'): Promise<{ ok: true; body: T } | { ok: false; reason: string | null }> => {
            setSaving(true);
            setError(null);
            const result = method === 'PATCH' ? await sendPatch<T>(apiUrl(path), body) : await erpSend<T>(apiUrl(path), body, '');
            setSaving(false);
            if (result.ok) return { ok: true, body: result.body };
            // No answer at all: the same command may be sent again as it is.
            const reason = result.status === 0 ? 'NO_ANSWER' : result.reason;
            if (reason === 'ERP_STALE_VERSION') onStale();
            else setError(refusal(reason, result.details));
            return { ok: false, reason };
        },
        [apiUrl, onStale, refusal],
    );
    return { saving, error, setError, send };
}
