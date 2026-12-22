/**
 * Integration — a write that records an audit event commits, and the event is
 * in the trail.
 *
 * `logEvent` refuses a `detailsJson` whose `category` is missing or unknown,
 * and it runs inside the caller's transaction, so such a payload undoes the
 * write it describes. The payload type now names the category; these are the
 * writes, on a real database, with the real audit writer.
 */
import { PrismaClient, Role, MembershipStatus } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'crypto';
import { DB_URL, DB_AVAILABLE } from './db-helper';
import { hashForLookup } from '@/lib/security/encryption';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';
import { sweepTenant } from '@/app-layer/jobs/sla-monitor';
import { issueDeviceToken, revokeDeviceToken } from '@/app-layer/usecases/device';
import { mintMcpServerToken } from '@/app-layer/usecases/mcp-server-token';

const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: DB_URL }), transactionOptions: TENANT_TX_OPTIONS });
const describeFn = DB_AVAILABLE ? describe : describe.skip;

const TAG = `awc-${randomUUID().slice(0, 8)}`;
const TENANT = `t-${TAG}`;
/** Where this deployment is reached: a token is issued only for its own endpoints. */
const ORIGIN = 'https://app.example.test';
let ownerId: string;
let ctx: ReturnType<typeof makeRequestContext>;

const auditRows = (action: string, entityId: string) =>
    db.auditLog.findMany({ where: { tenantId: TENANT, action, entityId }, select: { detailsJson: true } });

describeFn('a write and its audit event commit together', () => {
    beforeAll(async () => {
        await db.tenant.create({ data: { id: TENANT, name: `t ${TAG}`, slug: TENANT } });
        const email = `${TAG}@example.test`;
        ownerId = (await db.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
        await db.tenantMembership.create({
            data: { tenantId: TENANT, userId: ownerId, role: Role.OWNER, status: MembershipStatus.ACTIVE },
        });
        ctx = makeRequestContext('OWNER', { tenantId: TENANT, tenantSlug: TENANT, userId: ownerId });
    });

    afterAll(async () => {
        try {
            await deleteAuditRowsForTenants(db, TENANT);
            await db.notification.deleteMany({ where: { tenantId: TENANT } });
            await db.automationExecution.deleteMany({ where: { tenantId: TENANT } });
            await db.automationRule.deleteMany({ where: { tenantId: TENANT } });
            await db.tenantDeviceToken.deleteMany({ where: { tenantId: TENANT } });
            await db.integrationConnection.deleteMany({ where: { tenantId: TENANT } });
        } catch {
            /* best effort */
        }
        await db.$disconnect();
    });

    test('an execution past its window is settled, recorded and notified', async () => {
        const rule = await db.automationRule.create({
            data: {
                tenantId: TENANT,
                name: `${TAG} watchdog`,
                triggerEvent: 'RISK_CREATED',
                actionType: 'NOTIFY_USER',
                actionConfigJson: { userIds: [ownerId], message: 'm' },
                slaWindowMinutes: 5,
                slaBreachActionType: 'NOTIFY_USER',
                slaBreachConfigJson: { userIds: [ownerId], message: 'stuck' },
            },
        });
        const now = new Date();
        const execution = await db.automationExecution.create({
            data: {
                tenantId: TENANT,
                ruleId: rule.id,
                triggerEvent: 'RISK_CREATED',
                triggerPayloadJson: {},
                status: 'RUNNING',
                startedAt: new Date(now.getTime() - 60 * 60_000),
            },
        });

        expect(await sweepTenant(TENANT, now)).toBe(1);

        const settled = await db.automationExecution.findUniqueOrThrow({ where: { id: execution.id } });
        expect(settled.status).toBe('FAILED');
        expect(await auditRows('AUTOMATION_SLA_BREACHED', execution.id)).toHaveLength(1);
        expect(await db.notification.count({ where: { tenantId: TENANT, userId: ownerId } })).toBe(1);
    });

    test('a device token is issued, and a revoked one stays revoked', async () => {
        const token = await issueDeviceToken(ctx, { name: 'laptop' });
        expect(await auditRows('CREATE', token.id)).not.toHaveLength(0);

        expect(await revokeDeviceToken(ctx, token.id)).toEqual({ revoked: true });
        const row = await db.tenantDeviceToken.findUniqueOrThrow({ where: { id: token.id } });
        expect(row.revokedAt).not.toBeNull();
    });

    test('a server token is minted', async () => {
        const connection = await db.integrationConnection.create({
            data: { tenantId: TENANT, provider: 'mcp-server', name: 'srv', configJson: { url: `${ORIGIN}/api/mcp/entra-grant` }, isEnabled: true },
        });
        const minted = await mintMcpServerToken(ctx, connection.id, ORIGIN);
        expect(minted).toMatchObject({ ok: true, rotated: false });
        expect(await auditRows('MCP_GRANT_TOKEN_MINTED', connection.id)).toHaveLength(1);
    });
});
