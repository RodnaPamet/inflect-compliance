/**
 * The "Delegate" filter and My Work's "An agent asks you" (Islestone module
 * 6.3b, lists), without a database: what each value asks the database for,
 * what the query takes, and the options the toolbar offers. Behaviour against
 * the database is `tests/integration/pm-delegate-lists.test.ts`.
 */
import { WorkItemRepository, type WorkItemFilters } from '@/app-layer/repositories/pm/WorkItemRepository';
import { WorkItemQuerySchema } from '@/app-layer/schemas/pm/work-item.schemas';
import type { RequestContext } from '@/app-layer/types';
import { indexConfig } from '@/components/pm/work-items/data/use-work-config';
import { workItemFilterDefsInput } from '@/components/pm/work-items/filter-defs';
import { myWorkSectionFilters } from '@/components/pm/work-items/MyWorkView';
import { listQueryString } from '@/components/pm/work-items/data/list-filters';

const ctx = { tenantId: 't1', userId: 'u-ana' } as RequestContext;
/** The conditions a filter adds beside the visibility one, which is always first. */
const asked = (filters: WorkItemFilters) => (WorkItemRepository._buildWhere(ctx, { kind: 'ALL' }, filters).AND as unknown[]).slice(1);

describe('the "Delegate" filter', () => {
    it('asks for agents, any agent, no agent, and either of two together', () => {
        expect(asked({ delegate: 'ag-1' })).toEqual([{ delegateAgentId: { in: ['ag-1'] } }]);
        expect(asked({ delegate: ' ag-1, ag-2,ag-1,' })).toEqual([{ delegateAgentId: { in: ['ag-1', 'ag-2'] } }]);
        expect(asked({ delegate: 'any' })).toEqual([{ delegateAgentId: { not: null } }]);
        expect(asked({ delegate: 'none' })).toEqual([{ delegateAgentId: null }]);
        expect(asked({ delegate: 'none,ag-1' })).toEqual([{ OR: [{ delegateAgentId: null }, { delegateAgentId: { in: ['ag-1'] } }] }]);
        // An agent beside "any" narrows nothing, and values that name nobody match nothing.
        expect(asked({ delegate: 'any,ag-1' })).toEqual([{ delegateAgentId: { not: null } }]);
        expect(asked({ delegate: ',' })).toEqual([{ delegateAgentId: { in: [] } }]);
        expect(asked({})).toEqual([]);
    });

    it('offers any, none and the agents in use, one that left the register by a word', () => {
        const defs = workItemFilterDefsInput(indexConfig({ projects: [], teams: [], states: [], types: [], labels: [], customFields: [], cycles: [], milestones: [], fieldSetEntries: [] }), [], [{ id: 'ag-1', name: 'Nightly' }, { id: 'ag-2', name: null }], {}, (key) => key);
        expect(defs.delegate).toMatchObject({ label: 'filters.delegate', multiple: true });
        expect(defs.delegate!.options!.map((o) => [o.value, o.label])).toEqual([['any', 'filters.anyDelegate'], ['none', 'filters.noDelegate'], ['ag-1', 'Nightly'], ['ag-2', 'delegateList.removedAgent']]);
    });
});

describe('"An agent asks you"', () => {
    it('asks for the caller as the assignee or as who handed the item over', () => {
        // A session has the time exactly while it waits (a CHECK of the database).
        const waiting = { tenantId: 't1', waitsSince: { not: null } };
        expect(asked({ agentAsks: 'me' })).toEqual([
            { OR: [{ assigneeId: 'u-ana', delegateSessions: { some: waiting } }, { delegateSessions: { some: { ...waiting, startedByUserId: 'u-ana' } } }] },
        ]);
    });

    it('is read by the query the section sends, and takes nobody but the caller', () => {
        const query = Object.fromEntries(new URLSearchParams(listQueryString(myWorkSectionFilters('u-ana').agentAsks)));
        expect(query).toEqual({ agentAsks: 'me', order: 'asked' });
        expect(WorkItemQuerySchema.parse(query)).toMatchObject(query);
        expect(WorkItemQuerySchema.safeParse({ agentAsks: 'u-bob' }).success).toBe(false);
    });
});
