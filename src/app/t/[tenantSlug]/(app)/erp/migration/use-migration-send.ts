'use client';

/**
 * How the screens that bring records over send a change (Inflect Business
 * P27.1): one request at a time, a refusal turned into a sentence in the
 * reader's language, and a set that changed meanwhile handed to the page,
 * which reads it again and asks the person to act again.
 */
import { useCallback, useState } from 'react';
import { migrationRefusalKey } from '@/lib/erp/cutover/migration-ui';
import { erpSend } from '@/lib/erp/send-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { useErpT } from '../_shared/use-erp-ui';

const LINES_NAMED = 10;

/** The lines a refusal names. */
export function refusalLines(details: Readonly<Record<string, unknown>> | null): number[] {
    const problems: unknown[] = Array.isArray(details?.problems) ? details.problems : [];
    return problems.flatMap((p) => {
        const line = p && typeof p === 'object' ? (p as { lineNo?: unknown }).lineNo : null;
        return typeof line === 'number' ? [line] : [];
    }).slice(0, LINES_NAMED);
}

export function useMigrationSend(onStale: () => void) {
    const t = useErpT();
    const apiUrl = useTenantApiUrl();
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const send = useCallback(
        async <T,>(path: string, body: unknown): Promise<{ ok: true; body: T } | { ok: false; reason: string | null }> => {
            setSaving(true);
            setError(null);
            const result = await erpSend<T>(apiUrl(path), body, '');
            setSaving(false);
            if (result.ok) return result;
            // No answer at all: the same request may be sent again as it is.
            const reason = result.status === 0 ? 'NO_ANSWER' : result.reason;
            if (reason === 'ERP_STALE_VERSION') onStale();
            else {
                const lines = refusalLines(result.details);
                const said = t(`erp.migration.refusal.${migrationRefusalKey(reason)}`);
                setError(lines.length > 0 ? `${said} ${t('erp.migration.refusalLines', { names: lines.join(', ') })}` : said);
            }
            return { ok: false, reason };
        },
        [apiUrl, onStale, t],
    );
    return { saving, error, setError, send };
}
