/**
 * The PM module's agent tools (Islestone 6.2), with their usecases mocked: each
 * names one of the module's read keys and one of the two scopes an agent's key
 * may hold, refuses any member it does not take, and hands its arguments to the
 * one usecase it names. The wire, visibility and the run's own context are
 * proved in `tests/integration/pm-agent-tools.test.ts`.
 */
const calls: Record<string, jest.Mock> = {};
const mocked = (name: string, answer: unknown = []) => (calls[name] = jest.fn(async () => answer));

jest.mock('@/app-layer/usecases/pm/agent-reads', () => ({
    getAgentWorkSetup: (...a: unknown[]) => calls.setup!(...a),
    getAgentWorkItem: (...a: unknown[]) => calls.item!(...a),
    listAgentWorkItemComments: (...a: unknown[]) => calls.comments!(...a),
}));
jest.mock('@/app-layer/usecases/pm/delegated-work', () => ({
    listDelegatedWork: (...a: unknown[]) => calls.held!(...a),
    getDelegatedWork: (...a: unknown[]) => calls.session!(...a),
    reportDelegatedWork: (...a: unknown[]) => calls.report!(...a),
}));
jest.mock('@/app-layer/usecases/pm/project', () => ({ listProjects: (...a: unknown[]) => calls.projects!(...a) }));
jest.mock('@/app-layer/usecases/pm/milestone', () => ({ listMilestones: (...a: unknown[]) => calls.milestones!(...a) }));
jest.mock('@/app-layer/usecases/pm/cycle', () => ({ listCycles: (...a: unknown[]) => calls.cycles!(...a) }));
jest.mock('@/app-layer/usecases/pm/search', () => ({ searchWorkspace: (...a: unknown[]) => calls.search!(...a) }));
jest.mock('@/app-layer/usecases/pm/work-item', () => ({ listWorkItems: (...a: unknown[]) => calls.items!(...a) }));

import { agentMayHoldModuleScope } from '@/lib/auth/api-key-modules';
import { MCP_MODULE_READ_TOOL_NAMES, MCP_OWN_RECORD_TOOL_NAMES, MCP_TOOL_KEY_SCOPE, mcpToolCapabilityClass, moduleOfMcpTool } from '@/lib/mcp/tool-catalogue';
import { PM_AGENT_TOOLS } from '@/lib/modules/pm/agent-tools';
import { DELEGATE_KEY_SCOPE, DELEGATE_TOOL_NAMES } from '@/lib/pm/delegate/types';
import { PM_API_KEY_SCOPES, PM_API_KEY_SCOPE_KEYS, isPmApiKeyScope } from '@/lib/modules/pm/contract/api-keys';

import { makeRequestContext } from '../../helpers/make-context';

const ctx = makeRequestContext('EDITOR', { tenantId: 't1', heldModules: ['PM'] });
const tool = (name: string) => PM_AGENT_TOOLS.find((t) => t.name === name)!;
/** The least each tool takes. */
const LEAST: Record<string, Record<string, unknown>> = {
    pm_list_milestones: { projectId: 'p1' },
    pm_search: { query: 'ledger' },
    pm_get_work_item: { workItem: 'ENG-12' },
    pm_list_work_item_comments: { workItem: 'ENG-12' },
    pm_get_delegated_work: { sessionId: 's1' },
    pm_report_delegated_work: { sessionId: 's1', kind: 'THOUGHT', text: 'Reading the drawings.' },
};
const EACH = PM_AGENT_TOOLS.map((t) => [t.name, t] as const);

beforeEach(() => {
    mocked('setup', { teams: [] });
    mocked('item', { key: 'ENG-12' });
    mocked('comments', { items: [], pageInfo: { hasNextPage: false } });
    mocked('projects');
    mocked('milestones');
    mocked('cycles');
    mocked('search', { hits: [] });
    mocked('held', { items: [], hidden: 0 });
    mocked('session', { sessionId: 's1' });
    mocked('report', { seq: 1 });
    mocked('items', { items: [], pageInfo: { hasNextPage: true, nextCursor: 'bjE' } });
});

describe('the PM module’s agent tools', () => {
    it('are the tools the catalogue lists for PM, each a read', () => {
        expect(PM_AGENT_TOOLS.map((t) => t.name)).toEqual([...MCP_MODULE_READ_TOOL_NAMES.PM]);
        for (const [name] of EACH) {
            expect(moduleOfMcpTool(name)).toBe('PM');
            expect(mcpToolCapabilityClass(name)).toBe('read');
        }
    });

    it.each(EACH)('%s asks for a scope an agent may hold, and that scope gives the key it names', (name, t) => {
        const scope = `${t.resourceScope.resource}:${t.resourceScope.action}`;
        expect(MCP_TOOL_KEY_SCOPE[name as keyof typeof MCP_TOOL_KEY_SCOPE]).toBe(scope);
        expect(agentMayHoldModuleScope(scope)).toBe(true);
        if (!isPmApiKeyScope(scope)) throw new Error(`${scope} is not one of the module's scopes`);
        const given = Object.entries(PM_API_KEY_SCOPE_KEYS[scope]).flatMap(([domain, actions]) => (actions ?? []).map((a) => `${domain}.${a}`));
        expect(t.authorize.basis).toBe('effective');
        expect(t.authorize.keys!.length).toBeGreaterThan(0);
        for (const key of t.authorize.keys!) expect(given).toContain(key);
    });

    it('an agent may hold the two read scopes and none that writes', () => {
        expect(PM_API_KEY_SCOPES.filter(agentMayHoldModuleScope)).toEqual(['pm:read', 'pm_work_items:read']);
        for (const scope of ['*', 'pm:*', 'crm:read', 'mcp:read']) expect(agentMayHoldModuleScope(scope)).toBe(false);
    });

    it.each(EACH)('%s takes what it declares and refuses anything else, a tenantId included', (name, t) => {
        const least = LEAST[name] ?? {};
        expect(t.argsSchema.safeParse(least).success).toBe(true);
        expect(t.argsSchema.safeParse({ ...least, tenantId: 'other' }).success).toBe(false);
        const schema = t.inputSchema as { properties: Record<string, unknown>; required?: string[]; additionalProperties?: boolean };
        expect(Object.keys(schema.properties).sort()).toEqual(Object.keys((t.argsSchema as unknown as { shape: Record<string, unknown> }).shape).sort());
        expect(schema.required ?? []).toEqual(Object.keys(least));
        expect(schema.additionalProperties).toBe(false);
    });

    it('pages and matches are bounded', () => {
        for (const name of ['pm_list_work_items', 'pm_list_work_item_comments']) {
            expect(tool(name).argsSchema.safeParse({ ...LEAST[name], limit: 100 }).success).toBe(true);
            expect(tool(name).argsSchema.safeParse({ ...LEAST[name], limit: 101 }).success).toBe(false);
        }
        expect(tool('pm_search').argsSchema.safeParse({ query: 'x', limit: 26 }).success).toBe(false);
        expect(tool('pm_search').argsSchema.safeParse({ query: '' }).success).toBe(false);
    });

    it('hands its arguments to its usecase, the list in the list’s own names', async () => {
        const answer = await tool('pm_list_work_items').run(ctx, { statusId: 's1,s2', statusCategory: 'STARTED', due: 'overdue', limit: 5 });
        expect(calls.items).toHaveBeenCalledWith(ctx, { stateId: 's1,s2', stateCategory: 'STARTED', due: 'overdue', limit: 5, includeArchived: false });
        // The list's cursor in the form a tool hands out (`tool-cursor.ts`), and back again below.
        expect(answer).toEqual({ items: [], pageInfo: { hasNextPage: true, nextCursor: '6e31' } });

        await tool('pm_list_work_items').run(ctx, { includeArchived: true });
        expect(calls.items).toHaveBeenLastCalledWith(ctx, { includeArchived: true });
        await tool('pm_get_setup').run(ctx, {});
        expect(calls.setup).toHaveBeenCalledWith(ctx);
        await tool('pm_list_projects').run(ctx, { teamId: 'team1' });
        expect(calls.projects).toHaveBeenCalledWith(ctx, { teamId: 'team1' });
        await tool('pm_list_milestones').run(ctx, { projectId: 'p1' });
        expect(calls.milestones).toHaveBeenCalledWith(ctx, 'p1');
        await tool('pm_list_cycles').run(ctx, { status: 'current' });
        expect(calls.cycles).toHaveBeenCalledWith(ctx, { status: 'current' });
        await tool('pm_search').run(ctx, { query: 'ledger', limit: 3 });
        expect(calls.search).toHaveBeenCalledWith(ctx, 'ledger', { perTypeLimit: 3 });
        await tool('pm_get_work_item').run(ctx, { workItem: 'ENG-12' });
        expect(calls.item).toHaveBeenCalledWith(ctx, 'ENG-12');
        await tool('pm_list_work_item_comments').run(ctx, { workItem: 'ENG-12', limit: 2, cursor: '6e31' });
        expect(calls.comments).toHaveBeenCalledWith(ctx, 'ENG-12', { limit: 2, cursor: 'bjE' });
    });

    it('the three an agent works its own session with say so, and one of them that it writes (6.3a)', async () => {
        expect(PM_AGENT_TOOLS.filter((t) => t.ownRecord).map((t) => t.name)).toEqual([...MCP_OWN_RECORD_TOOL_NAMES]);
        expect([...DELEGATE_TOOL_NAMES]).toEqual([...MCP_OWN_RECORD_TOOL_NAMES]);
        expect(DELEGATE_TOOL_NAMES.map((n) => MCP_TOOL_KEY_SCOPE[n])).toEqual(DELEGATE_TOOL_NAMES.map(() => DELEGATE_KEY_SCOPE));
        expect(DELEGATE_TOOL_NAMES.map((n) => tool(n).ownRecord)).toEqual(['READS', 'WRITES', 'WRITES']);

        await tool('pm_list_delegated_work').run(ctx, {});
        expect(calls.held).toHaveBeenCalledWith(ctx);
        await tool('pm_get_delegated_work').run(ctx, { sessionId: 's1' });
        expect(calls.session).toHaveBeenCalledWith(ctx, 's1');
        await tool('pm_report_delegated_work').run(ctx, { sessionId: 's1', kind: 'ACTION', text: 'Proposed a date.', proposalId: 'p1' });
        expect(calls.report).toHaveBeenCalledWith(ctx, { sessionId: 's1', kind: 'ACTION', text: 'Proposed a date.', proposalId: 'p1' });

        const takes = (args: Record<string, unknown>) => tool('pm_report_delegated_work').argsSchema.safeParse({ sessionId: 's1', kind: 'THOUGHT', text: 'x', ...args }).success;
        expect(takes({})).toBe(true);
        // A PROMPT is a person's, and an entry holds what a person can read.
        for (const args of [{ kind: 'PROMPT' }, { text: '' }, { text: 'x'.repeat(8001) }]) expect(takes(args)).toBe(false);
    });
});
