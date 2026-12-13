'use client';

/** "Load more" under a CRM list whose API pages by cursor (Inflect Business P03.2b). */
import { Button } from '@/components/ui/button';
import type { CrmList } from './use-crm-list';
import { useCrmT } from './use-crm-ui';

export function LoadMoreFooter({ list, id }: { list: CrmList<unknown>; id: string }) {
    const t = useCrmT();
    if (!list.hasMore) return null;
    return (
        <div className="flex flex-col items-center gap-tight pt-3">
            <Button variant="secondary" size="sm" onClick={list.loadMore} disabled={list.loadingMore} loading={list.loadingMore} id={id}>
                {t('crm.common.loadMore')}
            </Button>
            {list.moreFailed && (
                <p className="text-xs text-content-error" role="alert">
                    {t('crm.common.loadMoreFailed')}
                </p>
            )}
        </div>
    );
}
