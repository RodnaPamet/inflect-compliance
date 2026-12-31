/**
 * CRM's agent tools (Inflect Business P11.3c; U25), with their usecases mocked.
 *
 * Each tool is the read a seller makes on a CRM screen: it names CRM's own
 * read key and resource scope, refuses any member it does not take (so a
 * `tenantId` can never be passed through), and hands its arguments to the one
 * usecase the screen's route calls. The names are those the leaf catalogue
 * lists for CRM, so each can be granted and named on a policy card.
 * The wire is proved in `tests/integration/crm-agent-tools.test.ts`.
 */
jest.mock('@/app-layer/usecases/crm/sales-metrics', () => ({
    getCrmSalesMetrics: jest.fn(async () => ({ period: 'p', metrics: { open_value: { state: 'AVAILABLE', count: 2 }, closed_win_rate: { state: 'NOT_ASSESSED', rateBp: null } } })),
    listCrmSalesMetricRecords: jest.fn(async () => ({ items: [], nextCursor: null })),
}));
jest.mock('@/app-layer/usecases/crm/deals', () => ({
    listCrmDeals: jest.fn(async () => ({ pipelineId: 'p1', items: [], nextCursor: null })),
}));

import {
    CRM_AGENT_TOOLS,
    crmGetSalesMetricsTool,
    crmListDealsTool,
    crmListSalesMetricRecordsTool,
} from '@/lib/modules/crm/agent-tools';
import { MCP_MODULE_READ_TOOL_NAMES, MCP_TOOL_KEY_SCOPE, moduleOfMcpTool } from '@/lib/mcp/tool-catalogue';
import { CRM_SALES_METRIC_IDS } from '@/lib/crm/sales-metrics';
import { getCrmSalesMetrics, listCrmSalesMetricRecords } from '@/app-layer/usecases/crm/sales-metrics';
import { listCrmDeals } from '@/app-layer/usecases/crm/deals';
import { makeRequestContext } from '../../helpers/make-context';

const ctx = makeRequestContext('EDITOR', { tenantId: 't1', heldModules: ['CRM'] });

describe('CRM agent tools', () => {
    it('are the three tools the catalogue lists for CRM, and every one belongs to CRM', () => {
        expect(CRM_AGENT_TOOLS.map((t) => t.name).sort()).toEqual([...MCP_MODULE_READ_TOOL_NAMES.CRM].sort());
        for (const t of CRM_AGENT_TOOLS) expect(moduleOfMcpTool(t.name)).toBe('CRM');
    });

    it('each names CRM’s read key and scope, and a key mints that scope', () => {
        for (const t of CRM_AGENT_TOOLS) {
            expect(t.authorize.keys).toEqual(['crm.view']);
            expect(t.resourceScope).toEqual({ resource: 'crm', action: 'read' });
            expect(MCP_TOOL_KEY_SCOPE[t.name as keyof typeof MCP_TOOL_KEY_SCOPE]).toBe('crm:read');
        }
    });

    it.each(CRM_AGENT_TOOLS.map((t) => [t.name, t] as const))(
        '%s refuses a member it does not take, a tenantId included',
        (_name, t) => {
            const base = t.name === 'crm_list_sales_metric_records' ? { metricId: 'open_value' } : {};
            expect(t.argsSchema.safeParse(base).success).toBe(true);
            expect(t.argsSchema.safeParse({ ...base, tenantId: 'other' }).success).toBe(false);
            expect(t.argsSchema.safeParse({ ...base, whatever: 1 }).success).toBe(false);
        },
    );

    it.each(CRM_AGENT_TOOLS.map((t) => [t.name, t] as const))(
        '%s declares the same members in its input schema as its argument schema takes',
        (_name, t) => {
            const declared = Object.keys((t.inputSchema as { properties: Record<string, unknown> }).properties).sort();
            const taken = Object.keys((t.argsSchema as unknown as { shape: Record<string, unknown> }).shape).sort();
            expect(declared).toEqual(taken);
            expect((t.inputSchema as { additionalProperties?: boolean }).additionalProperties).toBe(false);
        },
    );

    it('the records tool takes only a figure the dictionary defines', () => {
        for (const metricId of CRM_SALES_METRIC_IDS) {
            expect(crmListSalesMetricRecordsTool.argsSchema.safeParse({ metricId }).success).toBe(true);
        }
        expect(crmListSalesMetricRecordsTool.argsSchema.safeParse({ metricId: 'revenue' }).success).toBe(false);
        expect(crmListSalesMetricRecordsTool.argsSchema.safeParse({}).success).toBe(false);
    });

    it('the period and the page are bounded', () => {
        expect(crmGetSalesMetricsTool.argsSchema.safeParse({ days: 0 }).success).toBe(false);
        expect(crmGetSalesMetricsTool.argsSchema.safeParse({ days: 367 }).success).toBe(false);
        expect(crmGetSalesMetricsTool.argsSchema.safeParse({ days: 1.5 }).success).toBe(false);
        expect(crmListDealsTool.argsSchema.safeParse({ limit: 101 }).success).toBe(false);
        expect(crmListDealsTool.argsSchema.safeParse({ outcome: 'archived' }).success).toBe(false);
    });

    it('each hands its arguments to the usecase its screen’s route calls', async () => {
        // `state` is a key the AI Guard takes for a forged one, so the tool says `status` (#6958).
        await expect(crmGetSalesMetricsTool.run(ctx, { days: 30, currency: 'EUR' })).resolves.toEqual({
            period: 'p',
            metrics: { open_value: { status: 'AVAILABLE', count: 2 }, closed_win_rate: { status: 'NOT_ASSESSED', rateBp: null } },
        });
        expect(getCrmSalesMetrics).toHaveBeenCalledWith(ctx, { days: 30, currency: 'EUR' });

        await expect(crmGetSalesMetricsTool.run(ctx, { timeZone: 'America/New_York' })).resolves.toMatchObject({ otherTimeZone: true });

        await crmListSalesMetricRecordsTool.run(ctx, { metricId: 'open_value', limit: 10 });
        expect(listCrmSalesMetricRecords).toHaveBeenCalledWith(ctx, 'open_value', { limit: 10 });

        await crmListDealsTool.run(ctx, { outcome: 'won', q: 'Albatross' });
        expect(listCrmDeals).toHaveBeenCalledWith(ctx, { outcome: 'won', q: 'Albatross', limit: 25 });
    });

    it('one customer’s deals are of every pipeline, as their page shows them, unless one is named', async () => {
        await expect(crmListDealsTool.run(ctx, { accountId: 'a1', outcome: 'open' })).resolves.toEqual({ pipelines: 'ALL', items: [], nextCursor: null });
        expect(listCrmDeals).toHaveBeenLastCalledWith(ctx, { accountId: 'a1', outcome: 'open', limit: 25, everyPipeline: true });
        await crmListDealsTool.run(ctx, { accountId: 'a1', pipelineId: 'p2' });
        expect(listCrmDeals).toHaveBeenLastCalledWith(ctx, { accountId: 'a1', pipelineId: 'p2', limit: 25 });
    });

    it('an invoice says what is owed and settled in the decimals of its currency', async () => {
        const invoice = (currency: string, unpaidMinor: number | null) => ({ currency, unpaidMinor, settledMinor: 0 });
        (listCrmSalesMetricRecords as jest.Mock).mockResolvedValueOnce({ kind: 'INVOICES', items: [invoice('EUR', 40050), invoice('JPY', 5000), invoice('EUR', null)], nextCursor: null });
        const page = (await crmListSalesMetricRecordsTool.run(ctx, { metricId: 'outstanding_invoices' })) as { items: unknown[] };
        expect(page.items).toMatchObject([{ unpaid: '400.50', settled: '0.00' }, { unpaid: '5000', settled: '0' }, { unpaid: null }]);
    });

    it('an invoice whose amounts are finance’s says so and gives its payment state, never a zero', async () => {
        const item = { currency: 'EUR', standing: 'OUTSTANDING', payment: 'PARTIAL', unpaidMinor: null, settledMinor: null };
        (listCrmSalesMetricRecords as jest.Mock).mockResolvedValueOnce({ kind: 'INVOICES', amounts: 'FINANCE_ONLY', items: [item], nextCursor: null });
        await expect(crmListSalesMetricRecordsTool.run(ctx, { metricId: 'outstanding_invoices' })).resolves.toEqual({
            kind: 'INVOICES', amounts: 'FINANCE_ONLY', items: [{ ...item, unpaid: null, settled: null }], nextCursor: null,
        });
    });
});
