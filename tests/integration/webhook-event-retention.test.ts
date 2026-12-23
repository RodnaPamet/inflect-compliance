/**
 * How long an integration webhook delivery is kept, and what is kept of it.
 *
 * Two clocks: a delivery verified against a tenant's connection, and one that
 * was not and belongs to nobody. Driven against the real database.
 */
import { readFileSync } from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';
import type { PrismaClient } from '@prisma/client';
import { DB_AVAILABLE } from './db-helper';
import { prismaTestClient } from '../helpers/db';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import {
    DEFAULT_UNVERIFIED_WEBHOOK_EVENT_RETENTION_DAYS,
    DEFAULT_WEBHOOK_EVENT_RETENTION_DAYS,
    purgeIntegrationWebhookEventsOlderThan,
} from '@/app-layer/jobs/data-lifecycle';
import { STORED_HEADERS } from '@/app-layer/usecases/webhook-processor';

const describeFn = DB_AVAILABLE ? describe : describe.skip;

const TAG = `whret-${randomUUID().slice(0, 8)}`;
const TENANT_A = `${TAG}-a`;
const TENANT_B = `${TAG}-b`;
const DAY = 86_400_000;
const NOW = new Date();

describeFn('integration webhook event retention', () => {
    let db: PrismaClient;

    const add = (tenantId: string | null, ageDays: number, headersJson: Record<string, string> = {}) =>
        db.integrationWebhookEvent.create({
            data: {
                tenantId,
                provider: TAG,
                payloadJson: {},
                headersJson,
                receivedAt: new Date(NOW.getTime() - ageDays * DAY),
            },
            select: { id: true },
        });
    const kept = async () =>
        (await db.integrationWebhookEvent.findMany({ where: { provider: TAG }, select: { id: true } }))
            .map((r) => r.id)
            .sort();
    const purge = (options: Parameters<typeof purgeIntegrationWebhookEventsOlderThan>[0] = {}) =>
        purgeIntegrationWebhookEventsOlderThan({ now: NOW, db, ...options });

    beforeAll(async () => {
        db = prismaTestClient();
        for (const id of [TENANT_A, TENANT_B]) {
            await db.tenant.create({ data: { id, name: id, slug: id } });
        }
    });

    beforeEach(async () => {
        await db.integrationWebhookEvent.deleteMany({ where: { provider: TAG } });
        await deleteAuditRowsForTenants(db, [TENANT_A, TENANT_B]);
    });

    afterAll(async () => {
        await db.integrationWebhookEvent.deleteMany({ where: { provider: TAG } });
        await deleteAuditRowsForTenants(db, [TENANT_A, TENANT_B]);
        await db.tenant.deleteMany({ where: { id: { in: [TENANT_A, TENANT_B] } } });
        await db.$disconnect();
    });

    it('deletes each kind past its own age and keeps the rest', async () => {
        await add(TENANT_A, DEFAULT_WEBHOOK_EVENT_RETENTION_DAYS + 1);
        await add(TENANT_A, DEFAULT_WEBHOOK_EVENT_RETENTION_DAYS + 40);
        await add(TENANT_B, DEFAULT_WEBHOOK_EVENT_RETENTION_DAYS + 1);
        await add(null, DEFAULT_UNVERIFIED_WEBHOOK_EVENT_RETENTION_DAYS + 1);
        const stay = [
            await add(TENANT_A, DEFAULT_WEBHOOK_EVENT_RETENTION_DAYS - 1),
            // Older than an unverified row may be, and verified.
            await add(TENANT_B, DEFAULT_UNVERIFIED_WEBHOOK_EVENT_RETENTION_DAYS + 1),
            await add(null, DEFAULT_UNVERIFIED_WEBHOOK_EVENT_RETENTION_DAYS - 1),
        ];

        await purge();

        expect(await kept()).toEqual(stay.map((r) => r.id).sort());
        const attested = await db.auditLog.findMany({
            where: { tenantId: { in: [TENANT_A, TENANT_B] }, action: 'DATA_PURGED' },
            select: { tenantId: true, entity: true, details: true },
        });
        expect(
            attested
                .map((a) => [a.tenantId, a.entity, (JSON.parse(a.details ?? '{}') as { purged: number }).purged])
                .sort(),
        ).toEqual([
            [TENANT_A, 'IntegrationWebhookEvent', 2],
            [TENANT_B, 'IntegrationWebhookEvent', 1],
        ]);
    });

    it('a run for one tenant leaves every other row', async () => {
        await add(TENANT_A, DEFAULT_WEBHOOK_EVENT_RETENTION_DAYS + 1);
        const stay = [
            await add(TENANT_B, DEFAULT_WEBHOOK_EVENT_RETENTION_DAYS + 1),
            await add(null, DEFAULT_WEBHOOK_EVENT_RETENTION_DAYS + 1),
        ];
        await purge({ tenantId: TENANT_A });
        expect(await kept()).toEqual(stay.map((r) => r.id).sort());
    });

    it('a dry run counts and deletes nothing', async () => {
        await add(TENANT_A, DEFAULT_WEBHOOK_EVENT_RETENTION_DAYS + 1);
        const results = await purge({ tenantId: TENANT_A, dryRun: true });
        expect(results[0]).toMatchObject({ scanned: 1, purged: 0, dryRun: true });
        expect(await kept()).toHaveLength(1);
        expect(await db.auditLog.count({ where: { tenantId: TENANT_A, action: 'DATA_PURGED' } })).toBe(0);
    });

    it('the stored-headers migration leaves exactly the headers a new row may hold', async () => {
        const update = readFileSync(
            path.resolve(
                __dirname,
                '../../prisma/migrations/20261222100000_webhook_event_stored_headers/migration.sql',
            ),
            'utf8',
        ).replace(/--[^\n]*/g, '');
        const allowed = Object.fromEntries(STORED_HEADERS.map((name) => [name, `v-${name}`]));
        const row = await add(TENANT_A, 1, { ...allowed, 'x-some-token': 'value', cookie: 'value' });
        const none = await add(TENANT_A, 1, { 'x-some-token': 'value' });

        await db.$executeRawUnsafe(update);

        const read = async (id: string) =>
            (await db.integrationWebhookEvent.findUniqueOrThrow({ where: { id } })).headersJson;
        expect(await read(row.id)).toEqual(allowed);
        expect(await read(none.id)).toEqual({});
    });
});
