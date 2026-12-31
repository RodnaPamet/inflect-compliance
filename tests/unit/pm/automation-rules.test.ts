/**
 * The pure parts of making and reading automation rules (Islestone module A35d;
 * after Islestone's `automation-analytics.test.ts` and
 * `automation-engine-parts.test.ts`, same licensor): the chain walk, what a save
 * may send, and the figures.
 */
import type { MeasuredExecution } from '@/app-layer/repositories/pm/AutomationExecutionRepository';
import { CreateAutomationRuleSchema, DryRunAutomationRuleSchema, RetriggerAutomationRuleSchema, TriggerFilterSchema, UpdateAutomationRuleSchema } from '@/app-layer/schemas/pm/automation.schemas';
import { summariseExecutions } from '@/app-layer/usecases/pm/automation-analytics';
import { chainWouldCycle } from '@/app-layer/usecases/pm/automation-rule';

describe('a chain of rules', () => {
    const edge = (id: string, nextRuleId: string | null, elseRuleId: string | null = null) => ({ id, nextRuleId, elseRuleId });

    it('leads back through Next and Otherwise alike, however long; a new rule closes none', () => {
        const edges = [edge('a', 'b'), edge('b', null, 'c'), edge('c', 'd')];
        expect(chainWouldCycle(edges, 'd', ['a'])).toBe(true);
        expect(chainWouldCycle(edges, 'a', ['a'])).toBe(true);
        expect(chainWouldCycle(edges, 'a', ['d'])).toBe(false);
        expect(chainWouldCycle(edges, null, ['a'])).toBe(false);
        expect(chainWouldCycle([], 'a', [])).toBe(false);
    });

    it('ends on a cycle that is there already, and on a diamond', () => {
        expect(chainWouldCycle([edge('b', 'c'), edge('c', 'b')], 'a', ['b'])).toBe(false);
        expect(chainWouldCycle([edge('b', 'd', 'c'), edge('c', 'd')], 'a', ['b', 'c'])).toBe(false);
    });
});

describe('what a request may carry', () => {
    const rule = { name: 'x', triggerEvent: 'WORK_ITEM_CREATED', actionType: 'NOTIFY', actionConfig: {} };
    const test = { field: 'priority', operator: 'eq', value: 'HIGH' };
    const group = (...conditions: unknown[]) => ({ logic: 'AND', conditions });
    const parses = (schema: { safeParse(v: unknown): { success: boolean } }, value: unknown) => schema.safeParse(value).success;

    it('a rule is made on, off or as a draft, never archived or held, and with no field it does not know', () => {
        expect(parses(CreateAutomationRuleSchema, rule)).toBe(true);
        expect(['DRAFT', 'ENABLED', 'DISABLED'].every((status) => parses(CreateAutomationRuleSchema, { ...rule, status }))).toBe(true);
        for (const over of [{ status: 'ARCHIVED' }, { heldAt: null }, { actionType: 'NO_SUCH_ACTION' }, { nextRuleDelayMinutes: 10_081 }, { timeoutMinutes: 0 }, { conditions: { title: ['x'] } }]) {
            expect([over, parses(CreateAutomationRuleSchema, { ...rule, ...over })]).toEqual([over, false]);
        }
    });

    it("a change names something, and never the rule's project", () => {
        expect(parses(UpdateAutomationRuleSchema, { status: 'ENABLED' })).toBe(true);
        expect(parses(UpdateAutomationRuleSchema, {})).toBe(false);
        expect(parses(UpdateAutomationRuleSchema, { projectId: 'p' })).toBe(false);
    });

    it('a filter is three levels deep at most', () => {
        expect(parses(TriggerFilterSchema, group(test, group(test, group(test))))).toBe(true);
        expect(parses(TriggerFilterSchema, group(group(group(group(test)))))).toBe(false);
        expect(parses(TriggerFilterSchema, group({ ...test, operator: 'matches' }))).toBe(false);
    });

    it('a run by hand names an execution or an item, exactly one; a test one at most', () => {
        const both = { executionId: 'e', workItemId: 'w' };
        expect([{ executionId: 'e' }, { workItemId: 'w' }, {}, both].map((v) => parses(RetriggerAutomationRuleSchema, v))).toEqual([true, true, false, false]);
        expect([{ executionId: 'e' }, { workItemId: 'w' }, {}, both].map((v) => parses(DryRunAutomationRuleSchema, v))).toEqual([true, true, true, false]);
    });
});

describe('the figures', () => {
    const at = (day: number, ms = 0) => new Date(Date.UTC(2027, 0, day, 12, 0, 0, ms));
    const run = (ruleId: string, status: MeasuredExecution['status'], over: Partial<MeasuredExecution> = {}): MeasuredExecution => ({ ruleId, status, failureReason: null, startedAt: at(2), finishedAt: at(2, 100), createdAt: at(2), ...over });

    it('count each day, rule and code, and rate only what finished', () => {
        const s = summariseExecutions([
            run('a', 'SUCCEEDED', { createdAt: at(1), finishedAt: at(2, 300) }),
            run('a', 'SUCCEEDED'),
            run('a', 'SKIPPED', { failureReason: 'CONDITIONS_NOT_MET', startedAt: null }),
            run('b', 'FAILED', { failureReason: 'CONFLICT', finishedAt: at(2, 900) }),
            run('b', 'TIMED_OUT', { failureReason: 'TIMED_OUT' }),
            run('c', 'CANCELLED', { failureReason: 'CANCELLED_BY_PERSON' }),
            run('c', 'RUNNING', { finishedAt: null }),
        ]);
        expect(s.executions).toEqual([
            { date: '2027-01-01', succeeded: 1, failed: 0, skipped: 0, other: 0 },
            { date: '2027-01-02', succeeded: 1, failed: 2, skipped: 1, other: 2 },
        ]);
        expect(s).toMatchObject({ totalExecutions: 7, finishedExecutions: 3, successRate: 66.7, failureRate: 33.3 });
        expect(s.topRules).toEqual([
            { ruleId: 'a', count: 3, failed: 0, successRate: 100 },
            { ruleId: 'b', count: 2, failed: 2, successRate: 0 },
            { ruleId: 'c', count: 2, failed: 0, successRate: null },
        ]);
        expect(s.slowestRules).toEqual([
            { ruleId: 'b', averageMs: 900, finished: 1 },
            { ruleId: 'a', averageMs: 200, finished: 2 },
        ]);
        expect(s.reasons.map((r) => r.code)).toEqual(['CANCELLED_BY_PERSON', 'CONDITIONS_NOT_MET', 'CONFLICT', 'TIMED_OUT']);
    });

    it('of nothing are nothing, without a rate', () => {
        expect(summariseExecutions([])).toEqual({ executions: [], reasons: [], totalExecutions: 0, finishedExecutions: 0, successRate: null, failureRate: null, topRules: [], slowestRules: [] });
    });
});
