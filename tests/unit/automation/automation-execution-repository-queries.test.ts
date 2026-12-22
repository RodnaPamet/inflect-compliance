/**
 * The automation execution history's queries: list filters, the start and
 * completion writes with and without their optional fields, the
 * settle-only-while-running claim, and the per-rule cursor pages (limit
 * clamped to 1..100, one row read past it to learn whether more remain).
 */
import { Prisma } from '@prisma/client';
import { AutomationExecutionRepository } from '@/app-layer/automation/AutomationExecutionRepository';
import type { PrismaTx } from '@/lib/db-context';
import { makeRequestContext } from '../../helpers/make-context';

const ctx = makeRequestContext('ADMIN', { tenantId: 'tenant-1' });

function fakeDb(opts: { rows?: Array<{ id: string }>; existing?: { id: string } | null; updated?: number } = {}) {
    const execution = {
        findMany: jest.fn(async () => opts.rows ?? []),
        findFirst: jest.fn(async () => (opts.existing === undefined ? { id: 'ex-1' } : opts.existing)),
        create: jest.fn(async (args: unknown) => args),
        update: jest.fn(async (args: unknown) => args),
        updateMany: jest.fn(async () => ({ count: opts.updated ?? 1 })),
    };
    return { db: { automationExecution: execution } as unknown as PrismaTx, execution };
}

describe('list', () => {
    it('filters by tenant only when no filter is given', async () => {
        const { db, execution } = fakeDb();
        await AutomationExecutionRepository.list(db, ctx);
        expect(execution.findMany).toHaveBeenCalledWith({
            where: { tenantId: 'tenant-1' },
            orderBy: { createdAt: 'desc' },
            take: 100,
        });
    });

    it('adds the rule, status and trigger filters', async () => {
        const { db, execution } = fakeDb();
        await AutomationExecutionRepository.list(db, ctx, {
            ruleId: 'rule-1',
            status: 'FAILED',
            triggerEvent: 'RISK_CREATED',
        });
        expect(execution.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: { tenantId: 'tenant-1', ruleId: 'rule-1', status: 'FAILED', triggerEvent: 'RISK_CREATED' },
        }));
    });
});

describe('recordStart and markRunning', () => {
    it('stores the given idempotency key, trigger and job run', async () => {
        const { db, execution } = fakeDb();
        await AutomationExecutionRepository.recordStart(db, ctx, {
            ruleId: 'rule-1',
            triggerEvent: 'RISK_CREATED',
            triggerPayload: { riskId: 'r1' },
            idempotencyKey: 'idem-1',
            triggeredBy: 'manual',
            jobRunId: 'job-1',
        });
        expect(execution.create).toHaveBeenCalledWith({
            data: expect.objectContaining({
                status: 'PENDING',
                idempotencyKey: 'idem-1',
                triggeredBy: 'manual',
                jobRunId: 'job-1',
            }),
        });
    });

    it('defaults the trigger to event and the key and job run to null', async () => {
        const { db, execution } = fakeDb();
        await AutomationExecutionRepository.recordStart(db, ctx, {
            ruleId: 'rule-1',
            triggerEvent: 'RISK_CREATED',
            triggerPayload: {},
        });
        expect(execution.create).toHaveBeenCalledWith({
            data: expect.objectContaining({ idempotencyKey: null, triggeredBy: 'event', jobRunId: null }),
        });
    });

    it('moves only a PENDING row to RUNNING and leaves the job run untouched when none is given', async () => {
        const { db, execution } = fakeDb();
        await AutomationExecutionRepository.markRunning(db, ctx, 'ex-1', 'job-2');
        await AutomationExecutionRepository.markRunning(db, ctx, 'ex-1');
        expect(execution.updateMany).toHaveBeenNthCalledWith(1, {
            where: { id: 'ex-1', tenantId: 'tenant-1', status: 'PENDING' },
            data: { status: 'RUNNING', jobRunId: 'job-2' },
        });
        expect(execution.updateMany).toHaveBeenNthCalledWith(2, {
            where: { id: 'ex-1', tenantId: 'tenant-1', status: 'PENDING' },
            data: { status: 'RUNNING', jobRunId: undefined },
        });
    });
});

describe('recordCompletion', () => {
    it('returns null for an execution of another tenant or none', async () => {
        const { db, execution } = fakeDb({ existing: null });
        await expect(
            AutomationExecutionRepository.recordCompletion(db, ctx, 'ex-9', { status: 'SUCCEEDED' }),
        ).resolves.toBeNull();
        expect(execution.update).not.toHaveBeenCalled();
    });

    it('writes the outcome and error fields when given', async () => {
        const { db, execution } = fakeDb();
        await AutomationExecutionRepository.recordCompletion(db, ctx, 'ex-1', {
            status: 'FAILED',
            outcome: { sent: 0 },
            errorMessage: 'boom',
            errorStack: 'stack',
            durationMs: 12,
        });
        expect(execution.update).toHaveBeenCalledWith({
            where: { id: 'ex-1' },
            data: expect.objectContaining({
                status: 'FAILED',
                outcomeJson: { sent: 0 },
                errorMessage: 'boom',
                errorStack: 'stack',
                durationMs: 12,
            }),
        });
    });

    it('writes JSON null and nulls when the optional fields are absent', async () => {
        const { db, execution } = fakeDb();
        await AutomationExecutionRepository.recordCompletion(db, ctx, 'ex-1', { status: 'SKIPPED', outcome: null });
        expect(execution.update).toHaveBeenCalledWith({
            where: { id: 'ex-1' },
            data: expect.objectContaining({
                outcomeJson: Prisma.JsonNull,
                errorMessage: null,
                errorStack: null,
                durationMs: null,
            }),
        });
    });
});

describe('recordCompletionIfRunning', () => {
    it('is true only when this call settled the RUNNING row', async () => {
        const won = fakeDb({ updated: 1 });
        await expect(AutomationExecutionRepository.recordCompletionIfRunning(won.db, ctx, 'ex-1', {
            status: 'SUCCEEDED',
            outcome: { ok: true },
            errorMessage: 'none',
            errorStack: 'none',
            durationMs: 5,
        })).resolves.toBe(true);
        expect(won.execution.updateMany).toHaveBeenCalledWith({
            where: { id: 'ex-1', tenantId: 'tenant-1', status: 'RUNNING' },
            data: expect.objectContaining({ outcomeJson: { ok: true }, errorMessage: 'none', durationMs: 5 }),
        });

        const lost = fakeDb({ updated: 0 });
        await expect(AutomationExecutionRepository.recordCompletionIfRunning(lost.db, ctx, 'ex-1', {
            status: 'FAILED',
        })).resolves.toBe(false);
        expect(lost.execution.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ outcomeJson: Prisma.JsonNull, errorMessage: null, errorStack: null, durationMs: null }),
        }));
    });
});

describe('per-rule history', () => {
    it('lists fifty by default', async () => {
        const { db, execution } = fakeDb();
        await AutomationExecutionRepository.listForRule(db, ctx, 'rule-1');
        expect(execution.findMany).toHaveBeenCalledWith(expect.objectContaining({ take: 50 }));
    });

    it('reads twenty-six rows by default and reports no next page when that many do not exist', async () => {
        const { db, execution } = fakeDb({ rows: [{ id: 'a' }, { id: 'b' }] });
        await expect(AutomationExecutionRepository.listForRulePaginated(db, ctx, 'rule-1'))
            .resolves.toEqual({ items: [{ id: 'a' }, { id: 'b' }], nextCursor: null });
        expect(execution.findMany).toHaveBeenCalledWith({
            where: { tenantId: 'tenant-1', ruleId: 'rule-1' },
            orderBy: { createdAt: 'desc' },
            take: 26,
        });
    });

    it('returns the last item of a full page as the cursor and resumes after a given cursor', async () => {
        const { db, execution } = fakeDb({ rows: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] });
        await expect(AutomationExecutionRepository.listForRulePaginated(db, ctx, 'rule-1', {
            limit: 2,
            cursor: 'z',
            status: 'FAILED',
        })).resolves.toEqual({ items: [{ id: 'a' }, { id: 'b' }], nextCursor: 'b' });
        expect(execution.findMany).toHaveBeenCalledWith({
            where: { tenantId: 'tenant-1', ruleId: 'rule-1', status: 'FAILED' },
            orderBy: { createdAt: 'desc' },
            take: 3,
            cursor: { id: 'z' },
            skip: 1,
        });
    });

    it('clamps the limit into 1..100', async () => {
        const low = fakeDb();
        await AutomationExecutionRepository.listForRulePaginated(low.db, ctx, 'rule-1', { limit: 0 });
        expect(low.execution.findMany).toHaveBeenCalledWith(expect.objectContaining({ take: 2 }));
        const high = fakeDb();
        await AutomationExecutionRepository.listForRulePaginated(high.db, ctx, 'rule-1', { limit: 500 });
        expect(high.execution.findMany).toHaveBeenCalledWith(expect.objectContaining({ take: 101 }));
    });
});
