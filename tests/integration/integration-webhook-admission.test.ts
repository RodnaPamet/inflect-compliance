/**
 * What the integration webhook endpoint keeps, and for whom.
 *
 * The endpoint is public: a delivery is anonymous until its signature has been
 * verified against a connection's own secret. So nothing of an unverified
 * delivery is stored but its provider, hash, size and outcome, those rows are
 * themselves bounded, the body is read under a cap, and a verified delivery is
 * stored without the headers that carried its credentials.
 *
 * Driven through the route handler against the real database, because every
 * claim here is about rows that exist afterwards.
 */
import { createHash, createHmac, randomUUID } from 'crypto';
import { NextRequest } from 'next/server';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { DB_URL, DB_AVAILABLE } from './db-helper';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';
import { encryptField } from '@/lib/security/encryption';
import { clearAllRateLimits } from '@/lib/security/rate-limit-middleware';
import { POST } from '@/app/api/integrations/webhooks/[provider]/route';

const describeFn = DB_AVAILABLE ? describe : describe.skip;

const db = new PrismaClient({
    adapter: new PrismaPg({ connectionString: DB_URL }),
    transactionOptions: TENANT_TX_OPTIONS,
});

const TAG = `whadm-${randomUUID().slice(0, 8)}`;
const TENANT_ID = `t-${TAG}`;
const SECRET = `signing-${randomUUID()}`;
const URL = 'https://app.example.test/api/integrations/webhooks/github';

const sha256 = (body: string) => createHash('sha256').update(body).digest('hex');
const sign = (body: string, secret = SECRET) =>
    `sha256=${createHmac('sha256', secret).update(body, 'utf8').digest('hex')}`;

async function deliver(
    body: string | ReadableStream<Uint8Array>,
    headers: Record<string, string> = {},
): Promise<Response> {
    const init = {
        method: 'POST',
        body,
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.7', ...headers },
        ...(typeof body === 'string' ? {} : { duplex: 'half' }),
    };
    return POST(new NextRequest(URL, init as ConstructorParameters<typeof NextRequest>[1]), {
        params: Promise.resolve({ provider: 'github' }),
    });
}

const rowsFor = (body: string) =>
    db.integrationWebhookEvent.findMany({ where: { payloadHash: sha256(body) } });

function bodyWith(extra: Record<string, unknown> = {}): string {
    return JSON.stringify({ action: 'edited', marker: `${TAG}-${randomUUID()}`, ...extra });
}

describeFn('integration webhook admission', () => {
    beforeAll(async () => {
        await db.tenant.create({ data: { id: TENANT_ID, name: TAG, slug: TAG } });
        await db.integrationConnection.create({
            data: {
                tenantId: TENANT_ID,
                provider: 'github',
                name: TAG,
                isEnabled: true,
                configJson: { owner: 'acme', repo: 'api' },
                secretEncrypted: encryptField(JSON.stringify({ webhookSecret: SECRET })),
            },
        });
    });

    beforeEach(async () => {
        // The bound on refused rows is per provider across the deployment.
        await db.integrationWebhookEvent.deleteMany({ where: { provider: 'github', tenantId: null } });
        clearAllRateLimits();
    });

    afterEach(() => {
        delete process.env.RATE_LIMIT_ENABLED;
    });

    afterAll(async () => {
        await db.integrationWebhookEvent.deleteMany({
            where: { OR: [{ tenantId: TENANT_ID }, { provider: 'github', tenantId: null }] },
        });
        await db.integrationExecution.deleteMany({ where: { tenantId: TENANT_ID } });
        await db.integrationConnection.deleteMany({ where: { tenantId: TENANT_ID } });
        await deleteAuditRowsForTenants(db, TENANT_ID);
        await db.tenant.delete({ where: { id: TENANT_ID } });
        await db.$disconnect();
    });

    it.each([
        ['with no signature', () => ({})],
        ['with a signature made with another secret', (body: string) => ({ 'x-hub-signature-256': sign(body, 'another') })],
    ])('keeps only provider, hash, size and outcome of a delivery %s', async (_label, headersFor) => {
        const body = bodyWith({ note: 'text the sender wrote' });
        const res = await deliver(body, {
            ...headersFor(body),
            authorization: 'Bearer header-credential',
            'x-custom-note': 'header text the sender wrote',
        });

        expect(res.status).toBe(401);
        const rows = await rowsFor(body);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
            tenantId: null,
            provider: 'github',
            eventType: null,
            headersJson: null,
            status: 'error',
            payloadJson: { sizeBytes: Buffer.byteLength(body) },
        });
        const stored = JSON.stringify(rows[0]);
        expect(stored).not.toContain('the sender wrote');
        expect(stored).not.toContain('credential');
        expect(stored).not.toContain('sha256=');
    });

    it('stops recording refusals once an hour has enough of them', async () => {
        for (let i = 0; i < 60; i++) {
            const res = await deliver(bodyWith({ i }));
            expect(res.status).toBe(401);
        }
        const kept = await db.integrationWebhookEvent.count({
            where: { provider: 'github', tenantId: null },
        });
        expect(kept).toBeGreaterThan(0);
        expect(kept).toBeLessThanOrEqual(30);
    });

    it('stores a verified delivery under its workspace, without the headers that authenticate it', async () => {
        const body = bodyWith();
        const res = await deliver(body, {
            'x-hub-signature-256': sign(body),
            'x-hub-signature': 'sha1=legacy-signature',
            'x-gitlab-token': 'gitlab-token-value',
            'x-inflect-signature': 'other-signature',
            authorization: 'Bearer header-credential',
            cookie: 'session=cookie-value',
            'x-github-event': 'branch_protection_rule',
            'x-github-delivery': 'delivery-guid',
        });

        expect(res.status).toBe(200);
        const rows = await rowsFor(body);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
            tenantId: TENANT_ID,
            eventType: 'edited',
            status: 'processed',
            payloadJson: JSON.parse(body),
        });
        expect(rows[0].headersJson).toEqual({
            'content-type': 'application/json',
            'x-github-event': 'branch_protection_rule',
            'x-github-delivery': 'delivery-guid',
        });
    });

    it('records a verified replay without storing its body again', async () => {
        const body = bodyWith({ note: 'kept once' });
        const headers = { 'x-hub-signature-256': sign(body) };
        const first = await (await deliver(body, headers)).json();
        const second = await (await deliver(body, headers)).json();

        expect(second).toMatchObject({ received: true, status: 'ignored', eventId: first.eventId });
        const replay = (await rowsFor(body)).filter((r) => r.id !== first.eventId);
        expect(replay).toHaveLength(1);
        expect(replay[0]).toMatchObject({ tenantId: TENANT_ID, status: 'ignored', headersJson: null });
        expect(JSON.stringify(replay[0].payloadJson)).not.toContain('kept once');
    });

    it('stops reading a body at the cap and stores nothing of it', async () => {
        const chunk = new Uint8Array(64 * 1024).fill(0x61);
        let pulled = 0;
        const before = await db.integrationWebhookEvent.count({ where: { provider: 'github' } });
        const res = await deliver(
            new ReadableStream<Uint8Array>({
                pull(controller) {
                    pulled += chunk.byteLength;
                    // Ends on its own at 16 MiB, so a reader with no cap terminates.
                    if (pulled > 16 * 1024 * 1024) controller.close();
                    else controller.enqueue(chunk);
                },
            }),
            { 'x-hub-signature-256': sign('unused') },
        );

        expect(res.status).toBe(413);
        expect(pulled).toBeLessThan(2 * 1024 * 1024);
        expect(await db.integrationWebhookEvent.count({ where: { provider: 'github' } })).toBe(before);
    });

    it('limits deliveries per address, with the headers a caller needs to back off', async () => {
        process.env.RATE_LIMIT_ENABLED = '1';
        let limited: Response | null = null;
        let admitted = 0;
        for (let i = 0; i < 1000 && !limited; i++) {
            const res = await deliver('{}');
            if (res.status === 429) limited = res;
            else admitted += 1;
        }
        expect(limited).not.toBeNull();
        expect(admitted).toBe(600);
        expect(Number(limited!.headers.get('retry-after'))).toBeGreaterThan(0);
        expect(limited!.headers.get('x-ratelimit-limit')).toBe('600');
        expect(limited!.headers.get('x-request-id')).toBeTruthy();

        // Another address keeps its own budget.
        const other = await deliver('{}', { 'x-forwarded-for': '203.0.113.9' });
        expect(other.status).toBe(401);
    });
});
