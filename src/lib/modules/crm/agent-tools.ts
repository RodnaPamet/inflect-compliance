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
 * `CRM_PERSON_TOOLS` at the end is no agent's (`mayUsePersonTools`): customers,
 * contacts and orders are read for somebody signed in, by the assistant they asked.
 *
 * Every argument schema is strict: a member a tool does not take is refused,
 * never ignored.
 */
import { z } from 'zod';

import type { McpReadTool } from '@/lib/mcp/tools/types';
import { formatMinorAsDecimal } from '@/lib/crm/money';
import { CRM_SALES_METRIC_IDS } from '@/lib/crm/sales-metrics';
import { getCrmSalesMetrics, listCrmSalesMetricRecords } from '@/app-layer/usecases/crm/sales-metrics';
import { findCrmContacts, findCrmCustomers, findCrmOrders, readCrmCustomer, readCrmOrder } from '@/app-layer/usecases/crm/assistant-reads';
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

/** What no API key can be given: `mayUsePersonTools` has the reason. */
const RECORDS = { resource: 'crm_records', action: 'read' } as const;
const words = z.string().trim().min(1).max(200);
const CURSOR = { type: 'string', description: 'nextCursor of the previous page, with the same filters.' } as const;
const ACCOUNT_STATUSES = ['PROSPECT', 'CUSTOMER', 'INACTIVE'] as const;
const ORDER_STATUSES = ['DRAFT', 'CONFIRMED', 'PARTIALLY_FULFILLED', 'FULFILLED', 'CANCELLED'] as const;

const findCustomersArgs = z.object({ q: words.optional(), status: z.enum(ACCOUNT_STATUSES).optional(), ownerUserId: id.optional(), cursor: id.optional() }).strict();

export const crmFindCustomersTool: McpReadTool<z.infer<typeof findCustomersArgs>> = {
    name: 'crm_find_customers',
    description:
        'The accounts in CRM the caller may see, most recently changed first: name, status and whose they are. total is ' +
        'how many there are in all with these filters. Read-only.',
    inputSchema: {
        type: 'object',
        properties: {
            q: { type: 'string', description: 'Part of the name.' },
            status: { type: 'string', enum: [...ACCOUNT_STATUSES], description: 'PROSPECT has bought nothing yet, CUSTOMER has, INACTIVE is no longer worked with.' },
            ownerUserId: { type: 'string', description: "A member's id, or `none` for those nobody owns." },
            cursor: CURSOR,
        },
        additionalProperties: false,
    },
    argsSchema: findCustomersArgs,
    resourceScope: RECORDS,
    authorize: { keys: ['crm.view'], basis: 'effective', mirrors: 'GET /api/t/:slug/crm/accounts' },
    // The filters come back with the answer: they say which page shows the same list.
    run: async (ctx, args) => ({ filters: { status: args.status ?? null, otherFilters: args.q !== undefined || args.ownerUserId !== undefined }, ...(await findCrmCustomers(ctx, args)) }),
};

const getCustomerArgs = z.object({ accountId: id }).strict();

export const crmGetCustomerTool: McpReadTool<z.infer<typeof getCustomerArgs>> = {
    name: 'crm_get_customer',
    description: 'One account in CRM with its contacts: their names and roles there. Read-only.',
    inputSchema: { type: 'object', properties: { accountId: { type: 'string' } }, required: ['accountId'], additionalProperties: false },
    argsSchema: getCustomerArgs,
    resourceScope: RECORDS,
    authorize: { keys: ['crm.view'], basis: 'effective', mirrors: 'GET /api/t/:slug/crm/accounts/:accountId' },
    run: async (ctx, { accountId }) => readCrmCustomer(ctx, accountId),
};

const findContactsArgs = z.object({ q: words.optional(), accountId: id.optional(), cursor: id.optional() }).strict();

export const crmFindContactsTool: McpReadTool<z.infer<typeof findContactsArgs>> = {
    name: 'crm_find_contacts',
    description:
        'The contacts in CRM the caller may see: name, customers and role there. E-mail addresses and telephone numbers ' +
        'are not returned, only whether one is on record: the person sees them on a card below the answer that names the ' +
        'contact. total is how many there are in all with these filters. Read-only.',
    inputSchema: {
        type: 'object',
        properties: { q: { type: 'string', description: "Part of the contact's name, as the person wrote it." }, accountId: { type: 'string', description: 'Only the contacts of this account.' }, cursor: CURSOR },
        additionalProperties: false,
    },
    argsSchema: findContactsArgs,
    resourceScope: RECORDS,
    authorize: { keys: ['crm.view'], basis: 'effective', mirrors: 'GET /api/t/:slug/crm/people' },
    run: async (ctx, args) => findCrmContacts(ctx, args),
};

const findOrdersArgs = z.object({ status: z.enum(ORDER_STATUSES).optional(), accountId: id.optional(), cursor: id.optional() }).strict();

export const crmFindOrdersTool: McpReadTool<z.infer<typeof findOrdersArgs>> = {
    name: 'crm_find_orders',
    description:
        'The sales orders in CRM the caller may see, newest first, with their customer, deal, status and amounts as ' +
        'decimal text. total is how many there are in all with these filters. Read-only.',
    inputSchema: {
        type: 'object',
        properties: {
            status: { type: 'string', enum: [...ORDER_STATUSES], description: 'CONFIRMED is not delivered yet, PARTIALLY_FULFILLED is delivered in part, FULFILLED in full.' },
            accountId: { type: 'string', description: 'Only the orders of this account.' },
            cursor: CURSOR,
        },
        additionalProperties: false,
    },
    argsSchema: findOrdersArgs,
    resourceScope: RECORDS,
    authorize: { keys: ['crm.view'], basis: 'effective', mirrors: 'GET /api/t/:slug/crm/orders' },
    run: async (ctx, args) => ({ filters: { status: args.status ?? null, otherFilters: args.accountId !== undefined }, ...(await findCrmOrders(ctx, args)) }),
};

const getOrderArgs = z.object({ order: id }).strict();

export const crmGetOrderTool: McpReadTool<z.infer<typeof getOrderArgs>> = {
    name: 'crm_get_order',
    description: 'One sales order in CRM with its lines: how much of each was ordered, delivered and returned. Read-only.',
    inputSchema: { type: 'object', properties: { order: { type: 'string', description: 'Its reference, such as SO-0007, or its id.' } }, required: ['order'], additionalProperties: false },
    argsSchema: getOrderArgs,
    resourceScope: RECORDS,
    authorize: { keys: ['crm.view'], basis: 'effective', mirrors: 'GET /api/t/:slug/crm/orders/:orderId' },
    run: async (ctx, { order }) => readCrmOrder(ctx, order),
};

export const CRM_PERSON_TOOLS: ReadonlyArray<McpReadTool<unknown>> = [
    crmFindCustomersTool,
    crmGetCustomerTool,
    crmFindContactsTool,
    crmFindOrdersTool,
    crmGetOrderTool,
] as ReadonlyArray<McpReadTool<unknown>>;
