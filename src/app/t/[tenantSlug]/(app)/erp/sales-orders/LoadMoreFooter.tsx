'use client';

/** "Show more" under a list whose API pages by cursor (Inflect Business P25.3d2). */
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import type { PagedList } from './use-paged-list';

export function LoadMoreFooter({ list, id }: { list: PagedList<unknown>; id: string }) {
    const t = useTranslations('modules');
    if (!list.hasMore) return null;
    return (
        <div className="flex flex-col items-center gap-tight pt-default">
            <Button variant="secondary" size="sm" onClick={list.loadMore} disabled={list.loadingMore} loading={list.loadingMore} id={id}>
                {t('erp.salesOrders.showMore')}
            </Button>
            {list.moreFailed && (
                <p className="text-xs text-content-error" role="alert">
                    {t('erp.salesOrders.loadFailed')}
                </p>
            )}
        </div>
    );
}
