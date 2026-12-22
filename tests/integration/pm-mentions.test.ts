/**
 * Mentions in the PM module (Islestone module A12d), against a real database,
 * as `app_user`:
 *
 *   - what the migration declares: one row per source and person, the
 *     cascades, forced row-level security with the module policy, the grants;
 *   - a comment records only ACTIVE members whose role sees the projects (a
 *     Viewer and the author included; a GUEST, a deactivated member, another
 *     workspace's person, an unknown id and an agent's token are dropped
 *     silently), has the newly mentioned watch the item, and rings them and
 *     never the author, whose watchers' bell for that comment skips them;
 *   - neither a bell nor an audit entry carries the text;
 *   - an edit rings only the people it adds and removes the rows of those it
 *     drops; a deleted comment and a removed member take their rows;
 *   - a description edit and a person's own create record the description's
 *     people; an accepted request, a template's item, a repeat's copy, an API
 *     key, an agent and a job record nobody (Islestone's decision 129);
 *   - a type the workspace switched off is recorded and watched, not rung;
 *   - another workspace reads, changes and plants none of it.
 *
 * Islestone's `tests/integration/mentions.test.ts` (its owner decisions 127
 * to 131), same licensor, without the emails (A12e).
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { addDays, dayKey } from '@/app-layer/domain/pm/cycle';
import type { RequestContext } from '@/app-layer/types';
import { cycleToday } from '@/app-layer/usecases/pm/cycle';
import { createIntakeForm } from '@/app-layer/usecases/pm/intake-form';
import { acceptIntakeRequest, sendIntakeRequest } from '@/app-layer/usecases/pm/intake-request';
import { setProjectIntake } from '@/app-layer/usecases/pm/intake-settings';
import { planMentionChange } from '@/app-layer/usecases/pm/mention';
import { createProject } from '@/app-layer/usecases/pm/project';
import { setWorkItemRecurrence } from '@/app-layer/usecases/pm/recurrence';
import { runWorkspaceRecurrences } from '@/app-layer/usecases/pm/recurrence-run';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem, getWorkItem, updateWorkItem } from '@/app-layer/usecases/pm/work-item';
import { markWorkItemAnswer } from '@/app-layer/usecases/pm/work-item-answer';
import { addComment, deleteComment, editComment, listComments, listWatchers } from '@/app-layer/usecases/pm/work-item-collab';
import { createWorkItemTemplate } from '@/app-layer/usecases/pm/work-item-template';
import { addQuestionType, listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { removeTenantMember } from '@/app-layer/usecases/tenant-admin';
import { verifyAuditChain } from '@/lib/audit';
import { runInTenantContext } from '@/lib/db-context';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { itemTextPlainText, type ItemTextDocument } from '@/lib/pm/item-text';
import { hashForLookup } from '@/lib/security/encryption';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-ment-a-${SUITE}`;
const B = `pm-ment-b-${SUITE}`;
const ORG = `pm-ment-org-${SUITE}`;
const users: Record<string, string> = {};
const memberships: Record<string, string> = {};
let orgId = '';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;
const SECRET = 'the launch codes are 0000';

function as(key: string, pmRole = 'MEMBER', inflectRole: Role = 'EDITOR', tenantId = A, heldModules: GrantedModuleId[] = ['PM']): RequestContext {
    const moduleRoles = { PM: pmRole };
    return makeRequestContext(inflectRole, {
        tenantId,
        tenantSlug: tenantId,
        userId: users[key],
        heldModules,
        moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole(inflectRole), moduleRoles as never),
    });
}
const owner = () => as('olive', 'OWNER', 'OWNER');
const at = (key: string) => `<@${users[key]}>`;
const ids = (...keys: string[]) => keys.map((k) => users[k]!).sort();
const textOf = (doc: unknown) => (doc ? itemTextPlainText(doc as ItemTextDocument) : '');

describe('what an edit changes', () => {
    it('adds the admitted people not recorded before, removes those the text dropped, keeps the rest', () => {
        expect(planMentionChange(['a', 'b'], ['b', 'c', 'x'], new Set(['c']))).toEqual({ add: ['c'], remove: ['a'] });
        // A recorded person who may no longer be mentioned stays while their mention does.
        expect(planMentionChange(['a'], ['a'], new Set())).toEqual({ add: [], remove: [] });
        expect(planMentionChange([], [], new Set())).toEqual({ add: [], remove: [] });
    });
});

describeFn('mentions', () => {
    let projectId = '';
    let typeId = '';
    let questionTypeId = '';

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = `${A},${B}`;
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        for (const id of [A, B]) await prisma.tenant.create({ data: { id, name: id, slug: id, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        const people: Array<[string, string, Role]> = [
            ['olive', A, 'OWNER'],
            ['max', A, 'EDITOR'],
            ['mia', A, 'EDITOR'],
            ['vic', A, 'READER'],
            ['gus', A, 'EDITOR'],
            ['ina', A, 'EDITOR'],
            ['gone', A, 'EDITOR'],
            ['bea', B, 'OWNER'],
        ];
        for (const [key, tenantId, role] of people) {
            const email = `pm-ment-${key}-${SUITE}@example.com`;
            // Mia gave no name.
            const name = key === 'mia' ? null : key[0]!.toUpperCase() + key.slice(1);
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name } })).id;
            memberships[key] = (await prisma.tenantMembership.create({ data: { tenantId, userId: users[key]!, role, status: key === 'ina' ? 'DEACTIVATED' : 'ACTIVE' } })).id;
        }
        await prisma.tenantModuleRole.create({ data: { tenantId: A, userId: users.gus!, module: 'PM', role: 'GUEST' } });
        const team = await createTeam(owner(), { name: 'Core' });
        projectId = (await createProject(owner(), { teamId: team.id, name: 'Support', keyPrefix: 'MEN' })).id;
        typeId = (await listWorkItemTypes(owner()))[0]!.id;
        questionTypeId = (await addQuestionType(owner())).id;
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        await deleteAuditRowsForTenants(prisma, [A, B]);
        await prisma.tenant.updateMany({ where: { id: { in: [A, B] } }, data: { deletedAt: new Date() } });
        await prisma.workItem.updateMany({ where: { tenantId: { in: [A, B] } }, data: { assigneeId: null, waitingOnUserId: null, answerCommentId: null } });
        await prisma.notification.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.tenant.deleteMany({ where: { id: { in: [A, B] } } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, Object.values(users));
        await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
        await prisma.$disconnect();
    });

    const newItem = (title: string, extra: Record<string, unknown> = {}, ctx = owner()) => createWorkItem(ctx, { projectId, typeId, title, ...extra });
    /** Whom a source mentions: a comment, the description (null), or any of an item's sources (undefined). */
    const recorded = async (workItemId: string, commentId?: string | null) =>
        (await prisma.mention.findMany({ where: { tenantId: A, workItemId, commentId }, select: { mentionedUserId: true } })).map((r) => r.mentionedUserId).sort();
    /** An item's bells, as `who: TYPE message`. */
    const rung = async (key: string) => {
        const name = new Map(Object.entries(users).map(([k, id]) => [id, k]));
        const rows = await prisma.notification.findMany({ where: { tenantId: A, linkUrl: `/t/${A}/pm/work-items/${key}` } });
        return rows.map((r) => `${name.get(r.userId)}: ${r.type} ${r.message}`).sort();
    };
    const audits = (entityId: string, action: string) => prisma.auditLog.findMany({ where: { tenantId: A, entityId, action } });

    describe('what the migration declares', () => {
        it('one row per source and person, and the cascades', async () => {
            const indexes = await prisma.$queryRaw<Array<{ indexname: string; indexdef: string }>>`
                SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'pm' AND tablename = 'Mention' AND indexname LIKE 'Mention_one_%' ORDER BY indexname`;
            expect(indexes.map((i) => [i.indexname, /UNIQUE/.test(i.indexdef), i.indexdef.split(' WHERE ')[1]])).toEqual([
                ['Mention_one_per_comment_person', true, '("commentId" IS NOT NULL)'],
                ['Mention_one_per_description_person', true, '("commentId" IS NULL)'],
                // A page's body (A26a).
                ['Mention_one_per_page_person', true, '(("pageId" IS NOT NULL) AND ("commentId" IS NULL))'],
            ]);
            const keys = await prisma.$queryRaw<Array<{ conname: string; confdeltype: string }>>`
                SELECT conname, confdeltype::text FROM pg_constraint WHERE conrelid = 'pm."Mention"'::regclass AND contype = 'f' ORDER BY conname`;
            // The workspace, the item, its comment, the person, the page (A26a) and its comment (A26b).
            expect(keys).toHaveLength(6);
            expect(keys.every((k) => k.confdeltype === 'c')).toBe(true);
            const { id } = await newItem('Unique');
            const row = { tenantId: A, workItemId: id, commentId: null, mentionedUserId: users.vic!, mentionedById: users.olive! };
            await prisma.mention.create({ data: row });
            await expect(prisma.mention.create({ data: row })).rejects.toThrow(/Unique constraint/);
        });

        it('row-level security is forced, with the canonical policies and the RESTRICTIVE module policy; app_user holds every grant', async () => {
            const rows = await prisma.$queryRaw<Array<{ policyname: string; permissive: string }>>`
                SELECT policyname, permissive FROM pg_policies WHERE schemaname = 'pm' AND tablename = 'Mention'`;
            expect(rows.map((r) => r.policyname).sort()).toEqual(['module_visibility', 'superuser_bypass', 'tenant_isolation', 'tenant_isolation_insert']);
            expect(rows.find((r) => r.policyname === 'module_visibility')?.permissive).toBe('RESTRICTIVE');
            const [rls] = await prisma.$queryRaw<Array<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>>`
                SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'pm."Mention"'::regclass`;
            expect(rls).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
            const grants = await prisma.$queryRaw<Array<{ privilege_type: string }>>`
                SELECT privilege_type FROM information_schema.role_table_grants WHERE table_schema = 'pm' AND grantee = 'app_user' AND table_name = 'Mention'`;
            expect(grants.map((g) => g.privilege_type).sort()).toEqual(['DELETE', 'INSERT', 'SELECT', 'UPDATE']);
        });
    });

    describe('a comment', () => {
        let itemId = '';
        let key = '';
        let commentId = '';

        beforeAll(async () => {
            const item = await newItem('Ship the release');
            itemId = item.id;
            key = item.key;
            const body = `${at('max')} ${at('vic')} please check. ${at('gus')} ${at('ina')} ${at('bea')} <@nobody> <@agent:reviewer> Me: ${at('olive')}. ${SECRET}`;
            const created = await addComment(owner(), itemId, { body });
            commentId = created.id;
            expect([...created.mentions].sort()).toEqual(ids('max', 'vic', 'olive'));
        });

        it('records only the active members who see the projects, the author included, and lists them with the comment', async () => {
            expect(await recorded(itemId, commentId)).toEqual(ids('max', 'vic', 'olive'));
            const [comment] = (await listComments(owner(), itemId)).items;
            expect([...comment!.mentions].sort()).toEqual(ids('max', 'vic', 'olive'));
            // The others' nodes stay in the text, and read as text: no row backs them.
            expect(textOf(comment!.body)).toContain(at('gus'));
        });

        it('rings the newly mentioned, never the author, with who and where, never the text; that comment’s watcher bell skips them', async () => {
            expect(await rung(key)).toEqual([
                `max: PM_WORK_ITEM_MENTIONED Olive mentioned you in a comment on ${key} "Ship the release".`,
                `vic: PM_WORK_ITEM_MENTIONED Olive mentioned you in a comment on ${key} "Ship the release".`,
            ]);
            const row = await prisma.notification.findFirstOrThrow({ where: { tenantId: A, userId: users.max, type: 'PM_WORK_ITEM_MENTIONED' } });
            expect(row).toMatchObject({ sourceModule: 'PM', title: 'You were mentioned' });
            expect(row.dedupeKey).toBe(`${A}:PM_WORK_ITEM_MENTIONED:${itemId}:${commentId}:${users.max}:${new Date().toISOString().slice(0, 10)}`);
        });

        it('has them watch the item, audited as mentioned, and audits people, never text', async () => {
            expect((await listWatchers(owner(), itemId)).map((w) => w.userId).sort()).toEqual(ids('max', 'vic'));
            const added = await audits(itemId, 'WORK_ITEM_WATCHER_ADDED');
            expect(added).toHaveLength(2);
            for (const a of added) expect(a.metadataJson).toMatchObject({ reason: 'mentioned', self: false });
            const [entry, ...more] = await audits(itemId, 'WORK_ITEM_MENTIONED');
            expect(more).toEqual([]);
            expect(entry!.metadataJson).toMatchObject({ commentId });
            expect(JSON.stringify(await prisma.auditLog.findMany({ where: { tenantId: A, entityId: { in: [itemId, commentId] } } }))).not.toContain('launch');
        });

        it('an edit rings only the people it adds and removes the rows of those it drops; the same text again changes nothing', async () => {
            const body = `${at('max')} and now ${at('mia')}`;
            expect([...(await editComment(owner(), itemId, commentId, { body })).mentions].sort()).toEqual(ids('max', 'mia'));
            expect(await recorded(itemId, commentId)).toEqual(ids('max', 'mia'));
            expect((await rung(key)).map((r) => r.split(':')[0])).toEqual(['max', 'mia', 'vic']);
            const [removed] = await audits(itemId, 'WORK_ITEM_MENTIONS_REMOVED');
            expect([...(removed!.metadataJson as { mentionedUserIds: string[] }).mentionedUserIds].sort()).toEqual(ids('vic', 'olive'));
            await editComment(owner(), itemId, commentId, { body });
            expect(await audits(itemId, 'WORK_ITEM_MENTIONED')).toHaveLength(2);
        });

        it('watchers who are not mentioned still hear of the comment; a person with no name is “Someone”', async () => {
            await prisma.notification.deleteMany({ where: { tenantId: A } });
            await addComment(as('mia'), itemId, { body: `${at('vic')}?` });
            expect(await rung(key)).toEqual([
                `max: PM_WORK_ITEM_WATCH_UPDATE ${key} "Ship the release": new comment`,
                `vic: PM_WORK_ITEM_MENTIONED Someone mentioned you in a comment on ${key} "Ship the release".`,
            ]);
        });

        it('a deleted comment mentions nobody', async () => {
            await deleteComment(owner(), itemId, commentId);
            expect(await recorded(itemId, commentId)).toEqual([]);
        });
    });

    describe('a description', () => {
        it('an edit records and rings its people once; clearing it takes them away', async () => {
            const item = await newItem('Write the notes');
            const first = await updateWorkItem(owner(), item.id, { description: `Over to ${at('max')}` }, item.version);
            expect(first.descriptionMentions).toEqual([users.max]);
            expect(await rung(item.key)).toEqual([`max: PM_WORK_ITEM_MENTIONED Olive mentioned you in the description of ${item.key} "Write the notes".`]);
            const second = await updateWorkItem(owner(), item.id, { description: `Over to ${at('max')}, thanks` }, first.version);
            expect(await audits(item.id, 'WORK_ITEM_MENTIONED')).toHaveLength(1);
            expect((await getWorkItem(owner(), item.id)).descriptionMentions).toEqual([users.max]);
            // A write of another field leaves them as they are.
            const third = await updateWorkItem(owner(), item.id, { priority: 'HIGH' }, second.version);
            expect(third.descriptionMentions).toEqual([users.max]);
            const cleared = await updateWorkItem(owner(), item.id, { description: null }, third.version);
            expect(cleared.descriptionMentions).toEqual([]);
            expect(await recorded(item.id)).toEqual([]);
        });

        it('a person’s own create records its people, by hand or by their own key; nobody else’s text does', async () => {
            const item = await newItem('Review', { description: `For ${at('olive')}` }, as('max'));
            expect((await getWorkItem(owner(), item.id)).descriptionMentions).toEqual([users.olive]);
            expect(await rung(item.key)).toEqual([`olive: PM_WORK_ITEM_MENTIONED Max mentioned you in the description of ${item.key} "Review".`]);

            const said = `For ${at('max')}`;
            // A mention in a document is a node whoever sends it; the row is what makes it a person.
            const node = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'personMention', attrs: { id: users.max } }] }] };
            const template = await createWorkItemTemplate(owner(), projectId, { name: `T ${SUITE}`, title: 'From a template', typeId, description: node });
            const templated = await createWorkItem(owner(), { projectId, templateId: template.id });
            const today = cycleToday();
            const repeating = await newItem('Daily', { description: node, dueDate: dayKey(addDays(today, 1)) });
            await setWorkItemRecurrence(owner(), repeating.id, { frequency: 'DAILY', interval: 1, weekdays: [], leadDays: 0 });
            expect((await runWorkspaceRecurrences(await buildTenantSystemJobContext({ tenantId: A, job: 'pm-work-item-recurrence' }), addDays(today, 2))).created).toBe(1);
            const copy = await prisma.workItem.findFirstOrThrow({ where: { tenantId: A, title: 'Daily', id: { not: repeating.id } } });
            const byKey = await newItem('By key', { description: said }, { ...owner(), apiKeyId: 'key-1', apiKeyModuleLimits: { PM: { projectIds: null } } });
            const byAgent = await newItem('By agent', { description: said }, { ...owner(), agentId: 'agent-1' });
            const byJob = await newItem('By job', { description: said }, { ...owner(), actorType: 'JOB' });
            for (const id of [templated.id, copy.id, byKey.id, byAgent.id, byJob.id]) {
                const read = await getWorkItem(owner(), id);
                expect(textOf(read.description)).toContain(at('max'));
                expect(read.descriptionMentions).toEqual(id === byKey.id ? [users.max] : []);
            }
        });

        it('an accepted request records nobody from the requester’s text', async () => {
            await setProjectIntake(owner(), projectId, { enabled: true, notifyUserIds: [] });
            const form = await createIntakeForm(owner(), { projectId, name: 'Ask', definition: { fields: [] } });
            const sent = await sendIntakeRequest(as('max'), form.id, { title: 'Please', body: `Ping ${at('vic')}`, answers: {} });
            const accepted = await acceptIntakeRequest(owner(), sent.id, { typeId }, sent.version);
            const item = await getWorkItem(owner(), accepted.workItemId!);
            expect(textOf(item.description)).toContain(at('vic'));
            expect(item.descriptionMentions).toEqual([]);
            expect((await rung(item.key)).filter((r) => r.includes('MENTIONED'))).toEqual([]);
        });
    });

    it('the pinned answer names whom it mentions', async () => {
        const item = await newItem('Who knows?', { typeId: questionTypeId, dueDate: dayKey(addDays(cycleToday(), 30)), waitingOnUserId: users.max });
        const comment = await addComment(as('max'), item.id, { body: `Ask ${at('vic')}` });
        const marked = await markWorkItemAnswer(owner(), item.id, { commentId: comment.id });
        expect(marked.answer?.mentions).toEqual([users.vic]);
        expect((await getWorkItem(owner(), item.id)).answer?.mentions).toEqual([users.vic]);
    });

    it('a type the workspace switched off is recorded and watched, and rings nobody', async () => {
        await prisma.tenantNotificationSettings.create({ data: { tenantId: A, defaultFromEmail: 'bells@example.com', mutedInAppTypes: ['PM_WORK_ITEM_MENTIONED'] } });
        const item = await newItem('Quiet one');
        await addComment(owner(), item.id, { body: at('vic') });
        expect(await recorded(item.id)).toEqual(ids('vic'));
        expect((await listWatchers(owner(), item.id)).map((w) => w.userId)).toEqual([users.vic]);
        expect(await rung(item.key)).toEqual([]);
        await prisma.tenantNotificationSettings.deleteMany({ where: { tenantId: A } });
    });

    it('a removed member’s mentions go with the membership, and then read as text', async () => {
        const item = await newItem('Leaving');
        await addComment(owner(), item.id, { body: `Bye ${at('gone')}` });
        expect(await recorded(item.id)).toEqual(ids('gone'));
        await prisma.notification.deleteMany({ where: { tenantId: A, userId: users.gone } });
        await removeTenantMember(owner(), { membershipId: memberships.gone! });
        expect(await recorded(item.id)).toEqual([]);
        const [comment] = (await listComments(owner(), item.id)).items;
        expect(comment!.mentions).toEqual([]);
        expect(textOf(comment!.body)).toContain(at('gone'));
    });

    describe('isolation', () => {
        it('another workspace reads, changes and plants none of A’s mentions; without PM nobody reads them', async () => {
            const item = await newItem('Isolated');
            await addComment(owner(), item.id, { body: at('max') });
            const bea = as('bea', 'OWNER', 'OWNER', B);
            expect(await runInTenantContext(bea, (db) => db.mention.count({ where: { tenantId: A } }))).toBe(0);
            expect((await runInTenantContext(bea, (db) => db.mention.deleteMany({ where: { tenantId: A } }))).count).toBe(0);
            await expect(
                runInTenantContext(bea, (db) => db.mention.create({ data: { tenantId: A, workItemId: item.id, mentionedUserId: users.vic!, mentionedById: users.bea! } })),
            ).rejects.toThrow();
            expect(await recorded(item.id)).toEqual(ids('max'));
            expect(await runInTenantContext(owner(), (db) => db.mention.count({ where: { workItemId: item.id } }))).toBe(1);
            expect(await runInTenantContext(as('olive', 'OWNER', 'OWNER', A, []), (db) => db.mention.count({ where: { workItemId: item.id } }))).toBe(0);
        });

        it('leaves the audit chain whole', async () => {
            expect((await verifyAuditChain(A)).valid).toBe(true);
        });
    });
});
