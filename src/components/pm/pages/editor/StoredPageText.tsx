'use client';

/**
 * A page as it was last stored, read-only (Islestone module A25; the module's
 * own): what a reader sees while the collaboration server cannot be reached,
 * from `GET /pm/pages/:id/content`, the validated projection of the last
 * store, drawn by `DrawnPage`. The live editor takes its place when the
 * connection is made (`PageBody.tsx`).
 */
import { useTranslations } from 'next-intl';

import { Card } from '@/components/ui/card';
import { ErrorState } from '@/components/ui/error-state';
import { Skeleton } from '@/components/ui/skeleton';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import type { StoredPageContentData } from '@/lib/pm/pages/types';

import { PAGE_PATHS } from '../use-pages';
import DrawnPage from './DrawnPage';

export default function StoredPageText({ pageId }: { pageId: string }) {
    const t = useTranslations('modules.pm.pages.editor');
    const tPages = useTranslations('modules.pm.pages');
    const { data, error, mutate } = useTenantSWR<StoredPageContentData>(PAGE_PATHS.content(pageId));
    if (error && !data) return <ErrorState title={t('storedFailed')} onRetry={() => void mutate()} />;
    if (!data) return <Skeleton className="h-64 w-full" />;
    // Something was stored that cannot be shown: never told as an empty page.
    if (!data.content && data.contentUpdatedAt) return <ErrorState title={t('storedFailed')} onRetry={() => void mutate()} />;
    if (!data.content) return <p className="text-sm text-content-muted">{tPages('noContent')}</p>;
    return (
        <Card elevation="inset" density="none">
            <DrawnPage pageId={pageId} content={data.content} label={t('storedAria')} />
        </Card>
    );
}
