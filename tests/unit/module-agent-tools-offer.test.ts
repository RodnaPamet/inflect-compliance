/**
 * A MODULE'S AGENT TOOLS ARE OFFERED ONLY WHERE THE MODULE IS HELD
 * (Inflect Business P02.2b; U25).
 *
 * The registry joins each module's declared tools to the built-in set only for
 * a context whose `heldModules` names the module. The rule is about the join,
 * not about any module's tools (CRM's own are read in
 * `tests/unit/crm/agent-tools.test.ts`), so the two lists are replaced here
 * with one fixture each.
 */
jest.mock('@/lib/modules/crm/agent-tools', () => ({
    CRM_AGENT_TOOLS: [{ name: 'fixture_list_deals', authorize: { keys: ['crm.fixture_view'] } }],
}));
jest.mock('@/lib/modules/erp/agent-tools', () => ({
    ERP_AGENT_TOOLS: [{ name: 'fixture_list_payslips', authorize: { keys: ['erp.payroll_view'] } }],
}));

import { moduleReadToolsFor } from '@/lib/mcp/tools/registry';

const names = (held: Parameters<typeof moduleReadToolsFor>[0]) => moduleReadToolsFor(held).map((t) => t.name);

describe('moduleReadToolsFor', () => {
    it('offers a module’s tools only to a context holding the module', () => {
        expect(names(['ERP'])).toEqual(['fixture_list_payslips']);
        expect(names(['CRM'])).toEqual(['fixture_list_deals']);
        expect(names(['CRM', 'ERP']).sort()).toEqual(['fixture_list_deals', 'fixture_list_payslips']);
    });

    it('a context that holds nothing, or names nothing, is offered none', () => {
        expect(names([])).toEqual([]);
        expect(names(undefined)).toEqual([]);
        expect(names(null)).toEqual([]);
    });
});
