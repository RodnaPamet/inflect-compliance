'use client';

/**
 * CRM's sales report (Inflect Business P11.2). The filters are the URL's
 * (the page reads them on the server), and the period and the owner are also
 * what a person's report remembers between visits: opened with no period or
 * owner in the URL, the report restores the last ones chosen, relative
 * periods staying relative ("last 30 days" is the last 30 days whenever it
 * is opened). The figures, their records and their exports are read with one
 * query, so a headline drills into the rows it counts.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { useReportAssistantContext } from '@/components/assistant/assistant-page-context';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { useLocalStorage } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import type { CrmSalesMetricId } from '@/lib/crm/sales-metrics';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { useCrmT } from '../_shared/use-crm-ui';
import { MetricCards } from './MetricCards';
import { MetricRecords } from './MetricRecords';
import { ReportFilters, type ReportPipelineOption } from './ReportFilters';
import {
    currenciesOf,
    metricsApiQuery,
    metricsPath,
    reportSearch,
    restoredQuery,
    savedFiltersOf,
    type CrmReportQuery,
    type CrmSalesReportRow,
    type SavedReportFilters,
} from './report-ui';

interface Props {
    initialReport: CrmSalesReportRow;
    initialQuery: CrmReportQuery;
    /** The API path the server read `initialReport` with. */
    initialPath: string;
    initialMetric: CrmSalesMetricId | null;
    /** The URL named no period and no owner: the person's saved ones apply. */
    restoreSaved: boolean;
    /** The URL's period was refused and the default read instead. */
    refused: boolean;
    pipelines: readonly ReportPipelineOption[];
    reviewsFinance: boolean;
}

/** Keep the report's filters and the open drill-down in the URL without a navigation. */
function writeLocation(q: CrmReportQuery, metric: CrmSalesMetricId | null): void {
    const url = new URL(window.location.href);
    url.search = reportSearch(q, metric);
    window.history.replaceState(window.history.state, '', url.toString());
}

export function ReportsClient({ initialReport, initialQuery, initialPath, initialMetric, restoreSaved, refused, pipelines, reviewsFinance }: Props) {
    const t = useCrmT();
    const { tenantSlug } = useTenantContext();
    const [query, setQuery] = useState<CrmReportQuery>(initialQuery);
    const [metric, setMetric] = useState<CrmSalesMetricId | null>(initialMetric);
    const [saved, setSaved] = useLocalStorage<SavedReportFilters | null>(`crm-report:${tenantSlug}`, null);
    // Restore once, and never over a choice made on this visit.
    const settled = useRef(!restoreSaved);

    useEffect(() => {
        if (settled.current || saved === null) return;
        settled.current = true;
        const next = restoredQuery(query, saved);
        if (next) {
            // eslint-disable-next-line react-hooks/set-state-in-effect -- the saved choice lives in browser storage, readable only after hydration
            setQuery(next);
            writeLocation(next, metric);
        }
    }, [saved, query, metric]);

    const change = useCallback(
        (next: CrmReportQuery) => {
            settled.current = true;
            setQuery(next);
            setSaved(savedFiltersOf(next));
            writeLocation(next, metric);
        },
        [metric, setSaved],
    );

    const openMetric = useCallback(
        (id: CrmSalesMetricId | null) => {
            setMetric(id);
            writeLocation(query, id);
        },
        [query],
    );

    // The assistant hears of the figures on screen in its tools' own words (#6958): a preset is a number of days there.
    const tellAssistant = useReportAssistantContext();
    useEffect(() => {
        const asked = Object.entries(metricsApiQuery(query)).map(([key, value]) => [key, String(value)]);
        tellAssistant({ filters: Object.fromEntries([...asked, ...(metric ? [['metricId', metric]] : [])]) });
        return () => tellAssistant({});
    }, [tellAssistant, query, metric]);

    const path = metricsPath(query);
    const read = useTenantSWR<CrmSalesReportRow>(path, { fallbackData: path === initialPath ? initialReport : undefined });
    const report = read.data ?? null;
    const currencies = useMemo(() => (report ? currenciesOf(report) : []), [report]);

    return (
        <DashboardLayout
            data-testid="crm-reports"
            header={{
                title: t('crm.reports.title'),
                description: t('crm.reports.description'),
                meta: report ? (
                    <span className="text-sm text-content-muted" id="crm-report-period-label">
                        {t('crm.reports.periodLabel', {
                            from: formatDate(`${report.period.from}T12:00:00Z`),
                            to: formatDate(`${report.period.to}T12:00:00Z`),
                            zone: report.period.timeZone,
                            time: formatDateTime(report.computedAt),
                        })}
                    </span>
                ) : undefined,
            }}
        >
            {refused && (
                <InlineNotice variant="warning" id="crm-report-refused">
                    {t('crm.reports.refused')}
                </InlineNotice>
            )}
            <ReportFilters query={query} onChange={change} pipelines={pipelines} currencies={currencies} />
            {read.error && (
                <InlineNotice variant="error" id="crm-report-error">
                    {report ? t('crm.reports.updateFailed') : t('crm.common.loadFailed')}
                </InlineNotice>
            )}
            {report && <MetricCards report={report} open={metric} onOpen={(id) => openMetric(metric === id ? null : id)} updating={read.isLoading} />}
            {report && metric && (
                <MetricRecords
                    key={metric}
                    metricId={metric}
                    query={query}
                    report={report}
                    reviewsFinance={reviewsFinance}
                    onClose={() => openMetric(null)}
                />
            )}
        </DashboardLayout>
    );
}
