'use client';

/**
 * A stock list whose rows were removed, in an audit that was opened again (Infleqt
 * Audit 7a). Its items and its total are still here; a new count, or anything else
 * that reads rows, needs the client's file once more. Whether that file is still
 * stored is said, because its own keeping period may have ended.
 */
import Link from 'next/link';

import { Button } from '@/components/ui/button';
import { buttonVariants } from '@/components/ui/button-variants';
import { InlineNotice } from '@/components/ui/inline-notice';
import type { StockListView } from '@/app-layer/usecases/audit-inventory';

import { importHref } from '../../datasets/_components/dataset-ui';
import { askHref, useInventoryWords } from './inventory-ui';

export function RowsRemovedNotice({ tenantSlug, auditId, list, can, onChoose }: { tenantSlug: string; auditId: string; list: StockListView; can: { import: boolean; request: boolean }; onChoose: (listId: string) => void }) {
    const { t, moment } = useInventoryWords();
    if (list.rowsRemoved === null) return null;
    const { at, file, againId } = list.rowsRemoved;
    return (
        <InlineNotice variant="info" title={t('removed.title')} id="inventory-rows-removed">
            <p>{t('removed.what', { date: moment(at) })}</p>
            {againId !== null ? (
                <>
                    <p>{t('removed.again')}</p>
                    <Button variant="secondary" size="sm" onClick={() => onChoose(againId)} id="inventory-open-again">
                        {t('removed.openAgain')}
                    </Button>
                </>
            ) : can.import && file ? (
                <>
                    <p>{t('removed.stored')}</p>
                    <Link href={importHref(tenantSlug, file.itemId, list.id)} className={buttonVariants({ variant: 'secondary', size: 'sm' })} id="inventory-import-again">
                        {t('removed.import')}
                    </Link>
                </>
            ) : can.request && !file ? (
                <>
                    <p>{t('removed.gone')}</p>
                    <Link href={askHref(tenantSlug, auditId, 'STOCK_LIST_AGAIN', list.id)} className={buttonVariants({ variant: 'secondary', size: 'sm' })} id="inventory-ask-again">
                        {t('removed.ask')}
                    </Link>
                </>
            ) : null}
        </InlineNotice>
    );
}
