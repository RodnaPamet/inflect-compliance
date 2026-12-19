import { getTenantCtx } from '@/app-layer/context';
import { listCrmPipelines } from '@/app-layer/usecases/crm/pipelines';
import { isCrmFinanceReviewer } from '@/app-layer/usecases/crm/policy';
import { getCrmSalesMetrics } from '@/app-layer/usecases/crm/sales-metrics';
import { AppError } from '@/lib/errors/types';
import { toWire } from '../quotes/quote-ui';
import { metricOf, metricsApiQuery, metricsPath, namesSavedFilters, reportQueryOf } from './report-ui';
import { ReportsClient } from './ReportsClient';

export const dynamic = 'force-dynamic';

/**
 * CRM's sales report (Inflect Business P11.2): the six figures of the metric
 * dictionary for a period, an owner, a pipeline and a currency, each one
 * drilling into the records it counts. The figures are read here, through
 * the usecase the API uses, for the filters in the URL; the browser then asks
 * the API for the same report. A period the usecase refuses (a custom range
 * longer than it reads, say) is said once and the default period read
 * instead, never a blank page.
 */
export default async function CrmReportsPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { tenantSlug } = await params;
    const sp = await searchParams;
    const ctx = await getTenantCtx({ tenantSlug });
    const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;
    const raw = {
        period: first(sp.period),
        from: first(sp.from),
        to: first(sp.to),
        owner: first(sp.owner),
        pipeline: first(sp.pipeline),
        currency: first(sp.currency),
    };
    let query = reportQueryOf(raw);
    let refused = false;
    let report;
    try {
        report = await getCrmSalesMetrics(ctx, metricsApiQuery(query));
    } catch (err) {
        if (!(err instanceof AppError) || err.status !== 400) throw err;
        refused = true;
        query = reportQueryOf({});
        report = await getCrmSalesMetrics(ctx, metricsApiQuery(query));
    }
    const pipelines = await listCrmPipelines(ctx);
    return (
        <ReportsClient
            initialReport={toWire(report)}
            initialQuery={query}
            initialPath={metricsPath(query)}
            initialMetric={metricOf(first(sp.metric))}
            restoreSaved={!refused && !namesSavedFilters(raw)}
            refused={refused}
            pipelines={pipelines.map((p) => ({ id: p.id, name: p.name, isDefault: p.isDefault }))}
            reviewsFinance={isCrmFinanceReviewer(ctx)}
        />
    );
}
