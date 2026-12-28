/**
 * A workspace with something of every kind the PM module exports (Islestone module
 * 8.3a), and beside each what an export must leave out: something deleted, something of
 * one person alone, a secret. The words `KEPT…` are in the export; `GONE…`, `MINE…` and
 * `SECRET…` never are.
 */
import type { PrismaClient } from '@prisma/client';

import { createFirm, putPersonInFirm } from '@/app-layer/usecases/pm/firms';
import { createGoal, deleteGoal } from '@/app-layer/usecases/pm/goal';
import { createInitiative, setProjectInitiative } from '@/app-layer/usecases/pm/initiative';
import { createPage, deletePage } from '@/app-layer/usecases/pm/page';
import { addPageComment } from '@/app-layer/usecases/pm/page-comment';
import { createProject, deleteProject, setProjectArchived } from '@/app-layer/usecases/pm/project';
import { saveProjectAsTemplate } from '@/app-layer/usecases/pm/project-template';
import { createChecklist } from '@/app-layer/usecases/pm/checklist';
import { recordCheckResult, startChecklistRecord } from '@/app-layer/usecases/pm/checklist-record';
import { addComment, deleteComment } from '@/app-layer/usecases/pm/work-item-collab';
import { createCustomField, setWorkItemCustomFieldValue } from '@/app-layer/usecases/pm/custom-field';
import { createCycle } from '@/app-layer/usecases/pm/cycle';
import { createDashboard } from '@/app-layer/usecases/pm/dashboard';
import { createIntakeForm } from '@/app-layer/usecases/pm/intake-form';
import { createLabel } from '@/app-layer/usecases/pm/label';
import { createMilestone } from '@/app-layer/usecases/pm/milestone';
import { createRecipientList } from '@/app-layer/usecases/pm/recipient-list';
import { createSavedView } from '@/app-layer/usecases/pm/saved-view';
import { addTimeEntry } from '@/app-layer/usecases/pm/time-entry';
import { createWebhook } from '@/app-layer/usecases/pm/webhook';
import { createWorkItem, deleteWorkItem } from '@/app-layer/usecases/pm/work-item';
import { addWorkItemRelation } from '@/app-layer/usecases/pm/work-item-relations';
import { createWorkItemTemplate } from '@/app-layer/usecases/pm/work-item-template';
import type { RequestContext } from '@/app-layer/types';
import { runInPmContext } from '@/lib/pm/db-context';

import { checklistContent } from './pm-checklist-world';
import { PmAnalyticsWorld } from './pm-analytics-world';

const day = (d: string) => new Date(`${d}T00:00:00.000Z`);
export const SECRET_URL = 'https://hooks.example.com/SECRET-in-the-path';

/** What the tests ask for by name. */
export interface Planted {
    itemId: string;
    deletedItemId: string;
    pageId: string;
    attachmentId: string;
    pageAttachmentId: string;
}

export class PmExportWorld extends PmAnalyticsWorld {
    planted = {} as Planted;

    constructor(prisma: PrismaClient, prefix: string) {
        super(prisma, prefix);
    }

    /** One stored file on `place`, as the module's own upload leaves it. */
    private async file(owner: RequestContext, name: string, place: { parent: 'WORK_ITEM' | 'PAGE'; workItemId?: string; pageId?: string }): Promise<string> {
        const { tenantId } = this;
        return runInPmContext(owner, async (db) => {
            const id = `sf${this.suite}${Math.random().toString(36).slice(2, 10)}`;
            const createdAt = new Date();
            const stored = await db.storedFile.create({
                data: { id, tenantId, createdAt, storageKey: `tenants/${tenantId}/pm-files/${createdAt.toISOString().slice(0, 7).replace('-', '/')}/${id}`, provider: 'LOCAL', fileName: name, contentType: 'application/pdf', byteCount: BigInt(1234), sha256: 'a'.repeat(64), check: 'CLEAN', checkEngine: 'clamav', checkedAt: new Date(), uploadedByUserId: owner.userId },
            });
            return (await db.attachment.create({ data: { tenantId, storedFileId: stored.id, createdByUserId: owner.userId, ...place } })).id;
        });
    }

    async plant(): Promise<Planted> {
        const { tenantId, projectId, typeId, teamId } = this;
        const owner = this.as('owner');
        const member = this.as('member');
        const label = await createLabel(owner, { name: 'KEPT label' });
        const { firmId } = await createFirm(owner, { name: 'KEPT firm' });
        await putPersonInFirm(owner, firmId, this.users.member!);
        const milestone = await createMilestone(owner, projectId, { name: 'KEPT milestone', dueDate: '2031-04-01' });
        const cycle = await createCycle(owner, { teamId, name: 'KEPT cycle', startsOn: '2031-03-03', endsOn: '2031-03-16' });
        const goal = await createGoal(owner, { title: 'KEPT goal', description: 'KEPT goal text' });
        const goneGoal = await createGoal(owner, { title: 'GONE goal' });
        await deleteGoal(owner, goneGoal.id);
        const initiative = await createInitiative(owner, { name: 'KEPT initiative', goalId: goal.id });
        await setProjectInitiative(owner, projectId, { initiativeId: initiative.id });
        const list = await createRecipientList(owner, null, { name: 'KEPT list', userIds: [this.users.member!] });
        const amount = await createCustomField(owner, projectId, { name: 'KEPT amount', type: 'NUMBER' });

        const item = await createWorkItem(owner, { projectId, typeId, title: 'KEPT item „Ремонт“', description: 'KEPT description', dueDate: '2031-03-20', labelIds: [label.id], milestoneId: milestone.id });
        await setWorkItemCustomFieldValue(owner, item.id, amount.id, 12.5);
        const other = await createWorkItem(owner, { projectId, typeId, title: 'KEPT second item' });
        await addWorkItemRelation(owner, item.id, { type: 'BLOCKS', toId: other.id });
        const gone = await createWorkItem(owner, { projectId, typeId, title: 'GONE item', description: 'GONE description' });
        await addWorkItemRelation(owner, gone.id, { type: 'RELATES', toId: item.id });
        await addComment(member, gone.id, { body: 'GONE with its item' });
        await addComment(member, item.id, { body: 'KEPT comment' });
        const goneComment = await addComment(member, item.id, { body: 'GONE comment' });
        await deleteComment(member, item.id, goneComment.id);
        await deleteWorkItem(owner, gone.id);

        // An archived project is exported; a deleted one is not, nor what is in it.
        const attic = await createProject(owner, { teamId, name: 'KEPT archived project', keyPrefix: 'ATT' });
        await createWorkItem(owner, { projectId: attic.id, typeId, title: 'KEPT item of an archived project' });
        await setProjectArchived(owner, attic.id, true);
        const binned = await createProject(owner, { teamId, name: 'GONE project', keyPrefix: 'BIN' });
        await createWorkItem(owner, { projectId: binned.id, typeId, title: 'GONE with its project' });
        await createMilestone(owner, binned.id, { name: 'GONE milestone', dueDate: null });
        await createPage(owner, { projectId: binned.id, title: 'GONE page of the project' });
        await deleteProject(owner, binned.id);

        const page = await createPage(owner, { projectId, title: 'KEPT page' });
        const wiki = await createPage(owner, { projectId: null, title: 'KEPT page of the workspace' });
        const gonePage = await createPage(owner, { projectId: null, title: 'GONE page' });
        await deletePage(owner, gonePage.id);
        await addPageComment(member, page.id, { body: 'KEPT page comment' });

        await createSavedView(member, { name: 'KEPT shared view', visibility: 'SHARED', projectId, layout: 'LIST', config: {} as never });
        await createSavedView(member, { name: 'MINE alone', visibility: 'PERSONAL', projectId, layout: 'LIST', config: {} as never });
        await createDashboard(member, { name: 'KEPT dashboard', visibility: 'SHARED' });
        await createDashboard(member, { name: 'MINE dashboard', visibility: 'PERSONAL' });
        await addTimeEntry(member, { workItemId: item.id, workDate: '2025-03-11', minutes: 90, description: 'KEPT time' });
        await createIntakeForm(owner, { projectId, name: 'KEPT form', definition: { fields: [] } });
        await createWorkItemTemplate(owner, projectId, { name: 'KEPT template', title: 'KEPT from a template' });
        await saveProjectAsTemplate(owner, { fromProjectId: projectId, name: 'KEPT project template' });
        const { checklist } = await createChecklist(owner, projectId, checklistContent('KEPT checklist'));
        const signed = checklist.current.sections.find((s) => s.signOffRequired)!;
        const record = await startChecklistRecord(member, { projectId, checklistId: checklist.id, signers: { [signed.sectionKey]: this.users.member! } });
        await recordCheckResult(member, record.id, record.sections[0]!.checks[0]!.id, { value: 'FAILED', remark: 'KEPT remark' });
        await createWebhook(owner, { projectId: null, name: 'KEPT webhook', url: SECRET_URL, eventNames: ['WORK_ITEM_CREATED'] });

        // The rest as the module's own code leaves it, written as the person.
        const actor = { createdByUserId: owner.userId };
        await runInPmContext(owner, async (db) => {
            await db.pageContent.updateMany({ where: { pageId: page.id }, data: { contentJson: JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'KEPT body' }] }] }), plainText: 'KEPT body', yjsState: 'SECRETyjs', stateBytes: 9 } });
            await db.pageVersion.create({ data: { tenantId, pageId: page.id, number: 1, origin: 'SAVED', contentJson: JSON.stringify({ type: 'doc', content: [] }), schemaRevision: 1, contributorIds: [], ...actor } });
            await db.workItemLink.create({ data: { tenantId, workItemId: item.id, type: 'URL', location: 'https://example.com/KEPT', title: 'KEPT link', ...actor } });
            await db.workItemKeyAlias.create({ data: { tenantId, projectId: this.otherProjectId, number: 900, workItemId: item.id } });
            await db.workItemKeyAlias.create({ data: { tenantId, projectId: this.otherProjectId, number: 901, workItemId: gone.id } });
            await db.workItemRecurrence.create({ data: { tenantId, sourceWorkItemId: item.id, frequency: 'WEEKLY', interval: 1, weekdays: [1], firstOn: day('2031-03-24'), nextOccurrenceOn: day('2031-03-24'), leadDays: 0, ownerUserId: owner.userId } });
            const round = await db.workItemReviewRound.create({ data: { tenantId, workItemId: item.id, number: 1, createdById: owner.userId } });
            const step = await db.workItemReviewStep.create({ data: { tenantId, roundId: round.id, workItemId: item.id, position: 1, name: 'KEPT review step', dueInWorkingDays: 2 } });
            await db.workItemReviewer.create({ data: { tenantId, stepId: step.id, roundId: round.id, workItemId: item.id, userId: this.users.member!, addedById: owner.userId } });
            await db.mention.create({ data: { tenantId, workItemId: item.id, mentionedUserId: this.users.member!, mentionedById: owner.userId } });
            await db.mention.create({ data: { tenantId, workItemId: gone.id, mentionedUserId: this.users.member!, mentionedById: owner.userId } });
            await db.timeEntry.create({ data: { tenantId, userId: owner.userId, projectId, workItemId: item.id, workDate: day('2025-03-12'), timerStartedAt: new Date(), source: 'TIMER', billable: false, description: 'MINE running', ...actor } });
            await db.timesheet.create({ data: { tenantId, userId: this.users.member!, weekStart: day('2025-03-10'), submittedAt: new Date(), status: 'RETURNED', decidedAt: new Date(), decidedByUserId: owner.userId, returnExplanation: 'KEPT explanation' } });
            await db.billableRate.create({ data: { tenantId, level: 'WORKSPACE', hourlyRateMinor: 5000, effectiveFrom: day('2025-01-01'), ...actor } });
            await db.memberCapacity.create({ data: { tenantId, userId: this.users.member!, effectiveFrom: day('2025-01-06'), weeklyMinutes: 1200, ...actor } });
            await db.timeOff.create({ data: { tenantId, userId: this.users.member!, day: day('2025-05-05'), offType: 'SICK', updatedByUserId: owner.userId, ...actor } });
            await db.intakeRequest.create({ data: { tenantId, projectId, channel: 'EMAIL', title: 'KEPT request', requestBody: 'KEPT request text', requesterDisplayName: 'Ana', requesterAddress: 'ana@example.com', requesterAddressHash: 'SECRET'.padEnd(64, '0'), replyToken: `SECRETreply${this.suite}`, senderCheck: 'VERIFIED' } });
            const def = await db.statusReportDefinition.create({ data: { tenantId, projectId, name: 'KEPT report', frequency: 'WEEKLY', sections: ['SUMMARY'], ...actor } });
            const report = { tenantId, projectId, definitionId: def.id, name: 'KEPT report', factsJson: '{"n":1}', factsReadAt: new Date(), ...actor };
            const filed = await db.statusReport.create({ data: { ...report, periodFrom: day('2025-03-03'), periodTo: day('2025-03-09'), contentJson: '{"text":"KEPT filed"}' } });
            await db.statusReport.updateMany({ where: { id: filed.id }, data: { filedAt: new Date(), filedByUserId: owner.userId, contentHash: 'b'.repeat(64) } });
            await db.statusReport.create({ data: { ...report, periodFrom: day('2025-03-10'), periodTo: day('2025-03-16'), contentJson: '{"text":"MINE draft"}' } });
            const rule = { tenantId, status: 'DISABLED' as const, triggerEvent: 'WORK_ITEM_CREATED', actionType: 'NOTIFY' as const, createdByUserId: owner.userId, updatedByUserId: owner.userId };
            await db.pmAutomationRule.create({ data: { ...rule, name: 'KEPT rule', actionConfigJson: '{"message":"KEPT notice"}' } });
            await db.pmAutomationRule.create({ data: { ...rule, name: 'GONE rule', actionConfigJson: '{}', status: 'ARCHIVED', deletedAt: new Date() } });
            await db.electricalEquipment.create({ data: { tenantId, kind: 'pv-module', manufacturer: 'KEPT', model: 'M1', valuesJson: { pmaxW: 400 }, remark: 'KEPT equipment remark' } });
            await db.workItem.updateMany({ where: { id: item.id }, data: { assigneeId: this.users.member!, delegateAgentId: 'agent-1' } });
            const session = await db.delegateSession.create({ data: { tenantId, workItemId: item.id, agentId: 'agent-1', invocation: 'DELEGATION', startedByUserId: owner.userId } });
            await db.delegateEntry.create({ data: { tenantId, sessionId: session.id, seq: 1, kind: 'RESPONSE', entryText: 'KEPT entry' } });
            const imported = await db.workImport.create({ data: { tenantId, sourceKind: 'CSV', status: 'COMPLETED', sourceWorkspaceId: 'csv', scopeEncrypted: 'SECRETscope', stagedCount: 0, startedByUserId: owner.userId, actingUserId: owner.userId, completedAt: new Date() } });
            await db.importedEntity.create({ data: { tenantId, sourceKind: 'CSV', sourceWorkspaceId: 'csv', entityKind: 'WORK_ITEM', sourceEntityId: '1', sourceKey: 'KEPT-1', recordId: item.id, firstImportId: imported.id, lastImportId: imported.id, contentHash: 'c'.repeat(64) } });
            await db.importedChange.create({ data: { tenantId, workItemId: item.id, workImportId: imported.id, occurredAt: new Date(), ordinal: 1, changeEncrypted: '{"who":"Ana","field":"KEPT field","from":null,"to":"x"}' } });
            await db.workItemTypeField.create({ data: { tenantId, typeId, builtInField: 'dueDate', requirement: 'REQUIRED' } });
            await db.projectIntake.upsert({ where: { projectId_tenantId: { projectId, tenantId } }, create: { tenantId, projectId, enabled: true, emailToken: `SECRETmail${this.suite}` }, update: { enabled: true, emailToken: `SECRETmail${this.suite}` } });
        });
        const attachmentId = await this.file(owner, 'KEPT plan.pdf', { parent: 'WORK_ITEM', workItemId: item.id });
        const pageAttachmentId = await this.file(owner, 'KEPT page file.pdf', { parent: 'PAGE', pageId: page.id });
        const goneFile = await this.file(owner, 'GONE file.pdf', { parent: 'WORK_ITEM', workItemId: item.id });
        await this.prisma.attachment.update({ where: { id: goneFile }, data: { deletedAt: new Date(), deletionId: 'gone' } });
        void wiki;
        void cycle;
        void list;
        this.planted = { itemId: item.id, deletedItemId: gone.id, pageId: page.id, attachmentId, pageAttachmentId };
        return this.planted;
    }
}
