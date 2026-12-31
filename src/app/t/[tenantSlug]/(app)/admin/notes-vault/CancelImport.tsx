'use client';

/** Cancels an import: the one this page runs, or one that was left open. */
import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { InlineNotice } from '@/components/ui/inline-notice';
import { apiErrorMessage } from '@/lib/api-error';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { browserSender } from './notes-vault-ui';
import { ask } from './send-notes';

export function CancelImport({
    importId,
    onBefore,
    onStopped,
}: {
    readonly importId: string;
    /** The person has confirmed: send nothing more. */
    readonly onBefore?: () => void;
    /** The import no longer runs. The sentence says how it ended. */
    readonly onStopped: (sentence: string) => Promise<void>;
}) {
    const t = useTranslations('admin');
    const apiUrl = useTenantApiUrl();
    const sender = useMemo(() => browserSender(apiUrl), [apiUrl]);
    const [asking, setAsking] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const cancel = async () => {
        onBefore?.();
        setError(null);
        const outcome = await ask<{ deleted: number }>(sender, '/import/cancel', { importId }, new AbortController().signal);
        if (outcome?.ok) void onStopped(t('notesVault.cancel.done'));
        // Also the answer when an earlier request did cancel it and its answer was lost.
        else if (outcome?.reason === 'IMPORT_REPLACED') void onStopped(t('notesVault.cancel.notRunning'));
        else if (outcome?.reason === 'SIGNED_OUT') setError(t('notesVault.signedOut'));
        else setError(outcome?.again ? t('notesVault.cancel.failed') : apiErrorMessage(outcome?.body, t('notesVault.cancel.failed')));
    };

    return (
        <div className="space-y-tight">
            <Button type="button" variant="secondary" id="notes-import-cancel" onClick={() => setAsking(true)}>
                {t('notesVault.cancel.button')}
            </Button>
            {error !== null && (
                <InlineNotice variant="error" data-testid="notes-import-cancel-error">
                    {error}
                </InlineNotice>
            )}
            <ConfirmDialog
                showModal={asking}
                setShowModal={setAsking}
                tone="warning"
                title={t('notesVault.cancel.title')}
                description={t('notesVault.cancel.body')}
                confirmLabel={t('notesVault.cancel.button')}
                cancelLabel={t('notesVault.cancel.keep')}
                onConfirm={cancel}
            />
        </div>
    );
}
