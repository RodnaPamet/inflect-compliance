/**
 * What each member hears about from the PM module (Islestone module A12e),
 * against a real database, as `app_user`:
 *
 *   - the table: the CHECKs, row-level security, the grants, the cascade with
 *     the membership, and nothing of it reachable from another workspace;
 *   - a member's own choices: the defaults filled, a change stored for the
 *     caller only and audited, a reset, the refusals, the workspace's ceiling;
 *   - the writer asks each person: a type somebody switched off rings the
 *     others and not them;
 *   - the emails at once (assigned, waiting on, mentioned, a review asked, an
 *     item returned): by default, one for
 *     everything one action assigned, never when the person chose daily or off
 *     or the workspace switched email off, and still when only the bell is off;
 *   - the daily digest: who gets one, what is in it, what is left out, once a
 *     day, whatever the page size.
 *
 * Islestone's `notification-preferences.test.ts` and `notification-digest.test.ts`,
 * same licensor.
 */
import { PrismaClient, type NotificationType, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';

// Skipped validation leaves these unset, so the suite names them.
jest.mock('@/env', () => {
    const actual = jest.requireActual('@/env');
    const set: Record<string, string> = { NOTIFICATIONS_TZ: 'Europe/Sofia', APP_URL: 'https://app.example' };
    return { ...actual, env: new Proxy(actual.env, { get: (target, key) => set[key as string] ?? Reflect.get(target, key) }) };
});

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { DB_AVAILABLE } from './db-helper';
import { bellKeys } from '@/app-layer/domain/pm/bell-key';
import { addDays, dayKey } from '@/app-layer/domain/pm/cycle';
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { mailWorkspaceDigests } from '@/app-layer/usecases/pm/notification-digest';
import { getMyPmNotificationPreferences, updateMyPmNotificationPreferences } from '@/app-layer/usecases/pm/notification-preferences';
import { createProject, setProjectArchived } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { assignWorkItem, createWorkItem, deleteWorkItem, setWorkItemState, setWorkItemWaitingOn } from '@/app-layer/usecases/pm/work-item';
import { bulkAssignWorkItems } from '@/app-layer/usecases/pm/work-item-bulk';
import { addComment, addWatcher } from '@/app-layer/usecases/pm/work-item-collab';
import { respondToReviewStep, sendWorkItemReview, setWorkItemReviewSteps, skipReviewStep } from '@/app-layer/usecases/pm/work-item-review';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { listWorkflowStates } from '@/app-layer/usecases/pm/workflow-state';
import { verifyAuditChain } from '@/lib/audit';
import { runInTenantContext } from '@/lib/db-context';
import { runPmNotificationDigest } from '@/lib/modules/pm/jobs';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { hashForLookup } from '@/lib/security/encryption';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-pref-a-${SUITE}`;
const B = `pm-pref-b-${SUITE}`;
const ORG = `pm-pref-org-${SUITE}`;
const users: Record<string, string> = {};
let orgId = '';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;
const address = (key: string) => `pm-pref-${key}-${SUITE}@example.com`;

function as(key: string, pmRole = 'MEMBER', inflectRole: Role = 'EDITOR', tenantId = A, held: string[] = ['PM']) {
    const moduleRoles = { PM: pmRole };
    return makeRequestContext(inflectRole, {
        tenantId,
        tenantSlug: tenantId,
        userId: users[key],
        heldModules: held as never,
        moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole(inflectRole), moduleRoles as never),
    });
}
const owner = () => as('owner', 'OWNER', 'OWNER');
const system = () => buildTenantSystemJobContext({ tenantId: A, job: 'pm-notification-digest' });

describeFn('the PM notification preferences', () => {
    let teamId = '';
    let projectId = '';
    let typeId = '';
    let typeName = '';

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = `${A},${B}`;
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        for (const id of [A, B]) await prisma.tenant.create({ data: { id, name: id, slug: id, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        const people: Array<[string, Role, string]> = [
            ['owner', 'OWNER', A], ['ana', 'EDITOR', A], ['boris', 'EDITOR', A], ['vera', 'READER', A], ['paused', 'EDITOR', A], ['roleless', 'EDITOR', A], ['leaver', 'EDITOR', A], ['bea', 'OWNER', B],
        ];
        for (const [key, role, tenantId] of people) {
            users[key] = (await prisma.user.create({ data: { email: address(key), emailHash: hashForLookup(address(key)), name: key[0]!.toUpperCase() + key.slice(1) } })).id;
            await prisma.tenantMembership.create({ data: { tenantId, userId: users[key]!, role } });
        }
        await prisma.tenantModuleRole.create({ data: { tenantId: A, userId: users.roleless!, module: 'PM', role: 'GUEST' } });
        teamId = (await createTeam(owner(), { name: 'Core' })).id;
        projectId = (await createProject(owner(), { teamId, name: 'Choices', keyPrefix: 'CHO' })).id;
        ({ id: typeId, name: typeName } = (await listWorkItemTypes(owner()))[0]!);
    });

    const clean = async () => {
        await prisma.pmNotificationPreference.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.notification.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.tenantNotificationSettings.deleteMany({ where: { tenantId: { in: [A, B] } } });
    };
    afterEach(clean);

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        const both = { in: [A, B] };
        await deleteAuditRowsForTenants(prisma, [A, B]);
        await prisma.tenant.updateMany({ where: { id: both }, data: { deletedAt: new Date() } });
        await prisma.workItem.updateMany({ where: { tenantId: both }, data: { assigneeId: null, waitingOnUserId: null } });
        await clean();
        await prisma.tenantModuleRole.deleteMany({ where: { tenantId: both } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: both } });
        await prisma.tenant.deleteMany({ where: { id: both } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, Object.values(users));
        await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
        await prisma.$disconnect();
    });

    const newItem = (title: string, extra: Record<string, unknown> = {}, ctx = owner()) => createWorkItem(ctx, { projectId, typeId, title, ...extra });
    /** Every email, as `who: subject`, in a stable order. */
    const mailed = async () => {
        const name = new Map(Object.keys(users).map((k) => [address(k), k]));
        const rows = await prisma.notificationOutbox.findMany({ where: { tenantId: A }, orderBy: { createdAt: 'asc' } });
        return rows.map((r) => `${name.get(r.toEmail)}: ${r.subject}`).sort();
    };
    const digestOf = async (key: string) => (await prisma.notificationOutbox.findMany({ where: { tenantId: A, type: 'PM_NOTIFICATION_DIGEST', toEmail: address(key) } }))[0] ?? null;

    describe('the table', () => {
        const row = (over: Record<string, unknown> = {}) => ({ tenantId: A, userId: users.ana!, type: 'PM_WORK_ITEM_DUE' as NotificationType, inApp: false, emailDelivery: 'DAILY' as const, ...over });

        it('refuses "at once" for a type that does not offer it, and a type that is not the module’s', async () => {
            await expect(prisma.pmNotificationPreference.create({ data: row({ type: 'PM_WORK_ITEM_WATCH_UPDATE', emailDelivery: 'IMMEDIATE' }) })).rejects.toThrow(/PmNotificationPreference_immediate_types/);
            await expect(prisma.pmNotificationPreference.create({ data: row({ type: 'TASK_ASSIGNED' }) })).rejects.toThrow(/PmNotificationPreference_module_types/);
            for (const type of ['PM_WORK_ITEM_REVIEW_COMPLETED', 'PM_WORK_ITEM_REVIEW_DUE'] as const) {
                await expect(prisma.pmNotificationPreference.create({ data: row({ type, emailDelivery: 'IMMEDIATE' }) })).rejects.toThrow(/PmNotificationPreference_immediate_types/);
            }
            for (const type of ['PM_WORK_ITEM_ASSIGNED', 'PM_WORK_ITEM_WAITING_ON', 'PM_WORK_ITEM_MENTIONED', 'PM_WORK_ITEM_REVIEW_REQUESTED', 'PM_WORK_ITEM_REVIEW_RETURNED'] as const) {
                await expect(prisma.pmNotificationPreference.create({ data: row({ type, emailDelivery: 'IMMEDIATE' }) })).resolves.toBeDefined();
            }
        });

        it('row-level security is forced, with the canonical policies and the RESTRICTIVE module policy; app_user holds every grant', async () => {
            const rows = await prisma.$queryRaw<Array<{ policyname: string; permissive: string }>>`
                SELECT policyname, permissive FROM pg_policies WHERE schemaname = 'pm' AND tablename = 'PmNotificationPreference'`;
            expect(rows.map((r) => r.policyname).sort()).toEqual(['module_visibility', 'superuser_bypass', 'tenant_isolation', 'tenant_isolation_insert']);
            expect(rows.find((r) => r.policyname === 'module_visibility')?.permissive).toBe('RESTRICTIVE');
            const [rls] = await prisma.$queryRaw<Array<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>>`
                SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'pm."PmNotificationPreference"'::regclass`;
            expect(rls).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
            const grants = await prisma.$queryRaw<Array<{ privilege_type: string }>>`
                SELECT privilege_type FROM information_schema.role_table_grants WHERE table_schema = 'pm' AND grantee = 'app_user' AND table_name = 'PmNotificationPreference'`;
            expect(grants.map((g) => g.privilege_type).sort()).toEqual(['DELETE', 'INSERT', 'SELECT', 'UPDATE']);
        });

        it('another workspace reads, changes and plants nothing of A’s; without PM nobody reads it; a removed member’s choices go', async () => {
            await prisma.pmNotificationPreference.create({ data: row() });
            const bea = as('bea', 'OWNER', 'OWNER', B);
            expect(await runInTenantContext(bea, (db) => db.pmNotificationPreference.count({ where: { tenantId: A } }))).toBe(0);
            expect((await runInTenantContext(bea, (db) => db.pmNotificationPreference.updateMany({ where: { tenantId: A }, data: { inApp: true } }))).count).toBe(0);
            expect((await runInTenantContext(bea, (db) => db.pmNotificationPreference.deleteMany({ where: { tenantId: A } }))).count).toBe(0);
            await expect(runInTenantContext(bea, (db) => db.pmNotificationPreference.create({ data: row({ type: 'PM_WORK_ITEM_ASSIGNED' }) }))).rejects.toThrow();
            expect(await runInTenantContext(as('ana'), (db) => db.pmNotificationPreference.count({}))).toBe(1);
            expect(await runInTenantContext(as('ana', 'MEMBER', 'EDITOR', A, []), (db) => db.pmNotificationPreference.count({}))).toBe(0);

            await prisma.pmNotificationPreference.create({ data: row({ userId: users.leaver }) });
            await prisma.tenantMembership.deleteMany({ where: { tenantId: A, userId: users.leaver } });
            expect(await prisma.pmNotificationPreference.count({ where: { userId: users.leaver } })).toBe(0);
        });
    });

    describe('a member’s own choices', () => {
        it('are the defaults until they change one, which is stored for them alone, audited, and reset', async () => {
            expect((await getMyPmNotificationPreferences(as('vera', 'VIEWER', 'READER'))).rows.every((r) => r.isDefault)).toBe(true);
            const after = await updateMyPmNotificationPreferences(as('ana'), [{ type: 'PM_WORK_ITEM_WATCH_UPDATE', inApp: false, email: 'OFF' }]);
            expect(after.rows.find((r) => r.type === 'PM_WORK_ITEM_WATCH_UPDATE')).toMatchObject({ inApp: false, email: 'OFF', isDefault: false });
            expect(await prisma.pmNotificationPreference.findMany({ where: { tenantId: A } })).toEqual([expect.objectContaining({ userId: users.ana, type: 'PM_WORK_ITEM_WATCH_UPDATE', inApp: false, emailDelivery: 'OFF' })]);
            const audit = () => prisma.auditLog.findMany({ where: { tenantId: A, action: 'PM_NOTIFICATION_PREFERENCES_UPDATED' } });
            expect((await audit()).map((a) => a.detailsJson)).toEqual([
                expect.objectContaining({ changedFields: ['PM_WORK_ITEM_WATCH_UPDATE'], before: { PM_WORK_ITEM_WATCH_UPDATE: { inApp: true, email: 'DAILY', isDefault: true } }, after: { PM_WORK_ITEM_WATCH_UPDATE: { inApp: false, email: 'OFF', isDefault: false } } }),
            ]);
            // The same choice again is no change, so no second entry.
            await updateMyPmNotificationPreferences(as('ana'), [{ type: 'PM_WORK_ITEM_WATCH_UPDATE', inApp: false, email: 'OFF' }]);
            expect(await audit()).toHaveLength(1);
            const reset = await updateMyPmNotificationPreferences(as('ana'), [{ type: 'PM_WORK_ITEM_WATCH_UPDATE', reset: true }]);
            expect(reset.rows.find((r) => r.type === 'PM_WORK_ITEM_WATCH_UPDATE')).toMatchObject({ isDefault: true, email: 'DAILY' });
            expect(await prisma.pmNotificationPreference.count({ where: { tenantId: A } })).toBe(0);
            expect((await verifyAuditChain(A)).valid).toBe(true);
        });

        it('are refused where the writers would not honour them, whole or not at all', async () => {
            const change = (...c: Parameters<typeof updateMyPmNotificationPreferences>[1]) => updateMyPmNotificationPreferences(as('ana'), c);
            const refused = (reason: string) => ({ status: 400, details: expect.objectContaining({ reason }) });
            await expect(change({ type: 'PM_WORK_ITEM_ASSIGNED', inApp: false, email: 'OFF' }, { type: 'PM_WORK_ITEM_DUE', inApp: true, email: 'IMMEDIATE' })).rejects.toMatchObject(refused('IMMEDIATE_NOT_OFFERED'));
            await expect(change({ type: 'PM_WORK_ITEM_WATCH_UPDATE', inApp: false, email: 'DAILY' })).rejects.toMatchObject(refused('DAILY_NEEDS_IN_APP'));
            await expect(change({ type: 'PM_WORK_ITEM_DUE', reset: true }, { type: 'PM_WORK_ITEM_DUE', inApp: true, email: 'OFF' })).rejects.toMatchObject(refused('DUPLICATE_TYPE'));
            expect(await prisma.pmNotificationPreference.count({ where: { tenantId: A } })).toBe(0);
        });

        it('are a person’s own: not an API key’s, not a guest’s, and not of a workspace without PM', async () => {
            const change = [{ type: 'PM_WORK_ITEM_DUE' as const, inApp: false, email: 'OFF' as const }];
            await expect(updateMyPmNotificationPreferences({ ...as('ana'), apiKeyId: 'key-1' }, change)).rejects.toMatchObject({ status: 403, details: expect.objectContaining({ reason: 'NOT_A_PERSON' }) });
            await expect(getMyPmNotificationPreferences(as('roleless', 'GUEST'))).rejects.toMatchObject({ status: 403 });
            await prisma.tenantModuleOptOut.create({ data: { tenantId: A, module: 'PM' } });
            await expect(getMyPmNotificationPreferences(as('ana'))).rejects.toMatchObject({ status: 404 });
            await prisma.tenantModuleOptOut.deleteMany({ where: { tenantId: A } });
        });

        it('are shown under the workspace’s ceiling', async () => {
            await prisma.tenantNotificationSettings.create({ data: { tenantId: A, defaultFromEmail: 'noreply@example.com', enabled: false, mutedInAppTypes: ['PM_WORK_ITEM_WATCH_UPDATE'] } });
            const { rows } = await getMyPmNotificationPreferences(as('ana'));
            expect(rows.find((r) => r.type === 'PM_WORK_ITEM_WATCH_UPDATE')).toMatchObject({ inApp: true, effectiveInApp: false, inAppCap: 'WORKSPACE_MUTED', effectiveEmail: 'OFF', emailCap: 'WORKSPACE_EMAIL_OFF' });
        });
    });

    describe('the bells and the emails at once', () => {
        const choose = (key: string, type: NotificationType, inApp: boolean, emailDelivery: 'OFF' | 'IMMEDIATE' | 'DAILY') => prisma.pmNotificationPreference.create({ data: { tenantId: A, userId: users[key]!, type, inApp, emailDelivery } });
        const rung = async () => (await prisma.notification.findMany({ where: { tenantId: A }, select: { userId: true } })).map((r) => Object.keys(users).find((k) => users[k] === r.userId)).sort();

        it('a type one watcher switched off rings the other', async () => {
            const item = await newItem('Watched');
            for (const who of ['ana', 'boris']) await addWatcher(owner(), item.id, users[who]!);
            await choose('boris', 'PM_WORK_ITEM_WATCH_UPDATE', false, 'OFF');
            await addComment(owner(), item.id, { body: 'Look' });
            expect(await rung()).toEqual(['ana']);
            expect(await mailed()).toEqual([]);
        });

        it('an assignment, "waiting on" and a mention are emailed by default, with who did it and a link, never the text', async () => {
            const item = await newItem('Ship it', { assigneeId: users.ana, waitingOnUserId: users.boris });
            await addComment(owner(), item.id, { body: `The secret plan <@${users.vera}>` });
            const label = `[${item.key}] Ship it`;
            const rows = await prisma.notificationOutbox.findMany({ where: { tenantId: A } });
            const to = (key: string) => rows.filter((r) => r.toEmail === address(key));
            expect([to('ana'), to('boris'), to('vera')].map((r) => r.map((x) => x.type))).toEqual([['PM_WORK_ITEM_ASSIGNED'], ['PM_WORK_ITEM_WAITING_ON'], ['PM_WORK_ITEM_MENTIONED']]);
            expect(to('ana')[0]!.bodyText).toContain('Owner assigned you a work item:');
            expect(to('ana')[0]!.bodyText).toContain(label);
            expect(to('ana')[0]!.bodyText).toContain(`https://app.example/t/${A}/pm/work-items/${item.key}`);
            expect(to('boris')[0]!.bodyText).toContain('Owner marked a work item as waiting on you:');
            expect(to('vera')[0]!.bodyText).toContain('Owner mentioned you in a comment on a work item:');
            expect(rows.map((r) => `${r.subject}${r.bodyText}${r.bodyHtml}`).join()).not.toContain('secret');
            expect(rows.every((r) => r.sourceModules.join() === 'PM')).toBe(true);
        });

        it('not to a person who chose daily or off, nor from a workspace with email off, but still to one who only silenced the bell', async () => {
            await choose('ana', 'PM_WORK_ITEM_ASSIGNED', true, 'DAILY');
            await choose('boris', 'PM_WORK_ITEM_WAITING_ON', false, 'IMMEDIATE');
            await newItem('First', { assigneeId: users.ana, waitingOnUserId: users.boris });
            expect(await rung()).toEqual(['ana']);
            expect((await mailed()).map((m) => m.split(':')[0])).toEqual(['boris']);
            await clean();
            await prisma.tenantNotificationSettings.create({ data: { tenantId: A, defaultFromEmail: 'noreply@example.com', enabled: false } });
            await newItem('Second', { assigneeId: users.ana, waitingOnUserId: users.boris });
            expect(await rung()).toEqual(['ana', 'boris']);
            expect(await mailed()).toEqual([]);
        });

        it('one email for everything one action assigned, one a day for an item assigned away and back, none to oneself', async () => {
            const [a, b] = [await newItem('One'), await newItem('Two')];
            await bulkAssignWorkItems(owner(), { workItemIds: [a.id, b.id], assigneeId: users.ana! });
            expect(await mailed()).toEqual(['ana: 2 work items assigned to you']);
            const text = (await prisma.notificationOutbox.findFirst({ where: { tenantId: A } }))!.bodyText;
            expect(text).toContain(`[${a.key}] One`);
            expect(text).toContain(`[${b.key}] Two`);
            await clean();
            const c = await newItem('Three', { assigneeId: users.owner, waitingOnUserId: users.owner });
            await assignWorkItem(owner(), c.id, { assigneeId: users.ana! });
            await assignWorkItem(owner(), c.id, { assigneeId: null });
            await assignWorkItem(owner(), c.id, { assigneeId: users.ana! });
            await setWorkItemWaitingOn(as('boris'), c.id, { userId: users.boris! });
            expect((await mailed()).map((m) => m.split(':')[0])).toEqual(['ana']);
        });

        it('a review asked of a person and an item returned are emailed by default, never the response’s text; a completed round is not', async () => {
            const step = { name: 'Legal', mode: 'ALL' as const, dueInWorkingDays: 2, memberIds: [users.ana!, users.vera!], recipientListIds: [] };
            const item = await newItem('Contract', { assigneeId: users.boris });
            const planned = await setWorkItemReviewSteps(owner(), item.id, { steps: [step] });
            await clean();
            await choose('vera', 'PM_WORK_ITEM_REVIEW_REQUESTED', true, 'DAILY');
            const sent = await sendWorkItemReview(owner(), item.id, planned.rounds[0]!.version);
            expect(await rung()).toEqual(['ana', 'vera']);
            expect(await mailed()).toEqual([`ana: Your review is requested: [${item.key}] Contract (${typeName})`]);
            await respondToReviewStep(as('ana'), item.id, sent.rounds[0]!.steps[0]!.id, { outcome: 'RETURNED', text: 'The secret clause' });
            const rows = await prisma.notificationOutbox.findMany({ where: { tenantId: A, type: 'PM_WORK_ITEM_REVIEW_RETURNED' } });
            expect(rows.map((r) => r.toEmail).sort()).toEqual([address('boris'), address('owner')]);
            expect(rows[0]!.bodyText).toContain('Ana returned a work item at the review step "Legal":');
            expect(rows[0]!.bodyText).toContain(`https://app.example/t/${A}/pm/work-items/${item.key}`);
            expect(rows.map((r) => `${r.subject}${r.bodyText}${r.bodyHtml}`).join()).not.toContain('secret');

            // The next round, whose only step nobody has to answer any more, completes in the bell only.
            await clean();
            const again = await sendWorkItemReview(owner(), item.id);
            await prisma.notificationOutbox.deleteMany({ where: { tenantId: A } });
            await skipReviewStep(as('boris'), item.id, again.rounds[0]!.steps[0]!.id);
            expect(await prisma.notification.count({ where: { tenantId: A, type: 'PM_WORK_ITEM_REVIEW_COMPLETED' } })).toBe(1);
            expect(await mailed()).toEqual([]);
        });

        it('an API key’s assignment names nobody', async () => {
            await newItem('By key', { assigneeId: users.ana }, { ...owner(), apiKeyId: 'key-1', apiKeyModuleLimits: { PM: { projectIds: null } } } as never);
            expect((await prisma.notificationOutbox.findFirst({ where: { tenantId: A } }))!.bodyText).toContain('You were assigned a work item:');
        });
    });

    describe('the daily digest', () => {
        /** 08:10 in Sofia, far from the real day, so making an item rings nothing at once. */
        const MORNING = new Date('2031-03-10T06:10:00Z');
        const on = (days: number) => dayKey(addDays(new Date('2031-03-10T00:00:00Z'), days));
        const HOUR = 3_600_000;
        const bell = (key: string, type: NotificationType, itemId: string, message: string, over: Record<string, unknown> = {}) => {
            const day = String(over.day ?? 'd');
            const dedupeKey = type === 'PM_WORK_ITEM_REVIEW_DUE' ? bellKeys.reviewDue(A, 'TODAY', itemId, `step-${message}`, users[key]!) : type.startsWith('PM_INTAKE') ? bellKeys.intakeReceived(A, itemId, `${users[key]}-${message}`) : bellKeys.watched(A, itemId, users[key]!, 'commented', `${message}-${day}`);
            return prisma.notification.create({
                data: { tenantId: A, userId: users[key]!, type, title: 'Watched work item updated', message, sourceModule: 'PM', dedupeKey, createdAt: new Date(MORNING.getTime() - HOUR), ...over },
            });
        };
        const quiet = () => prisma.notificationOutbox.deleteMany({ where: { tenantId: A, type: { not: 'PM_NOTIFICATION_DIGEST' } } });
        let ids: Record<string, { id: string; key: string }> = {};
        let shelved = '';
        // A prefix is never given twice in a workspace, so each test's project counts on.
        let shelf = 0;

        beforeEach(async () => {
            ids = {};
            const done = (await listWorkflowStates(owner(), teamId)).find((s) => s.category === 'DONE')!;
            shelved = (await createProject(owner(), { teamId, name: `Shelved ${++shelf}`, keyPrefix: `SH${shelf}` })).id;
            const make = async (title: string, extra: Record<string, unknown>) => {
                const item = await newItem(title, extra);
                ids[title] = { id: item.id, key: item.key };
            };
            await make('Overdue', { assigneeId: users.ana, dueDate: on(-2) });
            await make('Today', { assigneeId: users.ana, dueDate: on(0) });
            await make('In a week', { assigneeId: users.ana, dueDate: on(7) });
            await make('In a month', { assigneeId: users.ana, dueDate: on(30) });
            await make('Waits on Ana', { assigneeId: users.boris, waitingOnUserId: users.ana, dueDate: on(1) });
            await make('Closed', { assigneeId: users.ana, dueDate: on(0) });
            await setWorkItemState(owner(), ids.Closed!.id, { stateId: done.id });
            await make('Deleted', { assigneeId: users.ana, dueDate: on(0) });
            await deleteWorkItem(owner(), ids.Deleted!.id);
            await make('On the shelf', { projectId: shelved, assigneeId: users.ana, dueDate: on(0) });
            await setProjectArchived(owner(), shelved, true);
            await prisma.notification.deleteMany({ where: { tenantId: A } });
            await quiet();
        });

        afterEach(async () => {
            await prisma.workItem.updateMany({ where: { tenantId: A }, data: { dueDate: null } });
        });

        it('lists a person’s items due and the day’s unread bells of their daily types, each asked again, and nothing else', async () => {
            const today = ids.Today!.id;
            await bell('ana', 'PM_WORK_ITEM_WATCH_UPDATE', today, 'Fresh');
            await bell('ana', 'PM_WORK_ITEM_WATCH_UPDATE', today, 'Read', { read: true });
            await bell('ana', 'PM_WORK_ITEM_WATCH_UPDATE', today, 'Done', { archivedAt: MORNING });
            await bell('ana', 'PM_WORK_ITEM_WATCH_UPDATE', today, 'Old', { createdAt: new Date(MORNING.getTime() - 30 * HOUR) });
            await bell('ana', 'PM_WORK_ITEM_WATCH_UPDATE', ids.Deleted!.id, 'About a deleted item');
            await bell('ana', 'PM_WORK_ITEM_WATCH_UPDATE', ids['On the shelf']!.id, 'About a shelved item');
            await bell('ana', 'PM_WORK_ITEM_REVIEW_DUE', today, 'A review due');
            await bell('ana', 'PM_WORK_ITEM_REVIEW_DUE', ids.Deleted!.id, 'A review of a deleted item');
            await bell('ana', 'PM_WORK_ITEM_REVIEW_COMPLETED', today, 'A completed review');
            await bell('ana', 'PM_WORK_ITEM_ASSIGNED', today, 'At once already');
            await bell('ana', 'PM_WORK_ITEM_DUE', today, 'Due bell');
            await bell('ana', 'PM_WORK_ITEM_WATCH_UPDATE', today, 'Another module', { sourceModule: null });
            await prisma.pmNotificationPreference.createMany({
                data: [
                    { tenantId: A, userId: users.ana!, type: 'PM_INTAKE_REQUEST_RECEIVED', inApp: true, emailDelivery: 'DAILY' },
                    { tenantId: A, userId: users.vera!, type: 'PM_INTAKE_REQUEST_RECEIVED', inApp: true, emailDelivery: 'DAILY' },
                ],
            });
            await bell('ana', 'PM_INTAKE_REQUEST_RECEIVED', 'req-1', 'A request for Ana');
            await bell('vera', 'PM_INTAKE_REQUEST_RECEIVED', 'req-1', 'A request for Vera');

            await mailWorkspaceDigests(await system(), MORNING);
            const digest = (await digestOf('ana'))!;
            expect(digest.subject).toBe('Your daily digest: 4 work items due, 3 notifications');
            for (const said of [
                `[${ids.Overdue!.key}] Overdue, due Mar 8, 2031`,
                `[${ids.Today!.key}] Today, due Mar 10, 2031 https://app.example/t/${A}/pm/work-items/${ids.Today!.key}`,
                `[${ids['In a week']!.key}] In a week`,
                `[${ids['Waits on Ana']!.key}] Waits on Ana, due Mar 11, 2031 (waiting on you)`,
                'Fresh',
                'A review due',
                'A request for Ana',
            ]) {
                expect(digest.bodyText).toContain(said);
            }
            for (const left of ['In a month', 'Closed', 'Deleted', 'On the shelf', 'Read', 'Done', 'Old', 'deleted item', 'shelved item', 'A completed review', 'At once already', 'Due bell', 'Another module']) {
                expect(digest.bodyText).not.toContain(left);
            }
            // A Viewer does not read intake, so their only daily bell is left out and there is nothing to send.
            expect(await digestOf('vera')).toBeNull();
        });

        it('goes once a day to each member with something to read, whatever the page size, and to nobody else', async () => {
            for (const key of ['paused', 'roleless']) {
                const item = await newItem(`Of ${key}`, { dueDate: on(0) });
                await prisma.workItem.update({ where: { id: item.id }, data: { assigneeId: users[key] } });
            }
            await prisma.tenantMembership.updateMany({ where: { tenantId: A, userId: users.paused }, data: { status: 'DEACTIVATED' } });
            const members = await prisma.tenantMembership.count({ where: { tenantId: A, status: 'ACTIVE' } });
            expect(await mailWorkspaceDigests(await system(), MORNING, 1)).toEqual({ members, digests: 2 });
            expect((await mailed()).map((m) => m.split(':')[0])).toEqual(['ana', 'boris']);
            expect(await mailWorkspaceDigests(await system(), new Date(MORNING.getTime() + HOUR))).toEqual({ members, digests: 0 });
            await prisma.tenantMembership.updateMany({ where: { tenantId: A, userId: users.paused }, data: { status: 'ACTIVE' } });
        });

        it('leaves out what a person chose not to get, and sends nothing from a workspace with email off', async () => {
            await prisma.pmNotificationPreference.create({ data: { tenantId: A, userId: users.boris!, type: 'PM_WORK_ITEM_DUE', inApp: true, emailDelivery: 'OFF' } });
            await prisma.pmNotificationPreference.create({ data: { tenantId: A, userId: users.ana!, type: 'PM_WORK_ITEM_DUE', inApp: false, emailDelivery: 'DAILY' } });
            await mailWorkspaceDigests(await system(), MORNING);
            // Due dates are read from the items, so they reach a person whose bell is off.
            expect((await mailed()).map((m) => m.split(':')[0])).toEqual(['ana']);
            await prisma.notificationOutbox.deleteMany({ where: { tenantId: A } });
            await prisma.tenantNotificationSettings.create({ data: { tenantId: A, defaultFromEmail: 'noreply@example.com', enabled: false } });
            expect(await mailWorkspaceDigests(await system(), MORNING)).toEqual({ members: 0, digests: 0 });
            expect(await runPmNotificationDigest({ tenantId: A })).toEqual({ members: 0, digests: 0 });
        });
    });
});
