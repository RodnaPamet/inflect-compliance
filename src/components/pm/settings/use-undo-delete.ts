'use client';

/**
 * Delete a row from a PM settings list with the undo toast (CLAUDE.md, Epic 67,
 * "Destructive-action undo-toast convention"):
 * the row leaves the list at once, and the DELETE is sent from inside the
 * toast's action when the window closes. Undo shows the row again; a refusal
 * does too, with the server's reason.
 *
 * Islestone module A4: Islestone's `use-undo-delete.ts`, same licensor.
 */
import { useTranslations } from 'next-intl';
import { useCallback } from 'react';

import { useToast, useToastWithUndo } from '@/components/ui/hooks';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { refusalText, useSettingsApi } from './settings-data';

export function useUndoDelete() {
    const triggerUndo = useToastWithUndo();
    const toast = useToast();
    const t = useTranslations('modules.pm.settings.common');
    const apiUrl = useTenantApiUrl();
    const { send, revalidate } = useSettingsApi();

    return useCallback(
        <T,>(input: {
            /** The cache entry the row is shown in. */
            path: string;
            /** The entry without the row. */
            without: (current: T | undefined) => T | undefined;
            /** The DELETE's tenant-relative path, query included. */
            deletePath: string;
            /** What the row is to a person who puts it back by hand meanwhile (`takeBackRemoval`); the DELETE's path unless said. */
            subject?: string;
            message: string;
            /** What a refusal says, where the page can say it better than the server's sentence; null for that sentence. */
            refusal?: (err: unknown) => string | null;
            /** Other entries to revalidate once the delete is committed. */
            alsoRevalidate?: string[];
        }) => {
            triggerUndo({
                message: input.message,
                subject: input.subject ?? input.deletePath,
                undoMessage: t('undo'),
                removedFrom: [{ key: apiUrl(input.path), without: input.without }],
                action: () => send('DELETE', input.deletePath),
                onCommit: () => {
                    void revalidate(...(input.alsoRevalidate ?? []));
                },
                onError: (err) => {
                    void revalidate(input.path);
                    toast.error(input.refusal?.(err) ?? refusalText(err, t('failed')));
                },
            });
        },
        [triggerUndo, toast, t, apiUrl, send, revalidate],
    );
}

/** `without` for a list: the rows but the one with `id`. */
export const withoutRow =
    <R extends { id: string }>(id: string) =>
    (rows: R[] | undefined) =>
        rows?.filter((r) => r.id !== id);
