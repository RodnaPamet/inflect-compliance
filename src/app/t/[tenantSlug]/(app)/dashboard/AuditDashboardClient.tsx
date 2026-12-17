'use client';

/**
 * The audit dashboard for one client (Infleqt Audit 4a, #6242; owner
 * decisions 81-84): the workspace dashboard of an audit-edition workspace,
 * for the one audit the picker names. The figures are `getAuditDashboard`'s,
 * read on the server; the picker only changes the URL, and every tile links to
 * the request list filtered to what it counted.
 *
 * A workspace with no audit is said to have none, never shown as a dashboard
 * of zeros: an audit that does not exist is not one with nothing outstanding.
 */
import { useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { AlertTriangle, CalendarClock, ClipboardList, Inbox } from 'lucide-react';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { Card } from '@/components/ui/card';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { EmptyState } from '@/components/ui/empty-state';
import KpiCard from '@/components/ui/KpiCard';
import { StatusBadge } from '@/components/ui/status-badge';
import { StatusBreakdown, type StatusBreakdownVariant } from '@/components/ui/status-breakdown';
import { TextLink } from '@/components/ui/text-link';
import { Heading } from '@/components/ui/typography';
import { formatDate } from '@inflect/ui/lib/format-date';
import type { AuditDashboard } from '@/app-layer/usecases/audit-dashboard';

const STATUS_ORDER = ['DRAFT', 'OPEN', 'SUBMITTED', 'RETURNED', 'ACCEPTED', 'CANCELLED'] as const;
const STATUS_VARIANT: Record<(typeof STATUS_ORDER)[number], StatusBreakdownVariant> = {
    DRAFT: 'neutral',
    OPEN: 'info',
    SUBMITTED: 'brand',
    RETURNED: 'warning',
    ACCEPTED: 'success',
    CANCELLED: 'neutral',
};
const SEVERITY_ORDER = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] as const;
const SEVERITY_VARIANT: Record<(typeof SEVERITY_ORDER)[number], StatusBreakdownVariant> = {
    CRITICAL: 'error',
    HIGH: 'warning',
    MEDIUM: 'info',
    LOW: 'neutral',
};

export default function AuditDashboardClient({ tenantSlug, data }: { tenantSlug: string; data: AuditDashboard }) {
    const t = useTranslations('auditDashboard');
    const tRequest = useTranslations('audits.evidenceRequests.status');
    const tSeverity = useTranslations('findings.severityOptions');
    const router = useRouter();

    const options = useMemo<ComboboxOption[]>(
        () =>
            data.audits.map((a) => ({
                value: a.id,
                label: `${a.title} · ${t(`auditStatus.${a.status}`)}`,
            })),
        [data.audits, t],
    );

    const picker =
        data.audit && options.length > 1 ? (
            <div className="w-full sm:w-72">
                <Combobox
                    id="audit-dashboard-audit"
                    selected={options.find((o) => o.value === data.audit?.id) ?? null}
                    setSelected={(opt) => {
                        if (opt && opt.value !== data.audit?.id) {
                            router.push(`/t/${tenantSlug}/dashboard?audit=${encodeURIComponent(opt.value)}`);
                        }
                    }}
                    options={options}
                    placeholder={t('pickAudit')}
                    matchTriggerWidth
                    buttonProps={{ className: 'w-full', 'aria-label': t('pickAudit') }}
                />
            </div>
        ) : null;

    if (!data.audit || !data.requests) {
        return (
            <DashboardLayout header={{ title: t('title'), description: t('noAuditDescription') }} data-testid="audit-dashboard">
                <div id="audit-dashboard-no-audit">
                    <EmptyState
                        icon={ClipboardList}
                        title={t('noAuditTitle')}
                        description={t('noAuditBody')}
                        primaryAction={{ label: t('openAudits'), href: `/t/${tenantSlug}/audits` }}
                    />
                </div>
            </DashboardLayout>
        );
    }

    const audit = data.audit;
    const r = data.requests;
    const list = (params: Record<string, string>) =>
        `/t/${tenantSlug}/audits/requests?${new URLSearchParams({ audit: audit.id, ...params }).toString()}`;

    const statusItems = STATUS_ORDER.flatMap((s) => {
        const value = r.byStatus[s];
        return value === null ? [] : [{ id: s, label: tRequest(s), value, variant: STATUS_VARIANT[s] }];
    });

    return (
        <DashboardLayout
            header={{
                title: t('title'),
                description: t('description', { audit: audit.title, status: t(`auditStatus.${audit.status}`) }),
                actions: picker,
            }}
            data-testid="audit-dashboard"
        >
            <div className="grid grid-cols-1 gap-default sm:grid-cols-2 lg:grid-cols-4">
                <KpiCard
                    id="audit-dashboard-total"
                    label={t('kpi.total')}
                    value={r.total}
                    icon={ClipboardList}
                    trendPolarity="neutral"
                    onClick={() => router.push(list({}))}
                />
                <KpiCard
                    id="audit-dashboard-awaiting"
                    label={t('kpi.awaitingReview')}
                    value={r.awaitingReview}
                    icon={Inbox}
                    trendPolarity="down-good"
                    subtitle={t('kpi.awaitingReviewHint')}
                    onClick={() => router.push(list({ status: 'SUBMITTED' }))}
                />
                <KpiCard
                    id="audit-dashboard-overdue"
                    label={t('kpi.overdue')}
                    value={r.overdue}
                    icon={AlertTriangle}
                    trendPolarity="down-good"
                    subtitle={t('kpi.overdueHint')}
                    onClick={() => router.push(list({ overdue: 'OVERDUE' }))}
                />
                <KpiCard
                    id="audit-dashboard-upcoming"
                    label={t('kpi.upcoming', { days: r.upcoming.days })}
                    value={r.upcoming.count}
                    icon={CalendarClock}
                    trendPolarity="neutral"
                    subtitle={t('kpi.upcomingHint')}
                />
            </div>

            <div className="grid grid-cols-1 gap-default lg:grid-cols-2">
                <Card className="space-y-default" id="audit-dashboard-status">
                    <Heading level={2}>{t('byStatusTitle')}</Heading>
                    <StatusBreakdown
                        items={statusItems}
                        ariaLabel={t('byStatusTitle')}
                        emptyState={<p className="text-sm text-content-muted" id="audit-dashboard-no-requests">{t('noRequests')}</p>}
                    />
                </Card>

                <Card className="space-y-default" id="audit-dashboard-findings">
                    <Heading level={2}>{t('findingsTitle')}</Heading>
                    {data.findings ? (
                        <>
                            <StatusBreakdown
                                items={SEVERITY_ORDER.map((s) => ({
                                    id: s,
                                    label: tSeverity(s),
                                    value: data.findings!.open[s],
                                    variant: SEVERITY_VARIANT[s],
                                }))}
                                ariaLabel={t('findingsTitle')}
                                emptyState={
                                    <p className="text-sm text-content-muted" id="audit-dashboard-no-open-findings">
                                        {t('noOpenFindings')}
                                    </p>
                                }
                            />
                            <p className="text-sm text-content-muted" id="audit-dashboard-closed-findings">
                                {t('closedFindings', { count: data.findings.closed })}
                            </p>
                        </>
                    ) : (
                        <p className="text-sm text-content-muted" id="audit-dashboard-findings-hidden">
                            {t('findingsHidden')}
                        </p>
                    )}
                </Card>
            </div>

            <Card className="space-y-default" id="audit-dashboard-upcoming-list">
                <Heading level={2}>{t('upcomingTitle', { days: r.upcoming.days })}</Heading>
                {r.upcoming.items.length === 0 ? (
                    <p className="text-sm text-content-muted" id="audit-dashboard-no-upcoming">
                        {t('noUpcoming', { days: r.upcoming.days })}
                    </p>
                ) : (
                    <ul className="divide-y divide-border-subtle">
                        {r.upcoming.items.map((item) => (
                            <li key={item.id} className="flex flex-wrap items-center justify-between gap-compact py-2">
                                <TextLink href={`/t/${tenantSlug}/audits/requests/${item.id}`} className="min-w-0 wrap-anywhere">
                                    {`R-${item.number} · ${item.title}`}
                                </TextLink>
                                <span className="flex items-center gap-compact text-sm text-content-muted">
                                    <StatusBadge variant={item.status === 'RETURNED' ? 'warning' : 'info'} size="sm">
                                        {tRequest(item.status)}
                                    </StatusBadge>
                                    {formatDate(item.dueDate)}
                                </span>
                            </li>
                        ))}
                    </ul>
                )}
                {r.upcoming.count > r.upcoming.items.length && (
                    <p className="text-sm text-content-muted" id="audit-dashboard-upcoming-more">
                        {t('upcomingMore', { count: r.upcoming.count - r.upcoming.items.length })}
                    </p>
                )}
            </Card>
        </DashboardLayout>
    );
}
