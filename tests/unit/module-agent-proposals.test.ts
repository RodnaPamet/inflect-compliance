/**
 * A module's proposal actions (Inflect Business P11.3c3; U25), with CRM's
 * usecases mocked.
 *
 * A module proposes its records through the ONE proposal queue as kind
 * MODULE. These hold the copies of each action's names equal (the leaf
 * catalogue the client and the tool lists read, against the registry the
 * queue reads), each module tool's authority to the action's own key and
 * scope, the review surfaces' fail-closed reading of a MODULE row, what CRM's
 * task action stores and creates, and what PM's actions take and show. The wire
 * (propose, then approve as a person) is proved in
 * `tests/integration/crm-agent-proposals.test.ts` and `pm-agent-proposals.test.ts`.
 */
jest.mock('@/app-layer/usecases/crm/tasks', () => ({
    readCrmTaskProposalTarget: jest.fn(async () => ({
        account: { id: 'acc1', name: 'Acme' },
        deal: null,
        title: 'Call back',
        description: null,
        due: { kind: 'DATE', on: '2027-01-15', timeZone: 'Europe/Sofia' },
    })),
    createCrmTask: jest.fn(async () => ({ task: { id: 'task1' } })),
}));

import { createCrmTask, readCrmTaskProposalTarget } from '@/app-layer/usecases/crm/tasks';
import {
    MODULE_PROPOSAL_ACTION_ENTRIES,
    moduleProposalActionId,
    moduleProposalEntry,
    moduleProposalKeys,
} from '@/lib/agentic/module-proposal-catalogue';
import { PROPOSAL_FIELD_NAMES } from '@/lib/agentic/proposal-labels';
import { viewerMayApproveProposal } from '@/lib/agentic/proposal-approve-permission';
import { proposalRefusalKey } from '@/lib/agentic/proposal-refusal-keys';
import {
    MCP_MODULE_PROPOSE_TOOL_NAMES,
    MCP_TOOL_KEY_SCOPE,
    MCP_TOOL_NAMES,
    moduleOfMcpTool,
} from '@/lib/mcp/tool-catalogue';
import {
    MODULE_PROPOSE_TOOLS,
    PROPOSE_TOOLS,
    isProposeTool,
    moduleProposeToolsFor,
    proposeToolsFor,
} from '@/lib/mcp/tools/propose-tools';
import { isOfferedProposal, MODULE_PROPOSAL_ACTIONS, moduleProposalAction, moduleProposalActionOfTool, moduleProposalActions } from '@/lib/modules/agent-proposals';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { makeRequestContext } from '../helpers/make-context';

const MODULES = Object.keys(MODULE_PROPOSAL_ACTIONS) as GrantedModuleId[];
/** Those whose tool an agent is given; the rest this release only reads. */
const OFFERED = moduleProposalActions().filter(isOfferedProposal);

describe('the module proposal catalogue', () => {
    it('the leaf entries are exactly the registry’s actions', () => {
        const registry = moduleProposalActions().map((a) => ({
            module: a.module,
            action: a.action,
            toolName: a.toolName,
            permissionKey: a.permissionKey,
            ...(a.alsoRequires ? { alsoRequires: a.alsoRequires } : {}),
            ...(a.offered === false ? { offered: false } : {}),
            ...(a.behindSkill ? { behindSkill: a.behindSkill } : {}),
        }));
        expect(registry.length).toBeGreaterThan(0);
        expect([...MODULE_PROPOSAL_ACTION_ENTRIES].map((e) => ({ ...e }))).toEqual(registry);
    });

    it.each(MODULES)('the tool names the leaf lists for %s are those the registry offers', (m) => {
        const offered = MODULE_PROPOSAL_ACTIONS[m].filter(isOfferedProposal).map((a) => a.toolName).sort();
        expect(offered.length).toBeGreaterThan(0);
        expect([...MCP_MODULE_PROPOSE_TOOL_NAMES[m]].sort()).toEqual(offered);
        expect(MODULE_PROPOSE_TOOLS[m].map((t) => t.name).sort()).toEqual(offered);
    });

    it.each(OFFERED.map((a) => [a.toolName, a] as const))('%s is a tool of its module, under its read scope', (_name, a) => {
        expect(moduleOfMcpTool(a.toolName)).toBe(a.module);
        expect((MCP_TOOL_NAMES as readonly string[]).includes(a.toolName)).toBe(true);
        expect(MCP_TOOL_KEY_SCOPE[a.toolName as keyof typeof MCP_TOOL_KEY_SCOPE]).toBe(`${a.resourceScope.resource}:${a.resourceScope.action}`);
    });

    it.each(moduleProposalActions().map((a) => [a.toolName, a] as const))(
        '%s is named for its module, and names a storable action',
        (_name, a) => {
            expect(a.toolName.startsWith(`${a.module.toLowerCase()}_`)).toBe(true);
            // The CHECK `AgentProposal_module_action_format`.
            expect(a.action).toMatch(/^[a-z][a-z_]{0,39}$/);
            expect(moduleProposalAction(a.module, a.action)?.toolName).toBe(a.toolName);
            expect(moduleProposalActionOfTool(a.toolName)?.action).toBe(a.action);
            expect(moduleProposalActionId(a.module, a.action)).toBe(`${a.module}_${a.action}`);
        },
    );

    it('a row naming nothing, or an action this build does not know, names no action', () => {
        expect(moduleProposalAction(null, null)).toBeNull();
        expect(moduleProposalAction('CRM', 'nope')).toBeNull();
        expect(moduleProposalAction('ERP', 'task')).toBeNull();
        expect(moduleProposalEntry('CRM', null)).toBeNull();
        expect(moduleProposalActionId('CRM', 'nope')).toBeNull();
    });
});

describe('the module propose tools', () => {
    it('each queues kind MODULE under its action’s own keys, scope and module', () => {
        for (const a of OFFERED) {
            const tool = MODULE_PROPOSE_TOOLS[a.module].find((t) => t.name === a.toolName)!;
            expect(tool.kind).toBe('MODULE');
            expect(tool.authorize).toEqual({ keys: moduleProposalKeys(a), basis: 'principal', mirrors: a.mirrors });
            expect(tool.resourceScope).toEqual(a.resourceScope);
            expect(tool.moduleAction).toEqual({ module: a.module, action: a.action, itemNoun: a.itemNoun, automatic: a.automatic !== undefined, ...(a.whileItWaits !== undefined && { whileItWaits: a.whileItWaits }) });
        }
    });

    it('takes a rationale unless its action withholds one', () => {
        for (const a of OFFERED) {
            const tool = MODULE_PROPOSE_TOOLS[a.module].find((t) => t.name === a.toolName)!;
            const members = Object.keys((tool.inputSchema as { properties: Record<string, unknown> }).properties);
            expect(members.includes('rationale')).toBe(!a.withholdsRationale);
        }
        expect(moduleProposalAction('ERP', 'bank_match')!.withholdsRationale).toBe(true);
    });

    it('resolve only for a workspace holding the module, and never join the legacy set', () => {
        expect(moduleProposeToolsFor(null)).toEqual([]);
        expect(moduleProposeToolsFor([])).toEqual([]);
        expect(moduleProposeToolsFor(['ERP']).map((t) => t.name)).not.toContain('crm_propose_task');
        expect(moduleProposeToolsFor(['CRM']).map((t) => t.name)).toContain('crm_propose_task');
        expect(proposeToolsFor(null)).toEqual(PROPOSE_TOOLS);
        expect(PROPOSE_TOOLS.some((t) => t.kind === 'MODULE')).toBe(false);
        expect(isProposeTool('crm_propose_task')).toBe(true);
    });
});

/**
 * A proposal is written by whichever container answers and read by any, so a new
 * action's readers ship a release before its writer (Islestone module 7.1a). In
 * between, no list that a model, a grant or a template is made from may hold it.
 * None is there now; one is made up beside the real ones, so that this holds then too.
 */
describe('an action this release only reads', () => {
    const TOOL = 'pm_propose_made_up';
    /** The modules as they load with the made-up action in PM's declaration, marked or not. */
    const withAction = <T,>(mark: { offered?: false }, see: () => T): T => {
        let seen!: T;
        jest.isolateModules(() => {
            const real = jest.requireActual<typeof import('@/lib/modules/pm/agent-proposals')>('@/lib/modules/pm/agent-proposals');
            const comment = real.PM_AGENT_PROPOSALS.find((a) => a.action === 'comment')!;
            jest.doMock('@/lib/modules/pm/agent-proposals', () => ({ ...real, PM_AGENT_PROPOSALS: [...real.PM_AGENT_PROPOSALS, { ...comment, action: 'made_up', toolName: TOOL, ...mark }] }));
            seen = see();
        });
        jest.dontMock('@/lib/modules/pm/agent-proposals');
        return seen;
    };
    /** Every place a tool's name can come from, in the modules as they are loaded here. */
    const holding = (tool: string): string[] => {
        const definitions = jest.requireActual<typeof import('@/lib/mcp/tool-definitions')>('@/lib/mcp/tool-definitions');
        const tools = jest.requireActual<typeof import('@/lib/mcp/tools/propose-tools')>('@/lib/mcp/tools/propose-tools');
        const found = {
            defined: definitions.allToolDefinitions().map((d) => d.name),
            shownToTheWorkspace: definitions.toolDefinitionsFor(['PM']).map((d) => d.name),
            queued: tools.moduleProposeToolsFor(['PM']).map((t) => t.name),
            callable: tools.isProposeTool(tool) ? [tool] : [],
        };
        return Object.entries(found).flatMap(([place, names]) => (names.includes(tool) ? [place] : []));
    };

    it('is on no list a tool is offered from, and on every one a proposal is read by', () => {
        const [made, comment, read] = withAction({ offered: false }, () => {
            const actions = jest.requireActual<typeof import('@/lib/modules/agent-proposals')>('@/lib/modules/agent-proposals');
            return [holding(TOOL), holding('pm_propose_comment'), actions.moduleProposalAction('PM', 'made_up')] as const;
        });
        expect(comment).toEqual(['defined', 'shownToTheWorkspace', 'queued', 'callable']);
        expect(made).toEqual([]);
        expect(read).toMatchObject({ toolName: TOOL, offered: false });
    });

    it('is offered in all of them once its mark is taken out', () => {
        expect(withAction({}, () => holding(TOOL))).toEqual(['defined', 'shownToTheWorkspace', 'queued', 'callable']);
    });
});

/**
 * An agent high enough on the ladder writes some of the module's records with
 * nobody deciding (6.3e). An action says so of itself, under `automatic`, and
 * one that says nothing waits for a person at every rung. A plan, an answer and a
 * schedule change never say it: whoever gives the mark to other actions finds this
 * here.
 */
it.each(['plan', 'answer', 'schedule_change'])('a proposed %s waits for a person at every rung: it carries no mark that would write it without one', (action) => {
    expect(moduleProposalAction('PM', action)).toMatchObject({ action });
    expect(moduleProposalAction('PM', action)).not.toHaveProperty('automatic');
});

describe('the review surfaces read a MODULE row fail-closed', () => {
    const editor = makeRequestContext('EDITOR', { tenantId: 't1', heldModules: ['CRM'] });
    const withKey = { ...editor, appPermissions: { ...editor.appPermissions, crm: { ...(editor.appPermissions as never as { crm: object }).crm, accounts_manage: true } } } as typeof editor;
    const withoutKey = { ...editor, appPermissions: { ...editor.appPermissions, crm: { ...(editor.appPermissions as never as { crm: object }).crm, accounts_manage: false } } } as typeof editor;
    const ref = { sourceModule: 'CRM', moduleAction: 'task' };

    it('offers Approve only to a viewer holding the action’s key', () => {
        expect(viewerMayApproveProposal(withKey, 'MODULE', 'CREATE', ref)).toBe(true);
        expect(viewerMayApproveProposal(withoutKey, 'MODULE', 'CREATE', ref)).toBe(false);
    });

    it('never offers Approve for a MODULE row with no action, or one this build does not know', () => {
        expect(viewerMayApproveProposal(withKey, 'MODULE', 'CREATE')).toBe(false);
        expect(viewerMayApproveProposal(withKey, 'MODULE', 'CREATE', { sourceModule: 'CRM', moduleAction: 'nope' })).toBe(false);
        expect(viewerMayApproveProposal(withKey, 'MODULE', 'CREATE', { sourceModule: null, moduleAction: null })).toBe(false);
    });

    it('asks every key an action names: ERP’s bank match needs the restricted bank key too', () => {
        const erp = makeRequestContext('OWNER', { tenantId: 't1', heldModules: ['ERP'] });
        const set = erp.appPermissions as never as { erp: object; erp_accounting: object };
        const viewer = (manage: boolean, bank: boolean) =>
            ({
                ...erp,
                appPermissions: {
                    ...erp.appPermissions,
                    erp: { ...set.erp, bank_view: bank },
                    erp_accounting: { ...set.erp_accounting, accounting_manage: manage },
                },
            }) as typeof erp;
        const row = { sourceModule: 'ERP', moduleAction: 'bank_match' };
        expect(viewerMayApproveProposal(viewer(true, true), 'MODULE', 'CREATE', row)).toBe(true);
        expect(viewerMayApproveProposal(viewer(true, false), 'MODULE', 'CREATE', row)).toBe(false);
        expect(viewerMayApproveProposal(viewer(false, true), 'MODULE', 'CREATE', row)).toBe(false);
    });

    it.each([
        ['MODULE_PROPOSALS_NOT_AVAILABLE', 'moduleNotAvailable'],
        ['MODULE_PROPOSAL_NOT_HELD', 'moduleNotHeld'],
        ['MODULE_PROPOSAL_NOT_EDITABLE', 'moduleNotEditable'],
        ['MODULE_PROPOSAL_UNREADABLE', 'moduleUnreadable'],
        ['MODULE_PROPOSAL_APPROVER_NEEDS_KEY', 'moduleNeedsKey'],
    ])('words the refusal %s', (reason, key) => {
        expect(proposalRefusalKey({ error: { details: { reason } } })).toBe(key);
    });
});

describe('CRM’s task proposal action', () => {
    const action = moduleProposalAction('CRM', 'task')!;
    const ctx = makeRequestContext('EDITOR', { tenantId: 't1', userId: 'u1', heldModules: ['CRM'] });

    it('takes no member it does not name, a tenantId or an assignee included', () => {
        const item = { accountId: 'acc1', title: 'Call back' };
        expect(action.itemSchema.safeParse(item).success).toBe(true);
        expect(action.itemSchema.safeParse({ ...item, tenantId: 'other' }).success).toBe(false);
        expect(action.itemSchema.safeParse({ ...item, assigneeUserId: 'u2' }).success).toBe(false);
        expect(action.itemSchema.safeParse({ title: 'No account' }).success).toBe(false);
    });

    it('reads what the item names as the proposer, and stores what the module read', async () => {
        const stored = await action.prepare(ctx, { accountId: 'acc1', title: 'Call back' });
        expect(readCrmTaskProposalTarget).toHaveBeenCalledWith(ctx, expect.objectContaining({ accountId: 'acc1', title: 'Call back' }));
        expect(action.storedSchema.safeParse(stored).success).toBe(true);
    });

    it('shows the reviewer only fields the queue has labels for', async () => {
        const stored = await action.prepare(ctx, { accountId: 'acc1', title: 'Call back' });
        const fields = action.reviewFields(stored);
        expect(fields.map((f) => f.field)).toEqual(['title', 'account', 'deal', 'due', 'description']);
        for (const f of fields) expect((PROPOSAL_FIELD_NAMES as readonly string[]).includes(f.field)).toBe(true);
        expect(fields.find((f) => f.field === 'account')?.value).toBe('Acme');
        expect(fields.find((f) => f.field === 'deal')?.value).toBeNull();
        expect(fields.find((f) => f.field === 'due')?.value).toBe('2027-01-15 (Europe/Sofia)');
    });

    it('asks again before an approval, as the approver, from what was stored', async () => {
        const stored = await action.prepare(ctx, { accountId: 'acc1', title: 'Call back' });
        const approver = makeRequestContext('ADMIN', { tenantId: 't1', userId: 'u2', heldModules: ['CRM'] });
        await action.check(approver, stored);
        expect(readCrmTaskProposalTarget).toHaveBeenLastCalledWith(
            approver,
            { accountId: 'acc1', dealId: null, title: 'Call back', description: null, deadline: { kind: 'DATE', on: '2027-01-15', timeZone: 'Europe/Sofia' } },
            { approving: true },
        );
    });

    it('creates the task through CRM’s own usecase as the approver, keyed by the proposal', async () => {
        const stored = await action.prepare(ctx, { accountId: 'acc1', title: 'Call back' });
        const approver = makeRequestContext('ADMIN', { tenantId: 't1', userId: 'u2', heldModules: ['CRM'] });
        await expect(action.apply(approver, stored, { proposalId: 'p1' })).resolves.toEqual({ entityId: 'task1' });
        expect(createCrmTask).toHaveBeenCalledWith(
            approver,
            expect.objectContaining({ accountId: 'acc1', dealId: null, title: 'Call back', createKey: 'agent-proposal-p1' }),
        );
    });
});

describe('PM’s proposal actions', () => {
    const of = (action: string) => moduleProposalAction('PM', action)!;
    const takes = (action: string, item: unknown) => of(action).itemSchema.safeParse(item).success;
    const workItem = { id: 'w1', key: 'ENG-12', title: 'Draft' };

    it('take only what they name, and a status or an assignment on its own', () => {
        const item = { projectId: 'p1', typeId: 't1', title: 'Draft' };
        expect(takes('work_item', item)).toBe(true);
        expect(takes('work_item', { ...item, tenantId: 'other' })).toBe(false);
        expect(takes('work_item', { ...item, dueDate: '15.01.2027' })).toBe(false);
        expect(takes('work_item_change', { workItem: 'ENG-12', dueDate: null })).toBe(true);
        expect(takes('work_item_change', { workItem: 'ENG-12' })).toBe(false);
        expect(takes('work_item_change', { workItem: 'ENG-12', statusId: 's1' })).toBe(true);
        expect(takes('work_item_change', { workItem: 'ENG-12', statusId: 's1', title: 'New' })).toBe(false);
        expect(takes('work_item_change', { workItem: 'ENG-12', title: 'New', assigneeId: 'u1' })).toBe(false);
        expect(takes('assignment', { workItem: 'ENG-12', assigneeId: null })).toBe(true);
        expect(takes('assignment', { workItem: 'ENG-12' })).toBe(false);
        expect(takes('comment', { workItem: 'ENG-12', comment: '' })).toBe(false);
    });

    it('show a change as both sides, an empty one included, and name the item it is about', () => {
        expect(
            of('work_item_change').reviewFields({
                workItem,
                dueDate: { from: '2027-02-01', to: null },
                priority: { from: 'NONE', to: 'HIGH' },
                type: { from: { id: 't1', name: 'Task' }, to: { id: 't2', name: 'Bug' } },
            }),
        ).toEqual([
            { field: 'workItem', before: 'ENG-12 Draft', value: 'ENG-12 Draft' },
            { field: 'type', before: 'Task', value: 'Bug' },
            { field: 'priority', before: null, value: 'HIGH' },
            { field: 'dueDate', before: '2027-02-01', value: null },
        ]);
        expect(of('assignment').reviewFields({ workItem, assignee: { from: null, to: { id: 'u1', name: 'Nora' } } })[1]).toEqual({ field: 'assignee', before: null, value: 'Nora' });
    });

    it('show a new item or comment with no other side', () => {
        for (const line of of('comment').reviewFields({ workItem, comment: 'Seen' })) expect(line).not.toHaveProperty('before');
    });

    it('show only fields the queue has labels for', () => {
        const names = PROPOSAL_FIELD_NAMES as readonly string[];
        for (const a of MODULE_PROPOSAL_ACTIONS.PM) {
            const shape = (a.storedSchema as unknown as { shape: Record<string, unknown> }).shape;
            expect(Object.keys(shape).filter((key) => !names.includes(key))).toEqual([]);
        }
    });

    it('those that make or change one item or one comment may be made at once; a plan, new dates, an answer and another module’s always wait for a person', () => {
        expect(moduleProposalActions().filter((a) => a.automatic).map((a) => a.toolName)).toEqual(['pm_propose_work_item', 'pm_propose_work_item_change', 'pm_propose_assignment', 'pm_propose_comment']);
    });

    it('ask for the same thing again where they would leave the same behind, whatever its names read now', () => {
        const repeats = (action: string, stored: Record<string, unknown>, earlier: Record<string, unknown>) => of(action).automatic!.repeats(stored, earlier);
        const [renamed, other] = [{ ...workItem, title: 'Renamed' }, { ...workItem, id: 'w2' }];

        const comment = { workItem, comment: 'Seen' };
        expect(repeats('comment', comment, { ...comment, workItem: renamed })).toBe(true);
        expect(repeats('comment', comment, { ...comment, workItem: other })).toBe(false);
        expect(repeats('comment', comment, { ...comment, comment: 'Seen.' })).toBe(false);

        // By what the item would read, not by what it read before; and clearing one date is not clearing the other.
        const due = { workItem, dueDate: { from: '2027-02-01', to: null } };
        expect(repeats('work_item_change', due, { workItem: renamed, dueDate: { from: '2027-03-01', to: null } })).toBe(true);
        expect(repeats('work_item_change', due, { workItem, startDate: { from: '2027-02-01', to: null } })).toBe(false);
        expect(repeats('work_item_change', due, { ...due, title: { from: 'Draft', to: 'New' } })).toBe(false);
        const status = (id: string, name: string) => ({ workItem, status: { from: { id: 's0', name: 'To do' }, to: { id, name } } });
        expect(repeats('work_item_change', status('s1', 'Doing'), status('s1', 'In progress'))).toBe(true);
        expect(repeats('work_item_change', status('s1', 'Doing'), status('s2', 'Doing'))).toBe(false);

        const to = (person: { id: string; name: string } | null) => ({ workItem, assignee: { from: null, to: person } });
        expect(repeats('assignment', to({ id: 'u1', name: 'Nora' }), to({ id: 'u1', name: 'Nora K.' }))).toBe(true);
        expect(repeats('assignment', to({ id: 'u1', name: 'Nora' }), to(null))).toBe(false);

        const item = { project: { id: 'p1', name: 'Site' }, type: { id: 't1', name: 'Task' }, title: 'Call', description: null, status: null, priority: 'NONE', assignee: null, parent: workItem, labels: [], startDate: null, dueDate: null, cycle: null, milestone: null };
        expect(repeats('work_item', item, { ...item, project: { id: 'p1', name: 'Renamed' }, parent: renamed })).toBe(true);
        for (const over of [{ title: 'Call them' }, { parent: other }, { dueDate: '2027-02-01' }, { startDate: '2027-02-01' }, { labels: [{ id: 'l1', name: 'x' }] }]) expect(repeats('work_item', item, { ...item, ...over })).toBe(false);
    });
});
