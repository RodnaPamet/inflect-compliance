/* eslint-disable @typescript-eslint/no-explicit-any -- standard test-mock pattern. */

/**
 * `listCanvasAgentRuns` (#3472) and the edges of the execution usecases the
 * Epic 6 and Epic 10 suites leave unread.
 *
 * The canvas read joins node -> rule -> execution -> run through
 * `parentExecutionId`, keeps the NEWEST run per rule, and names the run's last
 * recorded step by its kind and tool only. Each early return is a real state
 * of a tenant's canvas (no agent rules, rules that never fired, executions
 * that started no run), so each is asserted with the query it must not make.
 */

const mockDb = {
    automationRule: { findMany: jest.fn() },
    automationExecution: { findMany: jest.fn() },
    workflowRun: { findMany: jest.fn() },
    workflowStep: { findMany: jest.fn() },
} as any;

jest.mock('@/lib/db-context', () => ({
    runInTenantContext: jest.fn(async (_ctx: any, fn: (db: any) => any) => fn(mockDb)),
}));

jest.mock('@/app-layer/automation', () => ({
    AutomationRuleRepository: { getById: jest.fn() },
    AutomationExecutionRepository: {
        getById: jest.fn(),
        recordCompletion: jest.fn(),
        listForRule: jest.fn(),
        listForRulePaginated: jest.fn(),
    },
    assertCanReadAutomationHistory: (ctx: any) => {
        if (!ctx.permissions.canRead && !ctx.permissions.canAudit) throw new Error('forbidden:history');
    },
    assertCanExecuteAutomation: (ctx: any) => {
        if (!ctx.permissions.canWrite) throw new Error('forbidden:execute');
    },
    matchesFilter: jest.fn(),
}));

jest.mock('@/app-layer/jobs/queue', () => ({ enqueue: jest.fn() }));
jest.mock('@/app-layer/events/audit', () => ({ logEvent: jest.fn().mockResolvedValue(undefined) }));

import {
    cancelExecution,
    dryRunRule,
    listCanvasAgentRuns,
    listLiveExecutions,
    listRuleExecutions,
    reTriggerRule,
} from '@/app-layer/usecases/automation-executions';
import {
    AutomationExecutionRepository,
    AutomationRuleRepository,
    matchesFilter,
} from '@/app-layer/automation';
import { enqueue } from '@/app-layer/jobs/queue';
import { makeRequestContext } from '../helpers/make-context';

const ruleRepo = AutomationRuleRepository as jest.Mocked<typeof AutomationRuleRepository>;
const execRepo = AutomationExecutionRepository as jest.Mocked<typeof AutomationExecutionRepository>;
const matches = matchesFilter as jest.Mock;
const enqueueMock = enqueue as jest.Mock;

const ctx = makeRequestContext('ADMIN');
const startedAt = new Date('2026-12-01T10:00:00Z');

function run(id: string, parentExecutionId: string | null, extra: Record<string, unknown> = {}) {
    return {
        id,
        parentExecutionId,
        workflowKey: 'triage',
        status: 'RUNNING',
        stepCount: 3,
        costTokens: 120,
        startedAt,
        ...extra,
    };
}

beforeEach(() => {
    jest.clearAllMocks();
});

describe('listCanvasAgentRuns', () => {
    it('reads only INVOKE_AGENT rules, and stops when a tenant has none', async () => {
        mockDb.automationRule.findMany.mockResolvedValue([]);

        await expect(listCanvasAgentRuns(ctx)).resolves.toEqual({ nodes: [] });

        expect(mockDb.automationRule.findMany).toHaveBeenCalledWith({
            where: { tenantId: ctx.tenantId, actionType: 'INVOKE_AGENT', deletedAt: null },
            select: { id: true },
            take: 500,
        });
        expect(mockDb.automationExecution.findMany).not.toHaveBeenCalled();
    });

    it('stops when the agent rules never fired', async () => {
        mockDb.automationRule.findMany.mockResolvedValue([{ id: 'r1' }]);
        mockDb.automationExecution.findMany.mockResolvedValue([]);

        await expect(listCanvasAgentRuns(ctx)).resolves.toEqual({ nodes: [] });

        expect(mockDb.automationExecution.findMany).toHaveBeenCalledWith(
            expect.objectContaining({ where: { tenantId: ctx.tenantId, ruleId: { in: ['r1'] } } }),
        );
        expect(mockDb.workflowRun.findMany).not.toHaveBeenCalled();
    });

    it('stops when no execution started a run it can name, without reading steps', async () => {
        mockDb.automationRule.findMany.mockResolvedValue([{ id: 'r1' }]);
        mockDb.automationExecution.findMany.mockResolvedValue([{ id: 'e1', ruleId: 'r1' }]);
        // A run with no parent, and one whose parent is not an execution read here.
        mockDb.workflowRun.findMany.mockResolvedValue([run('w0', null), run('w1', 'e-elsewhere')]);

        await expect(listCanvasAgentRuns(ctx)).resolves.toEqual({ nodes: [] });

        expect(mockDb.workflowStep.findMany).not.toHaveBeenCalled();
    });

    it('keeps the newest run per rule and names its last recorded step by kind and tool', async () => {
        mockDb.automationRule.findMany.mockResolvedValue([{ id: 'r1' }, { id: 'r2' }]);
        mockDb.automationExecution.findMany.mockResolvedValue([
            { id: 'e1', ruleId: 'r1' },
            { id: 'e1-old', ruleId: 'r1' },
            { id: 'e2', ruleId: 'r2' },
        ]);
        // Newest first, as the query orders them: w-new is r1's latest, w-old loses.
        mockDb.workflowRun.findMany.mockResolvedValue([
            run('w-new', 'e1'),
            run('w-old', 'e1-old', { status: 'COMPLETED' }),
            run('w-r2', 'e2', { status: 'FAILED', stepCount: 0 }),
        ]);
        mockDb.workflowStep.findMany.mockResolvedValue([
            { runId: 'w-new', seq: 4, kind: 'TOOL_CALL', status: 'DONE', toolCalled: 'list_risks' },
            { runId: 'w-new', seq: 3, kind: 'MODEL_CALL', status: 'DONE', toolCalled: null },
        ]);

        const out = await listCanvasAgentRuns(ctx);

        expect(mockDb.workflowStep.findMany).toHaveBeenCalledWith({
            where: { tenantId: ctx.tenantId, runId: { in: ['w-new', 'w-r2'] } },
            orderBy: { seq: 'desc' },
            select: { runId: true, seq: true, kind: true, status: true, toolCalled: true },
        });
        expect(out.nodes).toEqual([
            {
                ruleId: 'r1', runId: 'w-new', workflowKey: 'triage', status: 'RUNNING',
                stepCount: 3, costTokens: 120, startedAt,
                lastStepSeq: 4, lastStepKind: 'TOOL_CALL', lastStepTool: 'list_risks',
            },
            {
                // A run that recorded no step yet has no last step, never a guess.
                ruleId: 'r2', runId: 'w-r2', workflowKey: 'triage', status: 'FAILED',
                stepCount: 0, costTokens: 120, startedAt,
                lastStepSeq: null, lastStepKind: null, lastStepTool: null,
            },
        ]);
    });

    it('reports a step that called no tool as having none', async () => {
        mockDb.automationRule.findMany.mockResolvedValue([{ id: 'r1' }]);
        mockDb.automationExecution.findMany.mockResolvedValue([{ id: 'e1', ruleId: 'r1' }]);
        mockDb.workflowRun.findMany.mockResolvedValue([run('w1', 'e1')]);
        mockDb.workflowStep.findMany.mockResolvedValue([
            { runId: 'w1', seq: 1, kind: 'SYNTHESIS', status: 'DONE', toolCalled: null },
        ]);

        const out = await listCanvasAgentRuns(ctx);

        expect(out.nodes[0]).toMatchObject({ lastStepSeq: 1, lastStepKind: 'SYNTHESIS', lastStepTool: null });
    });

    it('is refused to a caller who reads no history', async () => {
        const nobody = makeRequestContext('READER', {
            permissions: { canRead: false, canWrite: false, canAdmin: false, canAudit: false, canExport: false },
        });
        await expect(listCanvasAgentRuns(nobody)).rejects.toThrow('forbidden:history');
        expect(mockDb.automationRule.findMany).not.toHaveBeenCalled();
    });
});

describe('listRuleExecutions — a payload that is not an object', () => {
    it('returns an empty payload rather than the stored value', async () => {
        execRepo.listForRulePaginated.mockResolvedValue({
            items: [
                {
                    id: 'e1', ruleId: 'r1', triggerEvent: 'RISK_CREATED', status: 'SUCCEEDED',
                    triggeredBy: 'event', durationMs: 1, errorMessage: null, outcomeJson: null,
                    triggerPayloadJson: null, createdAt: startedAt, completedAt: startedAt,
                } as any,
                {
                    id: 'e2', ruleId: 'r1', triggerEvent: 'RISK_CREATED', status: 'SUCCEEDED',
                    triggeredBy: 'event', durationMs: 1, errorMessage: null, outcomeJson: null,
                    triggerPayloadJson: 'raw text', createdAt: startedAt, completedAt: startedAt,
                } as any,
            ],
            nextCursor: null,
        } as any);

        const out = await listRuleExecutions(ctx, 'r1');

        expect(out.items.map((i) => i.triggerPayload)).toEqual([{}, {}]);
        expect(execRepo.listForRulePaginated).toHaveBeenCalledWith(mockDb, ctx, 'r1', {});
    });
});

describe('listLiveExecutions — a deleted rule', () => {
    it('names it as deleted and judges it by the default window', async () => {
        const now = new Date('2026-12-01T12:00:00Z');
        const old = { id: 'x1', ruleId: 'gone', rule: null, triggerEvent: 'E', status: 'RUNNING', triggeredBy: 'event', startedAt: null, createdAt: new Date('2026-12-01T09:00:00Z') };
        mockDb.automationExecution.findMany.mockResolvedValueOnce([old]).mockResolvedValueOnce([old]);

        const out = await listLiveExecutions(ctx, now);

        expect(out.stuck).toEqual([expect.objectContaining({ id: 'x1', ruleName: '(deleted rule)' })]);
        expect(out.recent[0].ruleName).toBe('(deleted rule)');
    });

    it('defaults `now` to the present when the caller passes none', async () => {
        const fresh = { id: 'x2', ruleId: 'r', rule: { name: 'R', slaWindowMinutes: 60 }, triggerEvent: 'E', status: 'RUNNING', triggeredBy: 'event', startedAt: new Date(), createdAt: new Date() };
        mockDb.automationExecution.findMany.mockResolvedValueOnce([fresh]).mockResolvedValueOnce([]);

        const out = await listLiveExecutions(ctx);

        expect(out.stuck).toEqual([]);
        expect(out.recent).toEqual([]);
    });
});

describe('cancelExecution — a missing execution', () => {
    it('is a 404 and records nothing', async () => {
        execRepo.getById.mockResolvedValue(null as any);
        await expect(cancelExecution(ctx, 'nope')).rejects.toThrow('Execution not found');
        expect(execRepo.recordCompletion).not.toHaveBeenCalled();
    });

    it('cancels a PENDING execution too, naming who cancelled it', async () => {
        execRepo.getById.mockResolvedValue({ id: 'p1', status: 'PENDING' } as any);
        execRepo.recordCompletion.mockResolvedValue({ id: 'p1' } as any);

        await cancelExecution(ctx, 'p1');

        expect(execRepo.recordCompletion).toHaveBeenCalledWith(mockDb, ctx, 'p1', {
            status: 'SKIPPED',
            outcome: { cancelled: true, cancelledBy: ctx.userId },
            errorMessage: 'Cancelled by operator',
        });
    });
});

describe('dryRunRule — defaults', () => {
    it('is a 404 for a missing rule', async () => {
        ruleRepo.getById.mockResolvedValue(null as any);
        await expect(dryRunRule(ctx, 'r-missing')).rejects.toThrow('Automation rule not found');
        expect(matches).not.toHaveBeenCalled();
    });

    it('matches an empty payload against no filter when the rule never fired and no sample is given', async () => {
        ruleRepo.getById.mockResolvedValue({ id: 'r1', triggerEvent: 'RISK_CREATED', triggerFilterJson: null } as any);
        execRepo.listForRule.mockResolvedValue([]);
        matches.mockReturnValue(true);

        const out = await dryRunRule(ctx, 'r1');

        expect(matches).toHaveBeenCalledWith(expect.objectContaining({ data: {}, entityType: 'DryRun' }), null);
        expect(out).toEqual({ matches: true, sampleData: {}, redactedFields: [], triggerEvent: 'RISK_CREATED' });
    });

    it('matches the raw stored payload but returns it scrubbed, naming what it redacted', async () => {
        ruleRepo.getById.mockResolvedValue({ id: 'r1', triggerEvent: 'RISK_CREATED', triggerFilterJson: { all: [] } } as any);
        execRepo.listForRule.mockResolvedValue([{ triggerPayloadJson: { title: 'T', reporterEmail: 'x@y.test' } }] as any);
        matches.mockReturnValue(false);

        const out = await dryRunRule(ctx, 'r1');

        expect(matches).toHaveBeenCalledWith(
            expect.objectContaining({ data: { title: 'T', reporterEmail: 'x@y.test' } }),
            { all: [] },
        );
        expect(out.sampleData).toEqual({ title: 'T', reporterEmail: '[redacted]' });
        expect(out.redactedFields).toEqual(['reporterEmail']);
    });

    it('treats a stored payload of null as empty', async () => {
        ruleRepo.getById.mockResolvedValue({ id: 'r1', triggerEvent: 'RISK_CREATED', triggerFilterJson: null } as any);
        execRepo.listForRule.mockResolvedValue([{ triggerPayloadJson: null }] as any);
        matches.mockReturnValue(false);

        const out = await dryRunRule(ctx, 'r1');

        expect(matches).toHaveBeenCalledWith(expect.objectContaining({ data: {} }), null);
        expect(out.sampleData).toEqual({});
    });
});

describe('reTriggerRule — a prior execution with no payload', () => {
    it('replays an empty payload rather than null', async () => {
        ruleRepo.getById.mockResolvedValue({
            id: 'r1', name: 'Notify', status: 'ENABLED', actionType: 'NOTIFY_USER', triggerEvent: 'RISK_CREATED',
        } as any);
        execRepo.listForRule.mockResolvedValue([{ triggerPayloadJson: null }] as any);

        const out = await reTriggerRule(ctx, 'r1');

        expect(out.enqueued).toBe(true);
        expect(enqueueMock).toHaveBeenCalledWith(
            'automation-event-dispatch',
            expect.objectContaining({ targetRuleId: 'r1', event: expect.objectContaining({ data: {} }) }),
        );
    });
});
