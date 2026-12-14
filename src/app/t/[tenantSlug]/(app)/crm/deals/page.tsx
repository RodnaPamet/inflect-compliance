import { getTenantCtx } from '@/app-layer/context';
import { listCrmDeals, summarizeCrmPipeline } from '@/app-layer/usecases/crm/deals';
import { listCrmPipelines } from '@/app-layer/usecases/crm/pipelines';
import { holdsCrmKey } from '@/app-layer/usecases/crm/policy';
import { dealRowOf, inReportingOrder, pipelineRowOf, summaryRowOf } from './deal-ui';
import { DEAL_PAGE_SIZE, dealFiltersOf, dealListPath, dealQuery, pipelineReportPath } from './filter-defs';
import { DealsClient } from './DealsClient';

export const dynamic = 'force-dynamic';

/**
 * The CRM deal pipeline (Inflect Business P04.3). The first page of deals and
 * the pipeline report are read here, through the usecases the API uses, for
 * the pipeline and filters in the URL; the board and the list then ask the
 * API for the same pages and the same report.
 */
export default async function CrmDealsPage({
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

    const pipelines = await listCrmPipelines(ctx);
    const requested = first(sp.pipeline);
    const pipeline = pipelines.find((p) => p.id === requested) ?? pipelines.find((p) => p.isDefault) ?? pipelines[0]!;
    const query = dealQuery({
        owner: first(sp.owner),
        stage: first(sp.stage),
        close: first(sp.close),
        outcome: first(sp.outcome),
        currency: first(sp.currency),
        q: first(sp.q),
    });
    const todayText = new Date().toISOString().slice(0, 10);
    const today = new Date(`${todayText}T00:00:00Z`);
    const filters = dealFiltersOf(pipeline.id, query, today);

    const page = await listCrmDeals(ctx, { ...filters, limit: DEAL_PAGE_SIZE });
    const summary = await summarizeCrmPipeline(ctx, filters);
    // The currency filter offers every currency the pipeline holds, not only the filtered ones.
    const unfiltered = Object.keys(query).length > 0 ? await summarizeCrmPipeline(ctx, { pipelineId: pipeline.id }) : summary;

    return (
        <DealsClient
            key={pipeline.id}
            pipelines={pipelines.map(pipelineRowOf)}
            pipelineId={pipeline.id}
            initial={{ items: page.items.map(dealRowOf), nextCursor: page.nextCursor }}
            initialPath={dealListPath(pipeline.id, query, today)}
            initialSummary={summaryRowOf(summary)}
            initialSummaryPath={pipelineReportPath(pipeline.id, query, today)}
            initialFilters={Object.fromEntries(
                Object.entries({
                    owner: query.ownerUserId,
                    stage: query.stageId,
                    close: query.close,
                    outcome: query.outcome,
                    currency: query.currency,
                    q: query.q,
                }).filter((e): e is [string, string] => Boolean(e[1])),
            )}
            currencies={inReportingOrder(unfiltered.totals.all).map((x) => x.currency)}
            today={todayText}
            mayCreate={holdsCrmKey(ctx, 'deals_manage')}
            mayAssign={holdsCrmKey(ctx, 'team_manage')}
        />
    );
}
