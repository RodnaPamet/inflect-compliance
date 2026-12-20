/**
 * The breaker store's edges: the shapes its callers rarely produce, and the
 * failures it promises to swallow.
 *
 * `agent-circuit-breaker*.test.ts` prove the judgement and the gate through the
 * real funnel. This file proves what those leave unexercised:
 *
 *   - an orchestrate call lands in the orchestrate column, not read or propose;
 *   - every "never throws" path stays silent for an Error AND for a thrown
 *     non-Error, and logs the message (or a literal) without content;
 *   - a trip carried by no signal is still counted, as `none`, and its bell
 *     carries no detail rather than an empty string;
 *   - a missing agent, tenant or agent name degrades the meter and the bell
 *     (no tier, no link, the id as the subject) instead of dropping them;
 *   - a latch that a human close beat leaves the meter and the bell silent.
 *
 * Prisma, the logger, the metric and the notification emitter are doubled;
 * `evaluateCircuitBreaker` is doubled only so a verdict the statistics would
 * not produce today (a TRIP with no streak signal) can be handed to the store.
 */
jest.mock('@/lib/prisma', () => {
    const client = {
        $executeRaw: jest.fn().mockResolvedValue(1),
        registeredAgent: { findFirst: jest.fn() },
        tenant: { findUnique: jest.fn() },
        agentCircuitBreaker: {
            findUnique: jest.fn(),
            updateMany: jest.fn(),
        },
        agentBehaviourWindow: {
            findMany: jest.fn(),
            updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
        agentProposal: { count: jest.fn().mockResolvedValue(0) },
        workflowStep: { count: jest.fn().mockResolvedValue(0) },
    };
    return { __esModule: true, default: client, prisma: client };
});

jest.mock('@/lib/observability/logger', () => ({
    logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

jest.mock('@/lib/observability/integration-metrics', () => ({
    recordAgentBreakerTrip: jest.fn(),
}));

jest.mock('@/app-layer/notifications/agentic', () => ({
    createAgenticNotification: jest.fn().mockResolvedValue(undefined),
    resolveAgenticRecipients: jest.fn(),
}));

jest.mock('@/lib/agentic/circuit-breaker', () => {
    const actual = jest.requireActual('@/lib/agentic/circuit-breaker');
    return { ...actual, evaluateCircuitBreaker: jest.fn() };
});

import prisma from '@/lib/prisma';
import { logger } from '@/lib/observability/logger';
import { recordAgentBreakerTrip } from '@/lib/observability/integration-metrics';
import {
    createAgenticNotification,
    resolveAgenticRecipients,
} from '@/app-layer/notifications/agentic';
import {
    BEHAVIOUR_ANOMALY_TRIP,
    evaluateCircuitBreaker,
    type BreakerVerdict,
} from '@/lib/agentic/circuit-breaker';
import {
    latchOnBehaviourAnomaly,
    latchOnGuardBlock,
    observeToolCall,
    recordAuthorizedCall,
    type BreakerLatch,
} from '@/lib/agentic/circuit-breaker-store';

const db = prisma as unknown as {
    $executeRaw: jest.Mock;
    registeredAgent: { findFirst: jest.Mock };
    tenant: { findUnique: jest.Mock };
    agentCircuitBreaker: { findUnique: jest.Mock; updateMany: jest.Mock };
    agentBehaviourWindow: { findMany: jest.Mock; updateMany: jest.Mock };
    agentProposal: { count: jest.Mock };
    workflowStep: { count: jest.Mock };
};
const warn = logger.warn as jest.Mock;
const meter = recordAgentBreakerTrip as jest.Mock;
const notify = createAgenticNotification as jest.Mock;
const recipients = resolveAgenticRecipients as jest.Mock;
const evaluate = evaluateCircuitBreaker as jest.Mock;

const TENANT = 'tenant-1';
const AGENT = 'agent-1';
const NOW = new Date('2026-12-20T10:30:00.000Z');

function closedLatch(): BreakerLatch {
    return {
        state: 'CLOSED',
        lastEvaluatedWindow: '2026-12-20T08',
        anomalousStreak: 0,
        streakSignals: [],
        baselineEpoch: new Date('2026-12-01T00:00:00.000Z'),
        trippedAt: null,
        trippedSignals: [],
    };
}

/** The SQL text of the `n`th `$executeRaw` tagged-template call. */
function sqlOf(call: number): string {
    const strings = db.$executeRaw.mock.calls[call][0] as TemplateStringsArray;
    return strings.join('?');
}

/** A TRIP verdict carrying no streak signal — the "none" shape. */
function signallessTrip(): BreakerVerdict {
    const verdict: Pick<
        BreakerVerdict,
        'code' | 'firing' | 'streak' | 'streakSignals' | 'windowKey' | 'novelToolNames'
    > = {
        code: 'TRIP',
        firing: [],
        streak: 3,
        streakSignals: [],
        windowKey: '2026-12-20T09',
        novelToolNames: [],
    };
    return verdict as BreakerVerdict;
}

beforeEach(() => {
    jest.clearAllMocks();
    db.$executeRaw.mockResolvedValue(1);
    db.agentBehaviourWindow.updateMany.mockResolvedValue({ count: 1 });
    db.agentProposal.count.mockResolvedValue(0);
    db.workflowStep.count.mockResolvedValue(0);
    db.registeredAgent.findFirst.mockResolvedValue({ riskTier: 'HIGH' });
    db.tenant.findUnique.mockResolvedValue({ slug: 'acme' });
    recipients.mockResolvedValue({ agentName: 'Triage bot', recipientUserIds: ['u-owner'] });
    notify.mockResolvedValue(undefined);
});

describe('observeToolCall', () => {
    it('counts an orchestrate call in the orchestrate column only', async () => {
        await observeToolCall(TENANT, AGENT, 'orchestrate', 'delegate_review', NOW);

        expect(db.$executeRaw).toHaveBeenCalledTimes(1);
        const sql = sqlOf(0);
        expect(sql).toContain('"orchestrateCalls" = "AgentBehaviourWindow"."orchestrateCalls" + 1');
        expect(sql).not.toContain('"readCalls" = ');
        expect(sql).not.toContain('"proposeCalls" = ');
        // The tool name and the window's start are bound parameters, never text.
        const values = db.$executeRaw.mock.calls[0].slice(1);
        expect(values).toContain('delegate_review');
        expect(values).toContainEqual(new Date('2026-12-20T10:00:00.000Z'));
        expect(warn).not.toHaveBeenCalled();
    });

    it('swallows a failed write and logs its message', async () => {
        db.$executeRaw.mockRejectedValueOnce(new Error('deadlock detected'));

        await expect(
            observeToolCall(TENANT, AGENT, 'read', 'list_risks', NOW),
        ).resolves.toBeUndefined();

        expect(warn).toHaveBeenCalledWith('agent circuit breaker: failed to record an observation', {
            tenantId: TENANT,
            agentId: AGENT,
            tool: 'list_risks',
            error: 'deadlock detected',
        });
    });

    it('swallows a thrown non-Error and logs it as text', async () => {
        db.$executeRaw.mockRejectedValueOnce('socket hang up');

        await observeToolCall(TENANT, AGENT, 'propose', 'propose_finding', NOW);

        expect(warn).toHaveBeenCalledWith(
            'agent circuit breaker: failed to record an observation',
            expect.objectContaining({ tool: 'propose_finding', error: 'socket hang up' }),
        );
    });
});

describe('recordAuthorizedCall → evaluateWindow', () => {
    it('counts a trip carried by no signal as "none", and rings a bell with no detail', async () => {
        db.agentBehaviourWindow.findMany.mockResolvedValue([
            {
                windowStart: new Date('2026-12-20T09:00:00.000Z'),
                readCalls: 40,
                proposeCalls: 0,
                orchestrateCalls: 0,
                toolNames: ['list_risks'],
                anomalous: false,
            },
        ]);
        evaluate.mockReturnValue(signallessTrip());
        db.agentCircuitBreaker.updateMany.mockResolvedValue({ count: 1 });
        // No registered agent row, no tenant row, no agent name: each degrades.
        db.registeredAgent.findFirst.mockResolvedValue(null);
        db.tenant.findUnique.mockResolvedValue(null);
        recipients.mockResolvedValue({ agentName: null, recipientUserIds: ['u-owner'] });

        await recordAuthorizedCall(TENANT, AGENT, closedLatch(), 'read', 'list_risks', NOW);

        expect(db.agentCircuitBreaker.updateMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: { tenantId: TENANT, agentId: AGENT, state: 'CLOSED' },
                data: expect.objectContaining({ state: 'OPEN', trippedSignals: [] }),
            }),
        );
        expect(meter).toHaveBeenCalledTimes(1);
        expect(meter).toHaveBeenCalledWith({ agentId: AGENT, signal: 'none', riskTier: null });
        expect(notify).toHaveBeenCalledWith(
            prisma,
            'AGENT_CIRCUIT_BREAKER_TRIPPED',
            expect.objectContaining({
                tenantSlug: null,
                subject: `Agent ${AGENT}`,
                detail: null,
                recipientUserIds: ['u-owner'],
                actorUserId: null,
            }),
            NOW,
        );
        expect(warn).not.toHaveBeenCalled();
    });

    it('logs a failed evaluation and never throws', async () => {
        db.agentBehaviourWindow.findMany.mockRejectedValueOnce(new Error('statement timeout'));

        await expect(
            recordAuthorizedCall(TENANT, AGENT, closedLatch(), 'read', 'list_risks', NOW),
        ).resolves.toBeUndefined();

        expect(warn).toHaveBeenCalledWith('agent circuit breaker: window evaluation failed', {
            tenantId: TENANT,
            agentId: AGENT,
            error: 'statement timeout',
        });
        expect(db.agentCircuitBreaker.updateMany).not.toHaveBeenCalled();
    });

    it('logs a thrown non-Error from the evaluation as text', async () => {
        db.agentBehaviourWindow.findMany.mockRejectedValueOnce(503);

        await recordAuthorizedCall(TENANT, AGENT, closedLatch(), 'propose', 'propose_task', NOW);

        expect(warn).toHaveBeenCalledWith(
            'agent circuit breaker: window evaluation failed',
            expect.objectContaining({ error: '503' }),
        );
    });
});

describe('latchOnBehaviourAnomaly', () => {
    it('meters and rings with the tenant link and the agent name when it latches', async () => {
        db.agentCircuitBreaker.updateMany.mockResolvedValue({ count: 1 });

        await expect(latchOnBehaviourAnomaly(TENANT, AGENT, NOW)).resolves.toEqual({ latched: true });

        expect(meter).toHaveBeenCalledWith({
            agentId: AGENT,
            signal: BEHAVIOUR_ANOMALY_TRIP,
            riskTier: 'HIGH',
        });
        expect(notify).toHaveBeenCalledWith(
            prisma,
            'AGENT_CIRCUIT_BREAKER_TRIPPED',
            expect.objectContaining({
                tenantSlug: 'acme',
                subject: 'Triage bot',
                detail: BEHAVIOUR_ANOMALY_TRIP,
            }),
            NOW,
        );
    });

    it('stays silent when a close won the race and nothing latched', async () => {
        db.agentCircuitBreaker.updateMany.mockResolvedValue({ count: 0 });

        await expect(latchOnBehaviourAnomaly(TENANT, AGENT, NOW)).resolves.toEqual({ latched: false });

        // The row is still ensured, then the conditional update matched nothing.
        expect(db.$executeRaw).toHaveBeenCalledTimes(1);
        expect(sqlOf(0)).toContain('ON CONFLICT ("tenantId", "agentId") DO NOTHING');
        expect(meter).not.toHaveBeenCalled();
        expect(notify).not.toHaveBeenCalled();
    });

    it('keeps the latch when the bell fails with a thrown non-Error', async () => {
        db.agentCircuitBreaker.updateMany.mockResolvedValue({ count: 1 });
        notify.mockRejectedValueOnce('mailer offline');

        await expect(latchOnBehaviourAnomaly(TENANT, AGENT, NOW)).resolves.toEqual({ latched: true });

        expect(meter).toHaveBeenCalledTimes(1);
        expect(warn).toHaveBeenCalledWith('notification: failed to record agent circuit-breaker bell', {
            tenantId: TENANT,
            agentId: AGENT,
            error: 'non-Error thrown',
        });
    });

    it('swallows a failed latch write and reports it not latched', async () => {
        db.$executeRaw.mockRejectedValueOnce(new Error('relation does not exist'));

        await expect(latchOnBehaviourAnomaly(TENANT, AGENT, NOW)).resolves.toEqual({ latched: false });

        expect(warn).toHaveBeenCalledWith('circuit-breaker: behaviour-anomaly latch failed', {
            tenantId: TENANT,
            agentId: AGENT,
            error: 'relation does not exist',
        });
        expect(db.agentCircuitBreaker.updateMany).not.toHaveBeenCalled();
    });

    it('names a thrown non-Error with a literal, never its value', async () => {
        db.agentCircuitBreaker.updateMany.mockRejectedValueOnce({ detail: 'secret prompt text' });

        await expect(latchOnBehaviourAnomaly(TENANT, AGENT, NOW)).resolves.toEqual({ latched: false });

        expect(warn).toHaveBeenCalledWith(
            'circuit-breaker: behaviour-anomaly latch failed',
            expect.objectContaining({ error: 'non-Error thrown' }),
        );
        expect(JSON.stringify(warn.mock.calls)).not.toContain('secret prompt text');
    });
});

describe('latchOnGuardBlock', () => {
    it('swallows a failed count and reports no blocks', async () => {
        db.agentProposal.count.mockRejectedValueOnce(new Error('too many connections'));

        await expect(latchOnGuardBlock(TENANT, AGENT, NOW)).resolves.toEqual({
            blocksInWindow: 0,
            latched: false,
        });

        expect(warn).toHaveBeenCalledWith('circuit-breaker: guard-block latch failed', {
            tenantId: TENANT,
            agentId: AGENT,
            error: 'too many connections',
        });
        expect(db.agentCircuitBreaker.updateMany).not.toHaveBeenCalled();
    });

    it('names a thrown non-Error with a literal', async () => {
        db.workflowStep.count.mockRejectedValueOnce(undefined);

        await expect(latchOnGuardBlock(TENANT, AGENT, NOW)).resolves.toEqual({
            blocksInWindow: 0,
            latched: false,
        });

        expect(warn).toHaveBeenCalledWith(
            'circuit-breaker: guard-block latch failed',
            expect.objectContaining({ error: 'non-Error thrown' }),
        );
    });
});
