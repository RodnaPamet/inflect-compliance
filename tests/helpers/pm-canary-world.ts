/**
 * A workspace with one project whose every record says one word, for the canary
 * (Islestone module 8.4a; Islestone's roadmap 8.4, same licensor):
 * `tests/integration/pm-project-canary.test.ts` asks every read of the module as
 * somebody who may not see that project, and the word must come back nowhere.
 *
 * Beside the marked project stands an open one of the same team, whose records
 * point at the marked one wherever a record can (a relation, a page's link, a
 * goal, a cycle, a list of people): what leaks is mostly not a project's own list
 * but the other end of such a link.
 *
 * Built once per suite, by the use cases where one writes the record a person
 * would read back, and by rows where only a job, a provider or an agent writes it.
 * `pm-canary-records.ts` says which models the word has to reach.
 */
import { randomBytes, randomUUID } from 'node:crypto';

import type { AttachmentParent, PrismaClient, Role } from '@prisma/client';
import * as Y from 'yjs';

import type { FilePlace } from '@/app-layer/repositories/pm/FileRepository';
import type { RequestContext } from '@/app-layer/types';
import { createAgentProposal } from '@/app-layer/usecases/agent-proposals';
import { attachFileInTx } from '@/app-layer/usecases/pm/file-upload';
import { createApiKey } from '@/app-layer/usecases/api-keys';
import { setProjectBillableDefault, setProjectRate } from '@/app-layer/usecases/pm/billable-rate';
import { createChecklist, saveChecklistVersion } from '@/app-layer/usecases/pm/checklist';
import { completeChecklistRecord, getChecklistRecord, recordCheckResult, startChecklistRecord } from '@/app-layer/usecases/pm/checklist-record';
import { addCustomFieldOption, createCustomField, deleteCustomFieldOption, setWorkItemCustomFieldValue, updateCustomField, updateCustomFieldOption } from '@/app-layer/usecases/pm/custom-field';
import { createCycle, setWorkItemCycle } from '@/app-layer/usecases/pm/cycle';
import { createDashboard, setDashboardWidgets } from '@/app-layer/usecases/pm/dashboard';
import { setElectricalDesignSettings } from '@/app-layer/usecases/pm/electrical-design-settings';
import { createEquipment } from '@/app-layer/usecases/pm/electrical-equipment';
import { createFirm, putPersonInFirm } from '@/app-layer/usecases/pm/firms';
import { setProjectTypeField } from '@/app-layer/usecases/pm/field-set';
import { createGoal } from '@/app-layer/usecases/pm/goal';
import { createInitiative, setProjectInitiative } from '@/app-layer/usecases/pm/initiative';
import { createIntakeForm, updateIntakeForm } from '@/app-layer/usecases/pm/intake-form';
import { sendIntakeRequest } from '@/app-layer/usecases/pm/intake-request';
import { setProjectIntake } from '@/app-layer/usecases/pm/intake-settings';
import { createLabel } from '@/app-layer/usecases/pm/label';
import { createMilestone, deleteMilestone, setWorkItemMilestone, updateMilestone } from '@/app-layer/usecases/pm/milestone';
import { createPage, deletePage, movePage, renamePage, restorePage } from '@/app-layer/usecases/pm/page';
import { addPageComment, deletePageComment, editPageComment, resolvePageComment } from '@/app-layer/usecases/pm/page-comment';
import { storePageContent } from '@/app-layer/usecases/pm/page-content-store';
import { watchPage } from '@/app-layer/usecases/pm/page-links';
import { createProject, deleteProject, restoreProject, setProjectArchived, updateProject } from '@/app-layer/usecases/pm/project';
import { makeProjectPrivate, takeOutOfProject } from '@/app-layer/usecases/pm/project-access';
import { saveProjectAsTemplate } from '@/app-layer/usecases/pm/project-template';
import { inviteProjectGuest } from '@/app-layer/usecases/pm/project-guests';
import { setProjectTokenBudget } from '@/app-layer/usecases/pm/project-token-budget';
import { saveGuestSettings } from '@/app-layer/usecases/pm/guest-settings';
import { setPublicLinksOn } from '@/app-layer/usecases/pm/public-link';
import { addRecipientListAsWatchers, changeRecipientListMembers, createRecipientList, setRecipientListArchived, updateRecipientList } from '@/app-layer/usecases/pm/recipient-list';
import { setWorkItemRecurrence } from '@/app-layer/usecases/pm/recurrence';
import { createSavedView, deleteSavedView, updateSavedView } from '@/app-layer/usecases/pm/saved-view';
import { draftStatusReport, fileStatusReport, saveStatusReportTexts } from '@/app-layer/usecases/pm/status-report';
import { createStatusReportDefinition, setStatusReportDefinitionArchived, updateStatusReportDefinition } from '@/app-layer/usecases/pm/status-report-definition';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { addTimeEntry, startTimer } from '@/app-layer/usecases/pm/time-entry';
import { setTimeSettings } from '@/app-layer/usecases/pm/timesheet';
import { createWebhook, deleteWebhook, replaceWebhookSecret, sendDeliveryAgain, sendFailedDeliveriesAgain, sendWebhookTest, updateWebhook } from '@/app-layer/usecases/pm/webhook';
import { createWorkItem, deleteWorkItem, setWorkItemState, setWorkItemWaitingOn } from '@/app-layer/usecases/pm/work-item';
import { bulkDeleteWorkItems } from '@/app-layer/usecases/pm/work-item-bulk';
import { addComment, addWatcher, addWorkItemLink } from '@/app-layer/usecases/pm/work-item-collab';
import { setWorkItemGoal } from '@/app-layer/usecases/pm/work-item-goal';
import { addWorkItemRelation } from '@/app-layer/usecases/pm/work-item-relations';
import { sendWorkItemReview, setWorkItemReviewSteps } from '@/app-layer/usecases/pm/work-item-review';
import { createWorkItemTemplate, deleteWorkItemTemplate, updateWorkItemTemplate } from '@/app-layer/usecases/pm/work-item-template';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { listWorkflowStates } from '@/app-layer/usecases/pm/workflow-state';
import { PM_API_KEY_SCOPES } from '@/lib/modules/pm/contract/api-keys';
import { pmGuestPermissions } from '@/lib/modules/pm/contract/guest-routes';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { runInPmContext } from '@/lib/pm/db-context';
import { replaceDocContent } from '@/lib/pm/pages/projection';
import { encryptField, hashForLookup } from '@/lib/security/encryption';
import { createTenantWithDek } from '@/lib/security/tenant-key-manager';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from './audit-cleanup';
import { makeRequestContext } from './make-context';
import { asChecklistInput } from './pm-checklist-world';

/** The word. No other text of the workspace holds it, and no generated id can. */
export const MARK = 'zqxcanary';
/** The marked project's prefix: a prefix is at most ten letters, and a key says it. */
export const MARK_PREFIX = 'ZQXCANARY';

/** The open project's own word, said wherever the marked one is in the other: a read that says this one and not the other has teeth. */
export const PLAIN = 'qzvplain';
const PLAIN_PREFIX = 'QZVPLAIN';

const marked = (what: string): string => `${MARK} ${what}`;
const plain = (what: string): string => `${PLAIN} ${what}`;
const DAY = 86_400_000;
const dateOnly = (offset: number): string => new Date(Date.now() + offset * DAY).toISOString().slice(0, 10);
const midnight = (offset: number): Date => new Date(`${dateOnly(offset)}T00:00:00.000Z`);
const HEX64 = 'a'.repeat(64);

/** Every switch open: a closed one answers everybody 404, and a leak behind it would wait for the day it opens. */
const SWITCHES: Readonly<Record<string, string>> = {
    PM_FILES: '1',
    PM_FILE_UPLOAD_STAGING_PATH: '/tmp/pm-canary',
    PM_IMPORTS: '1',
    PM_IMPORT_JIRA: '1',
    PM_IMPORT_LINEAR: '1',
    PM_CALENDAR_SYNC: '1',
    PM_STATUS_REPORT_SENDING: '1',
    PM_WORKSPACE_EXPORT: '1',
    PM_INTAKE_PUBLIC_FORMS: '1',
    PM_PUBLIC_LINKS: '1',
    PM_PROJECT_GUESTS: '1',
    PM_SLACK: '1',
    PM_SLACK_APP_ID: 'A0CANARY',
    PM_SLACK_CLIENT_ID: 'canary.client',
    PM_SLACK_CLIENT_SECRET: 'canary-client-placeholder', // pragma: allowlist secret — a made-up value that opens the switch
    PM_SLACK_SIGNING_SECRET: 'canary-signing-placeholder', // pragma: allowlist secret — a made-up value that opens the switch
    APP_URL: 'http://localhost:3000',
};

/** Who is in the workspace, by the role they hold in the module. */
export type CanaryPerson = 'owner' | 'admin' | 'member' | 'viewer' | 'guest' | 'insider';
const PEOPLE: Readonly<Record<CanaryPerson, { role: Role; module: string }>> = {
    owner: { role: 'OWNER', module: 'OWNER' },
    admin: { role: 'ADMIN', module: 'ADMIN' },
    member: { role: 'EDITOR', module: 'MEMBER' },
    viewer: { role: 'READER', module: 'VIEWER' },
    // A guest of the open project, and of no other (8.4f): the workspace role is what makes them one.
    guest: { role: 'PROJECT_GUEST', module: 'GUEST' },
    // A Member like the other, and in the marked project once it is private.
    insider: { role: 'EDITOR', module: 'MEMBER' },
};

/** The ids a path or a query names, of one project's records and of the workspace's own. */
export type CanaryIds = Readonly<Record<string, string>>;

export class PmCanaryWorld {
    readonly tenantId = `pm-canary-${randomUUID().slice(0, 8)}`;
    readonly users = {} as Record<CanaryPerson, string>;
    private orgId = '';
    private readonly saved = Object.fromEntries(['MODULE_PREVIEW_PM_TENANTS', ...Object.keys(SWITCHES)].map((k) => [k, process.env[k]]));
    teamId = '';
    typeId = '';
    /** The project the shut out lose with {@link makePrivate}, and its records, by the name a route gives each. */
    marked: CanaryIds = {};
    /** When each marked project became private, by its id: this one before all of its records, so that the audit log has an entry of each from after it. */
    readonly closedAt = new Map<string, Date>();
    /** The project everybody sees, and its records. */
    open: CanaryIds = {};
    /** The workspace's own records that both projects hang from. */
    shared: CanaryIds = {};
    /** An API key of the Owner's with every scope of the module, limited to the open project. */
    key = '';
    keyId = '';
    /** The same with no limit to projects. */
    wholeKey = '';

    constructor(readonly prisma: PrismaClient) {}

    /** A person's own context, as a usecase takes it; `role`, where the workspace gives them another one than the world did. */
    as(who: CanaryPerson, role: Role = PEOPLE[who].role): RequestContext {
        const { module } = PEOPLE[who];
        const moduleRoles = { PM: module };
        // The most that a listed request of a guest holds, asking the least of a project: it sees every one that names them.
        const guest = who === 'guest' ? { projectGuest: { needs: 'READ' as const } } : {};
        const appPermissions = who === 'guest' ? { ...getPermissionsForRole(role), ...pmGuestPermissions({ needs: 'CONTRIBUTE' }) } : withModuleRoles(getPermissionsForRole(role), moduleRoles as never);
        return makeRequestContext(role, {
            requestId: randomUUID(),
            tenantId: this.tenantId,
            tenantSlug: this.tenantId,
            userId: this.users[who],
            heldModules: ['PM'],
            moduleRoles,
            appPermissions,
            ...guest,
        });
    }

    async build(): Promise<void> {
        const { prisma, tenantId } = this;
        Object.assign(process.env, SWITCHES, { MODULE_PREVIEW_PM_TENANTS: tenantId });
        this.orgId = (await prisma.organization.create({ data: { name: tenantId, slug: tenantId } })).id;
        await createTenantWithDek({ id: tenantId, name: tenantId, slug: tenantId, organization: { connect: { id: this.orgId } } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: this.orgId, module: 'PM' } });
        for (const [who, { role, module }] of Object.entries(PEOPLE) as Array<[CanaryPerson, (typeof PEOPLE)[CanaryPerson]]>) {
            const email = `${who}-${tenantId}@example.com`;
            this.users[who] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `The ${who}` } })).id;
            await prisma.tenantMembership.create({ data: { tenantId, userId: this.users[who], role } });
            if (who !== 'guest') await prisma.tenantModuleRole.create({ data: { tenantId, userId: this.users[who], module: 'PM', role: module } });
        }
        const owner = this.as('owner');
        this.teamId = (await createTeam(owner, { name: 'Site' })).id;
        this.typeId = (await listWorkItemTypes(owner))[0]!.id;
        await this.workspace(owner);
        this.open = await this.project(owner, plain('project'), PLAIN_PREFIX, plain);
        this.marked = await this.project(owner, marked('project'), MARK_PREFIX, marked);
        await this.between(owner);
        await this.wholeWorkspace(owner);
        const made = await createApiKey(owner, { name: 'canary', scopes: [...PM_API_KEY_SCOPES], moduleLimits: { PM: { projectIds: [this.open.projectId!] } } } as never);
        this.key = made.plaintext;
        this.keyId = made.id;
        this.wholeKey = (await createApiKey(owner, { name: 'canary of every project', scopes: [...PM_API_KEY_SCOPES], moduleLimits: { PM: { projectIds: null } } } as never)).plaintext;
    }

    /**
     * The marked project is private from the moment it stands, with everybody of the
     * module but the Guest in it: whatever {@link build} does in it, the audit log
     * hears of a private project.
     */
    private async close(projectId: string): Promise<void> {
        const { users } = this;
        // Before the act, so that its own entry in the audit log is read too.
        this.closedAt.set(projectId, new Date());
        await makeProjectPrivate(this.as('owner'), projectId, { userIds: [users.owner, users.admin, users.member, users.viewer, users.insider] });
    }

    /**
     * Everybody but the insider leaves the marked project, after everything above was
     * done in it. Whoever was assigned, asked, watching or told stays so: the job that
     * takes them off (`pm-access-cleanup`) is not run here, since what a read answers
     * must not wait for it.
     */
    async makePrivate(): Promise<void> {
        const { prisma, tenantId, users } = this;
        for (const who of ['admin', 'member', 'viewer', 'owner'] as const) await takeOutOfProject(this.as('owner'), this.marked.projectId!, users[who]);
        // The open project has its people written too, as rows, which no act leaves: they say nothing while it is open.
        await prisma.projectMember.create({ data: { tenantId, projectId: this.open.projectId!, userId: users.insider, addedById: users.owner } });
        // The guest's one project, as an accepted invitation leaves it (`tests/integration/pm-project-guests.test.ts` lets one in by the use cases).
        await prisma.projectMember.create({ data: { tenantId, projectId: this.open.projectId!, userId: users.guest, addedById: users.owner, guestLevel: 'CONTRIBUTE' } });
    }

    /** A deleted project of each word, the marked one private with nobody in it (f5): what is listed as deleted is asked too. */
    async withDeletedProjects(): Promise<void> {
        const owner = this.as('owner');
        for (const [say, keyPrefix, isPrivate] of [[plain, `${PLAIN_PREFIX}B`, false], [marked, `${MARK_PREFIX}B`, true]] as const) {
            const from = new Date();
            const { id } = await createProject(owner, { teamId: this.teamId, name: say('deleted project'), keyPrefix, ...(isPrivate ? { isPrivate } : {}) });
            if (isPrivate) this.closedAt.set(id, from);
            await deleteProject(owner, id);
        }
    }

    /** What belongs to the workspace or its team, named plainly: both projects' records hang from it. */
    private async workspace(owner: RequestContext): Promise<void> {
        const { teamId, users } = this;
        await setTimeSettings(owner, { currency: 'EUR', approvalRequired: true });
        await setElectricalDesignSettings(owner, { enabled: true });
        await setPublicLinksOn(owner, true);
        await saveGuestSettings(owner, { guestsOn: true, levels: ['READ', 'COMMENT', 'CONTRIBUTE'] });
        const goal = await createGoal(owner, { title: 'Finish the season' });
        const initiative = await createInitiative(owner, { name: 'Outdoor works', goalId: goal.id });
        const cycle = await createCycle(owner, { teamId, startsOn: dateOnly(-3), endsOn: dateOnly(10) });
        const label = await createLabel(owner, { name: 'Steel' });
        const { firmId } = await createFirm(owner, { name: 'Harbour Works' });
        await putPersonInFirm(owner, firmId, users.member);
        const list = await createRecipientList(owner, null, { name: 'Everybody', userIds: [users.admin, users.member] });
        const equipment = await createEquipment(owner, { kind: 'pv-module', manufacturer: 'Acme', model: 'M400', values: { pmaxWp: 400 } } as never);
        const states = await listWorkflowStates(owner, teamId);
        const agent = await this.agent();
        this.shared = {
            goalId: goal.id,
            initiativeId: initiative.id,
            cycleId: cycle.id,
            labelId: label.id,
            workspaceListId: list.id,
            equipmentId: equipment.id,
            startedStateId: states.find((s) => s.category === 'STARTED')!.id,
            completedStateId: states.find((s) => s.category === 'DONE')!.id,
            teamId,
            typeId: this.typeId,
            userId: users.member,
            agentId: agent,
        };
    }

    private async agent(): Promise<string> {
        const { prisma, tenantId, users } = this;
        const system = await prisma.aiSystem.create({ data: { tenantId, name: 'Host', ownerUserId: users.owner } });
        const agent = await prisma.registeredAgent.create({
            data: {
                tenantId, aiSystemId: system.id, name: 'Helper', autonomyLevel: 2, dataAccessScope: 'WRITE_TENANT_DATA', reversibility: 'REVERSIBLE',
                provenance: 'FIRST_PARTY', ownerUserId: users.owner, status: 'ACTIVE', riskTier: 'LOW', riskTierScoredAt: new Date(),
            },
        });
        return agent.id;
    }

    /** One project with a record of every kind, each saying what `say` makes of its name. */
    private async project(owner: RequestContext, name: string, keyPrefix: string, say: (what: string) => string): Promise<CanaryIds> {
        const { prisma, tenantId, teamId, typeId, users, shared } = this;
        const member = this.as('member');
        const projectId = (await createProject(owner, { teamId, name, keyPrefix })).id;
        if (keyPrefix === MARK_PREFIX) await this.close(projectId);
        const { version: asItStands } = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });
        await setProjectInitiative(owner, projectId, { initiativeId: shared.initiativeId! }, asItStands);
        // Somebody of another company who has not answered yet (8.4g): their address is on the page of its people, for whoever may invite.
        await inviteProjectGuest(owner, projectId, { email: `${say('waiting').replace(' ', '.')}-${tenantId}@example.com`, level: 'READ' });

        const milestone = await createMilestone(owner, projectId, { name: say('milestone'), dueDate: dateOnly(5) });
        const field = await createCustomField(owner, projectId, { name: say('field'), type: 'TEXT' });
        const choice = await createCustomField(owner, projectId, { name: say('choice'), type: 'SELECT', options: [{ name: say('option') }] } as never);
        const template = await createWorkItemTemplate(owner, projectId, { name: say('template'), title: say('template title'), labelIds: [shared.labelId!] } as never);
        const list = await createRecipientList(owner, projectId, { name: say('list'), userIds: [users.member, users.admin] });

        const newItem = (what: string, over: Record<string, unknown> = {}) => createWorkItem(owner, { projectId, typeId, title: say(what), ...over } as never);
        const item = await newItem('item', {
            description: say('description'), assigneeId: users.member, milestoneId: milestone.id, cycleId: shared.cycleId, goalId: shared.goalId, labelIds: [shared.labelId],
            startDate: dateOnly(-5), dueDate: dateOnly(-1), stateId: shared.startedStateId, customFields: { [field.id]: say('value'), [choice.id]: choice.options[0]!.id },
        });
        const part = await newItem('sub-item', { parentId: item.id, assigneeId: users.admin, dueDate: dateOnly(3), cycleId: shared.cycleId });
        const waits = await newItem('waiting item', { assigneeId: users.member, dueDate: dateOnly(1), startDate: dateOnly(0) });
        await setWorkItemWaitingOn(owner, waits.id, { userId: users.admin });
        await addWorkItemRelation(owner, item.id, { type: 'BLOCKS', toId: waits.id });
        await setWorkItemCustomFieldValue(owner, waits.id, field.id, say('second value'));
        await newItem('done item', { stateId: shared.completedStateId });
        const gone = await newItem('deleted item');
        await deleteWorkItem(owner, gone.id);
        await addWatcher(owner, item.id, users.viewer);
        const comment = await addComment(owner, item.id, { body: this.telling(say('comment'), users.member) } as never);
        await addComment(member, item.id, { body: say('reply'), parentCommentId: comment.id } as never);
        const link = await addWorkItemLink(owner, item.id, { type: 'PULL_REQUEST', location: `https://example.com/${keyPrefix.toLowerCase()}/pull/1`, title: say('link') } as never);
        await setWorkItemRecurrence(owner, waits.id, { frequency: 'WEEKLY', interval: 1, weekdays: [], leadDays: 0, firstOn: dateOnly(7) } as never);
        await setWorkItemReviewSteps(owner, waits.id, { steps: [{ name: say('review step'), mode: 'ALL', dueInWorkingDays: 1, memberIds: [users.admin], recipientListIds: [list.id] }] } as never);
        await sendWorkItemReview(owner, waits.id);

        const entry = await addTimeEntry(member, { workItemId: item.id, workDate: this.monday().toISOString().slice(0, 10), minutes: 30, billable: true, description: say('time') });
        await setProjectRate(owner, projectId, { effectiveFrom: dateOnly(-30), hourlyRateMinor: 5_000 });

        const page = await createPage(owner, { projectId, title: say('page') });
        await this.write(page.id, say('page text'));
        await prisma.pageVersion.create({ data: { tenantId, pageId: page.id, number: 1, origin: 'SAVED', name: say('version'), contentJson: JSON.stringify(this.doc(say('version text'))), schemaRevision: 1, createdByUserId: users.member } });
        const version = await prisma.pageVersion.findFirstOrThrow({ where: { tenantId, pageId: page.id, origin: 'SAVED' } });
        const pageComment = await addPageComment(owner, page.id, { body: this.telling(say('page comment'), users.member) } as never);
        await watchPage(member, page.id);
        await prisma.pageItemMention.create({ data: { tenantId, pageId: page.id, workItemId: item.id } });
        const sketch = await createPage(owner, { projectId, title: say('drawing'), kind: 'CANVAS', canvasKind: 'ELECTRICAL_DESIGN' } as never);
        await deletePage(owner, (await createPage(owner, { projectId, title: say('deleted page') })).id);

        const checklist = await createChecklist(owner, projectId, {
            name: say('checklist'),
            description: say('checklist text'),
            sections: [{ title: say('section'), signOffRequired: true, checks: [{ title: say('check'), guidance: say('guidance') }] }],
        } as never);
        const shape = checklist.checklist.current;
        const short = await createChecklist(owner, projectId, { name: say('short checklist'), sections: [{ title: say('only section'), checks: [{ title: say('only check') }] }] } as never);
        const started = await startChecklistRecord(owner, { checklistId: short.checklist.id, projectId, name: say('finished record'), recipientListId: list.id } as never);
        const only = await prisma.checklistCheck.findFirstOrThrow({ where: { tenantId, section: { version: { checklistId: short.checklist.id } } } });
        await recordCheckResult(owner, started.id, only.id, { value: 'PASSED', remark: say('fine') });
        const { version: startedVersion } = await getChecklistRecord(owner, started.id);
        await completeChecklistRecord(owner, started.id, startedVersion);
        const record = await startChecklistRecord(owner, { checklistId: checklist.checklist.id, projectId, workItemId: item.id, name: say('record'), signers: { [shape.sections[0]!.sectionKey]: users.member } } as never);
        const check = await prisma.checklistCheck.findFirstOrThrow({ where: { tenantId, section: { version: { checklistId: checklist.checklist.id } } } });
        await recordCheckResult(member, record.id, check.id, { value: 'FAILED', remark: say('remark'), workItem: { existingId: waits.id } });

        await saveChecklistVersion(owner, projectId, checklist.checklist.id, { ...asChecklistInput(checklist.checklist), description: say('second version') }, checklist.checklist.currentVersionNumber);

        await setProjectIntake(owner, projectId, { enabled: true, notifyUserIds: [users.admin, users.member] } as never);
        const definition = { intro: say('intro'), confirmation: say('thanks'), fields: [{ id: 'f1', kind: 'SHORT_TEXT', label: say('question'), required: false }], requester: { name: 'OPTIONAL', email: 'OPTIONAL' } };
        const form = await createIntakeForm(owner, { projectId, name: say('form'), access: 'MEMBERS', definition, published: true } as never);
        const request = await sendIntakeRequest(owner, form.id, { title: say('request'), body: say('request text'), answers: {} });

        const definitionOfReport = await createStatusReportDefinition(owner, projectId, { name: say('report'), frequency: 'WEEKLY', sections: ['SUMMARY', 'FIGURES', 'BLOCKED', 'NEXT'], ownerUserId: users.member, recipientListId: list.id, autoDraft: false } as never);
        const draft = await draftStatusReport(owner, projectId, { definitionId: definitionOfReport.id, ...this.lastWeek() });
        const report = await saveStatusReportTexts(owner, draft.id, { sections: [{ key: 'SUMMARY', text: say('summary') }] }, draft.version);
        await fileStatusReport(owner, report.id, report.version);

        // Last: a required field would ask a value of every item made before.
        await setProjectTypeField(owner, projectId, { typeId, customFieldId: field.id, requirement: 'REQUIRED' } as never);
        const view = await createSavedView(owner, { name: say('view'), visibility: 'SHARED', projectId, layout: 'LIST', config: { filters: {}, sort: 'manual', laneBy: 'none' } } as never);
        return {
            projectId, milestoneId: milestone.id, fieldId: field.id, templateId: template.id, listId: list.id, workItemId: item.id, partId: part.id, waitsId: waits.id, goneId: gone.id,
            commentId: comment.id, linkId: link.id, entryId: entry.id, pageId: page.id, versionId: version.id, pageCommentId: pageComment.id, sketchId: sketch.id,
            checklistId: checklist.checklist.id, checkId: check.id, recordId: record.id, finishedRecordId: started.id, formId: form.id, requestId: request.id,
            definitionId: definitionOfReport.id, reportId: report.id, viewId: view.id, key: `${keyPrefix}-${item.number}`,
            ...(await this.rowsOf({ projectId, itemId: item.id, waitsId: waits.id, pageId: page.id, milestoneId: milestone.id, recordId: record.id, keyPrefix, say })),
        };
    }

    /** What only a job, an agent, a provider or another service writes, as it would write it. */
    private async rowsOf(at: { projectId: string; itemId: string; waitsId: string; pageId: string; milestoneId: string; recordId: string; keyPrefix: string; say: (what: string) => string }): Promise<CanaryIds> {
        const { prisma, tenantId, users, shared } = this;
        const { projectId, itemId, waitsId, pageId, recordId, say } = at;
        const sealed = (value: unknown) => encryptField(typeof value === 'string' ? value : JSON.stringify(value));

        /** A file found clean and attached the way an upload's end attaches it, with its name's search words. */
        const file = async (what: string, parent: AttachmentParent, place: Partial<FilePlace>) => {
            const id = randomUUID();
            const now = new Date();
            const month = `${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
            const by = this.as('member');
            return runInPmContext(by, async (db) => {
                const stored = await db.storedFile.create({
                    data: {
                        id, tenantId, provider: 'LOCAL', fileName: `${say(what)}.txt`, byteCount: BigInt(4), uploadedByUserId: users.member, check: 'CLEAN', checkedAt: now, checkEngine: 'test', contentType: 'text/plain', sha256: HEX64,
                        storageKey: `tenants/${tenantId}/pm-files/${month}/${id}`,
                    },
                });
                const attached = await attachFileInTx(db, by, stored, { parent, workItemId: null, pageId: null, checkResultId: null, checklistRecordId: null, commentId: null, placement: 'LISTED', ...place });
                return { storedFileId: id, attachmentId: attached.id };
            });
        };
        const result = await prisma.checkResult.findFirstOrThrow({ where: { tenantId, recordId } });
        const onItem = await file('file', 'WORK_ITEM', { workItemId: itemId });
        const onPage = await file('page file', 'PAGE', { pageId });
        const evidence = await file('evidence', 'CHECK_RESULT', { checkResultId: result.id });
        await prisma.fileUpload.create({ data: { tenantId, uploadedByUserId: users.member, parent: 'WORK_ITEM', workItemId: itemId, fileName: sealed(say('upload')), byteCount: 4, expiresAt: new Date(Date.now() + DAY) } });

        const rule = await prisma.pmAutomationRule.create({
            data: {
                tenantId, projectId, name: say('rule'), description: say('rule text'), status: 'ENABLED', triggerEvent: 'WORK_ITEM_CREATED', actionType: 'NOTIFY',
                actionConfigJson: sealed({ words: say('words'), userIds: [users.member] }), createdByUserId: users.admin, updatedByUserId: users.admin,
            },
        });
        const execution = await prisma.pmAutomationExecution.create({
            data: {
                tenantId, ruleId: rule.id, ruleVersion: 1, triggerEvent: 'WORK_ITEM_CREATED', entityType: 'WorkItem', entityId: itemId, idempotencyKey: randomUUID(), triggeredBy: 'EVENT', payloadJson: { title: say('item') },
                status: 'FAILED', failureReason: 'CONFLICT', failureDetail: say('detail'), startedAt: new Date(), finishedAt: new Date(),
            },
        });
        await prisma.automationEvent.create({ data: { tenantId, event: 'WORK_ITEM_UPDATED', entityType: 'WorkItem', entityId: itemId, projectId, stableKey: randomUUID(), actorType: 'USER', dataJson: {} } });
        await prisma.automationCreatedWorkItem.create({ data: { tenantId, ruleId: rule.id, sourceEntityId: itemId, workItemId: waitsId } });
        const round = await prisma.workItemReviewRound.findFirstOrThrow({ where: { tenantId, workItemId: waitsId } });
        await prisma.automationReviewStepAddition.create({ data: { tenantId, ruleId: rule.id, roundId: round.id, workItemId: waitsId } });

        const webhook = await prisma.webhook.create({
            data: { tenantId, projectId, name: say('webhook'), urlEncrypted: sealed(`https://${say('host').replace(' ', '-')}.example.com/x`), urlHost: `${say('host').replace(' ', '-').toLowerCase()}.example.com`, signingSecretEncrypted: sealed('made-up'), eventNames: ['WORK_ITEM_CREATED'], createdByUserId: users.admin, updatedByUserId: users.admin },
        });
        // A link of a private project is one that should not be (8.4e): no use case makes it, and none may list it.
        const lastDay = new Date(`${dateOnly(20)}T00:00:00Z`);
        await prisma.publicLink.createMany({ data: [{ projectId }, { pageId }].map((of) => ({ tenantId, ...of, tokenHash: randomBytes(32).toString('hex'), lastDay, createdByUserId: users.member })) });
        const delivery = await prisma.webhookDelivery.create({
            data: { tenantId, webhookId: webhook.id, cause: 'EVENT', eventName: 'WORK_ITEM_CREATED', entityType: 'WorkItem', entityId: itemId, idempotencyKey: `whd_${randomUUID().replaceAll('-', '')}`, payloadJson: sealed({ title: say('item') }), occurredAt: new Date(), status: 'FAILED', finishedAt: new Date(), attemptCount: 1 } as never,
        });
        await prisma.webhookDeliveryAttempt.create({ data: { tenantId, deliveryId: delivery.id, attemptNumber: 1, startedAt: new Date(), finishedAt: new Date(), httpStatus: 500 } });

        const imported = await prisma.workImport.create({
            data: {
                tenantId, sourceKind: 'CSV', sourceWorkspaceId: HEX64, status: 'COMPLETED', importStartedAt: new Date(), completedAt: new Date(), startedByUserId: users.admin, actingUserId: users.admin,
                scopeEncrypted: sealed({ kind: 'csv', version: 1, fileName: 'work.csv', sha256: HEX64, shape: { encoding: 'utf-8', encodingCertain: true, delimiter: ',', headers: ['Title'], rowCount: 1, bytes: 10 }, sample: [], columnValues: {} }),
                mappingEncrypted: sealed({ version: 1, target: { kind: 'existing', projectId }, columns: [{ target: 'title' }], defaultTypeId: this.typeId }),
            },
        });
        await prisma.importStagedEntity.create({ data: { tenantId, workImportId: imported.id, ordinal: 0, entityKind: 'WORK_ITEM', sourceEntityId: 'line:0', payloadEncrypted: sealed({ line: 2, cells: [say('staged')] }), contentHash: HEX64, outcome: 'REFUSED', outcomeCode: 'TITLE_MISSING' } as never });
        await prisma.importedEntity.create({ data: { tenantId, sourceKind: 'CSV', sourceWorkspaceId: HEX64, entityKind: 'WORK_ITEM', sourceEntityId: `line:${at.keyPrefix}`, recordId: itemId, firstImportId: imported.id, lastImportId: imported.id, contentHash: HEX64 } });
        await prisma.importPersonMatch.create({ data: { tenantId, workImportId: imported.id, sourceUserId: 'ana', displayNameEncrypted: sealed(say('Ana')), basis: 'NOBODY' } });
        await prisma.importedChange.create({ data: { tenantId, workItemId: itemId, workImportId: imported.id, occurredAt: new Date(), ordinal: 0, changeEncrypted: sealed({ field: 'title', from: say('old title'), to: say('new title'), author: 'Ana' }) } });

        await prisma.intakeBlockedSender.create({ data: { tenantId, projectId, addressHash: HEX64, createdByUserId: users.admin } });
        await prisma.intakeInboundEmail.create({ data: { tenantId, projectId, svixId: randomUUID(), emailId: randomUUID() } });
        const mailed = await prisma.intakeRequest.create({
            data: { tenantId, projectId, channel: 'EMAIL', senderCheck: 'VERIFIED', title: say('mailed request'), requestBody: sealed(say('mailed text')), requesterDisplayName: sealed('Somebody outside'), sourceDedupeHash: hashForLookup(`${at.keyPrefix}-${tenantId}`) },
        });
        await prisma.intakeFollowUp.create({ data: { tenantId, requestId: mailed.id, followUpBody: sealed(say('follow-up')), sourceDedupeHash: hashForLookup(`f-${at.keyPrefix}-${tenantId}`) } });

        await prisma.workItem.update({ where: { id: waitsId }, data: { delegateAgentId: shared.agentId! } });
        const session = await prisma.delegateSession.create({ data: { tenantId, workItemId: waitsId, agentId: shared.agentId!, invocation: 'DELEGATION', startedByUserId: users.member } });
        await prisma.delegateEntry.create({ data: { tenantId, sessionId: session.id, seq: 1, kind: 'PROMPT', authorUserId: users.member, entryText: sealed(say('prompt')) } });
        const proposal = async (moduleAction: string, payload: Record<string, unknown>) =>
            (await prisma.agentProposal.create({ data: { tenantId, kind: 'MODULE', sourceModule: 'PM', moduleAction, moduleScopeId: projectId, payloadJson: sealed({ projectId, title: say('proposed item'), ...payload }), agentId: shared.agentId } as never })).id;
        await prisma.pmProposalResult.create({ data: { tenantId, proposalId: await proposal('work_item', {}), workItemId: itemId } });
        const plan = await prisma.pmPlanResult.create({ data: { tenantId, proposalId: await proposal('plan', { items: [{ title: say('planned item') }] }), projectId, itemCount: 1, milestoneCount: 0, linkCount: 0 } });
        await prisma.pmPlanResultRecord.create({ data: { tenantId, planResultId: plan.id, workItemId: itemId } });

        await prisma.emailCommentAddress.create({ data: { id: randomUUID().replaceAll('-', '').slice(0, 20), tenantId, userId: users.member, workItemId: itemId, tokenHash: hashForLookup(`t-${at.keyPrefix}-${tenantId}`).slice(0, 64), expiresAt: new Date(Date.now() + DAY) } });
        await prisma.inboundCommentEmail.create({ data: { tenantId, userId: users.member, workItemId: itemId, svixId: randomUUID(), emailId: randomUUID() } });
        const connection = await prisma.calendarConnection.upsert({
            where: { tenantId_userId_provider: { tenantId, userId: users.member, provider: 'GOOGLE' } },
            create: { tenantId, userId: users.member, provider: 'GOOGLE', state: 'REVOKED', revokedReason: 'ACCESS_WITHDRAWN' },
            update: {},
        });
        for (const [kind, column, id] of [['WORK_ITEM', 'workItemId', itemId], ['MILESTONE', 'milestoneId', at.milestoneId]] as const)
            await prisma.calendarSyncedEvent.create({ data: { tenantId, connectionId: connection.id, kind, [column]: id, clientEventId: hashForLookup(id).slice(0, 40), pushedDueDate: midnight(1), contentHash: 'b'.repeat(32) } });
        // A key two projects back: a renamed prefix and a moved item keep answering to it.
        await prisma.projectKeyPrefix.create({ data: { tenantId, projectId, prefix: `${at.keyPrefix.slice(0, 9)}X`, retiredAt: new Date() } });
        await prisma.workItemKeyAlias.create({ data: { tenantId, projectId, number: 9_001, workItemId: itemId } });
        await prisma.knowledgeSource.createMany({ data: [{ tenantId, workItemId: itemId, dueAt: new Date() }, { tenantId, pageId, dueAt: new Date() }], skipDuplicates: true });
        return {
            ruleId: rule.id, executionId: execution.id, webhookId: webhook.id, deliveryId: delivery.id, importId: imported.id, mailedRequestId: mailed.id, sessionId: session.id, resultId: result.id,
            attachmentId: onItem.attachmentId, pageAttachmentId: onPage.attachmentId, evidenceId: evidence.attachmentId, storedFileId: onItem.storedFileId,
            ...(await this.runOn(at)),
        };
    }

    /**
     * A run of the agent on the item, as the engine and the module's request leave it,
     * waiting for a person: what it read, what it answered, the comment it proposes and
     * a risk it proposes for the workspace's own register.
     *
     * None of it is marked as somebody's own reading, so that whoever may see the run is
     * shown its text: nothing but the project keeps it from anybody here.
     */
    private async runOn(at: { projectId: string; itemId: string; say: (what: string) => string }): Promise<CanaryIds> {
        const { prisma, tenantId, users, shared } = this;
        const { projectId, itemId, say } = at;
        const sealed = (value: unknown) => encryptField(JSON.stringify(value));
        const run = await prisma.workflowRun.create({
            data: { tenantId, workflowKey: 'agent-profile', status: 'AWAITING_APPROVAL', agentId: shared.agentId, startedByUserId: users.member, readPersonalData: false, summary: sealed(say('run summary')), stepCount: 2 },
        });
        // The request is given its run last, as a start gives it: the database then writes on the run what it is about.
        const request = await prisma.moduleAgentRun.create({ data: { id: randomUUID(), tenantId, module: 'PM', subjectId: itemId, agentId: shared.agentId!, asUserId: users.member, nextAttemptAt: new Date() } });
        await prisma.moduleAgentRun.update({ where: { id: request.id }, data: { runId: run.id, groupId: projectId, nextAttemptAt: null } });
        await prisma.workflowStep.create({ data: { tenantId, runId: run.id, seq: 0, kind: 'READ', status: 'DONE', inputJson: sealed({ about: say('question') }), outputJson: sealed({ text: say('step output') }) } });
        await prisma.workflowStep.create({ data: { tenantId, runId: run.id, seq: 1, kind: 'HUMAN_CHECKPOINT', status: 'PENDING', outputJson: sealed({ message: say('may I go on') }) } });
        const decision = await prisma.aiDecisionLog.create({
            data: { tenantId, feature: 'agentic-run:delegation', provider: 'anthropic', model: 'made-up', inputDigest: 'd'.repeat(64), outputSummary: say('answer'), sessionRef: run.id, agentId: shared.agentId, readPersonalData: false },
        });
        const comment = await createAgentProposal({ ...this.as('owner'), agentId: shared.agentId }, { kind: 'MODULE', moduleAction: { module: 'PM', action: 'comment' }, payload: { workItem: itemId, comment: say('proposed comment') }, rationale: say('reason'), policyCardVersion: 0, origin: { runId: run.id, stepSeq: 0 } } as never);
        const risk = await prisma.agentProposal.create({ data: { tenantId, kind: 'RISK', payloadJson: sealed({ title: say('risk') }), rationale: encryptField(say('risk reason')), agentId: shared.agentId, runId: run.id, stepSeq: 0 } });
        return { runId: run.id, decisionId: decision.id, commentProposalId: comment.id, riskProposalId: risk.id };
    }

    /** The other end of the marked project's links: records of the open project and of the workspace that name one of its records. */
    private async between(owner: RequestContext): Promise<void> {
        const { prisma, tenantId, open, marked: hidden, users } = this;
        await addWorkItemRelation(owner, hidden.workItemId!, { type: 'BLOCKS', toId: open.workItemId! });
        await addWorkItemRelation(owner, open.waitsId!, { type: 'BLOCKS', toId: hidden.waitsId! });
        await addWorkItemRelation(owner, open.workItemId!, { type: 'RELATES', toId: hidden.partId! });
        const page = await createPage(owner, { projectId: null, title: 'Site rules' });
        await this.write(page.id, 'Hard hats everywhere');
        await prisma.pageItemMention.create({ data: { tenantId, pageId: page.id, workItemId: hidden.workItemId! } });
        await watchPage(this.as('member'), page.id);
        const checklist = await createChecklist(owner, null, { name: 'Handover', sections: [{ title: 'Papers', checks: [{ title: 'Signed' }] }] } as never);
        const record = await startChecklistRecord(owner, { checklistId: checklist.checklist.id, projectId: hidden.projectId!, name: marked('shared checklist record') } as never);
        // A report of the open project, filed by somebody who sees what blocks it from the marked one.
        const report = await draftStatusReport(owner, open.projectId!, { definitionId: open.definitionId!, from: dateOnly(-6), to: dateOnly(0) });
        await fileStatusReport(owner, report.id, report.version);
        // A plan of the open project whose agent had read the marked item. Of a type that asks for no field.
        const type = (await listWorkItemTypes(owner)).find((t) => t.id !== this.typeId)!;
        const plan = await createAgentProposal(owner, {
            kind: 'MODULE', moduleAction: { module: 'PM', action: 'plan' }, policyCardVersion: 0,
            payload: { projectId: open.projectId, title: plain('plan'), startOn: dateOnly(1), milestones: [], items: [{ key: 'a', title: plain('planned step'), type: type.name, days: 1 }], reliedOn: [hidden.key, open.key] },
        } as never);
        // New dates of an item the marked one waits for: the change names that one among those that stay.
        const change = await createAgentProposal(owner, {
            kind: 'MODULE', moduleAction: { module: 'PM', action: 'schedule_change' }, policyCardVersion: 0,
            payload: { constraints: [{ workItem: open.waitsId, notBefore: dateOnly(14) }] },
        } as never);
        // One timer a person: it runs on the marked item.
        await startTimer(this.as('member'), { workItemId: hidden.waitsId!, timeZone: 'UTC' });
        Object.assign(this.shared, { workspacePageId: page.id, workspaceChecklistId: checklist.checklist.id, workspaceChecklistRecordId: record.id, blockedReportId: report.id, planProposalId: plan.id, scheduleChangeProposalId: change.id, memberId: users.member });
    }

    /** The workspace's own records that name the marked project: a dashboard, a view, a rule, a webhook, a timesheet, a template made from it. */
    private async wholeWorkspace(owner: RequestContext): Promise<void> {
        const { prisma, tenantId, open, marked: hidden, users } = this;
        const scope = { filters: { projectId: [open.projectId!, hidden.projectId!] } };
        const dashboard = await createDashboard(owner, { name: 'Both sites', visibility: 'SHARED' });
        await setDashboardWidgets(owner, dashboard.id, [{ type: 'COUNTS', title: null, position: { x: 0, y: 0 }, size: { w: 4, h: 4 }, config: { scope, window: { kind: 'weeks', weeks: 4 } } }] as never, dashboard.version);
        const view = await createSavedView(owner, { name: 'Both sites', visibility: 'SHARED', projectId: null, layout: 'LIST', config: { ...scope, sort: 'manual', laneBy: 'none' } } as never);
        const template = await saveProjectAsTemplate(owner, { fromProjectId: hidden.projectId!, name: 'Roof job', confirmPrivate: true } as never);
        const sheet = await prisma.timesheet.create({ data: { tenantId, userId: users.member, weekStart: this.monday(), status: 'SUBMITTED', submittedAt: new Date() } });
        const connection = await prisma.chatConnection.create({ data: { tenantId, provider: 'SLACK', providerWorkspaceId: 'T0CANARY', workspaceNameEncrypted: encryptField('Site chat'), tokenEncrypted: encryptField('made-up'), connectedByUserId: users.owner } });
        await prisma.importSource.create({ data: { tenantId, kind: 'JIRA', sourceHost: 'site.example.com', sourceWorkspaceId: 'ws', label: 'Jira', credentialEncrypted: encryptField('made-up') } });
        Object.assign(this.shared, { dashboardId: dashboard.id, workspaceViewId: view.id, projectTemplateId: template.id, timesheetId: sheet.id, connectionId: connection.id });
    }

    /**
     * Every other act whose entry in the audit log names a record, done by the Owner to
     * one project ({@link build} made each record). It ends with the project deleted and
     * brought back, so it is done when nothing else is asked of it.
     */
    async changeEverything(ids: CanaryIds): Promise<void> {
        const { prisma, users, shared } = this;
        const say = ids === this.marked ? marked : plain;
        const owner = this.as('owner');
        const { projectId, workItemId, partId, waitsId, milestoneId, fieldId, templateId, listId, pageId, sketchId, formId, definitionId, viewId } = ids as Record<string, string>;
        const project = () => prisma.project.findUniqueOrThrow({ where: { id: projectId! } });

        await updateCustomField(owner, projectId!, fieldId!, { name: say('field, renamed') });
        const choice = await prisma.customField.findFirstOrThrow({ where: { projectId: projectId!, type: 'SELECT' } });
        const options = (await addCustomFieldOption(owner, projectId!, choice.id, { name: say('option, added') })).options;
        const added = options.find((o) => o.name === say('option, added'))!;
        await updateCustomFieldOption(owner, projectId!, choice.id, added.id, { name: say('option, renamed') });
        await deleteCustomFieldOption(owner, projectId!, choice.id, added.id);
        await setWorkItemCustomFieldValue(owner, waitsId!, choice.id, options[0]!.id);
        await setProjectTypeField(owner, projectId!, { typeId: this.typeId, customFieldId: fieldId!, requirement: 'OPTIONAL' } as never);

        await updateIntakeForm(owner, formId!, { name: say('form, renamed') }, (await prisma.intakeForm.findUniqueOrThrow({ where: { id: formId! } })).version);
        await updateWorkItemTemplate(owner, projectId!, templateId!, { name: say('template, renamed') } as never);
        await deleteWorkItemTemplate(owner, projectId!, templateId!);
        await updateSavedView(owner, viewId!, { name: say('view, renamed') } as never);
        await deleteSavedView(owner, viewId!);
        const report = { name: say('report, renamed'), frequency: 'WEEKLY', sections: ['SUMMARY'], ownerUserId: users.owner, recipientListId: null, autoDraft: false };
        await updateStatusReportDefinition(owner, projectId!, definitionId!, report as never, (await prisma.statusReportDefinition.findUniqueOrThrow({ where: { id: definitionId! } })).version);
        await setStatusReportDefinitionArchived(owner, projectId!, definitionId!, true);
        await updateRecipientList(owner, projectId!, listId!, { name: say('list, renamed') });
        await changeRecipientListMembers(owner, projectId!, listId!, { add: [users.owner] });
        await addRecipientListAsWatchers(owner, partId!, listId!);
        const spare = await createRecipientList(owner, projectId!, { name: say('spare list') });
        await setRecipientListArchived(owner, projectId!, spare.id, true);

        await renamePage(owner, pageId!, say('page, renamed'), (await prisma.page.findUniqueOrThrow({ where: { id: pageId! } })).version);
        await movePage(owner, pageId!, { parentId: sketchId!, projectId: projectId! } as never);
        const comment = await addPageComment(owner, pageId!, { body: this.telling(say('one more'), users.insider) } as never);
        await addPageComment(owner, pageId!, { body: say('a reply'), parentCommentId: comment.id } as never);
        await editPageComment(owner, pageId!, comment.id, { body: say('for nobody') } as never);
        await resolvePageComment(owner, pageId!, comment.id, true);
        await deletePageComment(owner, pageId!, comment.id);
        await deletePage(owner, pageId!);
        await restorePage(owner, pageId!);

        const webhook = await createWebhook(owner, { projectId: projectId!, name: say('second webhook'), url: `https://${say('a').split(' ')[0]}.example.com/x`, eventNames: ['WORK_ITEM_CREATED'] } as never);
        await updateWebhook(owner, webhook.webhook.id, { name: say('webhook, renamed') } as never, webhook.webhook.version);
        await replaceWebhookSecret(owner, webhook.webhook.id);
        const test = await sendWebhookTest(owner, webhook.webhook.id);
        await prisma.webhookDelivery.updateMany({ where: { id: test.id }, data: { status: 'FAILED', finishedAt: new Date(), nextAttemptAt: null } as never });
        await sendDeliveryAgain(owner, test.id);
        await sendFailedDeliveriesAgain(owner, webhook.webhook.id, { from: new Date(Date.now() - DAY).toISOString(), to: new Date(Date.now() + 60_000).toISOString() });
        await deleteWebhook(owner, webhook.webhook.id);

        await setWorkItemState(owner, waitsId!, { stateId: shared.startedStateId! });
        await setWorkItemGoal(owner, waitsId!, { goalId: shared.goalId! });
        await setWorkItemCycle(owner, waitsId!, { cycleId: shared.cycleId! });
        await updateMilestone(owner, projectId!, milestoneId!, { name: say('milestone, renamed') });
        await setWorkItemMilestone(owner, waitsId!, { milestoneId: milestoneId! });
        await deleteMilestone(owner, projectId!, milestoneId!);
        await bulkDeleteWorkItems(owner, [partId!, workItemId!]);

        await setProjectTokenBudget(owner, projectId!, { budget: 1_000_000 });
        await setProjectBillableDefault(owner, projectId!, { billableByDefault: true }, (await project()).version);
        await setProjectInitiative(owner, projectId!, { initiativeId: null }, (await project()).version);
        await updateProject(owner, projectId!, { name: say('project, renamed') });
        await setProjectArchived(owner, projectId!, true);
        await setProjectArchived(owner, projectId!, false);
        await deleteProject(owner, projectId!);
        await restoreProject(owner, projectId!);
    }

    /** The Monday of the week that ended last Sunday or the one before, which a report and a timesheet may be about. */
    monday(): Date {
        const at = midnight(-7);
        return new Date(at.getTime() - ((at.getUTCDay() + 6) % 7) * DAY);
    }
    lastWeek(): { from: string; to: string } {
        const from = this.monday();
        return { from: from.toISOString().slice(0, 10), to: new Date(from.getTime() + 6 * DAY).toISOString().slice(0, 10) };
    }

    private doc = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
    /** A text that names a person, so that they are told of it. */
    telling = (text: string, userId: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: `${text} ` }, { type: 'personMention', attrs: { id: userId } }] }] });
    private async write(pageId: string, text: string): Promise<void> {
        const doc = new Y.Doc();
        if (!replaceDocContent(doc, this.doc(text))) throw new Error('the page text does not project');
        await storePageContent({ tenantId: this.tenantId, pageId, state: Y.encodeStateAsUpdate(doc), auditFor: [] });
    }

    async end(): Promise<void> {
        const { prisma, tenantId } = this;
        const people = Object.values(this.users);
        for (const [name, was] of Object.entries(this.saved)) {
            if (was === undefined) delete process.env[name];
            else process.env[name] = was;
        }
        await deleteAuditRowsForTenants(prisma, [tenantId]);
        await prisma.tenant.updateMany({ where: { id: tenantId }, data: { deletedAt: new Date() } });
        await prisma.notification.deleteMany({ where: { tenantId } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId } });
        await prisma.apiKeyProjectLimit.deleteMany({ where: { tenantId } });
        await prisma.tenantApiKey.deleteMany({ where: { tenantId } });
        await prisma.knowledgeChunk.deleteMany({ where: { tenantId } });
        // The records first: a project's own go with it, a timesheet's lines and a member's items hold on to theirs.
        await prisma.timeEntry.deleteMany({ where: { tenantId } });
        await prisma.workItem.deleteMany({ where: { tenantId } });
        await prisma.project.deleteMany({ where: { tenantId } });
        await prisma.tenantInvite.deleteMany({ where: { tenantId } });
        await prisma.tenantModuleRole.deleteMany({ where: { tenantId } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId } });
        await prisma.tenant.deleteMany({ where: { id: tenantId } });
        await deleteOrgAuditRowsForOrganizations(prisma, [this.orgId]);
        await prisma.organization.deleteMany({ where: { id: this.orgId } });
        await prisma.userSession.deleteMany({ where: { userId: { in: people } } });
        await deleteAuditRowsForUsers(prisma, people);
        await prisma.user.deleteMany({ where: { id: { in: people } } });
    }
}
