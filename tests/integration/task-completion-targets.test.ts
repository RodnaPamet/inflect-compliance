/**
 * Pointing a task at a record its completion will change takes that record's
 * own write permission, asked when the pointer is SET.
 *
 * Completing a task closes its finding, stamps the control a CONTROL_GAP names,
 * and moves the review date of the policy or evidence a reminder links. The
 * completion asks for the task keys alone, so an assignee can finish the work
 * they were given; the right to change the record is therefore asked of whoever
 * points the task at it.
 *
 * Hits a real DB. Assertions read through a superuser client.
 */
import { PrismaClient, Role, MembershipStatus } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'crypto';
import { DB_URL, DB_AVAILABLE } from './db-helper';
import { hashForLookup } from '@/lib/security/encryption';
import { getPermissionsForRole } from '@/lib/permissions';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { addTaskLink, createTask, setTaskStatus, updateTask } from '@/app-layer/usecases/task';
import { completeTestRun, createTestPlan, createTestRun } from '@/app-layer/usecases/control';
import { CreateTaskSchema } from '@/lib/schemas';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';

const db = new PrismaClient({
    adapter: new PrismaPg({ connectionString: DB_URL }),
    transactionOptions: TENANT_TX_OPTIONS,
});
const describeFn = DB_AVAILABLE ? describe : describe.skip;

const TAG = `tct-${randomUUID().slice(0, 8)}`;
const TENANT_ID = `t-${TAG}`;
const FORBIDDEN = { status: 403 };

let userIds: string[] = [];
/** Holds every key. */
let owner: ReturnType<typeof makeRequestContext>;
/** Creates, edits and completes tasks; edits no finding, control, policy or evidence. */
let tasksOnly: ReturnType<typeof makeRequestContext>;
let seq = 0;

async function makeUser(label: string, role: Role): Promise<string> {
    const email = `${TAG}-${label}@example.test`;
    const user = await db.user.create({ data: { email, emailHash: hashForLookup(email) } });
    await db.tenantMembership.create({
        data: { tenantId: TENANT_ID, userId: user.id, role, status: MembershipStatus.ACTIVE },
    });
    return user.id;
}

const makeControl = () =>
    db.control.create({ data: { tenantId: TENANT_ID, code: `C-${TAG}-${++seq}`, name: 'A control', frequency: 'MONTHLY' } });

const makeFinding = () =>
    db.finding.create({
        data: { tenantId: TENANT_ID, severity: 'MEDIUM', type: 'NONCONFORMITY', title: 'A finding', description: 'x', status: 'OPEN' },
    });

const findingStatus = async (id: string) => (await db.finding.findUniqueOrThrow({ where: { id } })).status;
const lastTested = async (id: string) => (await db.control.findUniqueOrThrow({ where: { id } })).lastTested;
const taskCount = () => db.task.count({ where: { tenantId: TENANT_ID } });

describeFn('the records completing a task changes (integration)', () => {
    beforeAll(async () => {
        await db.tenant.create({ data: { id: TENANT_ID, name: TENANT_ID, slug: TENANT_ID } });
        const ownerId = await makeUser('owner', Role.OWNER);
        const workerId = await makeUser('worker', Role.EDITOR);
        userIds = [ownerId, workerId];
        owner = makeRequestContext('OWNER', { tenantId: TENANT_ID, tenantSlug: TENANT_ID, userId: ownerId });
        const editor = getPermissionsForRole('EDITOR');
        tasksOnly = makeRequestContext('EDITOR', {
            tenantId: TENANT_ID,
            tenantSlug: TENANT_ID,
            userId: workerId,
            appPermissions: {
                ...editor,
                findings: { ...editor.findings, create: false, edit: false },
                controls: { ...editor.controls, create: false, edit: false },
                policies: { ...editor.policies, create: false, edit: false, approve: false },
                evidence: { ...editor.evidence, upload: false, edit: false },
            },
        });
    });

    afterAll(async () => {
        await deleteAuditRowsForTenants(db, TENANT_ID);
        await db.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            for (const table of [
                'TaskLink', 'NotificationOutbox', 'Notification', 'ControlTestRun', 'ControlTestPlan', 'Task',
                'TaskKeySequence', 'Finding', 'Evidence', 'Policy', 'Control', 'TenantMembership',
            ]) {
                await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE "tenantId" = $1`, TENANT_ID);
            }
            await tx.$executeRawUnsafe(`DELETE FROM "Tenant" WHERE "id" = $1`, TENANT_ID);
        });
        await db.user.deleteMany({ where: { id: { in: userIds } } });
        await db.$disconnect();
    });

    describe('creating a task', () => {
        it('refuses a finding, named by its field or in the metadata, without the finding permission', async () => {
            const finding = await makeFinding();
            const before = await taskCount();
            await expect(
                createTask(tasksOnly, { title: 'Remediate', findingId: finding.id }),
            ).rejects.toMatchObject(FORBIDDEN);
            await expect(
                createTask(tasksOnly, { title: 'Remediate', metadataJson: { findingId: finding.id } }),
            ).rejects.toMatchObject(FORBIDDEN);
            expect(await taskCount()).toBe(before);
            expect(await findingStatus(finding.id)).toBe('OPEN');
        });

        it('refuses a control gap on a control without the control permission', async () => {
            const control = await makeControl();
            const before = await taskCount();
            await expect(
                createTask(tasksOnly, { title: 'Gap', type: 'CONTROL_GAP', controlId: control.id }),
            ).rejects.toMatchObject(FORBIDDEN);
            expect(await taskCount()).toBe(before);
        });

        it('admits a task that only mentions a control, and completing it changes nothing', async () => {
            const control = await makeControl();
            const task = await createTask(tasksOnly, { title: 'Look at it', type: 'TASK', controlId: control.id });
            await setTaskStatus(tasksOnly, task.id, 'CLOSED', 'Looked');
            expect(await lastTested(control.id)).toBeNull();
        });

        it('takes only the sources a request may claim', () => {
            for (const source of ['MANUAL', 'INTEGRATION', undefined]) {
                expect(CreateTaskSchema.safeParse({ title: 'x', source }).success).toBe(true);
            }
            for (const source of ['TEMPLATE', 'POLICY_REVIEW', 'AUDIT', 'EVIDENCE_EXPIRY', 'RISK_MONITOR']) {
                expect(CreateTaskSchema.safeParse({ title: 'x', source }).success).toBe(false);
            }
        });
    });

    describe('editing a task', () => {
        it('refuses turning a task that mentions a control into its gap', async () => {
            const control = await makeControl();
            const task = await createTask(tasksOnly, { title: 'Look at it', type: 'TASK', controlId: control.id });
            await expect(updateTask(tasksOnly, task.id, { type: 'CONTROL_GAP' })).rejects.toMatchObject(FORBIDDEN);
            expect((await db.task.findUniqueOrThrow({ where: { id: task.id } })).type).toBe('TASK');
        });

        it('refuses moving a gap to another control, and naming a finding or a test plan in the metadata', async () => {
            const [control, other, finding] = [await makeControl(), await makeControl(), await makeFinding()];
            const gap = await createTask(owner, { title: 'Gap', type: 'CONTROL_GAP', controlId: control.id });
            for (const patch of [
                { controlId: other.id },
                { metadataJson: { findingId: finding.id } },
                { metadataJson: { testPlanId: 'plan-1' } },
            ]) {
                await expect(updateTask(tasksOnly, gap.id, patch)).rejects.toMatchObject(FORBIDDEN);
            }
            const row = await db.task.findUniqueOrThrow({ where: { id: gap.id } });
            expect(row.controlId).toBe(control.id);
            expect(row.metadataJson).toBeNull();
        });

        it('admits an edit that leaves the pointers as they are', async () => {
            const control = await makeControl();
            const gap = await createTask(owner, { title: 'Gap', type: 'CONTROL_GAP', controlId: control.id });
            const updated = await updateTask(tasksOnly, gap.id, {
                title: 'Gap, reworded', type: 'CONTROL_GAP', controlId: control.id,
            });
            expect(updated.title).toBe('Gap, reworded');
        });

        it('admits the same edit from somebody who may edit the control', async () => {
            const control = await makeControl();
            const task = await createTask(owner, { title: 'Look at it', type: 'TASK', controlId: control.id });
            const updated = await updateTask(owner, task.id, { type: 'CONTROL_GAP' });
            expect(updated.type).toBe('CONTROL_GAP');
        });
    });

    describe('linking a record to a reminder task', () => {
        it('refuses the policy a review reminder would mark reviewed', async () => {
            const policy = await db.policy.create({
                data: { tenantId: TENANT_ID, slug: `p-${TAG}`, title: 'A policy', status: 'PUBLISHED', reviewFrequencyDays: 90 },
            });
            const task = await createTask(owner, { title: 'Review', source: 'POLICY_REVIEW' });
            await expect(addTaskLink(tasksOnly, task.id, 'POLICY', policy.id)).rejects.toMatchObject(FORBIDDEN);
            expect(await db.taskLink.count({ where: { taskId: task.id } })).toBe(0);

            // An ordinary task only mentions it.
            const plain = await createTask(tasksOnly, { title: 'Read it' });
            await expect(addTaskLink(tasksOnly, plain.id, 'POLICY', policy.id)).resolves.toBeDefined();
        });

        it('refuses the evidence an expiry reminder would move forward', async () => {
            const evidence = await db.evidence.create({
                data: { tenantId: TENANT_ID, type: 'TEXT', title: 'A record', reviewCycle: 'QUARTERLY' },
            });
            const task = await createTask(owner, { title: 'Refresh', source: 'EVIDENCE_EXPIRY' });
            await expect(addTaskLink(tasksOnly, task.id, 'EVIDENCE', evidence.id)).rejects.toMatchObject(FORBIDDEN);
            expect(await db.taskLink.count({ where: { taskId: task.id } })).toBe(0);
        });
    });

    describe('completing a task somebody else pointed', () => {
        it('closes the finding for an assignee who holds the task keys alone', async () => {
            const [control, finding] = [await makeControl(), await makeFinding()];
            const task = await createTask(owner, {
                title: 'Remediate', type: 'AUDIT_FINDING', controlId: control.id, findingId: finding.id,
                assigneeUserId: tasksOnly.userId,
            });
            await setTaskStatus(tasksOnly, task.id, 'CLOSED', 'Fixed');
            expect(await findingStatus(finding.id)).toBe('CLOSED');
        });

        it('raises the gap of a failed test for a tester who may not edit controls, and its completion stamps the control', async () => {
            const control = await makeControl();
            const plan = await createTestPlan(owner, control.id, { name: 'A plan' });
            const run = await createTestRun(owner, plan.id);
            await completeTestRun(tasksOnly, run.id, { result: 'FAIL', notes: 'It failed' });

            const gap = await db.task.findFirstOrThrow({
                where: { tenantId: TENANT_ID, type: 'CONTROL_GAP', controlId: control.id },
            });
            await db.control.update({ where: { id: control.id }, data: { lastTested: null } });
            await setTaskStatus(tasksOnly, gap.id, 'CLOSED', 'Fixed');
            expect(await lastTested(control.id)).not.toBeNull();
        });
    });
});
