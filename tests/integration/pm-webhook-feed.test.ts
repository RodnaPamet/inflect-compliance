/**
 * What feeds the PM module's webhooks (Islestone module A37d; Islestone's
 * `tests/integration/webhooks.test.ts`, same licensor; its owner decisions 653,
 * 654 and 656), against a real database: a person's change, the automation
 * outbox, the engine's handling and the delivery. The queue is replaced.
 *
 *   - the outbox keeps an event a webhook that is On listens to, in a workspace
 *     without a rule, and none for one that is Off, deleted or another
 *     project's;
 *   - an event is one delivery however often it is handled, a rule that fails
 *     costs a webhook nothing, and one on hold counts an event once;
 *   - what a rule changed is an automation's;
 *   - a checklist record's events (A33), in public words.
 */
import { randomUUID } from 'node:crypto';

const mockJobs: Array<{ name: string; data: Record<string, string> }> = [];
jest.mock('@/app-layer/jobs/queue', () => ({
    enqueue: async (name: string, data: Record<string, string>) => {
        mockJobs.push({ name, data });
        return { id: `job-${mockJobs.length}` };
    },
}));

import { AutomationExecutionRepository } from '@/app-layer/repositories/pm/AutomationExecutionRepository';
import type { RequestContext } from '@/app-layer/types';
import { handleAutomationEvent } from '@/app-layer/usecases/pm/automation-engine';
import { createChecklist, saveChecklistVersion } from '@/app-layer/usecases/pm/checklist';
import { cancelChecklistRecord, completeChecklistRecord, getChecklistRecord, moveChecklistRecordToVersion, recordCheckResult, signChecklistRecordSection, startChecklistRecord } from '@/app-layer/usecases/pm/checklist-record';
import { createWebhook, getWebhook, getWebhookDelivery, updateWebhook } from '@/app-layer/usecases/pm/webhook';
import { createWorkItem } from '@/app-layer/usecases/pm/work-item';
import { runPmAutomationEventDispatch } from '@/lib/modules/pm/jobs';
import { WEBHOOK_EVENT_NAMES } from '@/lib/pm/webhooks/events';
import { encryptField } from '@/lib/security/encryption';

import { prismaTestClient } from '../helpers/db';
import { PmApiWorld } from '../helpers/pm-api-world';
import { asChecklistInput } from '../helpers/pm-checklist-world';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(120_000);

const prisma = prismaTestClient();
const world = new PmApiWorld(prisma, `pm-feed-${randomUUID().slice(0, 8)}`);

describeFn("what feeds the PM module's webhooks", () => {
    let owner: RequestContext;
    let tenantId = '';

    const hook = async (events: readonly string[] = ['WORK_ITEM_CREATED'], projectId: string | null = null) =>
        (await createWebhook(owner, { name: 'Receiver', url: 'https://hooks.example.com/in', eventNames: [...events], projectId })).webhook;
    const rule = (triggerEvent: string, body: string) =>
        prisma.pmAutomationRule.create({
            data: { tenantId, name: body, status: 'ENABLED', triggerEvent, actionType: 'ADD_COMMENT', actionConfigJson: encryptField(JSON.stringify({ body })), createdByUserId: owner.userId, updatedByUserId: owner.userId },
        });
    const item = (title = 'Fix the gate') => createWorkItem(owner, { projectId: world.a.projectId, typeId: world.a.typeId, title });
    const outbox = () => prisma.automationEvent.findMany({ where: { tenantId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
    const deliveries = (webhookId: string) => prisma.webhookDelivery.findMany({ where: { webhookId }, orderBy: [{ occurredAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }] });
    const payload = async (id: string) => (await getWebhookDelivery(owner, id)).payload as { type: string; actor: unknown; data: Record<string, unknown> };
    /** Handle every event that waits, as the queue's jobs do. */
    async function dispatch(): Promise<void> {
        for (const e of await outbox()) await runPmAutomationEventDispatch({ tenantId, eventId: e.id });
    }

    beforeAll(async () => {
        await world.build();
        owner = world.a.ctx;
        tenantId = world.a.tenantId;
    });
    beforeEach(async () => {
        jest.restoreAllMocks();
        mockJobs.length = 0;
        await prisma.automationEvent.deleteMany({ where: { tenantId } });
        await prisma.pmAutomationRule.deleteMany({ where: { tenantId } });
        await prisma.webhook.deleteMany({ where: { tenantId } });
    });
    afterAll(async () => {
        await world.destroy();
    });

    it('a change in a workspace without a rule reaches the webhook that listens, and leaves the outbox empty', async () => {
        const made = await hook();
        const w = await item();
        expect((await outbox()).map((e: { event: string; entityId: string }) => [e.event, e.entityId])).toEqual([['WORK_ITEM_CREATED', w.id]]);
        expect(mockJobs.map((j) => j.name)).toEqual(['pm-automation-event-dispatch']);
        await dispatch();
        const [d] = await deliveries(made.id);
        expect(mockJobs.at(-1)).toEqual({ name: 'pm-webhook-delivery', data: { tenantId, deliveryId: d!.id } });
        expect(await payload(d!.id)).toMatchObject({
            type: 'work_item.created',
            actor: { kind: 'member', memberId: owner.userId },
            data: { projectId: world.a.projectId, version: 1, workItem: { id: w.id, key: w.key, title: 'Fix the gate', projectKey: 'APA' } },
        });
        expect(await outbox()).toEqual([]);
    });

    it('nothing is kept for a webhook that is Off, deleted, of another project or listening to something else', async () => {
        const off = await hook();
        await updateWebhook(owner, off.id, { status: 'DISABLED' }, off.version);
        const gone = await hook();
        await prisma.webhook.update({ where: { id: gone.id }, data: { deletedAt: new Date() } });
        await hook(['WORK_ITEM_CREATED'], world.a.otherProjectId);
        await hook(['PAGE_CREATED']);
        await item();
        expect([await outbox(), mockJobs]).toEqual([[], []]);
        await hook(['WORK_ITEM_CREATED'], world.a.projectId);
        await item();
        expect((await outbox()).length).toBe(1);
    });

    it('a rule that fails half way costs a webhook nothing: one delivery, and one on hold counts the event once', async () => {
        const live = await hook();
        const held = await hook();
        await prisma.webhook.update({ where: { id: held.id }, data: { heldAt: new Date(), holdReason: 'REPEATED_FAILURES' } });
        await rule('WORK_ITEM_CREATED', 'Seen');
        await item();
        const [event] = await outbox();
        jest.spyOn(AutomationExecutionRepository, 'insertOnce').mockRejectedValueOnce(new Error('connection lost'));
        await expect(handleAutomationEvent(tenantId, event!.id)).rejects.toThrow('connection lost');
        expect((await deliveries(live.id)).length).toBe(1);
        expect(await handleAutomationEvent(tenantId, event!.id)).toMatchObject({ outcome: 'handled', matched: 1, runs: [{ status: 'SUCCEEDED' }] });
        expect([(await deliveries(live.id)).length, (await deliveries(held.id)).length]).toEqual([1, 0]);
        expect((await getWebhook(owner, held.id)).heldEventCount).toBe(1);
    });

    it('what an agent did by itself says so beside the member it did it for; what one approved does not', async () => {
        const made = await hook();
        const via = (pmVia: RequestContext['pmVia']) => createWorkItem({ ...owner, pmVia }, { projectId: world.a.projectId, typeId: world.a.typeId, title: 'Order boards' });
        await via({ via: 'agent-automatic', agentProposalId: 'p1', agentId: 'ag1', delegateSessionId: 's1' });
        await via({ via: 'agent-proposal', agentProposalId: 'p2' });
        await dispatch();
        const [byItself, approved] = await Promise.all((await deliveries(made.id)).map((d: { id: string }) => payload(d.id)));
        expect(byItself!.actor).toEqual({ kind: 'member', memberId: owner.userId, via: 'agent', agentId: 'ag1' });
        expect(byItself!.data).not.toHaveProperty('viaAgentId');
        expect(approved!.actor).toEqual({ kind: 'member', memberId: owner.userId });
    });

    it("what a rule changed is an automation's", async () => {
        const made = await hook(['COMMENT_ADDED']);
        await rule('WORK_ITEM_CREATED', 'Welcome');
        const w = await item();
        await dispatch();
        await dispatch();
        const [d] = await deliveries(made.id);
        expect(await payload(d!.id)).toMatchObject({ type: 'comment.added', actor: { kind: 'automation' }, data: { workItem: { id: w.id } } });
    });

    it("a checklist record's life, in public words, with ids, keys and values only", async () => {
        const made = await hook(WEBHOOK_EVENT_NAMES.filter((n) => n.startsWith('CHECK')));
        const { checklist } = await createChecklist(owner, world.a.projectId, { name: 'Opening', sections: [{ title: 'Outside', signOffRequired: true, checks: [{ title: 'Gate locked' }] }] });
        const sectionKey = checklist.current.sections[0]!.sectionKey;
        const start = () => startChecklistRecord(owner, { checklistId: checklist.id, projectId: world.a.projectId, name: 'Secret name', signers: { [sectionKey]: owner.userId } });
        const first = await start();
        const check = first.sections[0]!.checks[0]!;
        await recordCheckResult(owner, first.id, check.id, { value: 'PASSED', remark: 'A secret remark' });
        await signChecklistRecordSection(owner, first.id, first.sections[0]!.id);
        await completeChecklistRecord(owner, first.id, (await getChecklistRecord(owner, first.id)).version);
        const second = await start();
        const content = asChecklistInput(checklist);
        await saveChecklistVersion(owner, world.a.projectId, checklist.id, { ...content, sections: [...content.sections, { title: 'Inside', checks: [{ title: 'Alarm set' }] }] }, checklist.current.number);
        await moveChecklistRecordToVersion(owner, second.id, { toVersionNumber: 2 }, second.version);
        await cancelChecklistRecord(owner, second.id, { reason: 'A secret reason' }, (await getChecklistRecord(owner, second.id)).version);
        await dispatch();
        const sent = await Promise.all((await deliveries(made.id)).map((d: { id: string }) => payload(d.id)));
        expect(sent.map((p) => p.type).sort()).toEqual(
            ['check_result.recorded', 'checklist_record.cancelled', 'checklist_record.completed', 'checklist_record.moved', 'checklist_record.started', 'checklist_record.started', 'checklist_section.signed_off'].sort(),
        );
        const dataOf = (type: string) => sent.find((p) => p.type === type)!.data;
        const base = { projectId: world.a.projectId, checklistId: checklist.id, workItemId: null };
        expect(dataOf('check_result.recorded')).toEqual({ ...base, checkKey: check.checkKey, result: 'PASSED' });
        expect(dataOf('checklist_section.signed_off')).toEqual({ ...base, sectionKey, signerId: owner.userId });
        expect(dataOf('checklist_record.moved')).toEqual({ ...base, fromVersionNumber: 1, toVersionNumber: 2 });
        expect(JSON.stringify(sent)).not.toContain('ecret');
    });
});
