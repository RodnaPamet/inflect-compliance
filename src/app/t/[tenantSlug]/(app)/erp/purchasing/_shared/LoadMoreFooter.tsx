'use client';

/** "Show more" under a purchasing list whose API pages by cursor (Inflect Business P25.3d1). */
import { Button } from '@/components/ui/button';
import type { ErpList } from './use-erp-list';
import { usePurchasingT } from './use-purchasing-ui';

export function LoadMoreFooter({ list, id }: { list: ErpList<unknown>; id: string }) {
    const t = usePurchasingT();
    if (!list.hasMore) return null;
    return (
        <div className="flex flex-col items-center gap-tight pt-3">
            <Button variant="secondary" size="sm" onClick={list.loadMore} disabled={list.loadingMore} loading={list.loadingMore} id={id}>
                {t('common.showMore')}
            </Button>
            {list.moreFailed && (
                <p className="text-xs text-content-error" role="alert">
                    {t('common.showMoreFailed')}
                </p>
            )}
        </div>
    );
}
