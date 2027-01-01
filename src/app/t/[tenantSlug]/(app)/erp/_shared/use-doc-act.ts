'use client';

/**
 * One act of one opening of a form over invoices, bills, parties or the
 * books' set-up: its command id is made once and kept across retries, so an
 * answer that was lost replays the first one. A refusal keeps what was typed
 * and is said in the reader's language by its reason; a record that changed
 * meanwhile is handed to `onStale`, which reads it again.
 */
import { useCallback, useState } from 'react';
import { newErpCommandId } from '@/lib/erp/ledger-ui';
import { erpSend, erpSendForm, type ErpSendResult } from '@/lib/erp/send-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { useErpT } from './use-erp-ui';

export type DocRefusal = Extract<ErpSendResult<unknown>, { ok: false }>;

export interface DocAct {
    /** The command this opening sends; the same one when it is sent again. */
    commandId: string;
    saving: boolean;
    error: string | null;
    setError: (message: string | null) => void;
    /** Send the change (a `FormData` goes as multipart); null when it was refused, the reason being in `error`. */
    send: <T>(path: string, body: unknown, method?: 'POST' | 'PUT' | 'PATCH') => Promise<T | null>;
}

/**
 * `refusals` maps a reason code to the `modules` message that says it; any
 * other refusal is shown in the server's own sentence, which the API already
 * translates. `explain` may word one that needs the refusal's details.
 */
export function useDocAct(
    prefix: string,
    refusals: Readonly<Record<string, string>>,
    options: { onStale?: () => void; explain?: (refusal: DocRefusal) => string | null } = {},
): DocAct {
    const t = useErpT();
    const apiUrl = useTenantApiUrl();
    const [commandId] = useState(() => newErpCommandId(prefix));
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const { onStale, explain } = options;
    const send = useCallback(
        async <T,>(path: string, body: unknown, method: 'POST' | 'PUT' | 'PATCH' = 'POST'): Promise<T | null> => {
            setSaving(true);
            setError(null);
            const unanswered = t('erp.stockRefusal.unanswered');
            const result = body instanceof FormData ? await erpSendForm<T>(apiUrl(path), body, unanswered) : await erpSend<T>(apiUrl(path), body, unanswered, method);
            setSaving(false);
            if (result.ok) return result.body;
            const key = result.reason ? refusals[result.reason] : undefined;
            setError(explain?.(result) ?? (key ? t(key) : result.message));
            if (result.reason === 'ERP_STALE_VERSION') onStale?.();
            return null;
        },
        [apiUrl, explain, onStale, refusals, t],
    );
    return { commandId, saving, error, setError, send };
}
