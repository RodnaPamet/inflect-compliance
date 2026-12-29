/**
 * Somebody without a seat, where Islestone is bought by the seat (Islestone module 8.1d),
 * on real rows with row-level security live, the module put on sale for the test:
 *
 *   - they are offered nowhere and refused as a new name; a guest, who needs no seat, and
 *     whoever holds one are named as before;
 *   - they are told nothing: no bell, no reminder, no digest;
 *   - what names them already keeps them: their open work shows on the Workload page with
 *     no capacity, a private project says they have no seat, a guest still reads their name;
 *     the members' list names them, marked, as it does somebody deactivated, and nobody
 *     reads a name by it whom they could not read before;
 *   - a form that names them is saved again with them, refuses only somebody new, and says
 *     then that it is a seat they lack;
 *   - taken out of a private project they are counted, and their work is let go;
 *   - a repeat of theirs waits and goes on by itself, a rule that names them says why it
 *     failed, and an email that waited does not leave;
 *   - a seat given, taken back, or pushed out by a lower number answers at once, and as the
 *     module gate answers: the same people, in the same order;
 *   - nobody is singled out while Islestone is not sold by the seat, where the plan counts
 *     no seats, and where the plan has lapsed;
 *   - the database's own answer: one workspace is told of itself alone, a seat whose holder
 *     left takes no place, and the workspace's role reads it without the memberships of the
 *     organization's other workspaces.
 */
import type { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';

import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { addDays, dayKey } from '@/app-layer/domain/pm/cycle';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { getAgentWorkSetup } from '@/app-layer/usecases/pm/agent-reads';
import { listApiMembers } from '@/app-layer/usecases/pm/api-v1';
import { handleAutomationEvent } from '@/app-layer/usecases/pm/automation-engine';
import { setMemberRate } from '@/app-layer/usecases/pm/billable-rate';
import { ringCommentNotPosted } from '@/app-layer/usecases/pm/bells';
import { createChecklist, getChecklist, saveChecklistVersion } from '@/app-layer/usecases/pm/checklist';
import { cycleToday } from '@/app-layer/usecases/pm/cycle';
import { whyNotToMember } from '@/app-layer/usecases/pm/email-to-member';
import { createFirm, getFirms, putPersonInFirm, takePersonOutOfFirm } from '@/app-layer/usecases/pm/firms';
import { saveGuestSettings } from '@/app-layer/usecases/pm/guest-settings';
import { setProjectIntake } from '@/app-layer/usecases/pm/intake-settings';
import { mailWorkspaceDigests } from '@/app-layer/usecases/pm/notification-digest';
import { refuseForSeat } from '@/app-layer/usecases/pm/person-refusal';
import { createProject } from '@/app-layer/usecases/pm/project';
import { getProjectAccess, makeProjectPrivate, previewProjectAccess, takeOutOfProject } from '@/app-layer/usecases/pm/project-access';
import { cleanUpAfterLostSight } from '@/app-layer/usecases/pm/project-outsiders';
import { getWorkItemSeries, setWorkItemRecurrence } from '@/app-layer/usecases/pm/recurrence';
import { runWorkspaceRecurrences } from '@/app-layer/usecases/pm/recurrence-run';
import { addComment } from '@/app-layer/usecases/pm/work-item-collab';
import { remindWorkspaceDueItems } from '@/app-layer/usecases/pm/work-item-due';
import { getWorkItemReview, respondToReviewStep, sendWorkItemReview, setWorkItemReviewSteps } from '@/app-layer/usecases/pm/work-item-review';
import { getTypeReviewSteps, setTypeReviewSteps } from '@/app-layer/usecases/pm/work-item-review-defaults';
import { createWorkItemTemplate, updateWorkItemTemplate } from '@/app-layer/usecases/pm/work-item-template';
import { setTimeSettings } from '@/app-layer/usecases/pm/timesheet';
import { listPmMembers } from '@/app-layer/usecases/pm/work-item-views';
import { updateTeam } from '@/app-layer/usecases/pm/team';
import { assignWorkItem, createWorkItem, setWorkItemWaitingOn, updateWorkItem } from '@/app-layer/usecases/pm/work-item';
import { getWorkload, getWorkloadCell } from '@/app-layer/usecases/pm/workload';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext } from '@/lib/db-context';
import { finishModuleEmail } from '@/lib/modules/email-templates';
import { pmGuestPermissions } from '@/lib/modules/pm/contract/guest-routes';
import { getPermissionsForRole } from '@/lib/permissions';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import type { FirmsData } from '@/lib/pm/firms/firm';
import { encryptField } from '@/lib/security/encryption';
import { peopleWithoutSeatInTx, readModuleAccess } from '@/lib/server/module-grants.server';

import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { withModuleOnSale } from '../helpers/module-on-sale';
import { PmAnalyticsWorld } from '../helpers/pm-analytics-world';
import { DB_AVAILABLE } from './db-helper';

jest.mock('@/lib/billing/billing-mode', () => ({ getBillingMode: () => 'SAAS' }));
// What a write queues is run here by hand, where a test needs it.
jest.mock('@/app-layer/jobs/queue', () => ({ ...jest.requireActual('@/app-layer/jobs/queue'), enqueue: async () => ({ id: '1' }) }));

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const DAY = 86_400_000;
const dayFromNow = (n: number) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10);

describeFn('somebody without a seat', () => {
    const w = new PmAnalyticsWorld(prisma, 'pm-seat');
    const other = new PmAnalyticsWorld(prismaTestClient(), 'pm-seatb');
    const saved = process.env.PM_PROJECT_GUESTS;
    let organizationId = '';
    let planId = '';
    /** An item assigned to Late from before the organization had a plan. */
    let theirs = '';
    const owner = () => w.as('owner');
    const id = (key: string) => w.users[key]!;
    let planAt = 0;
    /** Change the plan. The database takes only a later event, and two changes can fall in one millisecond, so each is told at least one after the last. */
    const plan = (data: { seats?: number | null; status?: 'ACTIVE' | 'PAST_DUE'; graceEndsAt?: Date | null }) => {
        planAt = Math.max(Date.now(), planAt + 1);
        return prisma.organizationModuleSubscription.update({ where: { id: planId }, data: { ...data, version: { increment: 1 }, lastEventAt: new Date(planAt) } });
    };
    /** Run `act` on a day when the module is sold and three seats are bought. Outside it no seat is counted, as before the organization had a plan. */
    async function onSale<T>(act: () => Promise<T>): Promise<T> {
        await plan({ seats: 3 });
        try {
            return await withModuleOnSale('PM', act);
        } finally {
            await plan({ seats: null });
        }
    }
    let claimed = 0;
    /** Give `key` a seat, each a minute after the one before. */
    const seat = (key: string, org = organizationId, userId = id(key)) =>
        prisma.organizationModuleSeat.create({ data: { organizationId: org, module: 'PM', state: 'CLAIMED', userId, claimedAt: new Date(Date.now() - DAY + ++claimed * 60_000) } });
    const giveBack = (key: string) => prisma.organizationModuleSeat.updateMany({ where: { organizationId, userId: id(key), state: 'CLAIMED' }, data: { state: 'RELEASED', releasedAt: new Date(), releaseCode: 'RELEASED_BY_ADMIN' } });
    const offered = async (projectId = w.projectId) => (await listPmMembers(owner(), { projectId: [projectId] })).map((m) => m.id);
    /** Those of `keys` the module is closed to, as the module's own transaction and as the module gate answer it: they must agree. */
    async function closedTo(...keys: string[]): Promise<string[]> {
        const people = keys.map(id);
        const inTx = await runInPmReadContext(owner(), (db) => peopleWithoutSeatInTx(db, w.tenantId, 'PM', people));
        const atGate = new Set<string>();
        for (const key of keys) { // guardrail-allow: n+1 — the gate is asked of one person at a time.
            const { unseated } = await readModuleAccess({ id: w.tenantId, slug: w.tenantId, organizationId }, { userId: id(key) });
            if (unseated?.includes('PM')) atGate.add(id(key));
        }
        expect([...inTx].sort()).toEqual([...atGate].sort());
        return keys.filter((key) => inTx.has(id(key)));
    }

    /** Run `act` with `key` deactivated. */
    async function deactivated<T>(key: string, act: () => Promise<T>): Promise<T> {
        const set = (status: 'ACTIVE' | 'DEACTIVATED') => prisma.tenantMembership.updateMany({ where: { tenantId: w.tenantId, userId: id(key) }, data: { status } });
        await set('DEACTIVATED');
        try {
            return await act();
        } finally {
            await set('ACTIVE');
        }
    }
    /** The one refusal of somebody who only lacks a seat. */
    const forSeat = (reason?: string) => ({
        status: 400,
        message: 'Somebody chosen here has no seat in Islestone. Only people with a seat can be chosen.',
        details: { withoutSeat: true, ...(reason && { reason }) },
    });
    /** The guest of the project, as a request that asks to comment there. */
    const guest = () => ({ ...w.as('guest'), projectGuest: { needs: 'COMMENT' as const }, appPermissions: { ...getPermissionsForRole('PROJECT_GUEST'), ...pmGuestPermissions({ needs: 'COMMENT' }) } }) as RequestContext;
    const system = () => buildTenantSystemJobContext({ tenantId: w.tenantId, job: 'pm-seat-test' });


    beforeAll(async () => {
        await other.open();
        await w.open();
        process.env.MODULE_PREVIEW_PM_TENANTS = `${w.tenantId},${other.tenantId}`;
        ({ organizationId } = (await prisma.tenant.findUniqueOrThrow({ where: { id: w.tenantId }, select: { organizationId: true } })) as { organizationId: string });
        await w.addMember('late', 'EDITOR', 'Late');
        process.env.PM_PROJECT_GUESTS = '1';
        await saveGuestSettings(owner(), { guestsOn: true, levels: ['COMMENT'] }, 0);
        await prisma.projectMember.create({ data: { tenantId: w.tenantId, projectId: w.projectId, userId: id('guest'), addedById: id('owner'), guestLevel: 'COMMENT' } });
        await updateTeam(owner(), w.teamId, { estimateUnit: 'HOURS' });
        theirs = (await createWorkItem(owner(), { projectId: w.projectId, typeId: w.typeId, title: 'Assigned before', assigneeId: id('late'), dueDate: dayFromNow(1), estimateMinutes: 120 })).id;
        planId = (await prisma.organizationModuleSubscription.create({ data: { organizationId, offer: 'PM', provider: 'OPERATOR', status: 'ACTIVE', seats: null, lastEventAt: new Date(Date.now() - DAY) } })).id;
        for (const key of ['owner', 'admin', 'member']) await seat(key);
    });

    beforeEach(async () => {
        await plan({ seats: null, status: 'ACTIVE', graceEndsAt: null });
        await prisma.notification.deleteMany({ where: { tenantId: w.tenantId } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: w.tenantId } });
    });

    afterAll(async () => {
        if (saved === undefined) delete process.env.PM_PROJECT_GUESTS;
        else process.env.PM_PROJECT_GUESTS = saved;
        await prisma.organizationModuleSeat.deleteMany({ where: { userId: { in: [...Object.values(w.users), ...Object.values(other.users)] } } });
        await prisma.organizationModuleSubscription.deleteMany({ where: { organizationId } });
        await w.close();
        await other.close();
    });

    it('is offered nowhere and refused as a new name; whoever has a seat, and a guest, are not', async () => {
        expect((await offered()).sort()).toEqual(['owner', 'admin', 'member', 'viewer', 'guest', 'late'].map(id).sort());
        await setTimeSettings(owner(), { currency: 'EUR' });
        await onSale(async () => {
            await expect(setMemberRate(owner(), id('late'), { hourlyRateMinor: 5_000, effectiveFrom: dayFromNow(1) })).rejects.toMatchObject(forSeat());
            expect((await offered()).sort()).toEqual(['owner', 'admin', 'member', 'guest'].map(id).sort());
            const item = { projectId: w.projectId, typeId: w.typeId, title: 'New' };
            const refused = { status: 400, details: { reason: 'NOT_A_MEMBER' } };
            await expect(createWorkItem(owner(), { ...item, assigneeId: id('late') })).rejects.toMatchObject(refused);
            const { id: made } = await createWorkItem(owner(), { ...item, assigneeId: id('member') });
            await expect(assignWorkItem(owner(), made, { assigneeId: id('late') })).rejects.toMatchObject(refused);
            await expect(setWorkItemWaitingOn(owner(), made, { userId: id('late') })).rejects.toMatchObject(refused);
            await assignWorkItem(owner(), made, { assigneeId: id('guest') });

            // What names them already stays, and can be changed in everything else.
            await updateWorkItem(owner(), theirs, { priority: 'HIGH' });
            expect(await prisma.workItem.findUniqueOrThrow({ where: { id: theirs }, select: { assigneeId: true, priority: true } })).toEqual({ assigneeId: id('late'), priority: 'HIGH' });
        });
    });

    it('hears nothing: no bell, no reminder and no digest, until they have a seat', async () => {
        const told = async () => new Set((await prisma.notification.findMany({ where: { tenantId: w.tenantId }, select: { userId: true } })).map((n) => n.userId));
        const mailed = async () => (await prisma.notificationOutbox.findMany({ where: { tenantId: w.tenantId }, select: { toEmail: true } })).map((m) => m.toEmail);
        const { email } = await prisma.user.findUniqueOrThrow({ where: { id: id('late') }, select: { email: true } });
        const happens = async () => {
            await addComment(owner(), theirs, { body: 'Any news?' });
            await remindWorkspaceDueItems(owner());
            await mailWorkspaceDigests(owner());
        };
        await onSale(async () => {
            await happens();
            expect(await told()).not.toContain(id('late'));
            expect(await mailed()).not.toContain(email);

            await plan({ seats: 4 });
            await seat('late');
            try {
                await happens();
                expect(await told()).toContain(id('late'));
                expect(await mailed()).toContain(email);
            } finally {
                await giveBack('late');
            }
        });
    });

    it('is still named where they were named, and the page says that they have no seat', async () => {
        await onSale(async () => {
            const { people } = await getWorkload(owner(), {});
            const row = people.find((p) => p.userId === id('late'));
            expect(row).toMatchObject({ name: 'Late', active: false, withoutSeat: true });
            expect(new Set(row!.capacity)).toEqual(new Set([0]));
            // The viewer has no seat either, and holds no work: they are not shown.
            expect(people.map((p) => p.userId)).not.toContain(id('viewer'));
            expect(people.find((p) => p.userId === id('member'))).toMatchObject({ active: true });
            expect(people.find((p) => p.userId === id('member'))).not.toHaveProperty('withoutSeat');
            const { weeks } = await getWorkload(owner(), { weeks: 1 });
            expect(await getWorkloadCell(owner(), { userId: id('late'), week: weeks[0]! })).toMatchObject({ active: false, withoutSeat: true });

            const named = await runInPmReadContext(owner(), (db) => PmMemberRepository.namedIn(db, owner(), [w.projectId]));
            expect(named).toContainEqual({ id: id('late'), name: 'Late', away: true });
        });

        await makeProjectPrivate(owner(), w.otherProjectId, { userIds: [id('late'), id('member')] });
        const lateIn = async () => (await getProjectAccess(owner(), w.otherProjectId)).people.find((p) => p.userId === id('late'));
        expect(await lateIn()).toMatchObject({ isIn: true, isAway: false });
        await onSale(async () => {
            expect(await lateIn()).toMatchObject({ isIn: true, isAway: true, withoutSeat: true });
            // Somebody deactivated is said to be that, though they have no seat either.
            await prisma.tenantMembership.updateMany({ where: { tenantId: w.tenantId, userId: id('late') }, data: { status: 'DEACTIVATED' } });
            try {
                const gone = await lateIn();
                expect(gone).toMatchObject({ isIn: true, isAway: true });
                expect(gone).not.toHaveProperty('withoutSeat');
            } finally {
                await prisma.tenantMembership.updateMany({ where: { tenantId: w.tenantId, userId: id('late') }, data: { status: 'ACTIVE' } });
            }
        });
    });

    describe('named, marked and offered nowhere', () => {
        it('tells the workspace’s own people who is away and why, and everybody else what they were told before', async () => {
            await deactivated('viewer', () =>
                onSale(async () => {
                    const all = await listPmMembers(owner());
                    // Last in the list, and of somebody deactivated the name alone.
                    expect(all.slice(-2)).toEqual([
                        expect.objectContaining({ id: id('late'), name: 'Late', away: 'NO_SEAT' }),
                        expect.objectContaining({ id: id('viewer'), name: 'viewer', email: '', image: null, away: 'DEACTIVATED' }),
                    ]);
                    const chosen = ['owner', 'admin', 'member'].map(id).sort();
                    expect(all.filter((m) => !m.away).map((m) => m.id).sort()).toEqual(chosen);

                    // Whoever may be chosen in a project, and what a key and an agent read, hold nobody marked.
                    expect((await listPmMembers(owner(), { projectId: [w.projectId] })).filter((m) => m.away)).toEqual([]);
                    const key = { ...owner(), apiKeyId: 'key' };
                    const agent = { ...owner(), agentId: 'agent' };
                    for (const list of [await listPmMembers(key), await listPmMembers(agent), await listApiMembers(key), (await getAgentWorkSetup(agent)).members]) {
                        expect(list.filter((m) => m.id !== id('guest')).map((m) => m.id).sort()).toEqual(chosen);
                    }
                }),
            );
        });

        it('tells a guest who is not offered, and never why', async () => {
            const late = async () => (await listPmMembers(guest())).find((m) => m.id === id('late'));
            expect(await late()).not.toHaveProperty('away');
            await onSale(async () => {
                expect(await late()).toMatchObject({ name: 'Late', email: '', away: 'NOT_SAID' });
                expect((await listPmMembers(guest())).map((m) => m.id)).not.toContain(id('viewer'));
            });
            // A guest was never told the name of somebody deactivated.
            await deactivated('late', async () => expect(await late()).toBeUndefined());
        });

        it('keeps them on the Firms page, from where they can be taken out and not put in', async () => {
            const { firmId } = await createFirm(owner(), { name: 'Brick and Beam' });
            const peopleOf = (data: FirmsData) => data.firms.find((f) => f.id === firmId)!.people;
            await putPersonInFirm(owner(), firmId, id('late'));
            const stays = async (away: string) => {
                const data = await getFirms(owner());
                expect(peopleOf(data)).toEqual([{ userId: id('late'), name: 'Late', isGuest: false, away }]);
                expect(data.without.map((p) => p.userId)).not.toContain(id('late'));
            };
            await deactivated('late', () => stays('DEACTIVATED'));
            await onSale(async () => {
                await stays('NO_SEAT');
                expect(peopleOf(await takePersonOutOfFirm(owner(), firmId, id('late')))).toEqual([]);
                await expect(putPersonInFirm(owner(), firmId, id('late'))).rejects.toMatchObject(forSeat());
            });
        });
    });

    describe('a form that is saved again', () => {
        /** `save` puts these people into the form, whole, and answers whom it then names. */
        async function keepsWhoIsThere(save: (people: string[]) => Promise<string[]>, reason?: string) {
            const [late, member, viewer] = [id('late'), id('member'), id('viewer')];
            const both = [late, member].sort();
            expect((await save(both)).sort()).toEqual(both);
            await deactivated('late', async () => expect((await save(both)).sort()).toEqual(both));
            await onSale(async () => {
                expect((await save(both)).sort()).toEqual(both);
                // Somebody new is asked about, and the refusal says what is missing.
                await expect(save([...both, viewer])).rejects.toMatchObject(forSeat(reason));
                // Taken out on purpose, they are gone, and are new when somebody puts them back.
                expect(await save([member])).toEqual([member]);
                await expect(save(both)).rejects.toMatchObject(forSeat(reason));
            });
        }
        const step = (memberIds: string[]) => ({ name: 'Check', mode: 'ALL' as const, dueInWorkingDays: 2, memberIds, recipientListIds: [] });

        it('keeps them on the notify list of a project’s intake', () =>
            keepsWhoIsThere(async (people) => (await setProjectIntake(owner(), w.projectId, { enabled: true, notifyUserIds: people })).notifyUserIds));

        it('keeps them in the review steps of a type', () =>
            keepsWhoIsThere(async (people) => {
                await setTypeReviewSteps(owner(), w.typeId, { reviewRequiredForDone: false, steps: [step(people)] });
                return (await getTypeReviewSteps(owner(), w.typeId)).steps.flatMap((s) => s.memberIds);
            }));

        it('keeps them in the review steps of an item', async () => {
            const { id: item } = await createWorkItem(owner(), { projectId: w.projectId, typeId: w.typeId, title: 'To be looked at' });
            await keepsWhoIsThere(async (people) => {
                const round = async () => (await getWorkItemReview(owner(), item)).rounds[0];
                await setWorkItemReviewSteps(owner(), item, { steps: [step(people)] }, (await round())?.version);
                return (await round())!.steps.flatMap((s) => s.reviewers.map((r) => r.userId));
            });
        });

        it('names them in a new item’s review and in the round after a return, and asks them once they have a seat', async () => {
            const steps = [{ ...step([id('member')]), name: 'First' }, { ...step([id('late'), id('admin')]), name: 'Both' }];
            await setTypeReviewSteps(owner(), w.typeId, { reviewRequiredForDone: false, steps });
            const round = async (item: string) => (await getWorkItemReview(owner(), item)).rounds[0]!;
            const named = async (item: string) => (await round(item)).steps.map((s) => s.reviewers.map((r) => r.userId).sort());
            const everybody = steps.map((s) => [...s.memberIds].sort());
            let item = '';
            try {
                await onSale(async () => {
                    item = (await createWorkItem(owner(), { projectId: w.projectId, typeId: w.typeId, title: 'Twice round' })).id;
                    expect(await named(item)).toEqual(everybody);
                    const made = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: w.tenantId, entityId: item, action: 'WORK_ITEM_CREATED' } });
                    expect(made.metadataJson).not.toHaveProperty('reviewDefaultsDropped');
                    await sendWorkItemReview(owner(), item);
                    await respondToReviewStep(w.as('member'), item, (await round(item)).steps[0]!.id, { outcome: 'RETURNED', text: 'Once more' });
                    expect(await round(item)).toMatchObject({ number: 2, status: 'PLANNED' });
                    expect(await named(item)).toEqual(everybody);
                    await sendWorkItemReview(owner(), item);
                });
                // No seat is counted any more, so the step that opens asks them too.
                await respondToReviewStep(w.as('member'), item, (await round(item)).steps[0]!.id, { outcome: 'SIGNED_OFF' });
                expect((await round(item)).steps[1]!.pendingUserIds.sort()).toEqual(everybody[1]);
            } finally {
                await setTypeReviewSteps(owner(), w.typeId, { reviewRequiredForDone: false, steps: [] });
            }
        });

        it('keeps them as the signers of a checklist', async () => {
            const content = (people: string[]) => ({
                name: 'Handover',
                sections: people.map((who, i) => ({ title: `Part ${i} of ${people.length}`, signOffRequired: true, defaultSignerUserId: who, checks: [{ title: 'Seen' }] })),
            });
            const { checklist } = await createChecklist(owner(), w.projectId, content([id('member')]));
            await keepsWhoIsThere(async (people) => {
                const { currentVersionNumber } = await getChecklist(owner(), checklist.id);
                const saved = await saveChecklistVersion(owner(), w.projectId, checklist.id, content(people), currentVersionNumber);
                return saved.checklist.current.sections.map((s) => s.defaultSignerUserId!);
            }, 'SIGNER_NOT_ELIGIBLE');
        });

        it('keeps them as whom a template assigns to', async () => {
            const template = await createWorkItemTemplate(owner(), w.projectId, { name: 'Weekly walk', title: 'Walk the site', assigneeId: id('late') });
            const save = (assigneeId: string | null) => updateWorkItemTemplate(owner(), w.projectId, template.id, { title: 'Walk the whole site', assigneeId });
            await deactivated('late', async () => expect(await save(id('late'))).toMatchObject({ assigneeId: id('late') }));
            await onSale(async () => {
                expect(await save(id('late'))).toMatchObject({ assigneeId: id('late') });
                await expect(save(id('viewer'))).rejects.toMatchObject(forSeat());
                await save(null);
                await expect(save(id('late'))).rejects.toMatchObject(forSeat());
            });
        });
    });

    it('is said to lack a seat only to somebody who may know, and only when that is all they lack', async () => {
        const refused = (ctx: RequestContext, key: string) => runInPmReadContext(ctx, (db) => refuseForSeat(db, ctx, [id(key)], { reason: 'OWN' }));
        await expect(refused(owner(), 'late')).resolves.toBeUndefined();
        await onSale(async () => {
            await expect(refused(owner(), 'late')).rejects.toMatchObject(forSeat('OWN'));
            // The caller goes on to its own words.
            for (const ctx of [guest(), { ...owner(), apiKeyId: 'key' }, { ...owner(), agentId: 'agent' }]) await expect(refused(ctx, 'late')).resolves.toBeUndefined();
            for (const key of ['member', 'guest']) await expect(refused(owner(), key)).resolves.toBeUndefined();
            await deactivated('late', () => expect(refused(owner(), 'late')).resolves.toBeUndefined());
        });
    });

    it('is counted, and their work with them, when they are taken out of a private project', async () => {
        const takenOut = async (name: string, keyPrefix: string, away: (act: () => Promise<void>) => Promise<void>) => {
            const { id: projectId } = await createProject(owner(), { teamId: w.teamId, name, keyPrefix });
            const { id: item } = await createWorkItem(owner(), { projectId, typeId: w.typeId, title: 'Theirs', assigneeId: id('late') });
            await makeProjectPrivate(owner(), projectId, { userIds: [id('late'), id('member')] });
            await away(async () => {
                const ends = await previewProjectAccess(owner(), projectId, { to: 'WITHOUT', userId: id('late') });
                expect(ends).toMatchObject({ losing: { count: 1, people: [{ userId: id('late'), name: 'Late' }] }, heldBy: [{ userId: id('late'), name: 'Late', held: { ASSIGNEE: 1 } }] });
                await takeOutOfProject(owner(), projectId, id('late'));
                // Their work, and the bell that told them of it.
                expect(await cleanUpAfterLostSight(await system(), { projectId })).toMatchObject({ bells: 1 });
                expect(await prisma.workItem.findUniqueOrThrow({ where: { id: item }, select: { assigneeId: true } })).toEqual({ assigneeId: null });
            });
        };
        await takenOut('No seat', 'NOS', onSale);
        await takenOut('Deactivated', 'DEA', (act) => deactivated('late', act));
    });

    describe('work that is made in their name', () => {
        it('waits while a repeat’s owner has no seat, and goes on by itself once they have one', async () => {
            const { id: source } = await createWorkItem(owner(), { projectId: w.projectId, typeId: w.typeId, title: 'Water the plants', dueDate: dayKey(cycleToday()) });
            await setWorkItemRecurrence(w.as('late', 'MEMBER'), source, { frequency: 'DAILY', interval: 1, weekdays: [], leadDays: 0 });
            const night = async (n: number) => runWorkspaceRecurrences(await system(), addDays(cycleToday(), n));
            const row = () => prisma.workItemRecurrence.findFirstOrThrow({ where: { tenantId: w.tenantId, sourceWorkItemId: source }, select: { heldAt: true, occurrenceCount: true } });
            const said = async (ctx = owner()) => (await getWorkItemSeries(ctx, source)).rule;
            await onSale(async () => {
                expect(await night(1)).toMatchObject({ rules: 1, created: 0, held: 0, waiting: 1, failed: 0 });
                expect(await row()).toEqual({ heldAt: null, occurrenceCount: 0 });
                // The item's page says so, to whoever may know of seats.
                expect(await said()).toMatchObject({ ownerWithoutSeat: true });
                expect(await said(guest())).not.toHaveProperty('ownerWithoutSeat');

                await plan({ seats: 4 });
                await seat('late');
                try {
                    expect(await said()).not.toHaveProperty('ownerWithoutSeat');
                    expect(await night(1)).toMatchObject({ rules: 1, created: 1, held: 0, waiting: 0 });
                    expect(await row()).toEqual({ heldAt: null, occurrenceCount: 1 });
                } finally {
                    await giveBack('late');
                }
                // Whoever has left is not waited for, also where seats are counted.
                await deactivated('late', async () => expect(await night(2)).toMatchObject({ created: 0, held: 1, waiting: 0 }));
            });
        });

        it('fails with the reason when a rule assigns to them, and the hold after ten in a row says why', async () => {
            const { id: ruleId } = await prisma.pmAutomationRule.create({
                data: {
                    tenantId: w.tenantId,
                    name: 'To Late',
                    status: 'ENABLED',
                    triggerEvent: 'WORK_ITEM_CREATED',
                    actionType: 'ASSIGN',
                    actionConfigJson: encryptField(JSON.stringify({ assignee: { kind: 'member', userId: id('late') } })),
                    createdByUserId: id('owner'),
                    updatedByUserId: id('owner'),
                },
            });
            const happens = async () => {
                await createWorkItem(owner(), { projectId: w.projectId, typeId: w.typeId, title: 'New' });
                const event = await prisma.automationEvent.findFirstOrThrow({ where: { tenantId: w.tenantId }, orderBy: { createdAt: 'desc' }, select: { id: true } });
                return handleAutomationEvent(w.tenantId, event.id);
            };
            const held = async () => (await prisma.pmAutomationRule.findUniqueOrThrow({ where: { id: ruleId }, select: { holdReason: true } })).holdReason;
            const failed = { outcome: 'handled', runs: [{ status: 'FAILED', reason: 'PERSON_WITHOUT_SEAT' }] };
            try {
                expect(await happens()).toMatchObject({ outcome: 'handled', runs: [{ status: 'SUCCEEDED' }] });
                await onSale(async () => {
                    expect(await happens()).toMatchObject(failed);
                    expect(await held()).toBeNull();
                    await prisma.pmAutomationRule.update({ where: { id: ruleId }, data: { consecutiveFailures: 9 } });
                    expect(await happens()).toMatchObject(failed);
                    expect(await held()).toBe('REPEATED_FAILURES');
                });
                const bells = await prisma.notification.findMany({ where: { tenantId: w.tenantId, type: 'PM_AUTOMATION_RULE_HELD' }, select: { userId: true, message: true } });
                expect(bells.map((b) => b.userId).sort()).toEqual(['owner', 'admin'].map(id).sort());
                for (const { message } of bells) expect(message).toContain('has no seat');
            } finally {
                await prisma.pmAutomationRule.updateMany({ where: { id: ruleId }, data: { status: 'DISABLED' } });
            }
        });
    });

    it('is sent nothing that was queued before they lost their seat, nor rung about a reply they mailed', async () => {
        const { email } = await prisma.user.findUniqueOrThrow({ where: { id: id('late') }, select: { email: true } });
        const leaves = async (toEmail: string, type = 'PM_WORK_ITEM_ASSIGNED') => finishModuleEmail({ tenantId: w.tenantId, type, toEmail, dedupeKey: 'k', bodyText: 'Text', bodyHtml: null });
        const reply = () =>
            runInPmContext(owner(), async (db) => ringCommentNotPosted(db, owner(), { inboundId: randomUUID(), userId: id('late'), workItemId: theirs, reason: 'NOT_ALLOWED' })).then(() =>
                prisma.notification.count({ where: { tenantId: w.tenantId, userId: id('late'), type: 'PM_EMAIL_COMMENT_NOT_POSTED' } }),
            );
        expect(await leaves(email)).toBeNull();
        // Not sold by the seat, nothing is read: not even whether there is such a workspace.
        expect(await whyNotToMember({ tenantId: 'no-such-workspace', toEmail: email })).toBeNull();
        await onSale(async () => {
            expect(await reply()).toBe(0);
            expect(await leaves(email)).toEqual({ refused: 'its reader has no seat in Islestone' });
            // The receipt of their own request, and whoever needs no seat.
            expect(await leaves(email, 'PM_INTAKE_ACCEPTED')).toBeNull();
            for (const other of [`member-${w.tenantId}@example.com`, `guest-${w.tenantId}@example.com`, 'stranger@example.invalid']) expect(await leaves(other)).toBeNull();
        });
        expect(await reply()).toBe(1);
    });

    it('is whoever the gate refuses, as seats are bought, given and taken back', async () => {
        const all = ['owner', 'admin', 'member', 'viewer', 'late'];
        await onSale(async () => {
            expect(await closedTo(...all)).toEqual(['viewer', 'late']);
            // Fewer seats: the latest given go first, and come back with the number.
            await plan({ seats: 1 });
            expect(await closedTo(...all)).toEqual(['admin', 'member', 'viewer', 'late']);
            await plan({ seats: 3 });
            // A holder who is deactivated takes no place, so the next in the row moves up.
            await seat('late');
            expect(await closedTo(...all)).toEqual(['viewer', 'late']);
            await prisma.tenantMembership.updateMany({ where: { tenantId: w.tenantId, userId: id('admin') }, data: { status: 'DEACTIVATED' } });
            try {
                expect(await closedTo('owner', 'member', 'viewer', 'late')).toEqual(['viewer']);
            } finally {
                await prisma.tenantMembership.updateMany({ where: { tenantId: w.tenantId, userId: id('admin') }, data: { status: 'ACTIVE' } });
                await giveBack('late');
            }
        });
    });

    it('is nobody where no seats are counted', async () => {
        const everybody = ['owner', 'admin', 'member', 'viewer', 'late'];
        expect(await closedTo(...everybody)).toEqual([]);
        await onSale(async () => {
            await plan({ seats: null });
            expect(await closedTo(...everybody)).toEqual([]);
            // A lapsed plan leaves the module to be read, by everybody alike.
            await plan({ seats: 3, status: 'PAST_DUE', graceEndsAt: new Date(Date.now() - DAY) });
            expect(await closedTo(...everybody)).toEqual([]);
            // An organization that holds the module and has no plan of it.
            const people = Object.values(other.users);
            expect(await runInPmReadContext(other.as('owner'), (db) => peopleWithoutSeatInTx(db, other.tenantId, 'PM', people))).toEqual(new Set());
        });
    });

    describe('the answer of the database', () => {
        type Rows = Array<{ userId: string }>;
        const ask = (of: string, as: string | null, seats: number | null = 3, people: string[] | null = Object.values(w.users)) => {
            const query = (db: Pick<PrismaClient, '$queryRaw'>) => db.$queryRaw<Rows>`SELECT organization_module_seated_people(${of}, 'PM', ${seats}::int, ${people}::text[]) AS "userId"`;
            return as === null ? query(prisma) : runInTenantContext({ ...owner(), tenantId: as }, (db) => query(db as unknown as PrismaClient));
        };

        it('is told to a workspace of itself alone, and needs every argument', async () => {
            expect((await ask(w.tenantId, w.tenantId)).map((r) => r.userId).sort()).toEqual(['owner', 'admin', 'member'].map(id).sort());
            await expect(ask(w.tenantId, other.tenantId)).rejects.toThrow('MODULE_SEATED_PEOPLE_NOT_THIS_WORKSPACE');
            await expect(ask(w.tenantId, null, null)).rejects.toThrow('MODULE_SEATED_PEOPLE_ARGUMENTS');
            await expect(ask(w.tenantId, null, 3, null)).rejects.toThrow('MODULE_SEATED_PEOPLE_ARGUMENTS');
        });

        it('counts a seat before theirs whose holder belongs to another workspace of the organization alone', async () => {
            const elsewhere = `${w.tenantId}-2`;
            await prisma.tenant.create({ data: { id: elsewhere, slug: elsewhere, name: elsewhere, organizationId } });
            const { id: far } = await prisma.user.create({ data: { email: `far-${w.tenantId}@example.com`, name: 'Far' } });
            await prisma.tenantMembership.create({ data: { tenantId: elsewhere, userId: far, role: 'EDITOR' } });
            const { id: farSeat } = await prisma.organizationModuleSeat.create({ data: { organizationId, module: 'PM', state: 'CLAIMED', userId: far, claimedAt: new Date(Date.now() - 2 * DAY) } });
            try {
                expect((await ask(w.tenantId, w.tenantId)).map((r) => r.userId).sort()).toEqual(['owner', 'admin'].map(id).sort());
                // Asked about them there, they are the first in the row.
                expect(await ask(elsewhere, null, 1, [far, id('owner')])).toEqual([{ userId: far }]);
                await prisma.tenant.update({ where: { id: elsewhere }, data: { deletedAt: new Date() } });
                expect(await ask(w.tenantId, w.tenantId)).toHaveLength(3);
                expect(await ask(elsewhere, null, 3, [far])).toEqual([]);
            } finally {
                await prisma.organizationModuleSeat.delete({ where: { id: farSeat } });
                await prisma.tenant.updateMany({ where: { id: elsewhere }, data: { deletedAt: new Date() } });
                await prisma.tenantMembership.deleteMany({ where: { tenantId: elsewhere } });
                await deleteAuditRowsForTenants(prisma, [elsewhere]);
                await prisma.tenant.deleteMany({ where: { id: elsewhere } });
                await prisma.user.delete({ where: { id: far } });
            }
        });
    });
});
