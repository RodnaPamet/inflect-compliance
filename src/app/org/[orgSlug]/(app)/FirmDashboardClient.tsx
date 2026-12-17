'use client';

/**
 * The firm dashboard across clients (Infleqt Audit 4b, #6243; owner decisions
 * 85-88): an audit firm's organization home. The figures are
 * `getFirmDashboard`'s, read on the server: firm totals over the clients that
 * have an open audit, then one row per client the reader may see, most overdue
 * first, each opening that client's audit dashboard.
 *
 * A firm with no client, or none with an open audit, is told so: a total over
 * no audit is not a zero.
 */
import Link from 'next/link';
import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { AlertTriangle, Building2, CalendarClock, Inbox, ShieldAlert } from 'lucide-react';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import KpiCard from '@/components/ui/KpiCard';
import { DataTable, createColumns } from '@/components/ui/table';
import { TableTitleCell } from '@/components/ui/table-title-cell';
import type { FirmClientRow, FirmDashboard } from '@/app-layer/usecases/firm-dashboard';

const figure = (row: FirmClientRow, pick: (f: NonNullable<FirmClientRow['figures']>) => number) =>
    row.figures ? pick(row.figures) : null;

export default function FirmDashboardClient({ orgSlug, data }: { orgSlug: string; data: FirmDashboard }) {
    const t = useTranslations('firmDashboard');

    const columns = useMemo(
        () =>
            createColumns<FirmClientRow>([
                {
                    id: 'client',
                    header: t('table.client'),
                    cell: ({ row }) => (
                        <TableTitleCell>
                            <Link
                                href={`/t/${row.original.slug}/dashboard${row.original.audit ? `?audit=${encodeURIComponent(row.original.audit.id)}` : ''}`}
                                className="hover:underline"
                            >
                                {row.original.name}
                            </Link>
                        </TableTitleCell>
                    ),
                },
                {
                    id: 'audit',
                    header: t('table.audit'),
                    cell: ({ row }) =>
                        row.original.audit ? (
                            <span className="wrap-anywhere">{row.original.audit.title}</span>
                        ) : (
                            <span className="text-content-muted" data-testid={`firm-dashboard-gap-${row.original.tenantId}`}>
                                {t(`gap.${row.original.gap ?? 'NO_OPEN_AUDIT'}`)}
                            </span>
                        ),
                },
                {
                    id: 'overdue',
                    header: t('table.overdue'),
                    cell: ({ row }) => figure(row.original, (f) => f.overdue) ?? '—',
                },
                {
                    id: 'awaitingReview',
                    header: t('table.awaitingReview'),
                    cell: ({ row }) => figure(row.original, (f) => f.awaitingReview) ?? '—',
                },
                {
                    id: 'upcoming',
                    header: t('table.upcoming'),
                    cell: ({ row }) => figure(row.original, (f) => f.upcoming) ?? '—',
                },
                {
                    id: 'openRequests',
                    header: t('table.openRequests'),
                    cell: ({ row }) => figure(row.original, (f) => f.openRequests) ?? '—',
                },
                {
                    id: 'findings',
                    header: t('table.findings'),
                    cell: ({ row }) =>
                        row.original.figures
                            ? t('findingsCell', {
                                  critical: row.original.figures.openFindings.CRITICAL,
                                  high: row.original.figures.openFindings.HIGH,
                                  other: row.original.figures.openFindings.MEDIUM + row.original.figures.openFindings.LOW,
                              })
                            : '—',
                },
            ]),
        [t],
    );

    if (data.clients.length === 0) {
        return (
            <DashboardLayout header={{ title: t('title'), description: t('description') }} data-testid="firm-dashboard">
                <div id="firm-dashboard-no-clients">
                    <EmptyState
                        icon={Building2}
                        title={t('noClientsTitle')}
                        description={t('noClientsBody')}
                        primaryAction={{ label: t('openClients'), href: `/org/${orgSlug}/tenants` }}
                    />
                </div>
            </DashboardLayout>
        );
    }

    const totals = data.totals;
    return (
        <DashboardLayout header={{ title: t('title'), description: t('description') }} data-testid="firm-dashboard">
            {totals ? (
                <div className="space-y-compact">
                    <div className="grid grid-cols-1 gap-default sm:grid-cols-2 lg:grid-cols-4">
                        <KpiCard id="firm-dashboard-overdue" label={t('kpi.overdue')} value={totals.overdue} icon={AlertTriangle} trendPolarity="down-good" subtitle={t('kpi.overdueHint')} />
                        <KpiCard id="firm-dashboard-awaiting" label={t('kpi.awaitingReview')} value={totals.awaitingReview} icon={Inbox} trendPolarity="down-good" subtitle={t('kpi.awaitingReviewHint')} />
                        <KpiCard id="firm-dashboard-upcoming" label={t('kpi.upcoming', { days: data.days })} value={totals.upcoming} icon={CalendarClock} trendPolarity="neutral" subtitle={t('kpi.upcomingHint')} />
                        <KpiCard id="firm-dashboard-findings" label={t('kpi.findings')} value={totals.criticalFindings + totals.highFindings} icon={ShieldAlert} trendPolarity="down-good" subtitle={t('kpi.findingsHint')} />
                    </div>
                    <p className="text-sm text-content-muted" id="firm-dashboard-counted">
                        {t('countedClients', { count: totals.clientsCounted })}
                    </p>
                </div>
            ) : (
                <div id="firm-dashboard-none-counted">
                    <EmptyState icon={Building2} title={t('noneCountedTitle')} description={t('noneCountedBody')} />
                </div>
            )}

            {data.truncated && (
                <InlineNotice variant="info" id="firm-dashboard-truncated">
                    {t('truncated')}
                </InlineNotice>
            )}

            <DataTable<FirmClientRow>
                data={data.clients}
                columns={columns}
                getRowId={(r) => r.tenantId}
                selectionEnabled={false}
                data-testid="firm-dashboard-table"
            />
        </DashboardLayout>
    );
}
