'use client';

/** "Load more" under a stock list whose API pages by cursor (Inflect Business P25.2c). */
import { Button } from '@/components/ui/button';
import type { ErpList } from './use-erp-list';
import { useErpT } from './use-erp-ui';

export function LoadMoreFooter({ list, id }: { list: Pick<ErpList<unknown>, 'hasMore' | 'loadMore' | 'loadingMore' | 'moreFailed'>; id: string }) {
    const t = useErpT();
    if (!list.hasMore) return null;
    return (
        <div className="flex flex-col items-center gap-tight pt-3">
            <Button variant="secondary" size="sm" onClick={list.loadMore} disabled={list.loadingMore} loading={list.loadingMore} id={id}>
                {t('erp.inventory.loadMore')}
            </Button>
            {list.moreFailed && (
                <p className="text-xs text-content-error" role="alert">
                    {t('erp.inventory.loadMoreFailed')}
                </p>
            )}
        </div>
    );
}
