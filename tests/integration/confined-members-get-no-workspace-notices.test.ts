/**
 * An External auditor or a Client holds nothing outside the pages of their own
 * namespace, so no email or bell about the workspace's own records is addressed
 * to one, whatever record still names them.
 *
 * Records keep naming people: a member who is removed and comes back in one of
 * these roles is ACTIVE again, and is still the owner of the risks, policies and
 * evidence they had before. Every case below therefore asks the same question of
 * one sender, with three people named on the same kind of record: an EDITOR, who
 * must be told, and the two confined roles, who must not.
 *
 * What a Client IS told about is the evidence it was asked for: those stay.
 *
 * The outbox and the bell rows are asserted, never the senders' own counters.
 * A second workspace has its own owner and records, so a tenant-scoped run is
 * also seen to leave it alone.
 */
import type { PrismaClient } from '@prisma/client';
import { Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import { DB_AVAILABLE } from './db-helper';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { runInTenantContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import type { DueItem } from '@/app-layer/jobs/types';
import { dispatchDigest } from '@/app-layer/notifications/digest-dispatcher';
import { runExceptionExpiryMonitor } from '@/app-layer/jobs/exception-expiry-monitor';
import { processOverdueReminders } from '@/app-layer/jobs/policyReviewReminder';
import { runEvidenceRetentionNotifications } from '@/app-layer/jobs/retention-notifications';
import { processAccessReviewReminders } from '@/app-layer/jobs/access-review-reminder';
import { processEvidenceRequestDueNotifications } from '@/app-layer/jobs/evidence-request-due-notification';
import { executeAction } from '@/app-layer/automation/action-executor';
import { createTask, setTaskStatus } from '@/app-layer/usecases/task';
import { createPolicy, decidePolicyApproval, requestPolicyApproval } from '@/app-layer/usecases/policy';
import { requirePolicyAcknowledgement } from '@/app-layer/usecases/policy-attestation';
import { bulkApproveEvidence, reviewEvidence } from '@/app-layer/usecases/evidence';
import { currentlyDeliverableRecipients, resolveScheduleRecipients } from '@/app-layer/usecases/report-recipients';
import { emailOpenedRequests, notifyEvidenceRequestStep } from '@/app-layer/usecases/audit-evidence-requests';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(120_000);

const SUITE = `confined-notice-${randomUUID().slice(0, 8)}`;
const A = `${SUITE}-a`;
const B = `${SUITE}-b`;
const DAY = 86_400_000;

type Person = 'owner' | 'editor' | 'externalAuditor' | 'client' | 'otherOwner';
/** The three people a record can name: one who must be told, two who must not. */
const NAMED = ['editor', 'externalAuditor', 'client'] as const;

const people = {} as Record<Person, string>;
const addressOf = (p: Person) => `${p.toLowerCase()}@${SUITE}.test`;

describeFn('notices about a workspace\'s records are not addressed to a confined member', () => {
    let prisma: PrismaClient;
    let owner: RequestContext;

    async function person(key: Person, tenantId: string, role: Role) {
        const email = addressOf(key);
        const u = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } });
        people[key] = u.id;
        await prisma.tenantMembership.create({
            data: { tenantId, userId: u.id, role, ...(role === 'CLIENT' ? { clientLevel: 'MANAGER' as const } : {}) },
        });
    }

    beforeAll(async () => {
        prisma = prismaTestClient();
        await prisma.tenant.create({ data: { id: A, name: A, slug: A } });
        await prisma.tenant.create({ data: { id: B, name: B, slug: B } });
        await person('owner', A, Role.OWNER);
        await person('editor', A, Role.EDITOR);
        await person('externalAuditor', A, Role.EXTERNAL_AUDITOR);
        await person('client', A, Role.CLIENT);
        await person('otherOwner', B, Role.OWNER);
        owner = makeRequestContext(Role.OWNER, { tenantId: A, tenantSlug: A, userId: people.owner });
    });

    afterAll(async () => {
        await deleteAuditRowsForTenants(prisma, [A, B]);
        // Children first, with the triggers and foreign keys out of the way: the
        // usecases wrote a long tail of rows this suite does not enumerate twice.
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            for (const table of [
                'NotificationOutbox', 'Notification', 'PolicyAcknowledgementAssignment', 'PolicyApproval',
                'PolicyVersion', 'Policy', 'EvidenceReview', 'Evidence', 'TaskLink', 'TaskWatcher', 'Task', 'TaskKeySequence',
                'ControlException', 'Control', 'AccessReviewDecision', 'AccessReview', 'AuditEvidenceRequest',
                'Audit', 'TenantMembership',
            ]) {
                if (table === 'PolicyAcknowledgementAssignment') {
                    await tx.$executeRawUnsafe(
                        `DELETE FROM "PolicyAcknowledgementAssignment" WHERE "userId" = ANY($1::text[])`,
                        Object.values(people),
                    );
                    continue;
                }
                await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE "tenantId" = ANY($1::text[])`, [A, B]);
            }
            await tx.$executeRawUnsafe(
                `DELETE FROM "User" WHERE "id" = ANY($1::text[])`,
                [...Object.values(people), `sys_${A}`, `sys_${B}`],
            );
            await tx.$executeRawUnsafe(`DELETE FROM "Tenant" WHERE "id" = ANY($1::text[])`, [A, B]);
        });
        await prisma.$disconnect();
    });

    beforeEach(async () => {
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.notification.deleteMany({ where: { tenantId: { in: [A, B] } } });
    });

    /** Which of the named people an email of these types was queued to. */
    async function mailed(...types: string[]): Promise<string[]> {
        const rows = await prisma.notificationOutbox.findMany({
            where: { tenantId: A, type: { in: types as never[] } },
            select: { toEmail: true },
        });
        const to = new Set(rows.map((r) => r.toEmail));
        return NAMED.filter((p) => to.has(addressOf(p)));
    }

    /** Which of the named people have a bell row. */
    async function belled(): Promise<string[]> {
        const rows = await prisma.notification.findMany({ where: { tenantId: A }, select: { userId: true } });
        const to = new Set(rows.map((r) => r.userId));
        return NAMED.filter((p) => to.has(people[p]));
    }

    function due(entityType: DueItem['entityType'], ownerUserId: string): DueItem {
        return {
            entityType,
            entityId: randomUUID(),
            tenantId: A,
            name: `A ${entityType} of the workspace`,
            reason: 'Due in 3 day(s)',
            urgency: 'URGENT',
            dueDate: '2026-06-15T00:00:00.000Z',
            daysRemaining: 3,
            ownerUserId,
        };
    }

    describe('scheduled emails', () => {
        it.each(['DEADLINE_DIGEST', 'EVIDENCE_EXPIRY_DIGEST', 'VENDOR_RENEWAL_DIGEST'] as const)(
            'the %s goes to the owner who is a member of the product, and to neither confined role',
            async (category) => {
                const result = await dispatchDigest({
                    category,
                    items: NAMED.map((p) => due('RISK', people[p])),
                    now: new Date('2026-06-12T09:00:00Z'),
                });
                expect(await mailed(category)).toEqual(['editor']);
                // Reported, as a departed owner's items are, rather than dropped in silence.
                expect(result.unroutable).toBe(2);
            },
        );

        it('a Client is still sent the evidence requests asked of it, and nothing else', async () => {
            const result = await dispatchDigest({
                category: 'DEADLINE_DIGEST',
                items: [
                    due('RISK', people.client),
                    { ...due('AUDIT_EVIDENCE_REQUEST', people.client), askedOfOwner: true },
                    { ...due('AUDIT_EVIDENCE_REQUEST', people.externalAuditor), askedOfOwner: true },
                ],
                now: new Date('2026-06-12T09:00:00Z'),
            });
            expect(await mailed('DEADLINE_DIGEST')).toEqual(['client']);
            const [row] = await prisma.notificationOutbox.findMany({ where: { tenantId: A } });
            expect(row.bodyText).toContain('A AUDIT_EVIDENCE_REQUEST of the workspace');
            expect(row.bodyText).not.toContain('A RISK of the workspace');
            expect(result.unroutable).toBe(2);
        });

        it('an expiring control exception reminds its accepter and approver only while they are in the product', async () => {
            const control = await prisma.control.create({ data: { tenantId: A, name: 'Access reviews', code: 'AC.1' } });
            const expiresAt = new Date(Date.now() + 30 * DAY);
            expiresAt.setUTCHours(12, 0, 0, 0);
            const approve = (accepter: Person, approver: Person) =>
                prisma.controlException.create({
                    data: {
                        tenantId: A,
                        controlId: control.id,
                        justification: 'fixture',
                        riskAcceptedByUserId: people[accepter],
                        createdByUserId: people[accepter],
                        status: 'APPROVED',
                        expiresAt,
                        approvedAt: new Date(Date.now() - 30 * DAY),
                        approvedByUserId: people[approver],
                    },
                });
            await approve('externalAuditor', 'editor');
            await approve('client', 'externalAuditor');
            await runExceptionExpiryMonitor(prisma, { tenantId: A });
            expect(await mailed('EXCEPTION_EXPIRING')).toEqual(['editor']);
        });

        it('a policy due for review reminds its owner, and its task goes to nobody when the owner is confined', async () => {
            for (const p of NAMED) {
                await prisma.policy.create({
                    data: {
                        tenantId: A,
                        slug: `review-${p.toLowerCase()}`,
                        title: `Review of ${p}`,
                        ownerUserId: people[p],
                        nextReviewAt: new Date(Date.now() - DAY),
                    },
                });
            }
            await processOverdueReminders(prisma, { tenantId: A });
            expect(await mailed('POLICY_REVIEW_DUE', 'TASK_ASSIGNED')).toEqual(['editor']);
            const tasks = await prisma.task.findMany({
                where: { tenantId: A, source: 'POLICY_REVIEW' },
                select: { assigneeUserId: true },
            });
            // The review still reaches the task list, one task per policy.
            expect(tasks).toHaveLength(3);
            expect(tasks.map((t) => t.assigneeUserId).filter(Boolean)).toEqual([people.editor]);
        });

        it('expiring evidence raises a task for its owner, and an unassigned one when the owner is confined', async () => {
            for (const p of NAMED) {
                await prisma.evidence.create({
                    data: {
                        tenantId: A,
                        type: 'TEXT',
                        title: `Evidence of ${p}`,
                        content: 'x',
                        ownerUserId: people[p],
                        retentionUntil: new Date(Date.now() + 5 * DAY),
                    },
                });
            }
            await runEvidenceRetentionNotifications({ tenantId: A });
            expect(await mailed('EVIDENCE_EXPIRING', 'TASK_ASSIGNED')).toEqual(['editor']);
            const tasks = await prisma.task.findMany({
                where: { tenantId: A, source: 'EVIDENCE_EXPIRY' },
                select: { assigneeUserId: true },
            });
            expect(tasks).toHaveLength(3);
            expect(tasks.map((t) => t.assigneeUserId).filter(Boolean)).toEqual([people.editor]);
        });

        it('an access review reminds its reviewer only while they are in the product', async () => {
            const subject = await prisma.tenantMembership.findFirstOrThrow({ where: { tenantId: A, userId: people.editor } });
            for (const p of NAMED) {
                const review = await prisma.accessReview.create({
                    data: {
                        tenantId: A,
                        name: `Review by ${p}`,
                        reviewerUserId: people[p],
                        createdByUserId: people.owner,
                        dueAt: new Date(Date.now() + 2 * DAY),
                    },
                });
                await prisma.accessReviewDecision.create({
                    data: {
                        tenantId: A,
                        accessReviewId: review.id,
                        membershipId: subject.id,
                        subjectUserId: people.editor,
                        snapshotRole: 'EDITOR',
                        snapshotMembershipStatus: 'ACTIVE',
                    },
                });
            }
            const r = await processAccessReviewReminders(prisma, { tenantId: A });
            expect(await mailed('ACCESS_REVIEW_REMINDER')).toEqual(['editor']);
            expect(r.skippedReviewerNotMember).toBe(2);
        });
    });

    describe('emails a member\'s act sends', () => {
        it('a task handed to a confined member emails nobody', async () => {
            for (const p of NAMED) await createTask(owner, { title: `Task for ${p}`, assigneeUserId: people[p] });
            expect(await mailed('TASK_ASSIGNED')).toEqual(['editor']);
        });

        it('the decision on a policy is emailed to its requester only while they are in the product', async () => {
            for (const p of NAMED) {
                const policy = await createPolicy(owner, { title: `Policy of ${p}`, content: '# Text' });
                const version = await prisma.policyVersion.findFirstOrThrow({ where: { policyId: policy.id } });
                const approval = await requestPolicyApproval(owner, policy.id, version.id);
                // Who asked, then became confined: the request keeps naming them.
                await prisma.policyApproval.update({ where: { id: approval.id }, data: { requestedByUserId: people[p] } });
                await decidePolicyApproval(owner, policy.id, approval.id, { decision: 'REJECTED', comment: 'Not yet.' });
            }
            expect(await mailed('POLICY_REJECTED')).toEqual(['editor']);
        });

        it('a scheduled report counts a confined member as an outside address', async () => {
            const { deliverable } = await currentlyDeliverableRecipients(owner, NAMED.map(addressOf));
            expect(deliverable).toEqual([addressOf('editor')]);
            await expect(resolveScheduleRecipients(owner, [addressOf('externalAuditor')])).rejects.toThrow(/allowlist/i);

            // Approved by an administrator, as any outside address is, it is delivered.
            await prisma.tenantSecuritySettings.upsert({
                where: { tenantId: A },
                create: { tenantId: A, reportRecipientAllowlistJson: [addressOf('externalAuditor')] },
                update: { reportRecipientAllowlistJson: [addressOf('externalAuditor')] },
            });
            try {
                const after = await resolveScheduleRecipients(owner, [addressOf('externalAuditor')]);
                expect(after.external).toEqual([addressOf('externalAuditor')]);
                expect(after.internal).toEqual([]);
            } finally {
                await prisma.tenantSecuritySettings.delete({ where: { tenantId: A } });
            }
        });
    });

    describe('evidence requests', () => {
        async function request(requesters: Person[], requestees: Person[], dueDate: Date | null = null) {
            const audit = await prisma.audit.create({ data: { tenantId: A, title: 'Annual audit', status: 'IN_PROGRESS' } });
            const number = (await prisma.auditEvidenceRequest.count({ where: { tenantId: A } })) + 1;
            const created = await prisma.auditEvidenceRequest.create({
                data: {
                    tenantId: A,
                    auditId: audit.id,
                    number,
                    title: 'Leaver list',
                    status: 'OPEN',
                    openedAt: new Date(),
                    openedByUserId: people.owner,
                    dueDate,
                    createdByUserId: people.owner,
                },
            });
            for (const p of requesters) {
                await prisma.auditEvidenceRequestRequester.create({
                    data: { tenantId: A, requestId: created.id, userId: people[p] },
                });
            }
            for (const p of requestees) {
                await prisma.auditEvidenceRequestRequestee.create({
                    data: { tenantId: A, requestId: created.id, userId: people[p] },
                });
            }
            return created;
        }

        it('opening one emails the members and the Client asked, never an External auditor', async () => {
            const r = await request(['owner'], ['editor', 'externalAuditor', 'client']);
            await emailOpenedRequests(owner, [r.id]);
            expect(await mailed('EVIDENCE_REQUESTS_OPENED')).toEqual(['editor', 'client']);
        });

        it('a step rings the people asked, and a Client only of a request asked of it', async () => {
            const asked = await request(['owner'], ['editor', 'externalAuditor', 'client']);
            await notifyEvidenceRequestStep(owner, [asked.id], 'EVIDENCE_REQUEST_OPENED');
            expect(await belled()).toEqual(['editor', 'client']);

            await prisma.notification.deleteMany({ where: { tenantId: A } });
            const theirs = await request(['client', 'externalAuditor', 'editor'], ['owner']);
            await prisma.auditEvidenceRequest.update({
                where: { id: theirs.id },
                data: { status: 'SUBMITTED', submittedAt: new Date(), submittedByUserId: people.owner },
            });
            await notifyEvidenceRequestStep(owner, [theirs.id], 'EVIDENCE_REQUEST_SUBMITTED');
            expect(await belled()).toEqual(['editor']);
        });

        it('a due date rings the people asked, and a Client only of a request asked of it', async () => {
            const inAWeek = new Date();
            inAWeek.setUTCHours(12, 0, 0, 0);
            inAWeek.setUTCDate(inAWeek.getUTCDate() + 7);
            const asked = await request(['owner'], ['editor', 'externalAuditor', 'client'], inAWeek);
            await processEvidenceRequestDueNotifications(prisma, { tenantId: A });
            expect(await belled()).toEqual(['editor', 'client']);
            expect(await mailed('EVIDENCE_REQUEST_DUE')).toEqual(['client']);

            await prisma.auditEvidenceRequest.update({ where: { id: asked.id }, data: { dueDate: null } });
            await prisma.notification.deleteMany({ where: { tenantId: A } });
            await request(['client', 'externalAuditor', 'editor'], ['owner'], inAWeek);
            await processEvidenceRequestDueNotifications(prisma, { tenantId: A });
            expect(await belled()).toEqual(['editor']);
        });
    });

    describe('bells', () => {
        const userIds = () => NAMED.map((p) => people[p]);

        it('an automation rule that notifies named people leaves the confined ones out', async () => {
            const result = await executeAction(
                prisma as never,
                {
                    id: 'rule-1',
                    tenantId: A,
                    name: 'A new critical risk',
                    actionType: 'NOTIFY_USER',
                    actionConfigJson: { userIds: userIds() },
                    createdByUserId: people.owner,
                } as never,
                {
                    event: 'RISK_CREATED',
                    tenantId: A,
                    entityType: 'Risk',
                    entityId: 'risk-1',
                    actorUserId: people.owner,
                    data: {},
                } as never,
            );
            expect(result.ok).toBe(true);
            expect(await belled()).toEqual(['editor']);
        });

        it('a change on a task tells the people watching it only while they are in the product', async () => {
            const task = await createTask(owner, { title: 'Rotate the signing key' });
            await prisma.taskWatcher.createMany({
                data: NAMED.map((p) => ({ tenantId: A, taskId: task.id, userId: people[p] })),
            });
            await setTaskStatus(owner, task.id, 'IN_PROGRESS');
            expect(await belled()).toEqual(['editor']);
        });

        it.each(['one at a time', 'in bulk'])('evidence approved %s tells its owner only while they are in the product', async (how) => {
            const ids: string[] = [];
            for (const p of NAMED) {
                const e = await prisma.evidence.create({
                    data: { tenantId: A, type: 'TEXT', title: `Log of ${p}`, content: 'x', ownerUserId: people[p], status: 'SUBMITTED' },
                });
                ids.push(e.id);
            }
            if (how === 'in bulk') await bulkApproveEvidence(owner, ids);
            else for (const id of ids) await reviewEvidence(owner, id, { action: 'APPROVED' });
            expect(await belled()).toEqual(['editor']);
        });

        it('a policy is put to everybody who can open it, and to nobody who cannot', async () => {
            const policy = await prisma.policy.create({
                data: { tenantId: A, slug: 'acceptable-use', title: 'Acceptable use', status: 'PUBLISHED' },
            });
            const version = await prisma.policyVersion.create({
                data: { tenantId: A, policyId: policy.id, versionNumber: 1, contentType: 'MARKDOWN', contentText: 'x', createdById: people.owner },
            });
            await prisma.policy.update({ where: { id: policy.id }, data: { currentVersionId: version.id } });

            const { assignedCount } = await requirePolicyAcknowledgement(owner, policy.id, { audience: { type: 'all' } });
            expect(assignedCount).toBe(2); // the owner and the editor
            expect(await belled()).toEqual(['editor']);
            await expect(
                requirePolicyAcknowledgement(owner, policy.id, { audience: { type: 'role', role: 'CLIENT' } }),
            ).rejects.toThrow(/zero active members/i);
            await expect(
                requirePolicyAcknowledgement(owner, policy.id, { audience: { type: 'users', userIds: [people.externalAuditor] } }),
            ).rejects.toThrow(/zero active members/i);
        });
    });

    it('the other workspace was written to by none of it', async () => {
        const seen = await runInTenantContext(
            makeRequestContext(Role.OWNER, { tenantId: B, tenantSlug: B, userId: people.otherOwner }),
            async (db) => ({
                mail: await db.notificationOutbox.count(),
                bells: await db.notification.count(),
                tasks: await db.task.count(),
            }),
        );
        expect(seen).toEqual({ mail: 0, bells: 0, tasks: 0 });
    });
});
