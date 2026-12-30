/**
 * The CRM module's agent tools (Inflect Business P02.2b, P11.3c; U25).
 *
 * A module declares its agent tools here, as data typed by the shared tool
 * types, and the one tool registry (`src/lib/mcp/tools/registry.ts`) offers
 * them only to a request whose workspace holds the module. Every tool must
 * name a permission key of this module in `authorize.keys`
 * (`tests/unit/module-permission-keys.test.ts`): the key is switched off
 * wherever the module is not held, so the funnel refuses the call even if the
 * offer were wrong. Handlers call the module's own usecases; nothing here may
 * load a model SDK or any runtime code of the engine.
 *
 * Each tool is the read a seller makes on a CRM screen, through the same
 * usecase and so the same visibility: a private account is its owner's alone,
 * whoever asks. The names are copied, by module, into the leaf catalogue
 * (`MCP_MODULE_READ_TOOL_NAMES` in `src/lib/mcp/tool-catalogue.ts`), which a
 * guard holds equal to this list, so each one can be granted to an agent and
 * named on its policy card.
 *
 * Every argument schema is strict: a member a tool does not take is refused,
 * never ignored.
 */
import { z } from 'zod';

import type { McpReadTool } from '@/lib/mcp/tools/types';
import { formatMinorAsDecimal } from '@/lib/crm/money';
import { CRM_SALES_METRIC_IDS } from '@/lib/crm/sales-metrics';
import { getCrmSalesMetrics, listCrmSalesMetricRecords } from '@/app-layer/usecases/crm/sales-metrics';
import { listCrmDeals } from '@/app-layer/usecases/crm/deals';

const id = z.string().min(1).max(64);
const day = z.string().max(10);

/** The report's filters (P11.1), as the metrics route reads them. */
const metricFilters = {
    from: day.optional(),
    to: day.optional(),
    days: z.number().int().min(1).max(366).optional(),
    timeZone: z.string().max(64).optional(),
    pipelineId: id.optional(),
    ownerUserId: id.optional(),
    currency: z.string().max(8).optional(),
};

const METRIC_FILTER_PROPERTIES = {
    from: { type: 'string', description: 'First day of the period, YYYY-MM-DD.' },
    to: { type: 'string', description: 'Last day of the period, YYYY-MM-DD.' },
    days: {
        type: 'integer',
        minimum: 1,
        maximum: 366,
        description: 'A period of this many days ending today, instead of from and to.',
    },
    timeZone: { type: 'string', description: "IANA zone the days are read in. Default: the caller's own." },
    pipelineId: { type: 'string' },
    ownerUserId: { type: 'string', description: "A member's id, `me`, or `none` for records nobody owns." },
    currency: { type: 'string', description: 'ISO 4217 code: only records in that currency.' },
} as const;

/**
 * Rows on a page nobody gave a size: a result over 24,000 bytes is cut before
 * a model sees it, its last member first, and `nextCursor` is the last.
 */
const PAGE = 25;

const salesMetricsArgs = z.object(metricFilters).strict();

export const crmGetSalesMetricsTool: McpReadTool<z.infer<typeof salesMetricsArgs>> = {
    name: 'crm_get_sales_metrics',
    description:
        "CRM's six sales figures for one period (open pipeline value, closed win rate, stage age, " +
        'overdue tasks, accepted quote value, outstanding invoices), each per currency and computed ' +
        'only from the records the caller may see. A figure with nothing under it reads NOT_ASSESSED, ' +
        'never zero, and won value is never cash. Read-only.',
    inputSchema: { type: 'object', properties: METRIC_FILTER_PROPERTIES, additionalProperties: false },
    argsSchema: salesMetricsArgs,
    resourceScope: { resource: 'crm', action: 'read' },
    // `GET /api/t/:slug/crm/reports/metrics` is `requirePermission('crm.view')`.
    authorize: {
        keys: ['crm.view'],
        basis: 'effective',
        mirrors: 'GET /api/t/:slug/crm/reports/metrics',
    },
    // A figure says how it stands under `status`. The report's own `state` is a key of the envelope
    // the AI Guard looks for a forgery of (`inj.answer_steering.forged_envelope`): a result with it
    // was held for review every time, so nobody was ever given a figure (#6958).
    run: async (ctx, args) => {
        const { metrics, ...report } = await getCrmSalesMetrics(ctx, args);
        const figures = Object.entries(metrics).map(([id, { state, ...figure }]) => [id, { status: state, ...figure }] as const);
        // The reports page reads the days in the reader's own zone, so figures of another one have no page.
        return { ...report, ...(args.timeZone ? { otherTimeZone: true } : {}), metrics: Object.fromEntries(figures) };
    },
};

const metricRecordsArgs = z
    .object({
        metricId: z.enum(CRM_SALES_METRIC_IDS),
        ...metricFilters,
        limit: z.number().int().min(1).max(100).optional(),
        cursor: id.optional(),
    })
    .strict();

export const crmListSalesMetricRecordsTool: McpReadTool<z.infer<typeof metricRecordsArgs>> = {
    name: 'crm_list_sales_metric_records',
    description:
        'The records behind one CRM sales figure (deals, overdue tasks, accepted quotes or invoices), ' +
        "a page at a time, read from the figure's own definition with the same filters, so the list " +
        'adds up to the headline. Read-only.',
    inputSchema: {
        type: 'object',
        properties: {
            metricId: { type: 'string', enum: [...CRM_SALES_METRIC_IDS] },
            ...METRIC_FILTER_PROPERTIES,
            limit: { type: 'integer', minimum: 1, maximum: 100 },
            cursor: { type: 'string', description: 'nextCursor of the previous page.' },
        },
        required: ['metricId'],
        additionalProperties: false,
    },
    argsSchema: metricRecordsArgs,
    resourceScope: { resource: 'crm', action: 'read' },
    // `GET /api/t/:slug/crm/reports/metrics/:metricId/records` is `requirePermission('crm.view')`.
    authorize: {
        keys: ['crm.view'],
        basis: 'effective',
        mirrors: 'GET /api/t/:slug/crm/reports/metrics/:metricId/records',
    },
    run: async (ctx, args) => {
        const { metricId, ...query } = args;
        const page = await listCrmSalesMetricRecords(ctx, metricId, { ...query, limit: query.limit ?? PAGE });
        if (page.kind !== 'INVOICES') return page;
        // What is owed in the words the gross has: nobody should have to know how many decimals a currency has.
        const inWords = (minor: number | null, currency: string) => (minor === null ? null : formatMinorAsDecimal(minor, currency));
        return { ...page, items: page.items.map((i) => ({ ...i, unpaid: inWords(i.unpaidMinor, i.currency), settled: inWords(i.settledMinor, i.currency) })) };
    },
};

const DEAL_OUTCOMES = ['open', 'won', 'lost', 'all'] as const;

const dealsArgs = z
    .object({
        pipelineId: id.optional(),
        stageId: id.optional(),
        ownerUserId: id.optional(),
        accountId: id.optional(),
        expectedCloseFrom: day.optional(),
        expectedCloseTo: day.optional(),
        outcome: z.enum(DEAL_OUTCOMES).optional(),
        currency: z.string().max(8).optional(),
        q: z.string().max(200).optional(),
        limit: z.number().int().min(1).max(100).optional(),
        cursor: id.optional(),
    })
    .strict();

export const crmListDealsTool: McpReadTool<z.infer<typeof dealsArgs>> = {
    name: 'crm_list_deals',
    description:
        'The CRM deals the caller may see in one pipeline (the default one unless named), newest ' +
        'first, filterable by stage, owner, account, expected close, outcome, currency and words in ' +
        'the title or account name. Amounts are decimal text in the deal currency. Read-only.',
    inputSchema: {
        type: 'object',
        properties: {
            pipelineId: { type: 'string' },
            stageId: { type: 'string' },
            ownerUserId: { type: 'string', description: "A member's id, or `none` for deals nobody owns." },
            accountId: { type: 'string' },
            expectedCloseFrom: { type: 'string', description: 'YYYY-MM-DD, inclusive.' },
            expectedCloseTo: { type: 'string', description: 'YYYY-MM-DD, inclusive.' },
            outcome: { type: 'string', enum: [...DEAL_OUTCOMES] },
            currency: { type: 'string' },
            q: { type: 'string' },
            limit: { type: 'integer', minimum: 1, maximum: 100 },
            cursor: { type: 'string', description: 'nextCursor of the previous page.' },
        },
        additionalProperties: false,
    },
    argsSchema: dealsArgs,
    resourceScope: { resource: 'crm', action: 'read' },
    // `GET /api/t/:slug/crm/deals` is `requirePermission('crm.view')`.
    authorize: {
        keys: ['crm.view'],
        basis: 'effective',
        mirrors: 'GET /api/t/:slug/crm/deals',
    },
    run: async (ctx, args) => {
        // One customer's deals are what their page shows: those of every pipeline.
        const query = { ...args, limit: args.limit ?? PAGE };
        if (!args.accountId || args.pipelineId) return listCrmDeals(ctx, query);
        const { items, nextCursor } = await listCrmDeals(ctx, { ...query, everyPipeline: true });
        return { pipelines: 'ALL', items, nextCursor };
    },
};

export const CRM_AGENT_TOOLS: ReadonlyArray<McpReadTool<unknown>> = [
    crmGetSalesMetricsTool,
    crmListSalesMetricRecordsTool,
    crmListDealsTool,
] as ReadonlyArray<McpReadTool<unknown>>;
