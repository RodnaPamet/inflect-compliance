/**
 * Webhooks and their delivery log (Islestone module A37c; Islestone's
 * `tests/integration/webhooks.test.ts`, same licensor; its owner decisions 653
 * to 658), against a real database, through the usecases and the delivery
 * engine. The job queue and the network are replaced: `safeFetch` still asks the
 * Platform's address check (over a scripted resolver) and is then answered here.
 *
 *   - the three tables: forced row-level security, two-tenant isolation
 *     (Webhook, WebhookDelivery, WebhookDeliveryAttempt);
 *   - the signing secret answered once; it, the URL and the payload encrypted,
 *     and none of them in a list, an audit row or a log line;
 *   - who may, and what a webhook may name;
 *   - an event's deliveries, a project's webhook hearing only its project;
 *   - an attempt: signed, tried again, final, cancelled; four in flight;
 *   - holds and who hears of one, "Send again", the upkeep and the 30-day
 *     purge (A37d).
 */
import { createHmac, randomUUID } from 'node:crypto';
import { promises as dnsPromises } from 'node:dns';

type Answer = { status: number; headers?: Record<string, string> } | { throws: Error };
const mockSent: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
const mockAnswers: Answer[] = [];
jest.mock('@/app-layer/automation/webhook-safety', () => {
    const actual = jest.requireActual('@/app-layer/automation/webhook-safety');
    return {
        ...actual,
        safeFetch: async (url: string, init: RequestInit) => {
            await actual.assertPublicAddress(url);
            mockSent.push({ url, headers: init.headers as Record<string, string>, body: String(init.body) });
            const a = mockAnswers.shift() ?? { status: 200 };
            if ('throws' in a) throw a.throws;
            return new Response('a receiver body that is never kept', { status: a.status, headers: a.headers });
        },
    };
});

const mockJobs: Array<{ name: string; data: Record<string, unknown>; opts?: Record<string, unknown> }> = [];
jest.mock('@/app-layer/jobs/queue', () => ({
    enqueue: async (name: string, data: Record<string, unknown>, opts?: Record<string, unknown>) => {
        mockJobs.push({ name, data, opts });
        return { id: `job-${mockJobs.length}` };
    },
}));

import { prismaTestClient } from '../helpers/db';
import { PmApiWorld } from '../helpers/pm-api-world';
import { DB_AVAILABLE } from './db-helper';
import { RedirectNotAllowedError } from '@/app-layer/automation/webhook-safety';
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { WebhookRepository } from '@/app-layer/repositories/pm/WebhookRepository';
import type { RequestContext } from '@/app-layer/types';
import { setProjectArchived } from '@/app-layer/usecases/pm/project';
import {
    createWebhook,
    deleteWebhook,
    getWebhook,
    getWebhookDelivery,
    listWebhookDeliveries,
    listWebhooks,
    replaceWebhookSecret,
    sendDeliveryAgain,
    sendFailedDeliveriesAgain,
    sendWebhookTest,
    updateWebhook,
} from '@/app-layer/usecases/pm/webhook';
import { attemptWebhookDelivery, queueWebhookDeliveriesForEvent, WEBHOOK_LEASE_MS, type WebhookSourceEvent } from '@/app-layer/usecases/pm/webhook-delivery';
import { createWorkItem } from '@/app-layer/usecases/pm/work-item';
import { runInTenantContext } from '@/lib/db-context';
import { runPmWebhookDelivery, runPmWebhookPurge, runPmWebhookUpkeep } from '@/lib/modules/pm/jobs';
import { logger } from '@/lib/observability/logger';
import { WEBHOOK_RETRY_DELAYS_MS } from '@/lib/pm/webhooks/retry';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(120_000);

const prisma = prismaTestClient();
const world = new PmApiWorld(prisma, `pm-hook-${randomUUID().slice(0, 8)}`);
const DAY = 86_400_000;
const HOOK_URL = 'https://hooks.example.com/T0123/secret-path?token=abc';
const TABLES = ['Webhook', 'WebhookDelivery', 'WebhookDeliveryAttempt'];

async function failure(p: Promise<unknown>): Promise<{ status?: number; code?: string; reason?: unknown }> {
    try {
        await p;
    } catch (err) {
        const e = err as { status?: number; code?: string; details?: Record<string, unknown> };
        return { status: e.status, code: e.code, reason: e.details?.reason };
    }
    return {};
}

describeFn('webhooks and their delivery log', () => {
    let owner: RequestContext;
    let system: RequestContext;
    const secrets: string[] = [];
    const logLines: string[] = [];

    const hook = async (name: string, opts: { url?: string; projectId?: string; events?: string[] } = {}) => {
        const made = await createWebhook(owner, { name, url: opts.url ?? HOOK_URL, eventNames: opts.events ?? ['WORK_ITEM_CREATED', 'COMMENT_ADDED'], projectId: opts.projectId ?? null });
        secrets.push(made.signingSecret);
        return { id: made.webhook.id, version: made.webhook.version, secret: made.signingSecret, webhook: made.webhook };
    };
    /** The event of an item made now, in the shape of the automation outbox's row. */
    const created = async (projectId: string, title: string): Promise<WebhookSourceEvent & { itemKey: string }> => {
        const item = await createWorkItem(owner, { projectId, typeId: world.a.typeId, title });
        return { event: 'WORK_ITEM_CREATED', entityType: 'WorkItem', entityId: item.id, projectId, stableKey: item.id, actorUserId: owner.userId, actorType: 'USER', data: { workItemId: item.id, projectId }, occurredAt: new Date(), itemKey: item.key };
    };
    const deliveriesOf = (webhookId: string) => prisma.webhookDelivery.findMany({ where: { webhookId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
    const payloadOf = async (deliveryId: string) => (await getWebhookDelivery(owner, deliveryId)).payload as Record<string, unknown>;
    const attempt = (deliveryId: string, at?: Date, random = 0.5) => attemptWebhookDelivery(system, deliveryId, { ...(at ? { now: () => at } : {}), random: () => random });
    const signed = (secret: string, id: string, req: { headers: Record<string, string>; body: string }) =>
        `v1,${createHmac('sha256', Buffer.from(secret.slice('whsec_'.length), 'base64')).update(`${id}.${req.headers['webhook-timestamp']}.${req.body}`).digest('base64')}`;
    const counts = (ctx: RequestContext, webhookId: string) =>
        runInTenantContext(ctx, async (db) => [
            await db.webhook.count({ where: { id: webhookId } }),
            await db.webhookDelivery.count({ where: { webhookId } }),
            await db.webhookDeliveryAttempt.count({ where: { delivery: { webhookId } } }),
        ]);
    const audits = (entityId: string, action: string) => prisma.auditLog.count({ where: { tenantId: world.a.tenantId, entityId, action } });

    beforeAll(async () => {
        await world.build();
        await world.person('ada', world.a.tenantId, 'ADMIN');
        await world.person('mia', world.a.tenantId, 'EDITOR');
        owner = world.a.ctx;
        system = await buildTenantSystemJobContext({ tenantId: world.a.tenantId, job: 'pm-webhook-delivery' });
        jest.spyOn(dnsPromises, 'lookup').mockImplementation((async (host: string) => [{ address: host === 'rebind.example.com' ? '10.0.0.7' : '93.184.216.34', family: 4 }]) as unknown as typeof dnsPromises.lookup);
        for (const level of ['debug', 'info', 'warn', 'error'] as const) {
            jest.spyOn(logger, level).mockImplementation((msg: string, fields?: unknown) => {
                logLines.push(`${msg} ${JSON.stringify(fields ?? {})}`);
            });
        }
    });
    beforeEach(async () => {
        mockJobs.length = 0;
        mockSent.length = 0;
        mockAnswers.length = 0;
        await prisma.webhook.updateMany({ where: { tenantId: world.a.tenantId, deletedAt: null }, data: { deletedAt: new Date(), status: 'DISABLED' } });
    });
    afterAll(async () => {
        jest.restoreAllMocks();
        await world.destroy();
    });

    it('forces row-level security on the three tables', async () => {
        const rows = await prisma.$queryRaw<{ name: string; forced: boolean; policies: string[] }[]>`
            SELECT c."relname" AS "name", c."relforcerowsecurity" AS "forced",
                   ARRAY(SELECT p."policyname"::text FROM pg_policies p WHERE p."schemaname" = 'pm' AND p."tablename" = c."relname" ORDER BY 1) AS "policies"
            FROM pg_class c JOIN pg_namespace n ON n."oid" = c."relnamespace"
            WHERE n."nspname" = 'pm' AND c."relkind" = 'r' AND c."relname" IN ('Webhook', 'WebhookDelivery', 'WebhookDeliveryAttempt') ORDER BY 1`;
        expect(rows).toEqual(TABLES.map((name) => ({ name, forced: true, policies: ['module_visibility', 'superuser_bypass', 'tenant_isolation', 'tenant_isolation_insert'] })));
    });

    it("never shows one workspace's webhooks, deliveries or attempts to another", async () => {
        const made = await hook('Isolation');
        const d = await sendWebhookTest(owner, made.id);
        await attempt(d.id);
        const other = world.b.ctx;
        expect(await counts(owner, made.id)).toEqual([1, 1, 1]);
        expect(await counts(other, made.id)).toEqual([0, 0, 0]);
        expect((await listWebhooks(other)).webhooks).toEqual([]);
        expect(await failure(getWebhook(other, made.id))).toMatchObject({ status: 404 });
        expect(await failure(getWebhookDelivery(other, d.id))).toMatchObject({ status: 404 });
        expect(await failure(sendDeliveryAgain(other, d.id))).toMatchObject({ status: 404 });
        const foreign = { tenantId: world.a.tenantId, deliveryId: d.id, attemptNumber: 2, startedAt: new Date() };
        await expect(runInTenantContext(other, (db) => db.webhookDeliveryAttempt.create({ data: foreign }))).rejects.toThrow();
    });

    it('answers the secret once and stores it, the URL and the payload encrypted', async () => {
        const made = await hook('Secret keeper');
        const d = await sendWebhookTest(owner, made.id);
        expect(made.secret).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
        expect(made.webhook).toMatchObject({ urlHost: 'hooks.example.com', urlMasked: 'https://hooks.example.com/…' });
        const raw = await prisma.$queryRaw<{ url: string; secret: string; payload: string }[]>`
            SELECT w."urlEncrypted" AS "url", w."signingSecretEncrypted" AS "secret", d."payloadJson" AS "payload"
            FROM "pm"."Webhook" w JOIN "pm"."WebhookDelivery" d ON d."webhookId" = w."id" WHERE w."id" = ${made.id}`;
        expect([raw[0]!.url, raw[0]!.secret, raw[0]!.payload].filter((v) => !/^v[12]:/.test(v))).toEqual([]);
        const list = JSON.stringify(await listWebhooks(owner));
        const one = await getWebhook(owner, made.id);
        expect(one.url).toBe(HOOK_URL);
        expect(list).not.toContain('secret-path');
        expect(list + JSON.stringify(one) + JSON.stringify(await getWebhookDelivery(owner, d.id))).not.toContain(made.secret);
    });

    it("is a manager's and a person's: a Member and an API key are refused, an Admin is not", async () => {
        const input = { name: 'No', url: HOOK_URL, eventNames: ['WORK_ITEM_CREATED'] };
        const member = world.as('mia', world.a.tenantId, 'MEMBER', 'EDITOR');
        expect(await failure(createWebhook(member, input))).toMatchObject({ status: 403 });
        expect(await failure(listWebhooks(member))).toMatchObject({ status: 403 });
        expect(await failure(createWebhook({ ...owner, apiKeyId: 'key-1' }, input))).toMatchObject({ status: 403, reason: 'NOT_A_PERSON' });
        const admin = world.as('ada', world.a.tenantId, 'ADMIN', 'ADMIN');
        expect((await createWebhook(admin, { ...input, name: 'By an admin' })).webhook.name).toBe('By an admin');
    });

    it('refuses an address the outbound guard refuses, a user name in the URL, an unknown event, another workspace\'s project and a 26th webhook', async () => {
        const bad = (url: string, extra: { eventNames?: string[]; projectId?: string } = {}) => failure(createWebhook(owner, { name: 'Bad', url, eventNames: ['WORK_ITEM_CREATED'], ...extra }));
        const refused = await Promise.all(['http://hooks.example.com/x', 'https://10.0.0.1/x', 'https://169.254.169.254/latest', 'https://user:pass@hooks.example.com/x'].map((url) => bad(url)));
        expect(refused.map((r) => [r.status, r.reason])).toEqual(refused.map(() => [400, 'URL_REFUSED']));
        expect(await bad(HOOK_URL, { eventNames: ['NOT_AN_EVENT'] })).toMatchObject({ status: 400, reason: 'EVENT_UNKNOWN' });
        expect(await bad(HOOK_URL, { projectId: world.b.projectId })).toMatchObject({ status: 400, reason: 'PROJECT_NOT_FOUND' });
        for (let i = 0; i < 25; i++) await createWebhook(owner, { name: `Cap ${i}`, url: HOOK_URL, eventNames: ['PAGE_CREATED'] });
        expect(await bad(HOOK_URL)).toMatchObject({ status: 409, code: 'WEBHOOK_LIMIT' });
    });

    it('changes on the version read only, and turning it on takes it off hold', async () => {
        const made = await hook('Versioned');
        expect(await failure(updateWebhook(owner, made.id, { name: 'No version' }, undefined))).toMatchObject({ status: 428 });
        expect((await updateWebhook(owner, made.id, { name: 'Renamed' }, made.version)).name).toBe('Renamed');
        expect(await failure(updateWebhook(owner, made.id, { name: 'Stale' }, made.version))).toMatchObject({ status: 409, reason: 'VERSION_CONFLICT' });
        await prisma.webhook.update({ where: { id: made.id }, data: { heldAt: new Date(), holdReason: 'REPEATED_FAILURES', consecutiveFailures: 30, failingSince: new Date() } });
        const held = await getWebhook(owner, made.id);
        expect(await updateWebhook(owner, made.id, { status: 'ENABLED' }, held.version)).toMatchObject({ heldAt: null, holdReason: null, heldEventCount: 0 });
        expect(await audits(made.id, 'WEBHOOK_TURNED_ON')).toBe(1);
    });

    describe("an event's deliveries", () => {
        it("go to the webhooks that listen, a project's hearing only its project, and name the item", async () => {
            const everywhere = await hook('Workspace');
            const here = await hook('Project', { projectId: world.a.projectId });
            const there = await hook('Other project', { projectId: world.a.otherProjectId });
            const pages = await hook('Pages', { events: ['PAGE_CREATED'] });
            const event = await created(world.a.projectId, 'A title for the receiver');
            expect(await queueWebhookDeliveriesForEvent(system, event)).toEqual({ queued: 2, heldCounted: 0 });
            // The same event handled twice queues nothing twice.
            expect(await queueWebhookDeliveriesForEvent(system, event)).toEqual({ queued: 0, heldCounted: 0 });
            const [d] = await deliveriesOf(everywhere.id);
            const [p] = await deliveriesOf(here.id);
            expect([...(await deliveriesOf(there.id)), ...(await deliveriesOf(pages.id))]).toEqual([]);
            // The item's own event waits in the outbox too (`pm-webhook-feed.test.ts` handles one).
            expect(mockJobs.filter((j) => j.name === 'pm-webhook-delivery').map((j) => j.data.deliveryId).sort()).toEqual([d!.id, p!.id].sort());
            const body = await payloadOf(d!.id);
            expect(body).toMatchObject({
                type: 'work_item.created',
                id: d!.idempotencyKey,
                actor: { kind: 'member', memberId: owner.userId },
                data: { workItem: { id: event.entityId, key: event.itemKey, title: 'A title for the receiver', projectKey: 'APA' } },
            });
            expect(Object.keys(body.data as object).sort()).toEqual(['projectId', 'workItem', 'workItemId']);
        });

        it('name nothing of a purged item, and go to no webhook that is Off', async () => {
            const made = await hook('Purged');
            const off = await hook('Off');
            await updateWebhook(owner, off.id, { status: 'DISABLED' }, off.version);
            const event = await created(world.a.projectId, 'Soon gone');
            expect((await queueWebhookDeliveriesForEvent(system, { ...event, entityId: 'purged', stableKey: 'purged', data: { workItemId: 'purged' } })).queued).toBe(1);
            const [d] = await deliveriesOf(made.id);
            expect((await payloadOf(d!.id)).data).toMatchObject({ workItem: { id: 'purged', key: null, title: null, statusName: null, projectKey: null } });
            expect(await deliveriesOf(off.id)).toEqual([]);
        });

        it("hold a project's webhook once its project is archived, and count what is not sent", async () => {
            const made = await hook('Archived', { projectId: world.a.otherProjectId });
            const event = await created(world.a.otherProjectId, 'Before the archive');
            await setProjectArchived(owner, world.a.otherProjectId, true);
            expect(await queueWebhookDeliveriesForEvent(system, event)).toEqual({ queued: 0, heldCounted: 1 });
            await queueWebhookDeliveriesForEvent(system, { ...event, stableKey: 'again' });
            expect(await getWebhook(owner, made.id)).toMatchObject({ holdReason: 'PROJECT_ARCHIVED', heldEventCount: 2 });
            await setProjectArchived(owner, world.a.otherProjectId, false);
        });
    });

    describe('an attempt', () => {
        it('is signed over id.timestamp.body, settles as received, and keeps nothing of the answer', async () => {
            const made = await hook('Signed');
            await queueWebhookDeliveriesForEvent(system, await created(world.a.projectId, 'Signed item'));
            const [d] = await deliveriesOf(made.id);
            mockAnswers.push({ status: 202 });
            expect(await runPmWebhookDelivery({ tenantId: world.a.tenantId, deliveryId: d!.id })).toMatchObject({ kind: 'settled', status: 'SUCCEEDED', attempt: 1, httpStatus: 202 });
            const req = mockSent[0]!;
            expect(req.url).toBe(HOOK_URL);
            expect(req.headers['webhook-id']).toBe(d!.idempotencyKey);
            expect(req.headers['webhook-signature']).toBe(signed(made.secret, d!.idempotencyKey, req));
            const detail = await getWebhookDelivery(owner, d!.id);
            expect(detail).toMatchObject({ status: 'SUCCEEDED', attemptCount: 1, attempts: [{ attemptNumber: 1, httpStatus: 202, failureCode: null }] });
            expect(JSON.stringify(detail)).not.toContain('a receiver body');
        });

        it('is signed by the old secret too for 24 hours after "Replace secret"', async () => {
            const made = await hook('Replaced');
            const next = (await replaceWebhookSecret(owner, made.id)).signingSecret;
            secrets.push(next);
            const d = await sendWebhookTest(owner, made.id);
            await attempt(d.id);
            expect(mockSent[0]!.headers['webhook-signature']).toBe(`${signed(next, d.deliveryKey, mockSent[0]!)} ${signed(made.secret, d.deliveryKey, mockSent[0]!)}`);
            const later = new Date(Date.now() + 25 * 3_600_000);
            const d2 = await sendWebhookTest(owner, made.id, later);
            await attempt(d2.id, later);
            expect(mockSent[1]!.headers['webhook-signature']).toBe(signed(next, d2.deliveryKey, mockSent[1]!));
        });

        it('is made again after a 5xx, a timeout and a 429, and is final at a 404', async () => {
            const made = await hook('Retries');
            const start = new Date();
            const d = await sendWebhookTest(owner, made.id, start);
            mockAnswers.push({ status: 503 }, { throws: Object.assign(new Error('timed out'), { name: 'TimeoutError' }) }, { status: 429, headers: { 'Retry-After': '7200' } }, { status: 404 });
            const waits: number[] = [];
            let at = start;
            for (let i = 0; i < 3; i++) {
                const out = await attempt(d.id, at);
                const next = out.kind === 'settled' ? out.nextAttemptAt : null;
                waits.push((next?.getTime() ?? 0) - at.getTime());
                at = next ?? at;
            }
            expect(waits).toEqual([WEBHOOK_RETRY_DELAYS_MS[0], WEBHOOK_RETRY_DELAYS_MS[1], 7_200_000]);
            expect(await attempt(d.id, at)).toMatchObject({ status: 'FAILED', attempt: 4, failureCode: 'HTTP_STATUS', nextAttemptAt: null });
            expect((await getWebhookDelivery(owner, d.id)).attempts.map((a) => [a.httpStatus, a.failureCode])).toEqual([[503, 'HTTP_STATUS'], [null, 'TIMED_OUT'], [429, 'HTTP_STATUS'], [404, 'HTTP_STATUS']]);
            // A test is never counted toward a hold.
            expect((await prisma.webhook.findUniqueOrThrow({ where: { id: made.id } })).consecutiveFailures).toBe(0);
        });

        it('is the eighth at most', async () => {
            const made = await hook('Eight');
            let at = new Date();
            const d = await sendWebhookTest(owner, made.id, at);
            mockAnswers.push(...Array.from({ length: 8 }, () => ({ status: 500 })));
            for (let i = 0; i < 7; i++) {
                const out = await attempt(d.id, at);
                at = (out.kind === 'settled' && out.nextAttemptAt) || at;
            }
            expect(await attempt(d.id, at)).toMatchObject({ status: 'FAILED', attempt: 8, failureCode: 'ATTEMPTS_EXHAUSTED' });
            expect(await attempt(d.id)).toEqual({ kind: 'not-due', status: 'FAILED' });
            expect(mockSent).toHaveLength(8);
        });

        it('is not made once the webhook is Off or deleted', async () => {
            const made = await hook('Cancelled');
            const d = await sendWebhookTest(owner, made.id);
            await updateWebhook(owner, made.id, { status: 'DISABLED' }, (await getWebhook(owner, made.id)).version);
            expect(await attempt(d.id)).toEqual({ kind: 'cancelled', code: 'WEBHOOK_OFF' });
            const gone = await hook('Deleted');
            const d2 = await sendWebhookTest(owner, gone.id);
            expect(await deleteWebhook(owner, gone.id)).toMatchObject({ deleted: true, cancelled: 1 });
            expect(await attempt(d2.id)).toEqual({ kind: 'not-due', status: 'CANCELLED' });
            expect(mockSent).toEqual([]);
        });

        it('waits while four are in flight, and a webhook takes five tests an hour', async () => {
            const made = await hook('Busy');
            const ids: string[] = [];
            for (let i = 0; i < 5; i++) ids.push((await sendWebhookTest(owner, made.id, new Date(Date.now() - i * 1000))).id);
            await runInTenantContext(owner, async (db) => {
                for (const id of ids.slice(0, 4)) await WebhookRepository.claim(db, owner.tenantId, id, 1, new Date(Date.now() + WEBHOOK_LEASE_MS));
            });
            expect((await attempt(ids[4]!)).kind).toBe('deferred');
            expect(mockSent).toEqual([]);
            expect(await failure(sendWebhookTest(owner, made.id))).toMatchObject({ status: 429, reason: 'TEST_LIMIT' });
        });
    });

    describe('a hold', () => {
        it('goes on a webhook that only failed for 3 days and 20 deliveries, and nothing is sent until it is turned on', async () => {
            const made = await hook('Failing');
            await prisma.webhook.update({ where: { id: made.id }, data: { consecutiveFailures: 19, failingSince: new Date(Date.now() - 4 * DAY) } });
            await queueWebhookDeliveriesForEvent(system, await created(world.a.projectId, 'The last straw'));
            const [d] = await deliveriesOf(made.id);
            mockAnswers.push({ status: 410 });
            expect(await attempt(d!.id)).toMatchObject({ status: 'FAILED', held: 'REPEATED_FAILURES' });
            expect(await audits(made.id, 'WEBHOOK_HELD')).toBe(1);
            expect(await queueWebhookDeliveriesForEvent(system, await created(world.a.projectId, 'While held'))).toEqual({ queued: 0, heldCounted: 1 });
            expect(await failure(sendWebhookTest(owner, made.id))).toMatchObject({ status: 409, reason: 'WEBHOOK_HELD' });
            const held = await getWebhook(owner, made.id);
            expect((await updateWebhook(owner, made.id, { status: 'ENABLED' }, held.version)).heldAt).toBeNull();
        });

        it('is told once to each of those who manage webhooks, with its host and never its path, and to nobody else', async () => {
            const made = await hook('Told of');
            await prisma.webhook.update({ where: { id: made.id }, data: { consecutiveFailures: 25, failingSince: new Date(Date.now() - 4 * DAY) } });
            expect(await runPmWebhookUpkeep({ tenantId: world.a.tenantId })).toMatchObject({ held: 1 });
            await runPmWebhookUpkeep({ tenantId: world.a.tenantId });
            const bells = await prisma.notification.findMany({ where: { tenantId: world.a.tenantId, type: 'PM_WEBHOOK_HELD', linkUrl: { endsWith: `/admin/pm/webhooks/${made.id}` } } });
            // The owner and the administrator; Mia is a member of the module.
            expect(bells.map((b: { userId: string }) => b.userId).sort()).toEqual([owner.userId, world.users.ada!].sort());
            expect(bells[0]!.message).toContain('hooks.example.com');
            expect(JSON.stringify(bells)).not.toMatch(/secret-path|token=abc/);
        });

        it('goes on at once when the name resolves to a private address at the time of the request', async () => {
            const made = await hook('Rebinding', { url: 'https://rebind.example.com/hook' });
            const d = await sendWebhookTest(owner, made.id);
            expect(await attempt(d.id)).toMatchObject({ status: 'FAILED', failureCode: 'URL_REFUSED', held: 'URL_REFUSED' });
            expect(mockSent).toEqual([]);
        });

        it('does not follow a redirect, and takes it as final', async () => {
            const made = await hook('Redirect');
            const d = await sendWebhookTest(owner, made.id);
            mockAnswers.push({ throws: new RedirectNotAllowedError(302, 'https://169.254.169.254/') });
            expect(await attempt(d.id)).toMatchObject({ status: 'FAILED', failureCode: 'REDIRECT_REFUSED', held: null });
        });
    });

    describe('"Send again"', () => {
        it('sends one delivery with its id and bytes, signed anew, once it has ended', async () => {
            const made = await hook('Again');
            await queueWebhookDeliveriesForEvent(system, await created(world.a.projectId, 'Send me again'));
            const [d] = await deliveriesOf(made.id);
            expect(await failure(sendDeliveryAgain(owner, d!.id))).toMatchObject({ status: 409, reason: 'DELIVERY_NOT_ENDED' });
            mockAnswers.push({ status: 404 });
            await attempt(d!.id);
            const again = await sendDeliveryAgain(owner, d!.id);
            expect(await prisma.webhookDelivery.findUnique({ where: { id: again.deliveryIds[0]! } })).toMatchObject({ cause: 'SENT_AGAIN', idempotencyKey: d!.idempotencyKey, sentAgainFromId: d!.id, sentAgainByUserId: owner.userId });
            await attempt(again.deliveryIds[0]!, new Date(Date.now() + 5_000));
            const [first, second] = mockSent;
            expect([second!.headers['webhook-id'], second!.body]).toEqual([first!.headers['webhook-id'], first!.body]);
            expect(second!.headers['webhook-signature']).not.toBe(first!.headers['webhook-signature']);
            const page = await listWebhookDeliveries(owner, made.id, {});
            expect(page.items.map((i) => [i.status, i.sendAgain])).toEqual([['SUCCEEDED', true], ['FAILED', true]]);
            expect((await listWebhookDeliveries(owner, made.id, { status: 'FAILED' })).items.map((i) => i.id)).toEqual([d!.id]);
        });

        it("sends a window's failed deliveries, and refuses more than 1,000 whole", async () => {
            const made = await hook('Batch');
            const now = new Date();
            const window = { from: new Date(now.getTime() - 3_600_000).toISOString(), to: new Date(now.getTime() + 60_000).toISOString() };
            const failed = (n: number, from = 0) =>
                Array.from({ length: n }, (_v, i) => ({ webhookId: made.id, cause: 'EVENT' as const, eventName: 'WORK_ITEM_CREATED', entityType: 'WorkItem', entityId: `item-${i}`, executionId: null, idempotencyKey: `whd_${(from + i).toString(16).padStart(32, '0')}`, payloadJson: '{}', occurredAt: now, nextAttemptAt: now }));
            const end = () => prisma.webhookDelivery.updateMany({ where: { webhookId: made.id, cause: 'EVENT' }, data: { status: 'FAILED', failureCode: 'HTTP_STATUS', attemptCount: 1, nextAttemptAt: null, finishedAt: now } });
            await runInTenantContext(owner, (db) => WebhookRepository.insertDeliveries(db, owner.tenantId, failed(3)));
            await end();
            expect(await sendFailedDeliveriesAgain(owner, made.id, window)).toEqual({ queued: 3 });
            await runInTenantContext(owner, (db) => WebhookRepository.insertDeliveries(db, owner.tenantId, failed(998, 3)));
            await end();
            expect(await failure(sendFailedDeliveriesAgain(owner, made.id, window))).toMatchObject({ status: 422, code: 'TOO_MANY_DELIVERIES' });
            expect(await prisma.webhookDelivery.count({ where: { webhookId: made.id, cause: 'SENT_AGAIN' } })).toBe(3);
        });
    });

    it('the upkeep takes back a lapsed attempt, queues a lost delivery and puts a due hold on; the nightly purge deletes the log past 30 days', async () => {
        const tenantId = world.a.tenantId;
        const made = await hook('Upkeep');
        const lapsed = await sendWebhookTest(owner, made.id);
        const old = await sendWebhookTest(owner, made.id);
        await attempt(old.id);
        await prisma.webhookDelivery.update({ where: { id: old.id }, data: { createdAt: new Date(Date.now() - 31 * DAY) } });
        const past = new Date(Date.now() - 10 * 60_000);
        await runInTenantContext(owner, async (db) => {
            await WebhookRepository.claim(db, tenantId, lapsed.id, 1, past);
            await WebhookRepository.insertAttempt(db, tenantId, lapsed.id, 1, past);
        });
        const failing = await hook('Due hold');
        await prisma.webhook.update({ where: { id: failing.id }, data: { consecutiveFailures: 25, failingSince: new Date(Date.now() - 4 * DAY) } });
        mockJobs.length = 0;
        const out = await runPmWebhookUpkeep({ tenantId });
        expect(out).toMatchObject({ leasesTakenBack: 1, held: 1 });
        expect(await prisma.webhookDelivery.count({ where: { id: old.id } })).toBe(1);
        expect((await runPmWebhookPurge({ tenantId })).purged).toBeGreaterThanOrEqual(1);
        expect(await prisma.webhookDelivery.findUnique({ where: { id: lapsed.id }, include: { attempts: true } })).toMatchObject({ status: 'PENDING', attemptCount: 1, leaseUntil: null, attempts: [{ failureCode: 'TIMED_OUT' }] });
        expect((await getWebhook(owner, failing.id)).holdReason).toBe('REPEATED_FAILURES');
        expect([await prisma.webhookDelivery.count({ where: { id: old.id } }), await prisma.webhookDeliveryAttempt.count({ where: { deliveryId: old.id } })]).toEqual([0, 0]);
        await prisma.webhookDelivery.update({ where: { id: lapsed.id }, data: { nextAttemptAt: past } });
        await runPmWebhookUpkeep({ tenantId });
        expect(mockJobs.filter((j) => j.data.deliveryId === lapsed.id)).toHaveLength(2);
    });

    it("writes no secret, no URL's path and no item's title to a log line, and no secret or path to an audit row", async () => {
        const auditText = JSON.stringify(await prisma.auditLog.findMany({ where: { tenantId: world.a.tenantId } }));
        const logText = logLines.join('\n');
        const kept = [...secrets.map((s) => s.slice('whsec_'.length)), 'secret-path', 'token=abc'];
        expect(secrets.length).toBeGreaterThan(3);
        expect(kept.filter((s) => auditText.includes(s) || logText.includes(s))).toEqual([]);
        expect(['A title for the receiver', 'Send me again'].filter((t) => logText.includes(t))).toEqual([]);
        expect(logText).toContain('webhook delivery attempt');
    });
});
