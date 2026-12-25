'use client';

/**
 * One act on a sales order, sent once (Inflect Business P25.3d2). A dialog is
 * mounted for as long as it is open, so the command id made here is that
 * opening's: a lost answer sent again replays the act rather than doing it a
 * second time. A 409 means the order is not what the dialog showed, so it is
 * read again; a stale version also closes the dialog, because what the person
 * agreed to is no longer what is there.
 */
import { useCallback, useState } from 'react';
import { useTranslations } from 'next-intl';
import { erpSend } from '@/lib/erp/send-ui';
import { newErpCommandId } from '@/lib/erp/ledger-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

export interface OrderActProps {
    onClose: () => void;
    /** The act was done: read the order again. The answer names what it left. */
    onDone: (answer: unknown) => void;
    /** The order is not as shown: read it again, and say so. `stale` closes the dialog. */
    onChangedMeanwhile: (stale: boolean) => void;
}

export function useOrderAct({ onDone, onChangedMeanwhile }: OrderActProps, prefix: string) {
    const t = useTranslations('modules');
    const apiUrl = useTenantApiUrl();
    const [commandId] = useState(() => newErpCommandId(prefix));
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const send = useCallback(
        async (path: string, body: unknown, method: 'POST' | 'PUT' | 'PATCH' = 'POST') => {
            setSaving(true);
            setError(null);
            const result = await erpSend(apiUrl(path), body, t('erp.salesOrders.sendFailed'), method);
            setSaving(false);
            if (result.ok) {
                onDone(result.body);
                return;
            }
            setError(result.message);
            if (result.status === 409) onChangedMeanwhile(result.reason === 'ERP_STALE_VERSION');
        },
        [apiUrl, onChangedMeanwhile, onDone, t],
    );
    return { commandId, saving, error, setError, send };
}
