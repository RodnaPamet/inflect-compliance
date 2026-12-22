/**
 * Integration — a rule acts as the person who last decided WHAT it does.
 *
 * Its author, until somebody else changes the trigger, the conditions, the
 * action or the action's settings, or turns the rule on. From then on it acts
 * as that person, with their authority judged when it fires. A rename, a
 * priority change, a pause, or sending the same values back decides nothing.
 *
 * Through the real usecases and the real dispatcher against a real database;
 * the task's assigned reviewer is the gate that tells one person from another.
 */
import { PrismaClient, Role, MembershipStatus } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'crypto';
import { DB_URL, DB_AVAILABLE } from './db-helper';
import { hashForLookup } from '@/lib/security/encryption';
import { makeRequestContext } from '../helpers/make-context';
import {
    createAutomationRule,
    getAutomationRule,
    toggleAutomationRule,
    updateAutomationRule,
} from '@/app-layer/usecases/automation-rules';
import { runAutomationEventDispatch } from '@/app-layer/jobs/automation-event-dispatch';
import { toDispatchPayload } from '@/app-layer/automation';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';

const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: DB_URL }), transactionOptions: TENANT_TX_OPTIONS });
const describeFn = DB_AVAILABLE ? describe : describe.skip;

const TAG = `aap-${randomUUID().slice(0, 8)}`;
const TENANT = `t-${TAG}`;

let authorId: string;
let editorId: string;
let authorCtx: ReturnType<typeof makeRequestContext>;
let editorCtx: ReturnType<typeof makeRequestContext>;
let seq = 0;

async function makeMember(label: string, role: Role): Promise<string> {
    const email = `${TAG}-${label}@example.test`;
    const u = await db.user.create({ data: { email, emailHash: hashForLookup(email) } });
    await db.tenantMembership.create({
        data: { tenantId: TENANT, userId: u.id, role, status: MembershipStatus.ACTIVE },
    });
    return u.id;
}

/** An ENABLED CREATE_TASK rule written by the author. */
const authored = (name: string) =>
    createAutomationRule(authorCtx, {
        name: `${TAG} ${name}`,
        triggerEvent: 'RISK_CREATED',
        triggerFilter: { logic: 'AND', conditions: [{ field: 'severity', operator: 'eq', value: 'HIGH' }] },
        actionType: 'CREATE_TASK',
        actionConfig: { title: `Look at ${name}` },
        status: 'ENABLED',
    });

/** Who the rule acts as: the owner of the task its next firing creates. */
async function actsAs(ruleId: string): Promise<string | null> {
    const entityId = `risk-${TAG}-${++seq}`;
    await runAutomationEventDispatch(
        toDispatchPayload({
            event: 'RISK_CREATED',
            tenantId: TENANT,
            entityType: 'Risk',
            entityId,
            actorUserId: null,
            emittedAt: new Date(),
            stableKey: entityId,
            data: { title: 'Exposed bucket', severity: 'HIGH' },
        } as unknown as Parameters<typeof toDispatchPayload>[0]),
    );
    const task = await db.task.findFirst({
        where: {
            tenantId: TENANT,
            metadataJson: { path: ['automationDedupeKey'], equals: `auto:${ruleId}:${entityId}` },
        },
    });
    return task?.createdByUserId ?? null;
}

const stored = (id: string) => db.automationRule.findUniqueOrThrow({ where: { id } });

describeFn('a rule acts as whoever last decided what it does', () => {
    beforeAll(async () => {
        await db.tenant.create({ data: { id: TENANT, name: `t ${TAG}`, slug: TENANT } });
        authorId = await makeMember('author', Role.ADMIN);
        editorId = await makeMember('editor', Role.ADMIN);
        authorCtx = makeRequestContext('ADMIN', { tenantId: TENANT, tenantSlug: TENANT, userId: authorId });
        editorCtx = makeRequestContext('ADMIN', { tenantId: TENANT, tenantSlug: TENANT, userId: editorId });
    });

    afterAll(async () => {
        try {
            await deleteAuditRowsForTenants(db, TENANT);
            await db.automationExecution.deleteMany({ where: { tenantId: TENANT } });
            await db.automationRule.deleteMany({ where: { tenantId: TENANT } });
            await db.task.deleteMany({ where: { tenantId: TENANT } });
            await db.tenantMembership.deleteMany({ where: { tenantId: TENANT } });
            await db.user.deleteMany({ where: { id: { in: [authorId, editorId] } } });
            await db.tenant.delete({ where: { id: TENANT } });
        } catch {
            /* best effort */
        }
        await db.$disconnect();
    });

    test('its author, until somebody decides otherwise; authorship itself never moves', async () => {
        const rule = await authored('plain');
        expect(await actsAs(rule.id)).toBe(authorId);
        await updateAutomationRule(editorCtx, rule.id, { actionConfig: { title: 'Changed' } });
        expect(await actsAs(rule.id)).toBe(editorId);
        expect((await stored(rule.id)).createdByUserId).toBe(authorId);
        // The author deciding again takes it back.
        await updateAutomationRule(authorCtx, rule.id, { actionConfig: { title: 'Changed again' } });
        expect(await actsAs(rule.id)).toBe(authorId);
    });

    test.each([
        ['the conditions', { triggerFilter: null }],
        ['the action settings', { actionConfig: { title: 'Another title' } }],
    ])('changing %s makes the editor the acting person', async (label, change) => {
        const rule = await authored(`edit ${label}`);
        await updateAutomationRule(editorCtx, rule.id, change as never);
        expect(await actsAs(rule.id)).toBe(editorId);
    });

    test('changing the trigger or the action makes the editor the acting person', async () => {
        const retriggered = await authored('retriggered');
        await updateAutomationRule(editorCtx, retriggered.id, { triggerEvent: 'TASK_STATUS_CHANGED' });
        expect((await stored(retriggered.id)).decidedByUserId).toBe(editorId);

        const retyped = await authored('retyped');
        await updateAutomationRule(editorCtx, retyped.id, {
            actionType: 'UPDATE_STATUS',
            actionConfig: { entityType: 'Task', field: 'status', toStatus: 'CLOSED' },
        });
        expect((await stored(retyped.id)).decidedByUserId).toBe(editorId);
    });

    test('a rename, a priority change, a pause and an unchanged save keep the acting person', async () => {
        const rule = await authored('kept');
        await updateAutomationRule(editorCtx, rule.id, {
            name: `${TAG} kept, renamed`,
            description: 'Clearer words',
            priority: 7,
        });
        const same = await getAutomationRule(editorCtx, rule.id);
        // The whole form sent back as it was read.
        await updateAutomationRule(editorCtx, rule.id, {
            triggerEvent: same.triggerEvent,
            triggerFilter: same.triggerFilterJson as never,
            actionType: same.actionType,
            actionConfig: same.actionConfigJson as never,
            scheduleConfig: null,
            status: 'ENABLED',
        });
        expect(await actsAs(rule.id)).toBe(authorId);
        await toggleAutomationRule(editorCtx, rule.id, 'DISABLED');
        expect((await stored(rule.id)).decidedByUserId).toBeNull();
    });

    test('whoever turns a rule on is the acting person, by either route', async () => {
        const toggled = await authored('toggled');
        await toggleAutomationRule(authorCtx, toggled.id, 'DISABLED');
        await toggleAutomationRule(editorCtx, toggled.id, 'ENABLED');
        expect(await actsAs(toggled.id)).toBe(editorId);

        const updated = await authored('status by update');
        await updateAutomationRule(authorCtx, updated.id, { status: 'DISABLED' });
        await updateAutomationRule(editorCtx, updated.id, { status: 'ENABLED' });
        expect(await actsAs(updated.id)).toBe(editorId);
    });

    test("an edited rule cannot give its author's sign-off", async () => {
        // The author is the task's reviewer; only they may complete it.
        const rule = await createAutomationRule(authorCtx, {
            name: `${TAG} sign-off`,
            triggerEvent: 'RISK_CREATED',
            actionType: 'UPDATE_STATUS',
            actionConfig: { entityType: 'Task', field: 'status', toStatus: 'TRIAGED' },
            status: 'ENABLED',
        });
        await updateAutomationRule(editorCtx, rule.id, {
            actionConfig: { entityType: 'Task', field: 'status', toStatus: 'CLOSED' },
        });
        const task = await db.task.create({
            data: {
                tenantId: TENANT,
                key: `TSK-${900 + seq}`,
                title: 'Reviewed work',
                type: 'IMPROVEMENT',
                status: 'IN_REVIEW',
                createdByUserId: editorId,
                reviewerUserId: authorId,
            },
        });
        await runAutomationEventDispatch(
            toDispatchPayload({
                event: 'RISK_CREATED',
                tenantId: TENANT,
                entityType: 'Task',
                entityId: task.id,
                actorUserId: editorId,
                emittedAt: new Date(),
                stableKey: `signoff-${TAG}`,
                data: {},
            } as unknown as Parameters<typeof toDispatchPayload>[0]),
        );
        const execution = await db.automationExecution.findFirstOrThrow({ where: { ruleId: rule.id } });
        expect(execution.status).toBe('FAILED');
        expect(execution.errorMessage).toContain('reviewer');
        expect((await db.task.findUniqueOrThrow({ where: { id: task.id } })).status).toBe('IN_REVIEW');
    });

    test('an acting person who loses their authority stops the rule', async () => {
        const rule = await authored('demoted');
        await updateAutomationRule(editorCtx, rule.id, { actionConfig: { title: 'By the editor' } });
        await db.tenantMembership.update({
            where: { tenantId_userId: { tenantId: TENANT, userId: editorId } },
            data: { role: Role.READER },
        });
        try {
            expect(await actsAs(rule.id)).toBeNull();
        } finally {
            await db.tenantMembership.update({
                where: { tenantId_userId: { tenantId: TENANT, userId: editorId } },
                data: { role: Role.ADMIN },
            });
        }
    });
});
