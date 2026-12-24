/**
 * A provider's delivery starts a check and is never the check's result.
 *
 * A signed `branch_protection_rule` delivery says a rule changed. What the
 * control reads afterwards is what the check found at the provider, the
 * delivery itself leaves no result and no evidence, and nothing that asks "is
 * there a recent result?" takes a recorded delivery for one.
 *
 * Driven through the route and the runner against the real database. The queue
 * is replaced so the job a delivery starts can be read and then run here.
 */
import { createHmac, randomUUID } from 'crypto';
import { NextRequest } from 'next/server';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { DB_URL, DB_AVAILABLE } from './db-helper';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';
import { encryptField } from '@/lib/security/encryption';
import { clearAllRateLimits } from '@/lib/security/rate-limit-middleware';

const mockEnqueue = jest.fn();
jest.mock('@/app-layer/jobs/queue', () => ({
    ...jest.requireActual('@/app-layer/jobs/queue'),
    enqueue: (...args: unknown[]) => mockEnqueue(...args),
}));

import { POST } from '@/app/api/integrations/webhooks/[provider]/route';
import { findDueAutomationControls, runScheduledAutomations } from '@/app-layer/jobs/automation-runner';
import { getEnabledConnectionFreshness } from '@/lib/observability/connection-freshness';
import { listExecutionsForControl, getConnectionsHealth } from '@/app-layer/usecases/integrations';
import { makeRequestContext } from '../helpers/make-context';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const db = new PrismaClient({
    adapter: new PrismaPg({ connectionString: DB_URL }),
    transactionOptions: TENANT_TX_OPTIONS,
});

const TAG = `whchk-${randomUUID().slice(0, 8)}`;
const TENANT_ID = `t-${TAG}`;
const SECRET = `signing-${randomUUID()}`;
const KEY = 'github.branch_protection';
const HOUR = 60 * 60 * 1000;
const ctx = makeRequestContext('ADMIN', { tenantId: TENANT_ID, userId: `u-${TAG}` });

let connectionId = '';
let controlId = '';
let manualControlId = '';
const realFetch = globalThis.fetch;
const githubFetch = jest.fn();

async function deliver(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const raw = JSON.stringify({ ...body, marker: randomUUID() });
    const res = await POST(
        new NextRequest('https://app.example.test/api/integrations/webhooks/github', {
            method: 'POST',
            body: raw,
            headers: {
                'content-type': 'application/json',
                'x-forwarded-for': '198.51.100.8',
                'x-github-event': 'branch_protection_rule',
                'x-hub-signature-256': `sha256=${createHmac('sha256', SECRET).update(raw, 'utf8').digest('hex')}`,
            },
        }),
        { params: Promise.resolve({ provider: 'github' }) },
    );
    expect(res.status).toBe(200);
    return res.json();
}

const ruleDeleted = (over: Record<string, unknown> = {}) => ({
    action: 'deleted',
    rule: { name: 'main' },
    repository: { full_name: 'Acme/api' },
    ...over,
});

const startedJobs = () => mockEnqueue.mock.calls.filter(([name]) => name === 'automation-runner');
const executions = () => db.integrationExecution.findMany({ where: { tenantId: TENANT_ID } });

describeFn('a webhook delivery starts a check', () => {
    beforeAll(async () => {
        await db.tenant.create({ data: { id: TENANT_ID, name: TAG, slug: TAG } });
        connectionId = (await db.integrationConnection.create({
            data: {
                tenantId: TENANT_ID,
                provider: 'github',
                name: TAG,
                isEnabled: true,
                // Long enabled, so "never succeeded" and "succeeded" read apart.
                createdAt: new Date(Date.now() - 72 * HOUR),
                configJson: { owner: 'acme', repo: 'api' },
                secretEncrypted: encryptField(JSON.stringify({ webhookSecret: SECRET, token: 'test-token' })),
            },
        })).id;
        const control = { tenantId: TENANT_ID, automationKey: KEY, applicability: 'APPLICABLE' as const, frequency: 'QUARTERLY' as const };
        controlId = (await db.control.create({
            data: { ...control, name: 'Main branch is protected', evidenceSource: 'INTEGRATION' },
        })).id;
        manualControlId = (await db.control.create({
            data: { ...control, name: 'Reviewed by hand', evidenceSource: 'MANUAL' },
        })).id;
    });

    beforeEach(async () => {
        clearAllRateLimits();
        mockEnqueue.mockReset().mockResolvedValue({ id: 'job-1' });
        githubFetch.mockReset().mockImplementation(async () => new Response('{"message":"Branch not protected"}', { status: 404 }));
        globalThis.fetch = githubFetch as unknown as typeof fetch;
        await db.evidenceControlLink.deleteMany({ where: { tenantId: TENANT_ID } });
        await db.evidence.deleteMany({ where: { tenantId: TENANT_ID } });
        await db.integrationExecution.deleteMany({ where: { tenantId: TENANT_ID } });
        await db.finding.deleteMany({ where: { tenantId: TENANT_ID } });
        await db.control.updateMany({
            where: { tenantId: TENANT_ID },
            data: { nextDueAt: new Date(Date.now() - HOUR), lastTested: null, automationLastAttemptAt: null },
        });
    });

    afterAll(async () => {
        globalThis.fetch = realFetch;
        await db.evidenceControlLink.deleteMany({ where: { tenantId: TENANT_ID } });
        await db.evidence.deleteMany({ where: { tenantId: TENANT_ID } });
        await db.integrationExecution.deleteMany({ where: { tenantId: TENANT_ID } });
        await db.finding.deleteMany({ where: { tenantId: TENANT_ID } });
        await db.control.deleteMany({ where: { tenantId: TENANT_ID } });
        await db.integrationWebhookEvent.deleteMany({ where: { tenantId: TENANT_ID } });
        await db.integrationConnection.deleteMany({ where: { tenantId: TENANT_ID } });
        await deleteAuditRowsForTenants(db, TENANT_ID);
        await db.tenant.delete({ where: { id: TENANT_ID } });
        await db.$disconnect();
    });

    it('writes no result and no evidence itself, and leaves the scheduled check due', async () => {
        const answer = await deliver(ruleDeleted());

        expect(await executions()).toEqual([]);
        expect(await db.evidence.count({ where: { tenantId: TENANT_ID } })).toBe(0);
        expect((await findDueAutomationControls(new Date(), TENANT_ID)).map((c) => c.id)).toEqual([controlId]);
        expect(startedJobs()).toEqual([[
            'automation-runner',
            { tenantId: TENANT_ID, delivery: { eventId: answer.eventId, automationKeys: [KEY] } },
            { jobId: `automation-delivery-${answer.eventId}` },
        ]]);
    });

    it('stores what the check it started found at the provider', async () => {
        await deliver(ruleDeleted());
        const payload = startedJobs()[0][1];
        const first = await runScheduledAutomations(payload);

        expect(first).toMatchObject({ executed: 1, passed: 0, failed: 1 });
        expect(await executions()).toEqual([
            expect.objectContaining({ controlId, connectionId, status: 'FAILED', triggeredBy: 'webhook' }),
        ]);
        expect(await db.finding.count({ where: { tenantId: TENANT_ID, controlId, status: 'OPEN' } })).toBe(1);
        const manual = await db.control.findUniqueOrThrow({ where: { id: manualControlId } });
        expect(manual.lastTested).toBeNull();

        // The queue retries a job; the check it already made is not made again.
        await expect(runScheduledAutomations(payload)).resolves.toMatchObject({ executed: 0 });
        expect(await executions()).toHaveLength(1);
        // A real result, so the schedule and the readers count it.
        expect(await listExecutionsForControl(ctx, controlId)).toHaveLength(1);
    });

    it('does not put the scheduled check off when it could not read the provider', async () => {
        await deliver(ruleDeleted());
        githubFetch.mockImplementation(async () => new Response('{"message":"Bad credentials"}', { status: 401 }));
        await expect(runScheduledAutomations(startedJobs()[0][1])).resolves.toMatchObject({ errors: 1 });

        expect((await findDueAutomationControls(new Date(), TENANT_ID)).map((c) => c.id)).toEqual([controlId]);
    });

    it.each([
        ['another repository', ruleDeleted({ repository: { full_name: 'acme/website' } })],
        ['no repository', ruleDeleted({ repository: undefined })],
        ['another branch', ruleDeleted({ rule: { name: 'release' } })],
    ])('starts nothing for a rule of %s', async (_label, body) => {
        await deliver(body);
        expect(startedJobs()).toEqual([]);
        expect(await executions()).toEqual([]);
    });

    it.each([
        ['a pattern that may cover the branch', ruleDeleted({ rule: { name: 'ma*' } })],
        ['an edited rule that may have been moved off it', ruleDeleted({ action: 'edited', rule: { name: 'release' } })],
    ])('starts the check for %s', async (_label, body) => {
        await deliver(body);
        expect(startedJobs()).toHaveLength(1);
    });

    it('takes no recorded delivery for a recent result', async () => {
        await db.integrationExecution.create({
            data: {
                tenantId: TENANT_ID, connectionId, provider: 'github', automationKey: KEY, controlId,
                status: 'PASSED', triggeredBy: 'webhook', completedAt: new Date(),
                resultJson: { source: 'webhook', eventId: 'event-1' },
            },
        });

        expect((await findDueAutomationControls(new Date(), TENANT_ID)).map((c) => c.id)).toEqual([controlId]);
        expect(await listExecutionsForControl(ctx, controlId)).toEqual([]);
        const gauge = (await getEnabledConnectionFreshness()).find((c) => c.connectionId === connectionId);
        expect(gauge?.hasEverSucceeded).toBe(false);
        const health = (await getConnectionsHealth(ctx)).connections.find((c) => c.connectionId === connectionId);
        expect(health).toMatchObject({ hasEverSucceeded: false, isStale: true, lastRunAt: null });
    });

    it.each([
        ['a result of the schedule', { triggeredBy: 'scheduled', status: 'PASSED' as const, ageMs: HOUR, due: false }],
        ['a result of a check a delivery started', { triggeredBy: 'webhook', jobRunId: 'webhook-event-2', status: 'PASSED' as const, ageMs: HOUR, due: false }],
        ['a check in progress', { triggeredBy: 'scheduled', status: 'RUNNING' as const, ageMs: 60_000, due: false }],
        ['a check whose worker died', { triggeredBy: 'scheduled', status: 'RUNNING' as const, ageMs: 5 * HOUR, due: true }],
    ])('reads %s for what it is', async (_label, { ageMs, due, ...row }) => {
        await db.integrationExecution.create({
            data: {
                tenantId: TENANT_ID, connectionId, provider: 'github', automationKey: KEY, controlId,
                executedAt: new Date(Date.now() - ageMs), ...row,
            },
        });
        expect((await findDueAutomationControls(new Date(), TENANT_ID)).map((c) => c.id)).toEqual(due ? [controlId] : []);
    });
});
