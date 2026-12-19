/**
 * P11.3b — CRM RULE TEMPLATES (Inflect Business), against the real database
 * with row-level security live.
 *
 * The rules this part carries: an organization's administrators keep rule
 * TEMPLATES (configuration only: a rule's name, numbers and follow-up title,
 * never a record, a person, a pipeline or a credential), versioned and written
 * once, in the organization console; each workspace of the organization
 * previews, applies and rolls back a template in its own admin section, as a
 * sales manager; an apply makes one paused rule or merges three ways into the
 * linked one, so a field the workspace changed stays its own; a rollback
 * undoes the latest act the same way, and undoing the act that made the rule
 * archives it (never changed here) or ends only the link; apply and rollback
 * replay one command and refuse a stale one; another organization's
 * workspace sees and applies nothing of it; an organization without CRM has
 * no templates at all; and the database keeps versions and acts as written
 * and every act inside its own organization.
 */
import { randomUUID } from 'crypto';
import { OrgRole, Prisma, PrismaClient, Role } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import { getOrgPermissions } from '@/lib/permissions';
import type { OrgContext, RequestContext } from '@/app-layer/types';
import { createCrmAutomationRule, getCrmAutomationRule, reviseCrmAutomationRule } from '@/app-layer/usecases/crm/automation-rules';
import {
    createCrmRuleTemplate,
    getCrmRuleTemplate,
    listCrmRuleTemplates,
    setCrmRuleTemplateStatus,
    versionCrmRuleTemplate,
} from '@/app-layer/usecases/crm/rule-templates';
import {
    applyCrmRuleTemplate,
    listCrmRuleTemplateApplications,
    listCrmRuleTemplatesForWorkspace,
    previewCrmRuleTemplateApply,
    previewCrmRuleTemplateRollback,
    rollbackCrmRuleTemplate,
} from '@/app-layer/usecases/crm/rule-template-apply';
import { defaultTemplateValues, type CrmRuleTemplateValues } from '@/lib/crm/rule-templates';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(240_000);

const SUITE = randomUUID().slice(0, 8);
const ORG_A = `cqrt-a-${SUITE}`;
const ORG_B = `cqrt-b-${SUITE}`;
const ORG_C = `cqrt-c-${SUITE}`;
/** Two workspaces of one organization holding CRM. */
const T1 = `cqrt-t1-${SUITE}`;
const T2 = `cqrt-t2-${SUITE}`;
/** Another organization's workspace holding CRM. */
const T3 = `cqrt-t3-${SUITE}`;
/** A workspace whose organization holds no CRM. */
const T4 = `cqrt-t4-${SUITE}`;
const TENANTS = [T1, T2, T3, T4];

const saved = process.env.MODULE_PREVIEW_CRM_TENANTS;
const orgId: Record<string, string> = {};
const user: Record<'admin' | 'reader' | 'm1' | 'm2' | 'm3' | 'seller' | 'm4', string> = {
    admin: '',
    reader: '',
    m1: '',
    m2: '',
    m3: '',
    seller: '',
    m4: '',
};

const V1: CrmRuleTemplateValues = defaultTemplateValues('Idle deals', 'Call the customer');
const V2: CrmRuleTemplateValues = { ...V1, idleDays: 10, taskTitle: 'Call the customer today' };

async function ctxOf(tenantId: string, userId: string): Promise<RequestContext> {
    const t = await resolveTenantContext({ tenantId }, userId);
    return makeRequestContext(t.role, {
        requestId: randomUUID(),
        userId,
        tenantId: t.tenant.id,
        tenantSlug: t.tenant.slug,
        role: t.role,
        membershipRole: t.membership.role,
        permissions: t.permissions,
        appPermissions: t.appPermissions,
        heldModules: t.heldModules,
    });
}

function orgCtx(org: string, userId: string, orgRole: OrgRole): OrgContext {
    return {
        requestId: randomUUID(),
        userId,
        organizationId: orgId[org],
        orgSlug: org,
        orgRole,
        permissions: getOrgPermissions(orgRole, 'COMPLIANCE'),
        edition: 'COMPLIANCE',
    };
}

const admin = () => orgCtx(ORG_A, user.admin, OrgRole.ORG_ADMIN);
const fixture = { templateId: '', t1Rule: '', t2Rules: [] as string[] };

async function ruleValues(ruleId: string) {
    const row = await prisma.automationRule.findUniqueOrThrow({ where: { id: ruleId } });
    // A CRM rule's settings are its latest revision's columns (P11.3a).
    const latest = await prisma.crmAutomationRuleRevision.findFirstOrThrow({
        where: { automationRuleId: ruleId },
        orderBy: { revision: 'desc' },
    });
    const config = {
        idleDays: latest.idleDays,
        cooldownDays: latest.cooldownDays,
        dailyLimit: latest.dailyLimit,
        pipelineId: latest.pipelineId,
        taskTitle: latest.taskTitle,
        taskDueInDays: latest.taskDueInDays,
    };
    return { name: row.name, status: row.status, deletedAt: row.deletedAt, config };
}

async function latestAct(tenantId: string) {
    return prisma.crmRuleTemplateApplication.findFirst({
        where: { tenantId, templateId: fixture.templateId },
        orderBy: { sequence: 'desc' },
    });
}

beforeAll(async () => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = TENANTS.join(',');
    orgId[ORG_A] = (await prisma.organization.create({ data: { name: ORG_A, slug: ORG_A } })).id;
    orgId[ORG_B] = (await prisma.organization.create({ data: { name: ORG_B, slug: ORG_B } })).id;
    orgId[ORG_C] = (await prisma.organization.create({ data: { name: ORG_C, slug: ORG_C } })).id;
    await prisma.organizationModuleGrant.createMany({
        data: [
            { organizationId: orgId[ORG_A], module: 'CRM' },
            { organizationId: orgId[ORG_B], module: 'CRM' },
        ],
    });
    await prisma.tenant.create({ data: { id: T1, name: T1, slug: T1, organizationId: orgId[ORG_A] } });
    await prisma.tenant.create({ data: { id: T2, name: T2, slug: T2, organizationId: orgId[ORG_A] } });
    await prisma.tenant.create({ data: { id: T3, name: T3, slug: T3, organizationId: orgId[ORG_B] } });
    await prisma.tenant.create({ data: { id: T4, name: T4, slug: T4, organizationId: orgId[ORG_C] } });
    for (const k of Object.keys(user) as (keyof typeof user)[]) {
        const email = `cqrt-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `CQRT ${k}` } })).id;
    }
    await prisma.orgMembership.createMany({
        data: [
            { organizationId: orgId[ORG_A], userId: user.admin, role: OrgRole.ORG_ADMIN },
            { organizationId: orgId[ORG_A], userId: user.reader, role: OrgRole.ORG_READER },
        ],
    });
    await prisma.tenantMembership.createMany({
        data: [
            { tenantId: T1, userId: user.m1, role: Role.OWNER },
            { tenantId: T1, userId: user.seller, role: Role.EDITOR },
            { tenantId: T2, userId: user.m2, role: Role.OWNER },
            { tenantId: T3, userId: user.m3, role: Role.OWNER },
            { tenantId: T4, userId: user.m4, role: Role.OWNER },
        ],
    });
});

afterAll(async () => {
    if (saved === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = saved;
    const inTenants = { where: { tenantId: { in: TENANTS } } };
    const inOrgs = { where: { organizationId: { in: Object.values(orgId) } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.crmRuleTemplateApplication.deleteMany(inTenants);
    await prisma.crmAutomationRuleRevision.deleteMany(inTenants);
    await prisma.automationRule.deleteMany(inTenants);
    await prisma.crmRuleTemplateVersion.deleteMany(inOrgs);
    await prisma.crmRuleTemplate.deleteMany(inOrgs);
    await deleteOrgAuditRowsForOrganizations(prisma, Object.values(orgId));
    await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany(inTenants);
    await prisma.orgMembership.deleteMany(inOrgs);
    await prisma.user.deleteMany({ where: { id: { in: TENANTS.map((t) => `sys_${t}`) } } });
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgId) } } });
    await prisma.user.deleteMany({ where: { id: { in: Object.values(user) } } });
});

describe('an organization’s rule templates', () => {
    it('are written by its administrators, versioned once, and refused anything that is not configuration', async () => {
        const reader = orgCtx(ORG_A, user.reader, OrgRole.ORG_READER);
        await expect(createCrmRuleTemplate(reader, { name: 'Follow-ups', values: V1, commandId: 'cmd-c-1-key' })).rejects.toThrow(
            'Only an organization administrator can change rule templates.',
        );
        // A template travels to every workspace: text that looks like a key is refused.
        const key = ['AKIA', 'Q'.repeat(16)].join('');
        await expect(
            createCrmRuleTemplate(admin(), { name: 'Follow-ups', values: { ...V1, taskTitle: `Use ${key}` }, commandId: 'cmd-c-0-key' }),
        ).rejects.toMatchObject({ details: expect.objectContaining({ reason: 'CRM_RULE_TEMPLATE_SECRET' }) });
        await expect(createCrmRuleTemplate(admin(), { name: 'Follow-ups', values: { ...V1, idleDays: 0 }, commandId: 'cmd-c-0-key' })).rejects.toThrow(
            'That template is outside what a rule allows.',
        );

        const made = await createCrmRuleTemplate(admin(), { name: 'Follow-ups', values: V1, commandId: 'cmd-c-1-key' });
        fixture.templateId = made.template.id;
        expect(made.replayed).toBe(false);
        expect(made.template).toMatchObject({ label: 'Follow-ups', status: 'ACTIVE', latestVersion: 1, canManage: true, adoption: [] });
        expect(made.template.current.values).toEqual(V1);

        // The same command replays; another name under it is refused; a second live template may not share the name.
        const again = await createCrmRuleTemplate(admin(), { name: 'Follow-ups', values: V1, commandId: 'cmd-c-1-key' });
        expect(again).toMatchObject({ replayed: true, template: { id: fixture.templateId } });
        await expect(createCrmRuleTemplate(admin(), { name: 'Other', values: V1, commandId: 'cmd-c-1-key' })).rejects.toThrow(
            'That command id was used for another command.',
        );
        await expect(createCrmRuleTemplate(admin(), { name: 'follow-UPS', values: V1, commandId: 'cmd-c-2-key' })).rejects.toThrow(
            'Another template already has that name.',
        );

        // A reader reads it; nothing it carries names a record, person or pipeline.
        const listed = await listCrmRuleTemplates(reader);
        expect(listed.canManage).toBe(false);
        expect(listed.templates.map((t) => t.id)).toEqual([fixture.templateId]);
        const version = await prisma.crmRuleTemplateVersion.findFirstOrThrow({ where: { templateId: fixture.templateId } });
        expect(Object.keys(version).sort()).toEqual(
            [
                'commandId',
                'cooldownDays',
                'createdAt',
                'createdByUserId',
                'dailyLimit',
                'id',
                'idleDays',
                'organizationId',
                'ruleKind',
                'ruleLabel',
                'taskDueInDays',
                'taskTitle',
                'templateId',
                'valuesHash',
                'version',
            ].sort(),
        );
        const trail = await prisma.orgAuditLog.findMany({ where: { organizationId: orgId[ORG_A], action: 'ORG_CRM_RULE_TEMPLATE_CHANGED' } });
        expect(trail).toHaveLength(1);
    });

    it('are nothing to an organization without CRM', async () => {
        const other = orgCtx(ORG_C, user.admin, OrgRole.ORG_ADMIN);
        await expect(listCrmRuleTemplates(other)).rejects.toMatchObject({ details: expect.objectContaining({ reason: 'MODULE_NOT_HELD' }) });
        await expect(createCrmRuleTemplate(other, { name: 'X', values: V1, commandId: 'cmd-c-x-key' })).rejects.toMatchObject({
            details: expect.objectContaining({ reason: 'MODULE_NOT_HELD' }),
        });
        // Another organization reads none of A's.
        const b = orgCtx(ORG_B, user.admin, OrgRole.ORG_ADMIN);
        await expect(getCrmRuleTemplate(b, fixture.templateId)).rejects.toThrow('Template not found.');
        expect((await listCrmRuleTemplates(b)).templates).toEqual([]);
    });
});

describe('a workspace applying a template', () => {
    it('previews, then makes one paused rule, and the same version again writes nothing', async () => {
        const m1 = await ctxOf(T1, user.m1);
        const seller = await ctxOf(T1, user.seller);
        await expect(listCrmRuleTemplatesForWorkspace(seller)).rejects.toThrow('You do not have permission to do this in CRM.');

        const listed = await listCrmRuleTemplatesForWorkspace(m1);
        expect(listed.templates.map((t) => [t.id, t.latestVersion, t.latest])).toEqual([[fixture.templateId, 1, null]]);

        const preview = await previewCrmRuleTemplateApply(m1, fixture.templateId);
        expect(preview).toMatchObject({ kind: 'CREATE', ruleId: null, version: 1, nameTaken: false, retired: false, expectedApplicationId: null });
        expect(preview.next).toEqual(V1);
        expect(await prisma.automationRule.count({ where: { tenantId: T1 } })).toBe(0);

        await expect(
            applyCrmRuleTemplate({ ...m1, apiKeyId: 'key-1' }, fixture.templateId, { version: 1, expectedApplicationId: null, commandId: 'cmd-a-1-key' }),
        ).rejects.toThrow('CRM rules are managed by a person, not a key.');

        const applied = await applyCrmRuleTemplate(m1, fixture.templateId, { version: 1, expectedApplicationId: null, commandId: 'cmd-a-1-key' });
        fixture.t1Rule = applied.ruleId;
        expect(applied.replayed).toBe(false);
        expect(applied.application).toMatchObject({ sequence: 1, kind: 'APPLY', outcome: 'CREATED', templateVersion: 1, linked: true, fromRuleRevision: null });
        const rule = await ruleValues(applied.ruleId);
        expect(rule.name).toBe('CRM: Idle deals');
        expect(rule.config).toMatchObject({ idleDays: 7, cooldownDays: 7, dailyLimit: 50, taskTitle: 'Call the customer', taskDueInDays: 1, pipelineId: null });
        const detail = await getCrmAutomationRule(m1, applied.ruleId);
        expect(detail.status).toBe('PAUSED');

        // A replay answers the same act; the command under another version is refused.
        const replay = await applyCrmRuleTemplate(m1, fixture.templateId, { version: 1, expectedApplicationId: null, commandId: 'cmd-a-1-key' });
        expect(replay).toMatchObject({ replayed: true, ruleId: applied.ruleId, application: { id: applied.application?.id } });
        // A stale read is refused, naming the act in force.
        await expect(
            applyCrmRuleTemplate(m1, fixture.templateId, { version: 1, expectedApplicationId: null, commandId: 'cmd-a-2-key' }),
        ).rejects.toMatchObject({ details: expect.objectContaining({ reason: 'CRM_STALE_VERSION', currentApplicationId: applied.application?.id }) });
        // The version applied last again writes nothing.
        const already = await previewCrmRuleTemplateApply(m1, fixture.templateId, 1);
        expect(already.kind).toBe('ALREADY_APPLIED');
        const none = await applyCrmRuleTemplate(m1, fixture.templateId, {
            version: 1,
            expectedApplicationId: applied.application!.id,
            commandId: 'cmd-a-3-key',
        });
        expect(none).toEqual({ application: null, ruleId: applied.ruleId, replayed: false });
        expect(await prisma.crmRuleTemplateApplication.count({ where: { tenantId: T1 } })).toBe(1);
        expect(await prisma.automationRule.count({ where: { tenantId: T1 } })).toBe(1);
    });

    it('is each workspace’s own, and another organization’s workspace finds nothing', async () => {
        const m2 = await ctxOf(T2, user.m2);
        const applied = await applyCrmRuleTemplate(m2, fixture.templateId, { version: 1, expectedApplicationId: null, commandId: 'cmd-a-1-key' });
        expect(applied.application).toMatchObject({ sequence: 1, outcome: 'CREATED' });
        fixture.t2Rules.push(applied.ruleId);
        expect(applied.ruleId).not.toBe(fixture.t1Rule);

        const m3 = await ctxOf(T3, user.m3);
        expect((await listCrmRuleTemplatesForWorkspace(m3)).templates).toEqual([]);
        await expect(previewCrmRuleTemplateApply(m3, fixture.templateId)).rejects.toThrow('Template not found.');
        await expect(
            applyCrmRuleTemplate(m3, fixture.templateId, { version: 1, expectedApplicationId: null, commandId: 'cmd-a-1-key' }),
        ).rejects.toThrow('Template not found.');

        // A workspace whose organization holds no CRM reaches nothing of CRM.
        const m4 = await ctxOf(T4, user.m4);
        await expect(listCrmRuleTemplatesForWorkspace(m4)).rejects.toThrow();

        // The organization sees where each workspace stands, as ids and outcomes.
        const detail = await getCrmRuleTemplate(admin(), fixture.templateId);
        expect(detail.adoption.map((a) => [a.workspaceId, a.outcome, a.templateVersion, a.linked]).sort()).toEqual(
            [
                [T1, 'CREATED', 1, true],
                [T2, 'CREATED', 1, true],
            ].sort(),
        );
    });

    it('merges a new version three ways: the workspace’s own changes stay its own', async () => {
        const m1 = await ctxOf(T1, user.m1);
        // T1 changes the daily limit and the idle days itself.
        await reviseCrmAutomationRule(m1, fixture.t1Rule, { expectedRevision: 1, dailyLimit: 5, idleDays: 14 });

        const v2 = await versionCrmRuleTemplate(admin(), fixture.templateId, { values: V2, expectedVersion: 1, commandId: 'cmd-v-2-key' });
        expect(v2).toMatchObject({ changed: true, replayed: false, template: { latestVersion: 2 } });
        // Writing a version moves no workspace's rule.
        expect((await ruleValues(fixture.t1Rule)).config).toMatchObject({ idleDays: 14, dailyLimit: 5, taskTitle: 'Call the customer' });
        await expect(versionCrmRuleTemplate(admin(), fixture.templateId, { values: V2, expectedVersion: 1, commandId: 'cmd-v-3-key' })).rejects.toThrow(
            'This template was changed by someone else. Reload it and try again.',
        );
        const same = await versionCrmRuleTemplate(admin(), fixture.templateId, { values: V2, expectedVersion: 2, commandId: 'cmd-v-4-key' });
        expect(same.changed).toBe(false);

        const listed = await listCrmRuleTemplatesForWorkspace(m1);
        const before = listed.templates[0].latest!;
        const preview = await previewCrmRuleTemplateApply(m1, fixture.templateId, 2);
        expect(preview).toMatchObject({ kind: 'UPDATE', ruleId: fixture.t1Rule, changed: ['taskTitle'], keptLocal: ['idleDays', 'dailyLimit'] });
        const applied = await applyCrmRuleTemplate(m1, fixture.templateId, { version: 2, expectedApplicationId: before.id, commandId: 'cmd-a-4-key' });
        expect(applied.application).toMatchObject({ sequence: 2, outcome: 'UPDATED', templateVersion: 2, changed: ['taskTitle'], keptLocal: ['idleDays', 'dailyLimit'] });
        expect((await ruleValues(fixture.t1Rule)).config).toMatchObject({ idleDays: 14, dailyLimit: 5, taskTitle: 'Call the customer today' });

        // T2 never changed its rule: it takes the whole version.
        const m2 = await ctxOf(T2, user.m2);
        const t2Latest = (await latestAct(T2))!;
        const t2 = await applyCrmRuleTemplate(m2, fixture.templateId, { version: 2, expectedApplicationId: t2Latest.id, commandId: 'cmd-a-2-key' });
        expect(t2.application).toMatchObject({ outcome: 'UPDATED', changed: ['idleDays', 'taskTitle'], keptLocal: [] });
        expect((await ruleValues(fixture.t2Rules[0])).config).toMatchObject({ idleDays: 10, dailyLimit: 50, taskTitle: 'Call the customer today' });
    });

    it('rolls back the latest act, keeping local overrides, and ends the link rather than lose a change', async () => {
        const m1 = await ctxOf(T1, user.m1);
        const latest = (await latestAct(T1))!;
        const preview = await previewCrmRuleTemplateRollback(m1, fixture.templateId);
        expect(preview).toMatchObject({ kind: 'REVERT', restoresVersion: 1, changed: ['taskTitle'], expectedApplicationId: latest.id });
        const back = await rollbackCrmRuleTemplate(m1, fixture.templateId, { expectedApplicationId: latest.id, commandId: 'cmd-r-1-key' });
        expect(back.application).toMatchObject({ kind: 'ROLLBACK', outcome: 'REVERTED', templateVersion: 1, undoesApplicationId: latest.id, linked: true });
        expect((await ruleValues(fixture.t1Rule)).config).toMatchObject({ idleDays: 14, dailyLimit: 5, taskTitle: 'Call the customer' });
        const replay = await rollbackCrmRuleTemplate(m1, fixture.templateId, { expectedApplicationId: latest.id, commandId: 'cmd-r-1-key' });
        expect(replay.replayed).toBe(true);
        await expect(
            rollbackCrmRuleTemplate(m1, fixture.templateId, { expectedApplicationId: latest.id, commandId: 'cmd-r-2-key' }),
        ).rejects.toMatchObject({ details: expect.objectContaining({ reason: 'CRM_STALE_VERSION' }) });

        // Undoing the act that made the rule: T1 changed it, so only the link ends.
        const next = (await latestAct(T1))!;
        const unlinkPlan = await previewCrmRuleTemplateRollback(m1, fixture.templateId);
        expect(unlinkPlan).toMatchObject({ kind: 'UNLINK', restoresVersion: null, keptLocal: ['idleDays', 'dailyLimit'] });
        const unlinked = await rollbackCrmRuleTemplate(m1, fixture.templateId, { expectedApplicationId: next.id, commandId: 'cmd-r-3-key' });
        expect(unlinked.application).toMatchObject({ outcome: 'UNLINKED', linked: false });
        const kept = await ruleValues(fixture.t1Rule);
        expect(kept.deletedAt).toBeNull();
        expect(kept.config).toMatchObject({ idleDays: 14, dailyLimit: 5 });
        const ended = (await latestAct(T1))!;
        await expect(
            rollbackCrmRuleTemplate(m1, fixture.templateId, { expectedApplicationId: ended.id, commandId: 'cmd-r-4-key' }),
        ).rejects.toMatchObject({ details: expect.objectContaining({ reason: 'CRM_RULE_TEMPLATE_NOTHING_TO_ROLL_BACK' }) });
        // Applying again would make a new rule, but the kept rule holds the name: reported, then refused.
        const again = await previewCrmRuleTemplateApply(m1, fixture.templateId);
        expect(again).toMatchObject({ kind: 'CREATE', nameTaken: true });
        await expect(
            applyCrmRuleTemplate(m1, fixture.templateId, { version: 2, expectedApplicationId: ended.id, commandId: 'cmd-a-5-key' }),
        ).rejects.toThrow('Another automation rule already has that name.');
        const history = await listCrmRuleTemplateApplications(m1, fixture.templateId);
        expect(history.applications.map((a) => a.outcome)).toEqual(['UNLINKED', 'REVERTED', 'UPDATED', 'CREATED']);
    });

    it('applies and reverts the same template twice, archiving the rule it made each time', async () => {
        const m2 = await ctxOf(T2, user.m2);
        const step = async (commandId: string) => {
            const latest = (await latestAct(T2))!;
            return rollbackCrmRuleTemplate(m2, fixture.templateId, { expectedApplicationId: latest.id, commandId });
        };
        expect((await step('cmd-r-1-key')).application?.outcome).toBe('REVERTED');
        const archived = await step('cmd-r-2-key');
        expect(archived.application?.outcome).toBe('ARCHIVED');
        const first = await ruleValues(fixture.t2Rules[0]);
        expect(first.deletedAt).not.toBeNull();
        expect(first.name).toBe(`CRM (archived ${fixture.t2Rules[0]}): Idle deals`);

        // The archive freed the name: the next apply makes a new rule.
        const reapplied = await applyCrmRuleTemplate(m2, fixture.templateId, {
            version: 2,
            expectedApplicationId: archived.application!.id,
            commandId: 'cmd-a-3-key',
        });
        expect(reapplied.application).toMatchObject({ outcome: 'CREATED', templateVersion: 2 });
        fixture.t2Rules.push(reapplied.ruleId);
        expect(reapplied.ruleId).not.toBe(fixture.t2Rules[0]);
        expect((await ruleValues(reapplied.ruleId)).config).toMatchObject({ idleDays: 10, taskTitle: 'Call the customer today' });
        expect((await step('cmd-r-3-key')).application?.outcome).toBe('ARCHIVED');

        const third = await applyCrmRuleTemplate(m2, fixture.templateId, {
            version: 2,
            expectedApplicationId: (await latestAct(T2))!.id,
            commandId: 'cmd-a-4-key',
        });
        fixture.t2Rules.push(third.ruleId);
        const rules = await prisma.automationRule.findMany({ where: { tenantId: T2 }, select: { id: true, deletedAt: true } });
        expect(rules.filter((r) => r.deletedAt === null).map((r) => r.id)).toEqual([third.ruleId]);
        expect(rules).toHaveLength(3);
        const seq = (await prisma.crmRuleTemplateApplication.findMany({ where: { tenantId: T2 }, orderBy: { sequence: 'asc' } })).map((a) => a.sequence);
        expect(seq).toEqual([1, 2, 3, 4, 5, 6, 7]);
    });

    it('lists a retired template only where a rule is still linked to it, and still rolls it back', async () => {
        const retired = await setCrmRuleTemplateStatus(admin(), fixture.templateId, 'RETIRED');
        expect(retired.changed).toBe(true);
        const m1 = await ctxOf(T1, user.m1);
        const m2 = await ctxOf(T2, user.m2);
        expect((await listCrmRuleTemplatesForWorkspace(m1)).templates).toEqual([]);
        const t2 = await listCrmRuleTemplatesForWorkspace(m2);
        expect(t2.templates.map((t) => [t.id, t.status])).toEqual([[fixture.templateId, 'RETIRED']]);
        const latest = (await latestAct(T2))!;
        await expect(
            applyCrmRuleTemplate(m2, fixture.templateId, { version: 1, expectedApplicationId: latest.id, commandId: 'cmd-a-9-key' }),
        ).rejects.toMatchObject({ details: expect.objectContaining({ reason: 'CRM_RULE_TEMPLATE_RETIRED' }) });
        const back = await rollbackCrmRuleTemplate(m2, fixture.templateId, { expectedApplicationId: latest.id, commandId: 'cmd-r-9-key' });
        expect(back.application?.outcome).toBe('ARCHIVED');
        expect((await listCrmRuleTemplatesForWorkspace(m2)).templates).toEqual([]);
        await setCrmRuleTemplateStatus(admin(), fixture.templateId, 'ACTIVE');
    });
});

describe('the database', () => {
    it('keeps versions and acts as written, and every act inside its own organization', async () => {
        const version = await prisma.crmRuleTemplateVersion.findFirstOrThrow({ where: { templateId: fixture.templateId, version: 1 } });
        await expect(prisma.crmRuleTemplateVersion.update({ where: { id: version.id }, data: { idleDays: 30 } })).rejects.toThrow(
            /CRM_WRITTEN_ONCE/,
        );
        const act = (await latestAct(T1))!;
        await expect(prisma.crmRuleTemplateApplication.update({ where: { id: act.id }, data: { outcome: 'CREATED' } })).rejects.toThrow(
            /CRM_WRITTEN_ONCE/,
        );
        await expect(prisma.crmRuleTemplate.update({ where: { id: fixture.templateId }, data: { organizationId: orgId[ORG_B] } })).rejects.toThrow(
            /CRM_RULE_TEMPLATE_FROZEN/,
        );

        // Another organization's workspace cannot record an act on A's template, even by hand.
        const m3 = await ctxOf(T3, user.m3);
        const rule = await createCrmAutomationRule(m3, { label: 'Own rule', taskTitle: 'Call' });
        await expect(
            prisma.crmRuleTemplateApplication.create({
                data: {
                    tenantId: T3,
                    templateId: fixture.templateId,
                    sequence: 1,
                    templateVersion: 1,
                    kind: 'APPLY',
                    outcome: 'CREATED',
                    automationRuleId: rule.id,
                    toRuleRevision: 1,
                    baselineJson: V1 as unknown as Prisma.InputJsonValue,
                    changedJson: [],
                    keptLocalJson: [],
                    commandId: 'forged',
                    actorUserId: user.m3,
                },
            }),
        ).rejects.toThrow(/CRM_RULE_TEMPLATE_OTHER_ORGANIZATION/);
        // Nor skip a step in a workspace's own sequence.
        const t1Rule = fixture.t1Rule;
        await expect(
            prisma.crmRuleTemplateApplication.create({
                data: {
                    tenantId: T1,
                    templateId: fixture.templateId,
                    sequence: act.sequence + 2,
                    templateVersion: 1,
                    kind: 'APPLY',
                    outcome: 'UPDATED',
                    automationRuleId: t1Rule,
                    toRuleRevision: 1,
                    changedJson: [],
                    keptLocalJson: [],
                    commandId: 'skipped',
                    actorUserId: user.m1,
                },
            }),
        ).rejects.toThrow(/CRM_RULE_TEMPLATE_SEQUENCE/);
    });

    it('shows a workspace only its own acts, and none once CRM is gone', async () => {
        const rows = await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL ROLE app_user`);
            await tx.$executeRawUnsafe(`SELECT set_config('app.tenant_id', $1, true)`, T1);
            await tx.$executeRawUnsafe(`SELECT set_config('app.held_modules', $1, true)`, 'CRM');
            const own = await tx.crmRuleTemplateApplication.findMany({ select: { tenantId: true } });
            await tx.$executeRawUnsafe(`SELECT set_config('app.held_modules', $1, true)`, '');
            const without = await tx.crmRuleTemplateApplication.count();
            return { own, without };
        });
        expect(new Set(rows.own.map((r) => r.tenantId))).toEqual(new Set([T1]));
        expect(rows.without).toBe(0);
    });
});

describe('losing CRM', () => {
    it('takes the templates away from the organization and its workspaces', async () => {
        await prisma.organizationModuleGrant.deleteMany({ where: { organizationId: orgId[ORG_A] } });
        await expect(getCrmRuleTemplate(admin(), fixture.templateId)).rejects.toMatchObject({
            details: expect.objectContaining({ reason: 'MODULE_NOT_HELD' }),
        });
        const m1 = await ctxOf(T1, user.m1);
        expect(m1.heldModules).toEqual([]);
        await expect(listCrmRuleTemplatesForWorkspace(m1)).rejects.toThrow();
        await expect(
            applyCrmRuleTemplate(m1, fixture.templateId, { version: 2, expectedApplicationId: null, commandId: 'cmd-a-x-key' }),
        ).rejects.toThrow();
    });
});
