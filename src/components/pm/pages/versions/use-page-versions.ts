'use client';

/**
 * A PM page's versions in the browser (Islestone module A27b; Islestone's
 * `components/pages/versions/use-page-versions.ts`, sub-phase 4.1e, same
 * licensor): the list and a version's content, read at the routes' own paths;
 * "Save version"; and a restore through the undo toast, sent when its window
 * closes, since it replaces the page's content for everyone editing it. After a
 * write every read of the page is read again.
 */
import { useTranslations } from 'next-intl';
import { useCallback, useMemo } from 'react';
import { useSWRConfig } from 'swr';

import { useToast, useToastWithUndo } from '@/components/ui/hooks';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { pmSend } from '@/lib/pm/data/api-client';
import type { PageVersionContentData, PageVersionData, PageVersionsData, PageVersionWriteData } from '@/lib/pm/pages/versions';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { PAGE_PATHS, pageRefusal } from '../use-pages';

export const PAGE_VERSION_PATHS = {
    list: (pageId: string) => `${PAGE_PATHS.one(pageId)}/versions`,
    one: (pageId: string, versionId: string) => `${PAGE_PATHS.one(pageId)}/versions/${encodeURIComponent(versionId)}`,
    restore: (pageId: string, versionId: string) => `${PAGE_PATHS.one(pageId)}/versions/${encodeURIComponent(versionId)}/restore`,
} as const;

export const usePageVersions = (pageId: string, fallback: PageVersionsData) => useTenantSWR<PageVersionsData>(PAGE_VERSION_PATHS.list(pageId), { fallbackData: fallback });

/**
 * A version's content (`current`: the page's stored content); `null` reads
 * nothing. The shared default keeps the last data while another key loads,
 * which here would show one version's text under another's name.
 */
export const usePageVersionContent = (pageId: string, versionId: string | null) =>
    useTenantSWR<PageVersionContentData>(versionId ? PAGE_VERSION_PATHS.one(pageId, versionId) : null, { keepPreviousData: false });

export function usePageVersionWrites(pageId: string) {
    const apiUrl = useTenantApiUrl();
    const { mutate } = useSWRConfig();
    const triggerUndo = useToastWithUndo();
    const toast = useToast();
    const t = useTranslations('modules.pm.pages.versions');
    const pageUrl = apiUrl(PAGE_PATHS.one(pageId));

    const revalidate = useCallback(() => mutate((key) => typeof key === 'string' && (key === pageUrl || key.startsWith(`${pageUrl}/`))), [mutate, pageUrl]);

    const save = useCallback(
        async (name: string | null) => {
            const saved = await pmSend<PageVersionWriteData>('POST', apiUrl(PAGE_VERSION_PATHS.list(pageId)), { name });
            await revalidate();
            return saved;
        },
        [apiUrl, pageId, revalidate],
    );

    const restore = useCallback(
        (version: Pick<PageVersionData, 'id' | 'number'>, onDone: () => void) => {
            triggerUndo({
                message: t('restoringToast', { number: version.number }),
                undoMessage: t('undo'),
                action: () => pmSend<PageVersionWriteData>('POST', apiUrl(PAGE_VERSION_PATHS.restore(pageId, version.id))),
                onCommit: ({ beforeRestoreVersion: before }) => {
                    void revalidate();
                    toast.success(before ? t('restoredWithBefore', { number: version.number, before: before.number }) : t('restored', { number: version.number }));
                    onDone();
                },
                onError: (err) => {
                    void revalidate();
                    toast.error(pageRefusal(err, t('restoreFailed')));
                },
            });
        },
        [apiUrl, pageId, revalidate, t, toast, triggerUndo],
    );

    return useMemo(() => ({ save, restore }), [save, restore]);
}
