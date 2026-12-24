/**
 * A flush reads the workspace's stream settings as that workspace.
 *
 * The flush runs from a timer, and a timer inherits the async context of the
 * event that armed it: a request of the workspace, a job, a sign-in with no
 * workspace yet, or a request that named another one. The signing secret is
 * sealed under the workspace's own key, so the settings are read in the
 * workspace's context whatever the first event came from.
 */
import { randomUUID } from 'crypto';
import { DB_AVAILABLE } from './db-helper';
import { prismaTestClient } from '../helpers/db';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { prisma as app } from '@/lib/prisma';
import { getAuditContext, runWithAuditContext, type AuditContextData } from '@/lib/audit-context';
import { createTenantWithDek } from '@/lib/security/tenant-key-manager';
import { computeHmacSha256 } from '@/app-layer/integrations/webhook-crypto';
import {
    __resetAuditStreamForTests,
    __setStreamPost,
    __setTenantStreamConfigResolver,
    flushAllAuditStreams,
    streamAuditEvent,
    type StreamedAuditEvent,
} from '@/app-layer/events/audit-stream';

const describeFn = DB_AVAILABLE ? describe : describe.skip;

const SECRET = 'stream-context-test-secret'; // pragma: allowlist secret

function event(tenantId: string): StreamedAuditEvent {
    return {
        id: randomUUID(),
        entryHash: 'h',
        previousHash: null,
        tenantId,
        userId: null,
        actorType: 'SYSTEM',
        entity: 'Control',
        entityId: 'c',
        action: 'CONTROL_CREATED',
        detailsJson: null,
        metadataJson: null,
        requestId: null,
        occurredAt: new Date().toISOString(),
    };
}

describeFn('the audit stream reads its settings as the workspace it streams for', () => {
    const raw = prismaTestClient();
    const tenantIds: string[] = [];
    let tenantId: string;
    let otherTenantId: string;
    let posts: Array<{ body: string; signature: string }>;

    beforeAll(async () => {
        for (const name of ['stream-ctx', 'stream-ctx-other']) {
            const slug = `${name}-${randomUUID().slice(0, 8)}`;
            tenantIds.push((await createTenantWithDek({ name: slug, slug })).id);
        }
        [tenantId, otherTenantId] = tenantIds;
        await runWithAuditContext({ tenantId, source: 'api' }, () =>
            app.tenantSecuritySettings.create({
                data: {
                    tenantId,
                    auditStreamUrl: 'https://siem.example.test/ingest',
                    auditStreamSecretEncrypted: SECRET,
                },
            }),
        );
        const stored = await raw.tenantSecuritySettings.findUniqueOrThrow({ where: { tenantId } });
        expect(stored.auditStreamSecretEncrypted).toMatch(/^v2:/);
    });

    beforeEach(() => {
        __resetAuditStreamForTests();
        __setTenantStreamConfigResolver(null);
        posts = [];
        __setStreamPost(async (_url, body, headers) => {
            posts.push({ body, signature: headers['X-Inflect-Signature'] });
            return { ok: true, status: 200 };
        });
    });

    afterAll(async () => {
        __resetAuditStreamForTests();
        __setStreamPost(null);
        await raw.tenantSecuritySettings.deleteMany({ where: { tenantId: { in: tenantIds } } });
        await deleteAuditRowsForTenants(raw, tenantIds);
        await raw.tenant.deleteMany({ where: { id: { in: tenantIds } } });
        await app.$disconnect();
        await raw.$disconnect();
    });

    const flushIn = async (context: AuditContextData | null) => {
        const run = async () => {
            streamAuditEvent(event(tenantId));
            await flushAllAuditStreams();
        };
        await (context ? runWithAuditContext(context, run) : run());
    };

    it.each<[string, () => AuditContextData | null]>([
        ['no context at all', () => null],
        ['a context naming no workspace', () => ({ source: 'api' })],
        ['a context naming another workspace', () => ({ tenantId: otherTenantId, source: 'api' })],
        ['a job of the workspace', () => ({ tenantId, source: 'job' })],
        ['a request of the workspace', () => ({ tenantId, source: 'api' })],
    ])('delivers a signed batch when the first event came from %s', async (_name, context) => {
        await flushIn(context());
        expect(posts).toHaveLength(1);
        expect(posts[0].signature).toBe(`sha256=${computeHmacSha256(posts[0].body, SECRET, 'hex')}`);
    });

    it("leaves the caller's own context as it was", async () => {
        const context = { tenantId: otherTenantId, source: 'api' };
        await runWithAuditContext(context, async () => {
            streamAuditEvent(event(tenantId));
            await flushAllAuditStreams();
            expect(getAuditContext()?.tenantId).toBe(otherTenantId);
        });
    });
});
