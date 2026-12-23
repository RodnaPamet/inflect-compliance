/**
 * What the Microsoft Graph change-notification endpoint acts on.
 *
 * The endpoint is public, and a notification is trusted only when it names a
 * policy together with that policy's own subscription id. So the notification
 * is read as text and nothing else, one request can ask for a bounded number of
 * pulls, and one address can make a bounded number of requests.
 *
 * Driven through the route handler against the real database, because whether a
 * notification matches a policy is what the database answers.
 */
import { randomUUID } from 'crypto';
import { NextRequest } from 'next/server';
import type { PrismaClient } from '@prisma/client';
import { DB_AVAILABLE } from './db-helper';
import { prismaTestClient } from '../helpers/db';
import { clearAllRateLimits } from '@/lib/security/rate-limit-middleware';

const mockEnqueue = jest.fn();
jest.mock('@/app-layer/jobs/queue', () => ({
    __esModule: true,
    enqueue: (...args: unknown[]) => mockEnqueue(...args),
}));

import { POST } from '@/app/api/webhooks/sharepoint/route';

const describeFn = DB_AVAILABLE ? describe : describe.skip;

const TAG = `spwh-${randomUUID().slice(0, 8)}`;
const TENANT_ID = `t-${TAG}`;
const POLICIES = 130;
const URL = 'https://app.example.test/api/webhooks/sharepoint';

const policyId = (i: number) => `${TAG}-p${i}`;
const subscriptionId = (i: number) => `${TAG}-sub${i}`;
const note = (i: number, over: Record<string, unknown> = {}) => ({
    subscriptionId: subscriptionId(i),
    clientState: `${TENANT_ID}:${policyId(i)}`,
    ...over,
});

function post(body: BodyInit, url = URL): Promise<Response> {
    const init = {
        method: 'POST',
        body,
        headers: { 'x-forwarded-for': '198.51.100.9' },
        ...(typeof body === 'string' ? {} : { duplex: 'half' }),
    };
    return POST(new NextRequest(url, init as ConstructorParameters<typeof NextRequest>[1]));
}
const notify = (value: unknown) => post(JSON.stringify({ value }));

describeFn('SharePoint webhook admission', () => {
    let db: PrismaClient;
    const events = () => db.integrationWebhookEvent.count({ where: { tenantId: TENANT_ID } });

    beforeAll(async () => {
        db = prismaTestClient();
        await db.tenant.create({ data: { id: TENANT_ID, name: TAG, slug: TAG } });
        await db.policy.createMany({
            data: Array.from({ length: POLICIES }, (_, i) => ({
                id: policyId(i),
                tenantId: TENANT_ID,
                slug: policyId(i),
                title: policyId(i),
                spSubscriptionId: subscriptionId(i),
            })),
        });
    });

    beforeEach(async () => {
        jest.clearAllMocks();
        mockEnqueue.mockResolvedValue({ id: 'job' });
        clearAllRateLimits();
        await db.integrationWebhookEvent.deleteMany({ where: { tenantId: TENANT_ID } });
    });

    afterEach(() => {
        delete process.env.RATE_LIMIT_ENABLED;
    });

    afterAll(async () => {
        await db.integrationWebhookEvent.deleteMany({ where: { tenantId: TENANT_ID } });
        await db.policy.deleteMany({ where: { tenantId: TENANT_ID } });
        await db.tenant.deleteMany({ where: { id: TENANT_ID } });
        await db.$disconnect();
    });

    it('pulls the policy a genuine notification names, once per request', async () => {
        const res = await notify([note(0), note(0), note(1)]);
        expect(res.status).toBe(200);
        expect(mockEnqueue.mock.calls).toEqual([
            ['sharepoint-policy-pull', { tenantId: TENANT_ID, policyId: policyId(0) }],
            ['sharepoint-policy-pull', { tenantId: TENANT_ID, policyId: policyId(1) }],
        ]);
        expect(await events()).toBe(2);
    });

    it.each([
        ['another subscription', 'some-other-subscription'],
        ['an object', { not: null }],
        ['an object matching a prefix', { startsWith: TAG }],
        ['a list', [`${TAG}-sub0`]],
        ['a number', 7],
        ['an empty string', ''],
        ['nothing', undefined],
    ])('acts on no notification whose subscription id is %s', async (_name, value) => {
        const res = await notify([note(0, { subscriptionId: value })]);
        expect(res.status).toBe(200);
        expect(mockEnqueue).not.toHaveBeenCalled();
        expect(await events()).toBe(0);
    });

    it('an unusable item does not stop the ones beside it', async () => {
        await notify([null, 'text', note(0, { clientState: { x: 1 } }), note(2)]);
        expect(mockEnqueue).toHaveBeenCalledTimes(1);
        expect(mockEnqueue.mock.calls[0][1]).toEqual({ tenantId: TENANT_ID, policyId: policyId(2) });
    });

    it('acts on a bounded number of policies per request', async () => {
        const res = await notify(Array.from({ length: POLICIES }, (_, i) => note(i)));
        expect(res.status).toBe(200);
        expect(mockEnqueue).toHaveBeenCalledTimes(100);
        expect(await events()).toBe(100);
    });

    it.each([['a value that is not a list', { value: 7 }], ['no object at all', null]])(
        'refuses %s',
        async (_name, body) => {
            const res = await post(JSON.stringify(body));
            expect(res.status).toBe(400);
        },
    );

    it('stops reading an oversized body', async () => {
        let pulled = 0;
        const chunk = new Uint8Array(64 * 1024).fill(97);
        const body = new ReadableStream<Uint8Array>(
            {
                pull(controller) {
                    if (pulled >= 64) return controller.close();
                    pulled += 1;
                    controller.enqueue(chunk);
                },
            },
            { highWaterMark: 0 },
        );
        const res = await post(body);
        expect(res.status).toBe(413);
        expect(pulled).toBeLessThan(32);
    });

    it('limits one address, the subscription handshake included', async () => {
        process.env.RATE_LIMIT_ENABLED = '1';
        const statuses = new Set<number>();
        let last: Response | undefined;
        for (let i = 0; i < 601; i += 1) {
            last = await post('', `${URL}?validationToken=abc`);
            if (i < 600) statuses.add(last.status);
        }
        expect([...statuses]).toEqual([200]);
        expect(last?.status).toBe(429);
        expect(last?.headers.get('retry-after')).toBeTruthy();
        expect(last?.headers.get('x-request-id')).toBeTruthy();
        expect((await notify([note(0)])).status).toBe(429);
        expect(mockEnqueue).not.toHaveBeenCalled();
    });
});
