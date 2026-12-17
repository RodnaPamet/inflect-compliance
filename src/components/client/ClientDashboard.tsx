'use client';

/**
 * A CLIENT'S DASHBOARD (Infleqt Audit 4c, #6244; owner decisions 89-92): the
 * summary above the request list on a person's home in the Client namespace.
 * The figures are `getClientDashboard`'s, read on the server for the page's
 * address: a manager switches between the company's requests and their own
 * (`?view=mine`); a contributor's are always their own.
 *
 * With nothing asked in an open audit it says so in words: a row of zeros
 * would read as "all done".
 */
import { useTranslations } from 'next-intl';
import Link from 'next/link';

import { cardVariants } from '@/components/ui/card';
import { KpiFilterCard } from '@/components/ui/kpi-filter-card';
import { KpiStrip } from '@/components/ui/kpi-strip';
import { StatusBadge } from '@/components/ui/status-badge';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { Heading } from '@/components/ui/typography';
import { formatDate } from '@inflect/ui/lib/format-date';
import { cn } from '@inflect/ui/lib/cn';
import type { ClientDashboard as ClientDashboardData, ClientDashboardRequest } from '@/app-layer/usecases/client-dashboard';

function RequestList({
    id,
    tenantSlug,
    title,
    count,
    items,
    empty,
}: {
    id: string;
    tenantSlug: string;
    title: string;
    count: number;
    items: ClientDashboardRequest[];
    empty: string;
}) {
    const t = useTranslations('clientDashboard');
    return (
        <section id={id} className={cn(cardVariants(), 'space-y-compact')} aria-label={title}>
            <Heading level={3} as="h2">
                {title} <span className="text-content-muted">({count})</span>
            </Heading>
            {items.length === 0 ? (
                <p className="text-sm text-content-muted">{empty}</p>
            ) : (
                <ul className="max-h-40 space-y-tight overflow-y-auto text-sm">
                    {items.map((r) => (
                        <li key={r.id} className="flex flex-wrap items-center gap-x-compact gap-y-tight">
                            <Link
                                href={`/t/${encodeURIComponent(tenantSlug)}/client/requests/${encodeURIComponent(r.id)}`}
                                className="font-medium text-content-default hover:underline wrap-anywhere"
                            >
                                {`${r.label} · ${r.title}`}
                            </Link>
                            <span className="text-content-muted">{r.auditTitle}</span>
                            {r.dueDate && <span className="whitespace-nowrap text-content-muted">{formatDate(r.dueDate)}</span>}
                            {r.overdue && (
                                <StatusBadge variant="error" size="sm">
                                    {t('overdue')}
                                </StatusBadge>
                            )}
                        </li>
                    ))}
                </ul>
            )}
            {count > items.length && (
                <p className="text-xs text-content-muted" id={`${id}-more`}>
                    {t('more', { count: count - items.length })}
                </p>
            )}
        </section>
    );
}

export function ClientDashboard({ tenantSlug, data }: { tenantSlug: string; data: ClientDashboardData }) {
    const t = useTranslations('clientDashboard');
    const home = `/t/${encodeURIComponent(tenantSlug)}/client`;
    const f = data.figures;

    return (
        <div className="space-y-default" id="client-dashboard" data-view={data.view}>
            {data.canChooseView && (
                <ToggleGroup
                    ariaLabel={t('viewAria')}
                    options={[
                        { value: 'COMPANY', label: t('viewCompany'), href: home, id: 'client-dashboard-view-company' },
                        { value: 'MINE', label: t('viewMine'), href: `${home}?view=mine`, id: 'client-dashboard-view-mine' },
                    ]}
                    selected={data.view}
                />
            )}
            {f === null ? (
                <p className="text-sm text-content-muted" id="client-dashboard-nothing">
                    {data.view === 'MINE' ? t('nothingMine') : t('nothingCompany')}
                </p>
            ) : (
                <>
                    <KpiStrip aria-label={t('figuresAria')} columns="md:grid-cols-5">
                        <KpiFilterCard id="client-dashboard-waiting" label={t('waiting')} value={f.waiting} description={t('waitingHint')} />
                        <KpiFilterCard
                            id="client-dashboard-overdue"
                            label={t('overdueTile')}
                            value={f.overdue}
                            tone={f.overdue > 0 ? 'critical' : 'default'}
                            description={t('overdueHint')}
                        />
                        <KpiFilterCard
                            id="client-dashboard-upcoming"
                            label={t('upcomingTile', { days: f.upcoming.days })}
                            value={f.upcoming.count}
                            description={t('upcomingHint')}
                        />
                        <KpiFilterCard id="client-dashboard-with-auditor" label={t('withAuditor')} value={f.withAuditor} description={t('withAuditorHint')} />
                        <KpiFilterCard id="client-dashboard-accepted" label={t('accepted')} value={f.accepted} tone="success" description={t('acceptedHint')} />
                    </KpiStrip>
                    <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                        <RequestList
                            id="client-dashboard-returned"
                            tenantSlug={tenantSlug}
                            title={t('returnedTitle')}
                            count={f.returned.count}
                            items={f.returned.items}
                            empty={t('returnedEmpty')}
                        />
                        <RequestList
                            id="client-dashboard-upcoming-list"
                            tenantSlug={tenantSlug}
                            title={t('upcomingTitle', { days: f.upcoming.days })}
                            count={f.upcoming.count}
                            items={f.upcoming.items}
                            empty={t('upcomingEmpty', { days: f.upcoming.days })}
                        />
                    </div>
                </>
            )}
        </div>
    );
}
