'use client';

/**
 * What stands above every view of the stock value page (Inflect Business
 * P26): how the valuing under way is going and why it stopped, that it is
 * paused, or that the book is not set up for it yet.
 */
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { stockValueLinks, type CostingStatusWire, type StockValueView } from '@/lib/erp/costing/value-ui';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { useErpT } from '../_shared/use-erp-ui';
import type { CostingRunState } from './use-costing-run';

function RunNotice({ run, onView }: { run: CostingRunState; onView: (view: StockValueView) => void }) {
    const t = useErpT();
    const { tenantSlug } = useTenantContext();
    const did = t('erp.stockValue.run.did', { movements: run.movements, batches: run.batches });
    const variant = run.phase === 'running' ? 'info' : run.phase === 'done' && run.waiting === 0 ? 'success' : run.phase === 'refused' ? 'error' : 'warning';
    return (
        <InlineNotice variant={variant} id="erp-stock-value-run-notice">
            <span className="flex flex-wrap items-center gap-x-compact gap-y-tight" role="status">
                <span>
                    {run.phase === 'refused' ? run.refusal : t(`erp.stockValue.run.${run.phase}`)} {did}
                </span>
                {run.phase === 'journal' && run.journalId && (
                    <Link href={stockValueLinks(tenantSlug).journal(run.journalId)} className="font-medium text-content-info hover:underline" id="erp-stock-value-run-journal">
                        {t('erp.stockValue.openJournal')}
                    </Link>
                )}
                {(run.phase === 'stuck' || run.phase === 'done') && run.waiting > 0 && (
                    <Button variant="ghost" size="sm" onClick={() => onView('waiting')} id="erp-stock-value-run-waiting">
                        {t('erp.stockValue.run.seeWaiting', { count: run.waiting })}
                    </Button>
                )}
            </span>
        </InlineNotice>
    );
}

export function StockValueNotice({ status, failed, run, view, onView }: {
    status: CostingStatusWire | null;
    failed: boolean;
    run: CostingRunState | null;
    view: StockValueView;
    onView: (view: StockValueView) => void;
}) {
    const t = useErpT();
    if (failed) return <InlineNotice variant="error" id="erp-stock-value-failed">{t('erp.stockValue.loadFailed')}</InlineNotice>;
    const notReady = status !== null && !status.ready;
    if (!run && !status?.paused && !notReady) return null;
    return (
        <div className="space-y-tight">
            {run && <RunNotice run={run} onView={onView} />}
            {status?.paused && <InlineNotice variant="warning" id="erp-stock-value-paused">{t('erp.stockValue.paused')}</InlineNotice>}
            {notReady && (
                <InlineNotice variant="info" id="erp-stock-value-not-ready">
                    <span className="flex flex-wrap items-center gap-compact">
                        <span>{t(view === 'setup' ? 'erp.stockValue.notReadyHere' : 'erp.stockValue.notReady')}</span>
                        {view !== 'setup' && (
                            <Button variant="ghost" size="sm" onClick={() => onView('setup')} id="erp-stock-value-to-setup">{t('erp.stockValue.toSetup')}</Button>
                        )}
                    </span>
                </InlineNotice>
            )}
        </div>
    );
}
