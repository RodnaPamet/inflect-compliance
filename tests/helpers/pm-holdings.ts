/**
 * One of everything a person can hold in a project of the PM module, for the suites
 * of private projects (Islestone module 8.4d): whatever a project that becomes private
 * must take off somebody, made by the use case a person's click reaches, or by a row
 * where only an agent or a provider writes it.
 */
import type { PmAnalyticsWorld } from './pm-analytics-world';

import { createChecklist } from '@/app-layer/usecases/pm/checklist';
import { startChecklistRecord } from '@/app-layer/usecases/pm/checklist-record';
import { createCustomField, setWorkItemCustomFieldValue } from '@/app-layer/usecases/pm/custom-field';
import { setProjectIntake } from '@/app-layer/usecases/pm/intake-settings';
import { createPage } from '@/app-layer/usecases/pm/page';
import { createRecipientList } from '@/app-layer/usecases/pm/recipient-list';
import { setWorkItemRecurrence } from '@/app-layer/usecases/pm/recurrence';
import { createStatusReportDefinition } from '@/app-layer/usecases/pm/status-report-definition';
import { createWorkItem, setWorkItemWaitingOn } from '@/app-layer/usecases/pm/work-item';
import { addWatcher } from '@/app-layer/usecases/pm/work-item-collab';
import { sendWorkItemReview, setWorkItemReviewSteps } from '@/app-layer/usecases/pm/work-item-review';
import { createWorkItemTemplate } from '@/app-layer/usecases/pm/work-item-template';
import type { Held } from '@/lib/pm/projects/access';

export interface Holdings {
    /** Open, assigned to them, watched by them. */
    readonly mine: string;
    /** Waiting on them, with them in a person field. */
    readonly waits: string;
    /** Done, by them. */
    readonly done: string;
    /** With a review step that only they can answer. */
    readonly reviewed: string;
    /** An agent works on it, asked by them. */
    readonly delegated: string;
    readonly fieldId: string;
    readonly pageId: string;
    readonly recordId: string;
    readonly definitionId: string;
    readonly templateId: string;
    readonly listId: string;
}

/** What {@link holdEverything} gives one person, as a preview counts it. A done item is not in it. */
export const EVERYTHING: Held = { ASSIGNEE: 1, WAITING_ON: 1, PERSON_FIELD: 1, REVIEWER: 1, WATCHER: 1, DELEGATE: 1, PAGE_WATCHER: 1, SIGNER: 1, REPORT_WRITER: 1, TEMPLATE: 1, INTAKE: 1, REPEAT: 1, REPORT_READER: 1 };

const day = (offset: number): string => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

/** Name one person in `projectId` in every way there is but a calendar. They act themselves only where nobody else can (a repeat). */
export async function holdEverything(w: PmAnalyticsWorld, projectId: string, who: string): Promise<Holdings> {
    const { prisma, tenantId, typeId } = w;
    const owner = w.as('owner');
    const userId = w.users[who]!;
    const item = async (title: string, over: Record<string, unknown> = {}) => (await createWorkItem(owner, { projectId, typeId, title: `${title} ${who}`, ...over } as never)).id;
    const { teamId } = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });
    const doneState = (await prisma.workflowState.findFirstOrThrow({ where: { tenantId, teamId: teamId!, category: 'DONE' } })).id;

    const mine = await item('mine', { assigneeId: userId });
    const waits = await item('waits', { dueDate: day(3) });
    const done = await item('done', { assigneeId: userId, stateId: doneState });
    const reviewed = await item('reviewed');
    const delegated = await item('delegated', { assigneeId: w.users.owner });
    await addWatcher(owner, mine, userId);
    await setWorkItemWaitingOn(owner, waits, { userId });
    const field = await createCustomField(owner, projectId, { name: `Checker ${who}`, type: 'PERSON' } as never);
    await setWorkItemCustomFieldValue(owner, waits, field.id, userId);
    await setWorkItemReviewSteps(owner, reviewed, { steps: [{ name: 'Look', mode: 'ALL', dueInWorkingDays: 1, memberIds: [userId], recipientListIds: [] }] } as never);
    await sendWorkItemReview(owner, reviewed);
    await setWorkItemRecurrence(w.as(who, 'MEMBER'), waits, { frequency: 'WEEKLY', interval: 1, weekdays: [], leadDays: 0, firstOn: day(7) } as never);

    const system = await prisma.aiSystem.create({ data: { tenantId, name: `Host ${who}`, ownerUserId: w.users.owner! } });
    const agent = await prisma.registeredAgent.create({
        data: {
            tenantId, aiSystemId: system.id, name: `Helper ${who}`, autonomyLevel: 2, dataAccessScope: 'WRITE_TENANT_DATA', reversibility: 'REVERSIBLE', provenance: 'FIRST_PARTY', ownerUserId: w.users.owner!,
            status: 'ACTIVE', riskTier: 'LOW', riskTierScoredAt: new Date(),
        },
    });
    await prisma.workItem.update({ where: { id: delegated }, data: { delegateAgentId: agent.id } });
    await prisma.delegateSession.create({ data: { tenantId, workItemId: delegated, agentId: agent.id, invocation: 'DELEGATION', startedByUserId: userId } });

    const page = await createPage(owner, { projectId, title: `Plan ${who}` });
    await prisma.pageWatcher.createMany({ data: [{ tenantId, pageId: page.id, userId }], skipDuplicates: true });
    const checklist = await createChecklist(owner, projectId, { name: `Handover ${who}`, sections: [{ title: 'Papers', signOffRequired: true, checks: [{ title: 'Signed' }] }] } as never);
    const record = await startChecklistRecord(owner, { checklistId: checklist.checklist.id, projectId, name: `Handover ${who}`, signers: { [checklist.checklist.current.sections[0]!.sectionKey]: userId } } as never);
    const list = await createRecipientList(owner, projectId, { name: `Readers ${who}`, userIds: [userId] });
    const report = await createStatusReportDefinition(owner, projectId, { name: `Weekly ${who}`, frequency: 'WEEKLY', sections: ['SUMMARY'], ownerUserId: userId, recipientListId: null, autoDraft: false } as never);
    // By the row: naming a list asks for the switch that sends reports, which is not what is tested.
    await prisma.statusReportDefinition.update({ where: { id: report.id }, data: { recipientListId: list.id } });
    const template = await createWorkItemTemplate(owner, projectId, { name: `Visit ${who}`, title: 'A visit', assigneeId: userId } as never);
    const told = (await prisma.intakeNotifyMember.findMany({ where: { tenantId, projectId }, select: { userId: true } })).map((n) => n.userId);
    await setProjectIntake(owner, projectId, { enabled: true, notifyUserIds: [...told, userId] } as never);
    return { mine, waits, done, reviewed, delegated, fieldId: field.id, pageId: page.id, recordId: record.id, definitionId: report.id, templateId: template.id, listId: list.id };
}

/** How the project still names a person, by the same words, read from the rows themselves and not by the module's own query. */
export async function stillNamed(w: PmAnalyticsWorld, h: Holdings, who: string): Promise<string[]> {
    const { prisma, tenantId } = w;
    const userId = w.users[who]!;
    const named: Record<string, number> = {
        ASSIGNEE: await prisma.workItem.count({ where: { id: h.mine, assigneeId: userId } }),
        DONE: await prisma.workItem.count({ where: { id: h.done, assigneeId: userId } }),
        WAITING_ON: await prisma.workItem.count({ where: { id: h.waits, waitingOnUserId: userId } }),
        PERSON_FIELD: await prisma.customFieldValue.count({ where: { tenantId, workItemId: h.waits, userId } }),
        REVIEWER: await prisma.workItemReviewer.count({ where: { tenantId, workItemId: h.reviewed, userId, withdrawnAt: null } }),
        WATCHER: await prisma.workItemWatcher.count({ where: { tenantId, workItemId: h.mine, userId } }),
        DELEGATE: await prisma.delegateSession.count({ where: { tenantId, workItemId: h.delegated, startedByUserId: userId, endedAt: null } }),
        PAGE_WATCHER: await prisma.pageWatcher.count({ where: { tenantId, pageId: h.pageId, userId } }),
        SIGNER: await prisma.checklistSignOff.count({ where: { tenantId, recordId: h.recordId, signerUserId: userId } }),
        REPORT_WRITER: await prisma.statusReportDefinition.count({ where: { id: h.definitionId, ownerUserId: userId } }),
        TEMPLATE: await prisma.workItemTemplate.count({ where: { id: h.templateId, assigneeId: userId } }),
        INTAKE: await prisma.intakeNotifyMember.count({ where: { tenantId, userId } }),
        REPEAT: await prisma.workItemRecurrence.count({ where: { tenantId, sourceWorkItemId: h.waits, ownerUserId: userId } }),
        REPORT_READER: await prisma.recipientListMember.count({ where: { tenantId, listId: h.listId, userId } }),
    };
    return Object.entries(named).flatMap(([as, n]) => (n > 0 ? [as] : []));
}

/** Before `PmAnalyticsWorld.close`: a person's rows in a project hold on to their membership, and go with the project. */
export async function clearProjects({ prisma, tenantId }: PmAnalyticsWorld): Promise<void> {
    await prisma.workItem.deleteMany({ where: { tenantId } });
    await prisma.project.deleteMany({ where: { tenantId } });
    await prisma.tenantModuleRole.deleteMany({ where: { tenantId } });
    await prisma.tenantApiKey.deleteMany({ where: { tenantId } });
}
