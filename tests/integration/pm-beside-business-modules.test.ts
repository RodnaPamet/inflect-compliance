/**
 * Islestone beside CRM and ERP in one workspace (owner decision 862), on real rows with
 * row-level security live. The three were first written to be held apart, so what is asked
 * here is that holding them together changes none of the answers each gives alone:
 *
 *   - the operator grants them in any order, and one taken away leaves the others;
 *   - each keeps its own keys: a role gives the same in Islestone whatever stands beside it;
 *   - a work item is no task, so no list of tasks shows one, and no list of work items a
 *     CRM task; one search finds both, for whoever may see both;
 *   - a guest of a project has none of CRM or ERP, is offered as nobody's assignee or owner
 *     there, and is refused when named all the same;
 *   - the assistant offers each module's tools to whoever holds its keys, and is told that
 *     "a task" may be either.
 */
import type { PrismaClient } from '@prisma/client';

import { assistantModuleScope } from '@/app-layer/ai/assistant/module-scope';
import { assistantSystemPrompt } from '@/app-layer/ai/assistant/system-prompt';
import { assistantTools } from '@/app-layer/ai/assistant/tools';
import { moduleNoticeWords } from '@/app-layer/notifications/module-lifecycle';
import type { RequestContext } from '@/app-layer/types';
import { createCrmAccount } from '@/app-layer/usecases/crm/accounts';
import { createCrmTask } from '@/app-layer/usecases/crm/tasks';
import { readModuleAgentUsage } from '@/app-layer/usecases/module-agent-usage';
import { recordModuleBillingEvent } from '@/app-layer/usecases/module-subscriptions';
import { setOrganizationModuleGrantAsPlatform } from '@/app-layer/usecases/org-module-grants';
import { searchWorkspace } from '@/app-layer/usecases/pm/search';
import { listWorkItems, updateWorkItem } from '@/app-layer/usecases/pm/work-item';
import { getUnifiedSearch } from '@/app-layer/usecases/search';
import { createTask, listTasks } from '@/app-layer/usecases/task';
import { getTaskReminderPreferences } from '@/app-layer/usecases/task-reminders';
import { listAssignableUsers } from '@/app-layer/usecases/tenant-admin';
import { resolveMcpInvocation } from '@/lib/mcp/auth';
import { moduleOfMcpTool } from '@/lib/mcp/tool-catalogue';
import { assistantAccess } from '@/lib/modules/assistant-access';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { moduleOfPermissionDomain } from '@/lib/permissions';
import { resolveTenantContext } from '@/lib/tenant-context';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { PmAnalyticsWorld } from '../helpers/pm-analytics-world';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(300_000);

const BUSINESS = ['CRM', 'ERP'] as const;

describeFn('Islestone beside CRM and ERP', () => {
    const prisma: PrismaClient = prismaTestClient();
    const w = new PmAnalyticsWorld(prisma, 'pm-beside');
    const flags = { MODULE_PREVIEW_CRM_TENANTS: process.env.MODULE_PREVIEW_CRM_TENANTS, MODULE_PREVIEW_ERP_TENANTS: process.env.MODULE_PREVIEW_ERP_TENANTS };
    const org = `${w.tenantId}-org`;
    let accountId = '';
    let events = 0;

    /** What a request of theirs carries now, from the reader the request builders use. */
    async function ctxOf(key: string): Promise<RequestContext> {
        const t = await resolveTenantContext({ tenantId: w.tenantId }, w.users[key]!);
        return makeRequestContext(t.role, {
            tenantId: t.tenant.id,
            tenantSlug: t.tenant.slug,
            userId: w.users[key],
            membershipRole: t.membership.role,
            permissions: t.permissions,
            appPermissions: t.appPermissions,
            heldModules: t.heldModules,
            moduleRoles: t.moduleRoles,
            ...(t.readOnlyModules?.length ? { readOnlyModules: t.readOnlyModules } : {}),
        });
    }
    const grant = (module: GrantedModuleId, granted: boolean) => setOrganizationModuleGrantAsPlatform({ organizationSlug: org, module, granted });
    const billing = (kind: 'ACTIVATED' | 'SUSPENDED') =>
        recordModuleBillingEvent({ organizationSlug: org, provider: 'SANDBOX', providerEventId: `beside-${w.suite}-${++events}`, offer: 'CRM', kind, occurredAt: new Date(Date.now() - 60_000 + events * 1000), ...(kind === 'ACTIVATED' ? { seats: null } : {}) });
    /** Every key they hold of one module. */
    const keysOf = (ctx: RequestContext, module: GrantedModuleId): string[] =>
        Object.entries(ctx.appPermissions)
            .filter(([domain]) => moduleOfPermissionDomain(domain) === module)
            .flatMap(([domain, keys]) => Object.entries(keys as Record<string, boolean>).flatMap(([key, held]) => (held ? [`${domain}.${key}`] : [])))
            .sort();
    const refusal = (act: Promise<unknown>): Promise<unknown> => act.then(() => 'nothing was refused', (err: { details?: { reason?: string }; message: string }) => err.details?.reason ?? err.message);

    const alone: Record<string, string[]> = {};
    const PEOPLE = ['owner', 'admin', 'member', 'viewer', 'guest'] as const;

    beforeAll(async () => {
        await w.open();
        for (const flag of Object.keys(flags)) process.env[flag] = w.tenantId;
        await w.item('Paint the harbour gate', 'STARTED');
        for (const key of PEOPLE) alone[key] = keysOf(await ctxOf(key), 'PM');
        for (const m of BUSINESS) expect(await grant(m, true)).toMatchObject({ granted: true, changed: true });
        const owner = await ctxOf('owner');
        accountId = (await createCrmAccount(owner, { name: 'Harbour Trading' })).id;
        await createCrmTask(owner, { accountId, title: 'Call about the harbour offer' });
        await createTask(owner, { title: 'Review the harbour controls', type: 'TASK' } as never);
    });
    afterAll(async () => {
        for (const [flag, was] of Object.entries(flags)) {
            if (was === undefined) delete process.env[flag];
            else process.env[flag] = was;
        }
        const here = { where: { tenantId: w.tenantId } };
        await prisma.task.deleteMany(here);
        await prisma.crmTimelineEvent.deleteMany(here);
        await prisma.crmAccount.deleteMany(here);
        await w.close();
    });

    it('all three are held, by whoever is no guest, and each keeps the keys it gives alone', async () => {
        for (const key of ['owner', 'admin', 'member', 'viewer']) {
            const ctx = await ctxOf(key);
            expect({ key, held: [...(ctx.heldModules ?? [])].sort() }).toEqual({ key, held: ['CRM', 'ERP', 'PM'] });
            expect({ key, pm: keysOf(ctx, 'PM') }).toEqual({ key, pm: alone[key] });
            expect(keysOf(ctx, 'CRM')).toContain('crm.view');
        }
        expect(alone.member!.length).toBeGreaterThan(alone.viewer!.length);
        expect(alone.viewer).toContain('pm.view');
    });

    it('a work item is no task, and a task of CRM or of the workspace no work item', async () => {
        const owner = await ctxOf('owner');
        const tasks = (await listTasks(owner, {}, { take: 50 })) as unknown as Array<{ title: string }>;
        expect(tasks.map((t) => t.title).sort()).toEqual(['Call about the harbour offer', 'Review the harbour controls']);
        expect((await listWorkItems(owner)).items.map((i) => i.title)).toEqual(['Paint the harbour gate']);
    });

    it('the two searches the palette asks find each its own', async () => {
        const viewer = await ctxOf('viewer');
        const shared = (await getUnifiedSearch(viewer, 'harbour')).hits.map((h) => h.title.replace(/^TSK-\d+ — /, '')).sort();
        expect(shared).toEqual(['Call about the harbour offer', 'Review the harbour controls']);
        const found = JSON.stringify(await searchWorkspace(viewer, 'harbour'));
        expect(found).toContain('Paint the harbour gate');
        expect(found).not.toContain('Call about');
    });

    it('a guest of a project has nothing of CRM or ERP, and nobody can put a task, a customer or a control on them', async () => {
        const guest = await ctxOf('guest');
        for (const m of BUSINESS) expect(keysOf(guest, m)).toEqual([]);
        const owner = await ctxOf('owner');
        const offered = (await listAssignableUsers(owner)).map((u) => u.id);
        expect(offered).toEqual(expect.arrayContaining([w.users.member, w.users.viewer]));
        expect(offered).not.toContain(w.users.guest);
        const named = w.users.guest!;
        expect(await refusal(createCrmTask(owner, { accountId, title: 'Theirs', assigneeUserId: named }))).toBe('CRM_OWNER_NOT_MEMBER');
        expect(await refusal(createCrmAccount(owner, { name: 'Theirs', ownerUserId: named }))).toBe('CRM_OWNER_NOT_MEMBER');
        expect(await refusal(createTask(owner, { title: 'Theirs', type: 'TASK', assigneeUserId: named } as never))).toBe('INVALID_USER');
        expect(await prisma.task.count({ where: { tenantId: w.tenantId } })).toBe(2);
        expect(await prisma.crmAccount.count({ where: { tenantId: w.tenantId } })).toBe(1);
    });

    it('a notice about its plan calls it by its name', () => {
        const words = moduleNoticeWords({ module: 'PM', kind: 'TRIAL_ENDING', anchor: new Date(), date: new Date('2027-02-01T00:00:00Z') });
        expect(words).toEqual({ title: 'Islestone trial ends soon', message: 'The Islestone trial ends on 2027-02-01. Activate a plan to keep using it.' });
    });

    describe('the assistant', () => {
        const offered = async (key: string) => {
            const ctx = await ctxOf(key);
            const access = assistantAccess({ ...ctx, person: true }, { policy: 'LEGACY', modulesOpen: true });
            if (access === null) return null;
            const inv = await resolveMcpInvocation(ctx, { askedInAssistant: true });
            const { tools } = assistantTools(inv, { readOnly: !access.proposes, ...(access.compliance ? {} : { onlyModules: access.modules }) });
            return { access, tools, names: tools.map((t) => t.name), prompt: assistantSystemPrompt(null, [], false, assistantModuleScope(ctx, access, tools), ctx.userId ?? '') };
        };

        it('has the tools of all three for whoever may write, and says that a task may be either', async () => {
            const member = (await offered('member'))!;
            for (const m of ['CRM', 'PM'] as const) expect({ of: m, some: member.names.some((n) => moduleOfMcpTool(n) === m) }).toEqual({ of: m, some: true });
            expect(member.names).toContain('list_tasks');
            const said = member.prompt.replace(/\s+/g, ' ');
            expect(said).toContain('list_tasks returns the tasks of every other part of this workspace and no work item');
            expect(said).toContain('ask before you propose one');
            // And what it says of list_tasks is so.
            const result = await member.tools.find((t) => t.name === 'list_tasks')!.run({}, new AbortController().signal as never);
            expect(JSON.stringify(result)).toContain('Call about the harbour offer');
            expect(JSON.stringify(result)).not.toContain('Paint the harbour gate');
        });

        it('is nobody’s who only reads, and no guest’s', async () => {
            expect(await offered('viewer')).toBeNull();
            expect(await offered('guest')).toBeNull();
        });
    });

    describe('one of them alone goes', () => {
        it('CRM that may only be read takes no write, and Islestone goes on', async () => {
            expect(await billing('ACTIVATED')).toMatchObject({ outcome: 'APPLIED' });
            expect(await billing('SUSPENDED')).toMatchObject({ outcome: 'APPLIED' });
            const owner = await ctxOf('owner');
            expect(owner.readOnlyModules).toEqual(['CRM']);
            expect(await refusal(createCrmAccount(owner, { name: 'Too late' }))).not.toBe('nothing was refused');
            const item = (await listWorkItems(owner)).items[0]!;
            const { version } = await prisma.workItem.findUniqueOrThrow({ where: { id: item.id }, select: { version: true } });
            expect((await updateWorkItem(owner, item.id, { title: 'Paint the harbour gate twice' }, version)).title).toBe('Paint the harbour gate twice');
            expect(keysOf(owner, 'PM')).toEqual(alone.owner);
            // The administrator’s page of agents says which is which.
            const usage = await readModuleAgentUsage(owner);
            expect(Object.fromEntries(usage.modules.map((m) => [m.module, m.access]))).toEqual({ CRM: 'READ_ONLY', ERP: 'FULL', PM: 'FULL' });
        });

        it('CRM and ERP withdrawn leave Islestone as it was, and Islestone withdrawn leaves them', async () => {
            for (const m of BUSINESS) await grant(m, false);
            const without = await ctxOf('member');
            expect(without.heldModules).toEqual(['PM']);
            expect(keysOf(without, 'PM')).toEqual(alone.member);
            // Islestone’s own reminders ask nothing of the hours kept for the tasks of the other two.
            expect(await getTaskReminderPreferences(without)).toMatchObject({ available: false, remindersApply: false });
            expect((await listTasks(without, {}, { take: 50 }) as unknown as Array<{ title: string }>).map((t) => t.title)).toEqual(['Review the harbour controls']);

            await grant('ERP', true);
            await grant('PM', false);
            const erpOnly = await ctxOf('member');
            expect(erpOnly.heldModules).toEqual(['ERP']);
            expect(keysOf(erpOnly, 'PM')).toEqual([]);
            // Nothing was deleted: granted again it is all there.
            await grant('PM', true);
            expect((await listWorkItems(await ctxOf('member'))).items.map((i) => i.title)).toEqual(['Paint the harbour gate twice']);
        });
    });
});
