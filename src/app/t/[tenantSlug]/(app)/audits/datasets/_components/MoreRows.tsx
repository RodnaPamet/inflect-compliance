'use client';

import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';

/** The end of a list read a page at a time. */
export function MoreRows({ id, hasMore, loading, failed, onMore }: { id: string; hasMore: boolean; loading: boolean; failed: boolean; onMore: () => void }) {
    const t = useTranslations('auditDatasets');
    if (!hasMore) return null;
    return (
        <div className="flex flex-col items-center gap-tight">
            <Button variant="secondary" size="sm" onClick={onMore} loading={loading} id={id}>
                {t('detail.showMore')}
            </Button>
            {failed && (
                <p className="text-sm text-content-error" role="alert">
                    {t('loadFailed')}
                </p>
            )}
        </div>
    );
}
