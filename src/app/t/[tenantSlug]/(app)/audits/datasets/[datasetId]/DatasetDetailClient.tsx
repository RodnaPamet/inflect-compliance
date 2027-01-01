'use client';

/**
 * ONE IMPORT OF A CLIENT'S FILE (Infleqt Audit 6b): how far it is, why it was
 * refused and what to do about it, or what is in it. It asks again every three
 * seconds while the import runs, and stops when it has ended.
 */
import { useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { EntityDetailLayout } from '@/components/layout/EntityDetailLayout';
import { Button } from '@/components/ui/button';
import { buttonVariants } from '@/components/ui/button-variants';
import { useToast } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { MetaStrip, type MetaItem } from '@/components/ui/meta-strip';
import { TextLink } from '@/components/ui/text-link';
import type { DatasetDetailView, DatasetUse } from '@/app-layer/usecases/audit-datasets';
import { apiDelete } from '@/lib/api-client';
import { DATASET_MAX_ROWS } from '@/lib/audit-datasets/limits';
import { isRunningDataset } from '@/lib/audit-datasets/statuses';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { extractMutationError } from '@/lib/mutations';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { cn } from '@inflect/ui/lib/cn';

import { countHref } from '../../inventory/counts/_components/count-ui';
import { valuationHref } from '../../inventory/valuation/_components/valuation-ui';
import { ageingHref } from '../../inventory/ageing/_components/ageing-ui';
import { marginHref } from '../../profitability/_components/margin-ui';
import { comparisonHref } from '../../inventory/comparison/_components/comparison-ui';
import { cutoffHref } from '../../inventory/cut-off/_components/cutoff-ui';
import { datasetHref, datasetPath, datasetsHref, importHref, pollWhileRunning, pollWhileSummarised, refusedBecause, statusVariant, useDatasetWords } from '../_components/dataset-ui';
import { CompletePanel } from './CompletePanel';
import { DatasetFacts } from './DatasetFacts';
import { RefusedRows } from './RefusedRows';
import { RemoveDialog } from './RemoveDialog';
import { RemoveRows } from './RemoveRows';
import { RunningPanel } from './RunningPanel';
import { StopImport } from './StopImport';

/** Where each kind of work that stands on a file is opened, and what it is called. */
const USED_BY: Record<DatasetUse['kind'], { href: (tenantSlug: string, id: string) => string; said: string }> = {
    COUNT: { href: (tenantSlug, id) => countHref(tenantSlug, id), said: 'usedByCount' },
    VALUATION: { href: (tenantSlug, id) => valuationHref(tenantSlug, id), said: 'usedByValuation' },
    AGEING: { href: (tenantSlug, id) => ageingHref(tenantSlug, id), said: 'usedByAgeing' },
    COUNT_COMPARISON: { href: (tenantSlug, id) => comparisonHref(tenantSlug, id), said: 'usedByComparison' },
    MARGIN: { href: (tenantSlug, id) => marginHref(tenantSlug, id), said: 'usedByMargin' },
    CUT_OFF: { href: cutoffHref, said: 'usedByCutoff' },
};

export function DatasetDetailClient({ tenantSlug, datasetId }: { tenantSlug: string; datasetId: string }) {
    const words = useDatasetWords();
    const { t } = words;
    const ta = useTranslations('audits');
    const apiUrl = useTenantApiUrl();
    const push = useGuardedPush();
    const toast = useToast();
    const [asking, setAsking] = useState(false);
    /** The work that keeps it from being deleted. */
    const [uses, setUses] = useState<DatasetUse[]>([]);
    const { data: dataset, error, isLoading, mutate } = useTenantSWR<DatasetDetailView>(datasetPath(datasetId), { refreshInterval: (latest) => (latest ? pollWhileRunning([latest]) || pollWhileSummarised(latest.summary) : 0), dedupingInterval: 0 });

    const complete = dataset?.status === 'COMPLETE';
    const retry = dataset?.can.import && ['REFUSED', 'FAILED', 'CANCELLED'].includes(dataset.status);
    // The same data again would be refused again, while the other is there with its rows.
    const mayHelp = retry && (dataset.failureCode !== 'SAME_AS_EXISTING' || dataset.sameAs !== 'WHOLE');
    // Every line of the file counts, left out or not, so no choice helps; only the client's next file does. Of a workbook another sheet may.
    const tooLong = retry && dataset.failureCode === 'TABULAR_TOO_MANY_ROWS' && (dataset.failureLimit ?? 0) >= DATASET_MAX_ROWS[dataset.file.kind === 'xlsx' ? 'xlsx' : 'csv'];
    const offerRetry = mayHelp && (!tooLong || dataset.file.kind === 'xlsx');

    async function remove() {
        try {
            await apiDelete(apiUrl(datasetPath(datasetId)));
        } catch (err) {
            const because = refusedBecause(err);
            if (because?.reason === 'DATASET_IN_USE' && because.uses?.length) {
                // Named on the page, where each can be opened.
                setUses(because.uses);
                return;
            }
            toast.error(because ? words.problem(because.reason, because) : extractMutationError(err, t('problemElsewhere')));
            // Kept open: what is said is about this very question.
            throw err;
        }
        toast.success(complete ? t('detail.deleted') : t('detail.removed'));
        if (complete) await mutate();
        else push(datasetsHref(tenantSlug, dataset?.auditId));
    }

    const announcement = !dataset
        ? ''
        : dataset.status === 'QUEUED'
          ? t('detail.waitingTitle')
          : dataset.status === 'CHECKING'
            ? t('detail.checkingTitle')
            : dataset.status === 'LOADING'
              ? t('detail.loadingTitle')
              : complete
                ? t('detail.endedComplete', { count: dataset.rowsTotal })
                : dataset.status === 'REFUSED'
                  ? t('detail.refusedTitle')
                  : dataset.status === 'FAILED'
                    ? t('detail.failedTitle')
                    : dataset.status === 'CANCELLED'
                      ? t('detail.cancelledTitle')
                      : '';

    const meta: MetaItem[] = dataset
        ? [
              { kind: 'status', label: t('list.status'), value: words.status(dataset.status), variant: statusVariant(dataset.status), id: 'client-data-status' },
              { label: t('list.kind'), value: words.kind(dataset.datasetKind) },
              {
                  label: dataset.periodStart ? t('detail.period') : t('detail.day'),
                  value: dataset.periodStart ? `${words.day(dataset.periodStart)} – ${words.day(dataset.periodEnd)}` : words.day(dataset.periodEnd),
              },
          ]
        : [];

    return (
        <EntityDetailLayout
            back={{ smart: true }}
            breadcrumbs={[
                { label: ta('crumb.dashboard'), href: `/t/${tenantSlug}/dashboard` },
                { label: ta('crumb.audits'), href: `/t/${tenantSlug}/audits` },
                { label: t('title'), href: datasetsHref(tenantSlug, dataset?.auditId) },
                { label: dataset?.label ?? t('title') },
            ]}
            title={dataset?.label ?? t('title')}
            meta={dataset && <MetaStrip items={meta} />}
            actions={
                dataset && (dataset.can.cancel || dataset.can.remove || dataset.can.removeLines || mayHelp) ? (
                    <div className="flex flex-wrap gap-tight">
                        {dataset.can.cancel && <StopImport dataset={dataset} onStopped={mutate} />}
                        {dataset.can.removeLines && <RemoveRows dataset={dataset} onRemoved={mutate} />}
                        {dataset.can.remove && (
                            <Button variant="secondary" size="sm" onClick={() => setAsking(true)} id="client-data-delete">
                                {complete ? t('detail.delete') : t('detail.remove')}
                            </Button>
                        )}
                        {offerRetry && (
                            <Link href={importHref(tenantSlug, dataset.sourceItemId, dataset.id)} className={cn(buttonVariants({ variant: tooLong ? 'secondary' : 'primary', size: 'sm' }))} id="client-data-again">
                                {dataset.status === 'REFUSED' ? t('detail.changeAndRetry') : t('detail.tryAgain')}
                            </Link>
                        )}
                        {tooLong && (
                            <Link href={`/t/${tenantSlug}/audits/requests/${encodeURIComponent(dataset.request.id)}`} className={cn(buttonVariants({ variant: 'primary', size: 'sm' }))} id="client-data-request">
                                {t('detail.openRequest')}
                            </Link>
                        )}
                    </div>
                ) : undefined
            }
            loading={isLoading || (!dataset && !error)}
            error={error && !dataset ? { message: extractMutationError(error, t('loadFailed')), onRetry: () => void mutate() } : null}
            id="client-data-detail"
        >
            {dataset && (
                <div className="space-y-section">
                    {/* It outlives the panel of the running import, so the end is read out too. */}
                    <p className="sr-only" role="status" id="client-data-announcement">
                        {announcement}
                    </p>
                    {uses.length > 0 && (
                        <InlineNotice variant="warning" title={words.problem('DATASET_IN_USE')} id="client-data-in-use">
                            <ul>
                                {uses.map(({ id, kind, number }) => (
                                    <li key={id}>
                                        <TextLink href={USED_BY[kind].href(tenantSlug, id)}>{t(`detail.${USED_BY[kind].said}`, { number })}</TextLink>
                                    </li>
                                ))}
                            </ul>
                        </InlineNotice>
                    )}
                    {isRunningDataset(dataset.status) && <RunningPanel dataset={dataset} />}
                    {(dataset.status === 'REFUSED' || dataset.status === 'FAILED') && (
                        <InlineNotice variant="error" title={dataset.status === 'REFUSED' ? t('detail.refusedTitle') : t('detail.failedTitle')} id="client-data-why">
                            <p>
                                {dataset.failureCode === 'HAS_REFUSED_ROWS'
                                    ? t('detail.refusedRows', { count: dataset.refusedRows })
                                    : dataset.sameAs === 'WITHOUT_ROWS'
                                      ? t('detail.sameWithoutRows')
                                      : dataset.sameAs === 'DELETED'
                                        ? t('detail.sameDeleted')
                                        : words.problem(dataset.failureCode, { line: dataset.failureLine, limit: dataset.failureLimit, held: dataset.rowsHeld, rows: dataset.rowsTotal, workbook: dataset.file.kind === 'xlsx' })}
                            </p>
                            {dataset.sameAsId && dataset.sameAs !== 'DELETED' && (
                                <TextLink href={datasetHref(tenantSlug, dataset.sameAsId)} id="client-data-same">
                                    {t('detail.existing')}
                                </TextLink>
                            )}
                        </InlineNotice>
                    )}
                    {dataset.status === 'CANCELLED' && (
                        <InlineNotice variant="info" title={t('detail.cancelledTitle')}>
                            {t('detail.cancelledBy', { name: dataset.cancelledBy?.name ?? t('someone'), date: dataset.endedAt ? words.moment(dataset.endedAt) : '' })}
                        </InlineNotice>
                    )}
                    {dataset.status === 'DELETED' && (
                        <InlineNotice variant="info" title={t('detail.deletedTitle')} id="client-data-deleted">
                            {t('detail.deletedBy', { name: dataset.deletedBy?.name ?? t('someone'), date: dataset.deletedAt ? words.moment(dataset.deletedAt) : '' })}
                        </InlineNotice>
                    )}
                    {dataset.status === 'REFUSED' && dataset.refusedRows > 0 && dataset.can.readRefusals && <RefusedRows tenantSlug={tenantSlug} dataset={dataset} />}
                    {complete ? <CompletePanel tenantSlug={tenantSlug} dataset={dataset} onChanged={mutate} /> : <DatasetFacts tenantSlug={tenantSlug} dataset={dataset} />}
                    <RemoveDialog dataset={dataset} open={asking} setOpen={setAsking} onConfirm={remove} />
                </div>
            )}
        </EntityDetailLayout>
    );
}
