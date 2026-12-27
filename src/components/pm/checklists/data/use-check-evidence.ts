'use client';

/**
 * The files of one check's result in the browser (Islestone module A32e; the
 * evidence half of Islestone's `use-checklist-record.ts`, sub-phase 4.5b, same
 * licensor): read once a person opens them, again while one is being checked and
 * when somebody else changes the record. A file taken away waits in the undo toast.
 * Either change also reads the record again, whose gaps follow its files.
 */
import { useTranslations } from 'next-intl';
import { useCallback } from 'react';
import { useSWRConfig } from 'swr';

import { useLiveRevalidate } from '@/components/pm/live/live-updates';
import { useRereadWhileChecking } from '@/components/pm/work-items/data/use-attachments';
import { useToast, useToastWithUndo } from '@/components/ui/hooks';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { recordApiPath, recordResultPath } from '@/lib/pm/checklists/record-types';
import { pmSend } from '@/lib/pm/data/api-client';
import type { AttachmentData, CheckResultEvidenceData } from '@/lib/pm/files/attachments';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { recordRefusal } from './use-checklist-record';

const RECORD_KINDS = ['checklistRecord'] as const;

export function useCheckEvidence(recordId: string, checkId: string) {
    const tRemoval = useTranslations('modules.pm.workItems.toast');
    const apiUrl = useTenantApiUrl();
    const toast = useToast();
    const triggerUndo = useToastWithUndo();
    const { mutate: mutateAll } = useSWRConfig();
    const path = `${recordResultPath(recordId, checkId)}/attachments`;
    useLiveRevalidate(RECORD_KINDS, (notice) => (notice.kind === 'checklistRecord' && notice.id === recordId ? [`${path}$`] : null));
    const { data, error, mutate } = useTenantSWR<CheckResultEvidenceData>(path);

    /** The files changed: read them and the record's gaps again. */
    const reread = useCallback(async () => {
        await Promise.all([mutate(), mutateAll(apiUrl(recordApiPath(recordId)))]);
    }, [apiUrl, mutate, mutateAll, recordId]);
    // A check that settles closes or opens a gap, so the record is read with the list.
    useRereadWhileChecking(data?.attachments.some((a) => a.state === 'checking') === true, reread);

    const remove = useCallback(
        (file: AttachmentData) => {
            triggerUndo({
                message: tRemoval('fileRemoved', { name: file.fileName }),
                undoMessage: tRemoval('undo'),
                removedFrom: [{ key: apiUrl(path), without: (d: CheckResultEvidenceData) => ({ ...d, attachments: d.attachments.filter((a) => a.id !== file.id) }) }],
                action: () => pmSend('DELETE', apiUrl(`${path}/${encodeURIComponent(file.id)}`)),
                onCommit: () => void mutateAll(apiUrl(recordApiPath(recordId))),
                onError: (err) => {
                    void reread();
                    toast.error(recordRefusal(err, tRemoval('failed')));
                },
            });
        },
        [apiUrl, mutateAll, path, recordId, reread, tRemoval, toast, triggerUndo],
    );
    return { data, error, reread, remove };
}
