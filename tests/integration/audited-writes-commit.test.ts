/**
 * Integration — a write that records an audit event commits, and the event is
 * in the trail.
 *
 * `logEvent` refuses a `detailsJson` whose `category` is missing or unknown,
 * and it runs inside the caller's transaction, so such a payload undoes the
 * write it describes. These are the writes, on a real database, with the real
 * audit writer.
 */
import { PrismaClient, Role, MembershipStatus } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'crypto';
import { DB_URL, DB_AVAILABLE } from './db-helper';
import { hashForLookup } from '@/lib/security/encryption';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';
import { sweepTenant } from '@/app-layer/jobs/sla-monitor';

const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: DB_URL }), transactionOptions: TENANT_TX_OPTIONS });
const describeFn = DB_AVAILABLE ? describe : describe.skip;

const TAG = `awc-${randomUUID().slice(0, 8)}`;
const TENANT = `t-${TAG}`;
let ownerId: string;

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
    });

    afterAll(async () => {
        try {
            await deleteAuditRowsForTenants(db, TENANT);
            await db.notification.deleteMany({ where: { tenantId: TENANT } });
            await db.automationExecution.deleteMany({ where: { tenantId: TENANT } });
            await db.automationRule.deleteMany({ where: { tenantId: TENANT } });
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
});
