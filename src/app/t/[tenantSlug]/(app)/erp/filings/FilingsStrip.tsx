'use client';

/**
 * What needs somebody first (Inflect Business P19): filings past their day,
 * the next one due, and submissions without an outcome. Under it the switch
 * between the page's four views.
 */
import { useTranslations } from 'next-intl';
import { KPIStat } from '@/components/ui/metric';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { FILING_VIEWS, filingViewOf, type CalendarRowWire, type FilingView } from '@/lib/erp/filing/filing-ui';
import { formatDate } from '@inflect/ui/lib/format-date';
import { FilingsNav } from './FilingsNav';
import { useFilingPeriod } from './use-filing-words';

export function FilingsStrip({
    tenantSlug,
    rows,
    unresolved,
    view,
    onView,
}: {
    tenantSlug: string;
    /** The year's filings, or null while they are read. */
    rows: readonly CalendarRowWire[] | null;
    unresolved: number | null;
    view: FilingView;
    onView: (view: FilingView) => void;
}) {
    const t = useTranslations('modules');
    const period = useFilingPeriod();
    const none = <span className="text-content-muted">—</span>;
    const overdue = rows ? rows.filter((r) => r.overdue).length : null;
    // The rows come by due day, so the first one still open is the next.
    const next = rows?.find((r) => !r.settled && !r.overdue && r.position === 'IN_SCOPE' && (r.correctionDueDay ?? r.dueDay)) ?? null;
    const nextDay = next ? (next.correctionDueDay ?? next.dueDay) : null;
    return (
        <div className="space-y-default">
            <FilingsNav tenantSlug={tenantSlug} active="register" />
            <div className="grid grid-cols-2 gap-default md:grid-cols-3" id="erp-filings-status">
                <KPIStat
                    size="sm"
                    label={t('erp.filings.kpi.overdue')}
                    value={overdue ?? none}
                    description={overdue ? t('erp.filings.kpi.overdueDesc') : undefined}
                    tone={overdue ? 'critical' : 'default'}
                    data-testid="erp-filings-kpi-overdue"
                />
                <KPIStat
                    size="sm"
                    label={t('erp.filings.kpi.next')}
                    value={nextDay ? formatDate(nextDay) : none}
                    description={next ? `${t(`erp.filings.service.${next.service}`)}, ${period(next.periodLabel, true)}` : undefined}
                    data-testid="erp-filings-kpi-next"
                />
                <KPIStat
                    size="sm"
                    label={t('erp.filings.kpi.unresolved')}
                    value={unresolved ?? none}
                    description={unresolved ? t('erp.filings.kpi.unresolvedDesc') : undefined}
                    tone={unresolved ? 'attention' : 'default'}
                    data-testid="erp-filings-kpi-unresolved"
                />
            </div>
            <div className="max-w-full overflow-x-auto">
                <ToggleGroup
                    size="sm"
                    ariaLabel={t('erp.filings.view.label')}
                    selected={view}
                    selectAction={(value) => onView(filingViewOf(value))}
                    options={FILING_VIEWS.map((value) => ({ value, id: `erp-filings-view-${value}`, label: t(`erp.filings.view.${value}`) }))}
                />
            </div>
        </div>
    );
}
