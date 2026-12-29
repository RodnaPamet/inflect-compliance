/**
 * The pure parts of webhooks (Islestone module A37c; Islestone's
 * `tests/unit/webhooks/*`, same licensor): what a webhook listens to and what a
 * delivery says, when it is tried again, and how it is signed.
 */
import { createHmac } from 'node:crypto';

import { buildDeliveryHeaders, computeDeliveryId } from '@/app-layer/events/webhook-headers';
import { planSettle } from '@/app-layer/usecases/pm/webhook-delivery';
import { isWebhookEvent, publicEventName, WEBHOOK_PUBLIC_EVENT_NAMES, WEBHOOK_TEST_EVENT_NAME } from '@/lib/pm/webhooks/events';
import { serializeEventData, serializeWebhookPayload, webhookActorOf } from '@/lib/pm/webhooks/payload';
import { parseRetryAfter, retryDelayMs, verdictOfFailure, verdictOfStatus, WEBHOOK_MAX_ATTEMPTS, WEBHOOK_RETRY_AFTER_MAX_MS, WEBHOOK_RETRY_DELAYS_MS } from '@/lib/pm/webhooks/retry';
import { generateSigningSecret, signatureHeader } from '@/lib/pm/webhooks/signature';
import { maskWebhookUrl } from '@/lib/pm/webhooks/types';

const MIN = 60_000;
const HOUR = 60 * MIN;

describe('public event names', () => {
    const names = Object.values(WEBHOOK_PUBLIC_EVENT_NAMES);

    it('are each entity.verb in lower case, once, and say status, never state', () => {
        expect(new Set(names).size).toBe(names.length);
        expect(names.filter((n) => !/^[a-z_]+\.[a-z_]+$/.test(n))).toEqual([]);
        expect(names.filter((n) => n.includes('state'))).toEqual([]);
        expect(WEBHOOK_PUBLIC_EVENT_NAMES.WORK_ITEM_STATE_CHANGED).toBe('work_item.status_changed');
    });

    it('know their own events, and the test event is never one to choose', () => {
        expect(isWebhookEvent('WORK_ITEM_CREATED')).toBe(true);
        expect(isWebhookEvent(WEBHOOK_TEST_EVENT_NAME)).toBe(false);
        expect(isWebhookEvent('toString')).toBe(false);
        expect(publicEventName(WEBHOOK_TEST_EVENT_NAME)).toBe('webhook.test');
    });
});

describe('the payload', () => {
    it('renames the internal words and drops the workspace id, the automation chain and the agent, whom the actor names', () => {
        expect(serializeEventData({ workItemId: 'i1', fromStateId: 's1', toStateId: 's2', toCategory: 'STARTED', toUserId: 'u2', tenantId: 't1', viaAgentId: 'ag1', __automationChain: ['r1'] })).toEqual({
            workItemId: 'i1',
            fromStatusId: 's1',
            toStatusId: 's2',
            toStatusCategory: 'STARTED',
            toWaitingOnId: 'u2',
        });
    });

    it('is { type, id, occurredAt, workspace, actor, data }, the item named inside data only when the event is about one', () => {
        const head = { deliveryKey: 'whd_1', occurredAt: new Date('2026-12-01T10:00:00.000Z'), workspaceSlug: 'acme', actor: { kind: 'system' as const } };
        const workItem = { id: 'i1', key: 'ISL-1', version: 1, title: 'Fix', statusName: 'Todo', projectKey: 'ISL' };
        expect(serializeWebhookPayload({ ...head, type: 'work_item.created', data: { workItemId: 'i1' }, workItem })).toEqual({
            type: 'work_item.created',
            id: 'whd_1',
            occurredAt: '2026-12-01T10:00:00.000Z',
            workspace: { slug: 'acme' },
            actor: { kind: 'system' },
            data: { workItemId: 'i1', workItem },
        });
        expect(serializeWebhookPayload({ ...head, type: 'cycle.completed', data: { cycleId: 'c1' } }).data).toEqual({ cycleId: 'c1' });
    });

    it('says who caused the event in public words', () => {
        const sys = (id: string) => id.startsWith('sys_');
        expect(webhookActorOf('AUTOMATION', 'sys_t1', sys)).toEqual({ kind: 'automation' });
        expect(webhookActorOf('USER', 'sys_t1', sys)).toEqual({ kind: 'system' });
        expect(webhookActorOf('JOB', 'u1', sys)).toEqual({ kind: 'system' });
        expect(webhookActorOf('API_KEY', 'u1', sys)).toEqual({ kind: 'api_key', memberId: 'u1' });
        expect(webhookActorOf('USER', 'u1', sys)).toEqual({ kind: 'member', memberId: 'u1' });
        expect(webhookActorOf('USER', null, sys)).toEqual({ kind: 'system' });
        // An agent by itself, for that member (6.3e); what a rule or the system did is never an agent's.
        expect(webhookActorOf('USER', 'u1', sys, 'ag1')).toEqual({ kind: 'member', memberId: 'u1', via: 'agent', agentId: 'ag1' });
        expect(webhookActorOf('AUTOMATION', 'sys_t1', sys, 'ag1')).toEqual({ kind: 'automation' });
        expect(webhookActorOf('USER', 'u1', sys, 7)).toEqual({ kind: 'member', memberId: 'u1' });
    });

    it('a URL in a list keeps its host and hides its path and query', () => {
        expect(maskWebhookUrl('https://hooks.example.com/T0/secret?token=x')).toBe('https://hooks.example.com/…');
        expect(maskWebhookUrl('not a url')).toBe('…');
    });
});

describe('when a delivery is tried again', () => {
    const kinds = (statuses: number[]) => [...new Set(statuses.map((s) => verdictOfStatus(s).kind))];

    it('succeeds on a 2xx, tries 408, 425, 429 and a 5xx again, and takes the rest as final', () => {
        expect(kinds([200, 201, 202, 204, 299])).toEqual(['SUCCEEDED']);
        expect(kinds([408, 425, 429, 500, 502, 503, 504, 599])).toEqual(['RETRY']);
        expect(kinds([100, 301, 302, 400, 401, 403, 404, 409, 410, 422, 600])).toEqual(['FINAL']);
        expect(verdictOfFailure('TIMED_OUT').kind).toBe('RETRY');
        expect(verdictOfFailure('CONNECTION_FAILED').kind).toBe('RETRY');
        expect(verdictOfFailure('URL_REFUSED').kind).toBe('FINAL');
        expect(verdictOfFailure('REDIRECT_REFUSED').kind).toBe('FINAL');
    });

    it('waits 1 minute, 5, 15, 1 hour, 3, 6 and 12, moved by at most a fifth either way', () => {
        const attempts = [1, 2, 3, 4, 5, 6, 7];
        expect(WEBHOOK_MAX_ATTEMPTS).toBe(8);
        expect(WEBHOOK_RETRY_DELAYS_MS).toEqual([MIN, 5 * MIN, 15 * MIN, HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR]);
        expect(attempts.map((a) => retryDelayMs(a, 0.5))).toEqual(WEBHOOK_RETRY_DELAYS_MS);
        expect(attempts.map((a) => retryDelayMs(a, 0))).toEqual(WEBHOOK_RETRY_DELAYS_MS.map((d) => Math.round(d * 0.8)));
        expect(attempts.map((a) => retryDelayMs(a, 1))).toEqual(WEBHOOK_RETRY_DELAYS_MS.map((d) => Math.round(d * 1.2)));
        expect(retryDelayMs(8, 0.5)).toBeNull();
    });

    it('honours Retry-After up to 6 hours, never sooner than the schedule', () => {
        const now = new Date('2026-12-01T10:00:00Z');
        expect(retryDelayMs(1, 0.5, 30 * MIN)).toBe(30 * MIN);
        expect(retryDelayMs(1, 0.5, 10_000)).toBe(MIN);
        expect(retryDelayMs(1, 0.5, 9 * HOUR)).toBe(WEBHOOK_RETRY_AFTER_MAX_MS);
        expect(parseRetryAfter('120', now)).toBe(120_000);
        expect(parseRetryAfter('Tue, 01 Dec 2026 10:05:00 GMT', now)).toBe(5 * MIN);
        expect(['0', '-5', 'soon', 'Tue, 01 Dec 2026 09:00:00 GMT', null].filter((v) => parseRetryAfter(v, now) !== null)).toEqual([]);
    });

    it('settles as received, waiting or failed, and as exhausted after the eighth', () => {
        const now = new Date('2026-12-01T10:00:00Z');
        expect(planSettle({ kind: 'SUCCEEDED' }, 1, now, 0.5, null)).toEqual({ status: 'SUCCEEDED', failureCode: null, nextAttemptAt: null });
        expect(planSettle({ kind: 'FINAL', failure: 'HTTP_STATUS' }, 1, now, 0.5, null)).toEqual({ status: 'FAILED', failureCode: 'HTTP_STATUS', nextAttemptAt: null });
        expect(planSettle({ kind: 'RETRY', failure: 'TIMED_OUT' }, 3, now, 0.5, null)).toEqual({ status: 'PENDING', failureCode: null, nextAttemptAt: new Date(now.getTime() + 15 * MIN) });
        expect(planSettle({ kind: 'RETRY', failure: 'HTTP_STATUS' }, 8, now, 0.5, null)).toEqual({ status: 'FAILED', failureCode: 'ATTEMPTS_EXHAUSTED', nextAttemptAt: null });
    });
});

describe('the signature', () => {
    // The Standard Webhooks specification's published example.
    const SECRET = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw'; // pragma: allowlist secret — the specification's published test vector
    const ID = 'msg_p5jXN8AQM9LWM0D4loKWxJek';
    const TS = '1614265330';
    const BODY = '{"test": 2432232314}';
    const EXPECTED = 'v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=';

    it('is the published value for the published example, and one more for each further secret', () => {
        expect(signatureHeader([SECRET], ID, TS, BODY)).toBe(EXPECTED);
        const other = generateSigningSecret();
        const mac = createHmac('sha256', Buffer.from(other.slice('whsec_'.length), 'base64')).update(`${ID}.${TS}.${BODY}`).digest('base64');
        expect(signatureHeader([SECRET, other], ID, TS, BODY)).toBe(`${EXPECTED} v1,${mac}`);
        expect(() => signatureHeader([], ID, TS, BODY)).toThrow('no secret');
    });

    it('goes out under the three Standard Webhooks headers', () => {
        const headers = buildDeliveryHeaders({ deliveryId: 'whd_1', timestamp: TS, signature: EXPECTED });
        expect(headers).toMatchObject({ 'webhook-id': 'whd_1', 'webhook-timestamp': TS, 'webhook-signature': EXPECTED });
    });

    it('a delivery id is one per workspace, webhook and event, and the same each time', () => {
        const of = (tenantId: string, webhookId: string, eventKey: string) => computeDeliveryId({ tenantId, webhookId, eventKey });
        expect(of('t', 'w', 'e')).toBe(of('t', 'w', 'e'));
        expect(new Set([of('t', 'w', 'e'), of('t2', 'w', 'e'), of('t', 'w2', 'e'), of('t', 'w', 'e2')]).size).toBe(4);
        expect(of('t', 'w', 'e')).toMatch(/^whd_[0-9a-f]{32}$/);
    });
});
