'use client';

/**
 * The suppression list (Inflect Business P09.1b): every address the workspace
 * must not write to, shown only as its first character and domain, with why
 * and since when. A stop holds over any list, segment or import until a sales
 * manager lifts it; lifting is a new fact, and the stop stays on record.
 *
 * "In force" lists the stops that hold now; "every fact" lists stops and
 * lifts as they were recorded.
 */
import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { Plus } from 'lucide-react';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { createColumns } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import type { CrmPage } from '../_shared/crm-ui';
import { LoadMoreFooter } from '../_shared/LoadMoreFooter';
import { useCrmList } from '../_shared/use-crm-list';
import { useCrmT } from '../_shared/use-crm-ui';
import { LiftSuppressionModal } from './LiftSuppressionModal';
import { SUPPRESSION_KIND_VARIANT, marketingListPath, type MarketingScope, type SuppressionWire } from './marketing-ui';
import { RecordSuppressionModal } from './RecordSuppressionModal';

export function SuppressionsView({
    scope,
    initial,
    switches,
    hold,
    liftsSuppressions,
}: {
    scope: MarketingScope;
    initial: { path: string; page: CrmPage<SuppressionWire> };
    switches: ReactNode;
    /** The workspace's campaign hold, when there is one. */
    hold: ReactNode;
    liftsSuppressions: boolean;
}) {
    const t = useCrmT();
    const [recording, setRecording] = useState(false);
    const [lifting, setLifting] = useState<SuppressionWire | null>(null);
    const [notice, setNotice] = useState<{ tone: 'success' | 'info'; text: string } | null>(null);

    const path = marketingListPath('suppressions', scope);
    const pageAfter = useCallback((cursor: string) => marketingListPath('suppressions', scope, cursor), [scope]);
    const list = useCrmList<SuppressionWire>(path, pageAfter, initial);

    const columns = useMemo(
        () =>
            createColumns<SuppressionWire>([
                {
                    id: 'address',
                    header: t('crm.marketing.suppressions.colAddress'),
                    accessorFn: (r) => r.addressHint,
                    cell: ({ row }) => <span className="font-medium text-content-default">{row.original.addressHint}</span>,
                },
                {
                    id: 'kind',
                    header: t('crm.marketing.suppressions.colKind'),
                    accessorFn: (r) => r.kind,
                    cell: ({ row }) => (
                        <StatusBadge variant={SUPPRESSION_KIND_VARIANT[row.original.kind as keyof typeof SUPPRESSION_KIND_VARIANT] ?? 'neutral'}>
                            {t(`crm.marketing.suppressionKind.${row.original.kind}`)}
                        </StatusBadge>
                    ),
                },
                {
                    id: 'code',
                    header: t('crm.marketing.suppressions.colCode'),
                    accessorFn: (r) => r.code,
                    cell: ({ row }) => (
                        <span className="text-content-muted">
                            {t(`crm.marketing.${row.original.kind === 'LIFTED' ? 'liftCode' : 'suppressionCode'}.${row.original.code}`)}
                        </span>
                    ),
                },
                {
                    id: 'source',
                    header: t('crm.marketing.suppressions.colSource'),
                    accessorFn: (r) => r.source,
                    cell: ({ row }) => <span className="text-content-muted">{t(`crm.marketing.suppressionSource.${row.original.source}`)}</span>,
                },
                {
                    id: 'current',
                    header: t('crm.marketing.suppressions.colCurrent'),
                    accessorFn: (r) => (r.current ? 1 : 0),
                    cell: ({ row }) => (
                        <span className="text-content-muted">
                            {t(row.original.current ? 'crm.marketing.suppressions.latest' : 'crm.marketing.suppressions.superseded')}
                        </span>
                    ),
                },
                {
                    id: 'when',
                    header: t('crm.marketing.suppressions.colWhen'),
                    accessorFn: (r) => r.occurredAt,
                    cell: ({ row }) => <span className="whitespace-nowrap text-content-muted">{formatDateTime(row.original.occurredAt)}</span>,
                },
                ...(liftsSuppressions
                    ? [
                          {
                              id: 'actions',
                              header: '',
                              enableSorting: false,
                              cell: ({ row }: { row: { original: SuppressionWire } }) =>
                                  row.original.current && row.original.kind === 'SUPPRESSED' ? (
                                      <Button
                                          variant="secondary"
                                          size="sm"
                                          onClick={() => {
                                              setNotice(null);
                                              setLifting(row.original);
                                          }}
                                          id={`crm-marketing-suppression-lift-${row.original.id}`}
                                      >
                                          {t('crm.marketing.suppressions.lift')}
                                      </Button>
                                  ) : null,
                          },
                      ]
                    : []),
            ]),
        [t, liftsSuppressions],
    );

    return (
        <EntityListPage<SuppressionWire>
            header={{
                back: { smart: true },
                title: t('crm.marketing.title'),
                description: t('crm.marketing.suppressions.description'),
                actions: (
                    <Button
                        variant="secondary"
                        icon={<Plus />}
                        onClick={() => {
                            setNotice(null);
                            setRecording(true);
                        }}
                        id="crm-marketing-suppression-new"
                    >
                        {t('crm.marketing.suppressions.newSuppression')}
                    </Button>
                ),
            }}
            kpis={switches}
            banner={
                <>
                    {hold}
                    {list.failed ? (
                        <InlineNotice variant="error" id="crm-marketing-suppressions-error">
                            {t('crm.common.loadFailed')}
                        </InlineNotice>
                    ) : notice ? (
                        <InlineNotice variant={notice.tone} id="crm-marketing-suppressions-notice">
                            {notice.text}
                        </InlineNotice>
                    ) : null}
                </>
            }
            table={{
                data: list.rows,
                columns,
                getRowId: (r) => r.id,
                selectionEnabled: false,
                'data-testid': 'crm-marketing-suppressions-table',
                resourceName: (plural) => (plural ? t('crm.marketing.suppressions.resourcePlural') : t('crm.marketing.suppressions.resourceSingular')),
                emptyState: (
                    <EmptyState
                        title={t(scope === 'current' ? 'crm.marketing.suppressions.emptyTitle' : 'crm.marketing.suppressions.emptyPastTitle')}
                        description={t(scope === 'current' ? 'crm.marketing.suppressions.emptyDesc' : 'crm.marketing.suppressions.emptyPastDesc')}
                    />
                ),
            }}
            tableFooter={<LoadMoreFooter list={list} id="crm-marketing-suppressions-more" />}
        >
            {recording && (
                <RecordSuppressionModal
                    onClose={() => setRecording(false)}
                    onRecorded={(replayed) => {
                        setRecording(false);
                        list.reload();
                        setNotice({
                            tone: replayed ? 'info' : 'success',
                            text: t(replayed ? 'crm.marketing.suppressions.alreadyStopped' : 'crm.marketing.suppressions.recorded'),
                        });
                    }}
                />
            )}
            {lifting && (
                <LiftSuppressionModal
                    suppression={lifting}
                    onClose={() => setLifting(null)}
                    onLifted={() => {
                        setLifting(null);
                        list.reload();
                        setNotice({ tone: 'success', text: t('crm.marketing.suppressions.lifted') });
                    }}
                />
            )}
        </EntityListPage>
    );
}
