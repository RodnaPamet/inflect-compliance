/**
 * A person of another company is let into one project, given another level and shown out,
 * on real rows with row policies on (Islestone module 8.4g). The acts are the use cases
 * the pages call; the invitation is accepted by Platform's own redemption; and what a
 * guest sees is asked of `visibleProjects`, as every read and write asks it.
 */
import type { PrismaClient } from '@prisma/client';

import { seesProject, visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import type { RequestContext } from '@/app-layer/types';
import { getGuestSettings, saveGuestSettings } from '@/app-layer/usecases/pm/guest-settings';
import { makeProjectPrivate } from '@/app-layer/usecases/pm/project-access';
import { createProject, deleteProject, restoreProject, setProjectArchived } from '@/app-layer/usecases/pm/project';
import { changeGuestLevel, endGuestAccess, getProjectGuests, inviteProjectGuest, previewGuestEnd, withdrawGuestInvitation } from '@/app-layer/usecases/pm/project-guests';
import { cleanUpAfterLostSight } from '@/app-layer/usecases/pm/project-outsiders';
import { createWorkItem } from '@/app-layer/usecases/pm/work-item';
import { moveWorkItemToProject } from '@/app-layer/usecases/pm/work-item-moves';
import { closeAccessReview, createAccessReview, submitDecision } from '@/app-layer/usecases/access-review';
import * as moduleGuests from '@/app-layer/usecases/module-guests';
import { pmGuestInviteHook } from '@/app-layer/usecases/pm/guest-invitation';
import { removeTenantMember } from '@/app-layer/usecases/tenant-admin';
import { createInviteToken, previewInviteByToken, redeemInvite, redeemPendingInvitesByEmail } from '@/app-layer/usecases/tenant-invites';
import { COMMERCIALLY_GOVERNED_MODULES } from '@/lib/billing/module-plans';
import type { GrantedModuleId } from '@/lib/modules/gate';
import type { PmGuestLevel } from '@/lib/modules/pm/contract/guest-routes';
import { runInPmReadContext } from '@/lib/pm/db-context';
import type { MoveChangesSight } from '@/lib/pm/projects/access';
import { hashForLookup } from '@/lib/security/encryption';
import { tenantSystemUserId } from '@/lib/tenant-system-user';

import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { inviteTokenOf } from '../helpers/invite-link';
import { PmAnalyticsWorld } from '../helpers/pm-analytics-world';
import { clearProjects } from '../helpers/pm-holdings';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(300_000);

type Refused = { status?: number; message: string; details?: Record<string, unknown> };
const refused = (act: Promise<unknown>): Promise<Refused> => act.then(() => ({ message: 'nothing was refused' }), (err: Refused) => ({ status: err.status, message: err.message, details: err.details }));

describeFn('the guests of a project', () => {
    const prisma: PrismaClient = prismaTestClient();
    const w = new PmAnalyticsWorld(prisma, 'pm-guests');
    const project = {} as Record<'bridge' | 'quay' | 'tower', string>;
    const saved = process.env.PM_PROJECT_GUESTS;
    let owner: RequestContext;
    let admin: RequestContext;
    let count = 0;

    const addressOf = (key: string) => `${key}-${w.suite}@partner.test`;
    /** Somebody with an account and no membership here: what a first sign-in leaves. */
    async function outsider(key: string): Promise<{ userId: string; email: string }> {
        const email = addressOf(key);
        w.users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `Guest ${key}` } })).id;
        return { userId: w.users[key]!, email };
    }
    const tokenOf = (done: { did: string }) => inviteTokenOf((done as unknown as { url: string }).url);
    /** Invited and in: the whole way, by the acts themselves. */
    async function letIn(key: string, projectId: string, level: PmGuestLevel): Promise<string> {
        const { userId, email } = await outsider(key);
        const done = await inviteProjectGuest(owner, projectId, { email, level });
        await redeemInvite({ token: tokenOf(done), userId, userEmail: email });
        return userId;
    }
    /** Which of the three projects a guest's request of this level sees. */
    async function sees(key: string, needs: PmGuestLevel = 'READ'): Promise<string[]> {
        const ctx = { ...w.as(key, 'GUEST'), projectGuest: { needs } } as RequestContext;
        const v = await runInPmReadContext(ctx, (db) => visibleProjects(ctx, db));
        return Object.entries(project).filter(([, id]) => seesProject(v, id)).map(([name]) => name).sort();
    }
    const membershipOf = (key: string, tenantId = w.tenantId) => prisma.tenantMembership.findUnique({ where: { tenantId_userId: { tenantId, userId: w.users[key]! } }, select: { role: true, status: true } });
    const newProject = async (name: string) => (await createProject(owner, { teamId: w.teamId, name, keyPrefix: `G${String.fromCharCode(65 + count++)}X` })).id;

    beforeAll(async () => {
        process.env.PM_PROJECT_GUESTS = '1';
        await w.open();
        await prisma.tenantModuleRole.deleteMany({ where: { tenantId: w.tenantId } });
        owner = w.as('owner');
        admin = w.as('admin');
        for (const name of ['bridge', 'quay', 'tower'] as const) project[name] = await newProject(name);
    });
    afterAll(async () => {
        if (saved === undefined) delete process.env.PM_PROJECT_GUESTS;
        else process.env.PM_PROJECT_GUESTS = saved;
        await prisma.tenantInvite.deleteMany({ where: { tenantId: w.tenantId } });
        await prisma.accessReviewDecision.deleteMany({ where: { tenantId: w.tenantId } });
        await prisma.accessReview.deleteMany({ where: { tenantId: w.tenantId } });
        await prisma.fileRecord.deleteMany({ where: { tenantId: w.tenantId } });
        await clearProjects(w);
        await w.close();
    });

    describe('the switch', () => {
        it('is off until an Owner turns it on, and an Admin reads it only', async () => {
            const invite = () => refused(inviteProjectGuest(owner, project.bridge, { email: addressOf('early'), level: 'READ' }));
            expect(await invite()).toMatchObject({ status: 409, details: { reason: 'GUESTS_OFF' } });
            expect(await prisma.tenantInvite.count({ where: { tenantId: w.tenantId } })).toBe(0);
            expect(await getGuestSettings(admin)).toMatchObject({ guestsOn: false, version: 0, mayChange: false, max: 200 });
            expect(await refused(saveGuestSettings(admin, { guestsOn: true, levels: ['READ'] }))).toMatchObject({ status: 403 });

            const on = await saveGuestSettings(owner, { guestsOn: true, levels: ['COMMENT', 'READ'] }, 0);
            expect(on).toMatchObject({ guestsOn: true, levels: ['READ', 'COMMENT'], version: 1, mayChange: true });
            expect(await refused(saveGuestSettings(owner, { guestsOn: false, levels: ['READ'] }, 0))).toMatchObject({ status: 409, details: { reason: 'VERSION_CONFLICT' } });
            expect(await refused(inviteProjectGuest(owner, project.bridge, { email: addressOf('early'), level: 'CONTRIBUTE' }))).toMatchObject({ status: 400, details: { reason: 'GUEST_LEVEL_NOT_GIVEN' } });
            await saveGuestSettings(owner, { guestsOn: true, levels: ['READ', 'COMMENT', 'CONTRIBUTE'] });
            expect(await prisma.auditLog.count({ where: { tenantId: w.tenantId, action: 'GUEST_SETTINGS_CHANGED' } })).toBe(2);
        });

        it('a deployment that is closed has no such settings, invites nobody, and still ends access', async () => {
            const guest = await letIn('shut', project.tower, 'READ');
            process.env.PM_PROJECT_GUESTS = '0';
            try {
                expect(await refused(getGuestSettings(owner))).toMatchObject({ status: 404 });
                expect(await refused(inviteProjectGuest(owner, project.tower, { email: addressOf('shut2'), level: 'READ' }))).toMatchObject({ status: 404 });
                expect(await sees('shut')).toEqual([]);
                expect((await endGuestAccess(owner, project.tower, guest)).ends.leavesWorkspace).toBe(true);
            } finally {
                process.env.PM_PROJECT_GUESTS = '1';
            }
        });
    });

    describe('inviting', () => {
        it('an Admin invites; the invitation waits for whoever may invite, and opens the project at its level for that address alone', async () => {
            const { userId, email } = await outsider('ana');
            const done = await inviteProjectGuest(admin, project.bridge, { email: `  ${email.toUpperCase()} `.trim().toLowerCase(), level: 'COMMENT' });
            expect(done).toMatchObject({ did: 'INVITED', news: { to: email, projectName: 'bridge', level: 'COMMENT', by: 'admin' } });
            expect(done.guests).toMatchObject({ on: true, canManage: true, guests: [], waiting: [{ email, level: 'COMMENT', opens: true }], levels: ['READ', 'COMMENT', 'CONTRIBUTE'] });
            // Whoever may only read the project is told of no invitation, and of no address.
            expect(await getProjectGuests(w.as('viewer'), project.bridge)).toMatchObject({ canManage: false, waiting: [], levels: [] });

            // The page of the link names the project to that person, and to nobody who only holds the link.
            const token = tokenOf(done);
            expect((await previewInviteByToken(token, email))?.projects).toEqual(['bridge']);
            expect((await previewInviteByToken(token, addressOf('somebody')))?.projects).toBeNull();

            await redeemInvite({ token, userId, userEmail: email });
            expect(await membershipOf('ana')).toEqual({ role: 'PROJECT_GUEST', status: 'ACTIVE' });
            expect([await sees('ana'), await sees('ana', 'COMMENT'), await sees('ana', 'CONTRIBUTE')]).toEqual([['bridge'], ['bridge'], []]);
            expect(await prisma.projectGuestInvite.count({ where: { tenantId: w.tenantId } })).toBe(0);
            const listed = await getProjectGuests(w.as('viewer'), project.bridge);
            expect(listed.guests).toEqual([expect.objectContaining({ userId, name: 'Guest ana', email: null, level: 'COMMENT', addedBy: 'admin', isAway: false })]);
            // Not again, and the entries name nobody by address or name.
            expect(await refused(redeemInvite({ token, userId, userEmail: email }))).toMatchObject({ status: 410 });
            const entries = await prisma.auditLog.findMany({ where: { tenantId: w.tenantId, action: { in: ['PROJECT_GUEST_INVITED', 'MEMBER_INVITED', 'MEMBER_INVITE_ACCEPTED'] } } });
            expect(entries.length).toBeGreaterThanOrEqual(3);
            expect(JSON.stringify(entries)).not.toContain('partner.test');
        });

        it('forwarded to another address it opens nothing, for them or for anybody after', async () => {
            const { email } = await outsider('boris');
            const other = await outsider('stranger');
            const token = tokenOf(await inviteProjectGuest(owner, project.bridge, { email, level: 'READ' }));
            expect(await refused(redeemInvite({ token, userId: other.userId, userEmail: other.email }))).toMatchObject({ status: 403, details: { reason: 'INVITE_EMAIL_MISMATCH' } });
            expect(await refused(redeemInvite({ token, userId: w.users.boris!, userEmail: email }))).toMatchObject({ status: 410 });
            expect([await membershipOf('stranger'), await membershipOf('boris')]).toEqual([null, null]);
            // Invited anew, by the same row under another link.
            const again = tokenOf(await inviteProjectGuest(owner, project.bridge, { email, level: 'READ' }));
            await redeemInvite({ token: again, userId: w.users.boris!, userEmail: email });
            expect(await sees('boris')).toEqual(['bridge']);
        });

        it('two projects before an answer are one invitation, and the first link no longer opens it; a third project after it needs none', async () => {
            const { userId, email } = await outsider('vera');
            const first = tokenOf(await inviteProjectGuest(owner, project.bridge, { email, level: 'READ' }));
            const second = tokenOf(await inviteProjectGuest(owner, project.quay, { email, level: 'CONTRIBUTE' }));
            expect(await refused(redeemInvite({ token: first, userId, userEmail: email }))).toMatchObject({ status: 404 });
            await redeemInvite({ token: second, userId, userEmail: email });
            expect([await sees('vera'), await sees('vera', 'CONTRIBUTE')]).toEqual([['bridge', 'quay'], ['quay']]);

            const third = await inviteProjectGuest(admin, project.tower, { email, level: 'READ' });
            expect(third).toMatchObject({ did: 'ADDED', news: { to: email, projectName: 'tower' } });
            expect(await sees('vera')).toEqual(['bridge', 'quay', 'tower']);
            expect(await prisma.tenantInvite.count({ where: { tenantId: w.tenantId, email, acceptedAt: null } })).toBe(0);
            expect(await refused(inviteProjectGuest(admin, project.tower, { email, level: 'COMMENT' }))).toMatchObject({ status: 409, details: { reason: 'PROJECT_GUEST_HERE_ALREADY' } });
        });

        it('twice at the same moment at two levels leaves one invitation at one level', async () => {
            const { userId, email } = await outsider('twice');
            const [a, b] = await Promise.all([inviteProjectGuest(owner, project.quay, { email, level: 'READ' }), inviteProjectGuest(admin, project.quay, { email, level: 'COMMENT' })]);
            const rows = await prisma.projectGuestInvite.findMany({ where: { tenantId: w.tenantId, projectId: project.quay } });
            expect(rows).toHaveLength(1);
            const opened = await Promise.all([a, b].map((d) => refused(redeemInvite({ token: tokenOf(d), userId, userEmail: email }))));
            expect(opened.filter((r) => r.message === 'nothing was refused')).toHaveLength(1);
            const place = await prisma.projectMember.findMany({ where: { tenantId: w.tenantId, userId } });
            expect(place.map((p) => p.guestLevel)).toEqual([rows[0]!.guestLevel]);
        });

        it('nobody of the workspace becomes a guest of it, at the invitation or by an earlier one', async () => {
            const member = `member-${w.tenantId}@example.com`;
            expect(await refused(inviteProjectGuest(owner, project.bridge, { email: member, level: 'READ' }))).toMatchObject({ status: 409, details: { reason: 'PROJECT_GUEST_IS_A_MEMBER' } });
            const { userId, email } = await outsider('hired');
            const token = tokenOf(await inviteProjectGuest(owner, project.bridge, { email, level: 'READ' }));
            // Hired meanwhile, by some other way in.
            await prisma.tenantMembership.create({ data: { tenantId: w.tenantId, userId, role: 'READER' } });
            expect(await refused(redeemInvite({ token, userId, userEmail: email }))).toMatchObject({ status: 409, details: { reason: 'PROJECT_GUEST_INVITE_ACTIVE_MEMBER' } });
            expect(await membershipOf('hired')).toMatchObject({ role: 'READER' });
            expect(await prisma.projectMember.count({ where: { tenantId: w.tenantId, userId } })).toBe(0);
        });

        it('an invitation of the workspace does not take the place of a guest’s that waits', async () => {
            const email = addressOf('both');
            await inviteProjectGuest(owner, project.bridge, { email, level: 'READ' });
            expect(await refused(createInviteToken(owner, { email, role: 'READER' }))).toMatchObject({ status: 409 });
            const { waiting } = await getProjectGuests(owner, project.bridge);
            const mine = waiting.find((x) => x.email === email)!;
            await withdrawGuestInvitation(admin, project.bridge, mine.inviteId);
            expect(await prisma.tenantInvite.findFirst({ where: { tenantId: w.tenantId, email }, select: { revokedAt: true } })).toEqual({ revokedAt: expect.any(Date) });
            await expect(createInviteToken(owner, { email, role: 'READER' })).resolves.toBeTruthy();
        });

        it('withdrawn from one project it still opens the other, and withdrawn from the last it opens nothing', async () => {
            const { userId, email } = await outsider('half');
            await inviteProjectGuest(owner, project.bridge, { email, level: 'READ' });
            const token = tokenOf(await inviteProjectGuest(owner, project.quay, { email, level: 'READ' }));
            const { inviteId } = (await getProjectGuests(owner, project.quay)).waiting.find((x) => x.email === email)!;
            await withdrawGuestInvitation(owner, project.quay, inviteId);
            expect(await refused(withdrawGuestInvitation(owner, project.quay, inviteId))).toMatchObject({ status: 404 });
            await redeemInvite({ token, userId, userEmail: email });
            expect(await sees('half')).toEqual(['bridge']);
        });

        it('whoever is not a person, holds no such key or does not see the project lets nobody in', async () => {
            const input = { email: addressOf('nobody'), level: 'READ' as const };
            expect(await refused(inviteProjectGuest(w.as('member'), project.bridge, input))).toMatchObject({ status: 403 });
            expect(await refused(inviteProjectGuest({ ...owner, apiKeyId: 'key-1' } as RequestContext, project.bridge, input))).toMatchObject({ status: 403, details: { reason: 'NOT_A_PERSON' } });
            const secret = await newProject('secret');
            await makeProjectPrivate(owner, secret, { userIds: [w.users.member!] });
            expect(await refused(inviteProjectGuest(admin, secret, input))).toMatchObject({ status: 404, message: 'Project not found' });
            expect(await refused(getProjectGuests(admin, secret))).toMatchObject({ status: 404 });
            expect(await prisma.tenantInvite.count({ where: { tenantId: w.tenantId, email: input.email } })).toBe(0);
        });
    });

    describe('an invitation is a promise made earlier, and is asked again when it is used', () => {
        it('whoever sent it may invite no more: it opens nothing, makes nobody a member, and the page says so', async () => {
            const { userId, email } = await outsider('orphan');
            await w.addMember('leaver', 'ADMIN');
            const token = tokenOf(await inviteProjectGuest(w.as('leaver', 'ADMIN'), project.quay, { email, level: 'READ' }));
            await prisma.tenantMembership.update({ where: { tenantId_userId: { tenantId: w.tenantId, userId: w.users.leaver! } }, data: { role: 'READER' } });
            expect((await getProjectGuests(owner, project.quay)).waiting.find((x) => x.email === email)).toMatchObject({ opens: false });
            expect((await previewInviteByToken(token, email))?.projects).toEqual([]);
            // A sign-in leaves it for the day it opens again; pressing accept uses it up.
            expect(await redeemPendingInvitesByEmail({ userId, userEmail: email })).toEqual([]);
            expect(await prisma.tenantInvite.findFirst({ where: { tenantId: w.tenantId, email }, select: { acceptedAt: true } })).toEqual({ acceptedAt: null });
            expect(await refused(redeemInvite({ token, userId, userEmail: email }))).toMatchObject({ status: 409, details: { reason: 'PROJECT_GUEST_INVITE_OPENS_NOTHING' } });
            expect(await membershipOf('orphan')).toBeNull();
        });

        it('a level no longer given, a project deleted or closed to whoever sent it: that one stays shut and the others open', async () => {
            const { userId, email } = await outsider('some');
            const gone = await newProject('gone');
            const closed = await newProject('closed');
            await inviteProjectGuest(owner, gone, { email, level: 'READ' });
            await inviteProjectGuest(admin, closed, { email, level: 'READ' });
            await inviteProjectGuest(owner, project.quay, { email, level: 'CONTRIBUTE' });
            const token = tokenOf(await inviteProjectGuest(owner, project.tower, { email, level: 'READ' }));
            await deleteProject(owner, gone);
            await makeProjectPrivate(owner, closed, { userIds: [w.users.member!] });
            await saveGuestSettings(owner, { guestsOn: true, levels: ['READ', 'COMMENT'] });
            try {
                await redeemInvite({ token, userId, userEmail: email });
                expect((await prisma.projectMember.findMany({ where: { tenantId: w.tenantId, userId } })).map((p) => p.projectId)).toEqual([project.tower]);
            } finally {
                await saveGuestSettings(owner, { guestsOn: true, levels: ['READ', 'COMMENT', 'CONTRIBUTE'] });
            }
        });

        it('a first sign-in with the invited address lets them in, whatever way they sign in', async () => {
            const { userId, email } = await outsider('first');
            await inviteProjectGuest(owner, project.tower, { email, level: 'READ' });
            const done = await redeemPendingInvitesByEmail({ userId, userEmail: email.toUpperCase() });
            expect(done).toHaveLength(1);
            expect([await membershipOf('first'), await sees('first')]).toEqual([{ role: 'PROJECT_GUEST', status: 'ACTIVE' }, ['tower']]);
        });
    });

    describe('what a guest may do is changed', () => {
        it('from their next request on, with who let them in and when left as they were', async () => {
            const userId = await letIn('dana', project.bridge, 'CONTRIBUTE');
            const before = await prisma.projectMember.findFirstOrThrow({ where: { tenantId: w.tenantId, userId } });
            expect(await sees('dana', 'CONTRIBUTE')).toEqual(['bridge']);
            const { news } = await changeGuestLevel(admin, project.bridge, userId, 'READ');
            expect(news).toMatchObject({ to: addressOf('dana'), level: 'READ', by: 'admin' });
            expect([await sees('dana', 'CONTRIBUTE'), await sees('dana', 'COMMENT'), await sees('dana')]).toEqual([[], [], ['bridge']]);
            expect(await prisma.projectMember.findFirstOrThrow({ where: { tenantId: w.tenantId, userId } })).toEqual({ ...before, guestLevel: 'READ' });
            expect((await changeGuestLevel(admin, project.bridge, userId, 'READ')).news).toBeNull();
            expect(await prisma.auditLog.findMany({ where: { tenantId: w.tenantId, action: 'PROJECT_GUEST_LEVEL_CHANGED' }, select: { metadataJson: true } })).toHaveLength(1);
        });

        it('a member is no guest: nobody’s level or access is changed through this door', async () => {
            const { member } = w.users;
            expect(await refused(changeGuestLevel(owner, project.bridge, member!, 'COMMENT'))).toMatchObject({ status: 404 });
            expect(await refused(previewGuestEnd(owner, project.bridge, member!))).toMatchObject({ status: 404 });
            expect(await refused(endGuestAccess(owner, project.bridge, member!))).toMatchObject({ status: 404 });
            expect(await membershipOf('member')).toMatchObject({ status: 'ACTIVE' });
        });
    });

    describe('access ends', () => {
        it('in one of two projects: at once, what they held there is taken off, and the other stays', async () => {
            const userId = await letIn('emil', project.bridge, 'CONTRIBUTE');
            await inviteProjectGuest(owner, project.quay, { email: addressOf('emil'), level: 'READ' });
            const { id } = await createWorkItem(owner, { projectId: project.bridge, typeId: w.typeId, title: 'Weld', assigneeId: userId } as never);
            const kept = await createWorkItem(owner, { projectId: project.quay, typeId: w.typeId, title: 'Paint', assigneeId: userId } as never);
            const says = await previewGuestEnd(admin, project.bridge, userId);
            expect(says).toMatchObject({ leavesWorkspace: false, held: { ASSIGNEE: 1 } });
            expect((await endGuestAccess(admin, project.bridge, userId)).ends).toEqual(says);
            expect(await sees('emil')).toEqual(['quay']);
            const system = { ...owner, userId: tenantSystemUserId(w.tenantId), actorType: 'JOB' } as RequestContext;
            await cleanUpAfterLostSight(system, { projectId: project.bridge }, new Date(Date.now() + 120_000));
            const assignees = await prisma.workItem.findMany({ where: { id: { in: [id, kept.id] } }, select: { id: true, assigneeId: true } });
            expect(new Map(assignees.map((a) => [a.id, a.assigneeId]))).toEqual(new Map([[id, null], [kept.id, userId]]));
        });

        it('in the last one: they leave the workspace in the same act, and can be invited again', async () => {
            const userId = await letIn('fani', project.bridge, 'CONTRIBUTE');
            const { id } = await createWorkItem(owner, { projectId: project.bridge, typeId: w.typeId, title: 'Survey', assigneeId: userId } as never);
            expect(await previewGuestEnd(admin, project.bridge, userId)).toMatchObject({ leavesWorkspace: true, held: { ASSIGNEE: 1 } });
            const { ends, guests } = await endGuestAccess(admin, project.bridge, userId);
            expect(ends.leavesWorkspace).toBe(true);
            expect(guests.guests.some((g) => g.userId === userId)).toBe(false);
            expect([await membershipOf('fani'), await sees('fani')]).toEqual([null, []]);
            expect(await prisma.workItem.findUnique({ where: { id }, select: { assigneeId: true } })).toEqual({ assigneeId: null });
            expect(await refused(endGuestAccess(admin, project.bridge, userId))).toMatchObject({ status: 404 });

            const token = tokenOf(await inviteProjectGuest(owner, project.quay, { email: addressOf('fani'), level: 'READ' }));
            await redeemInvite({ token, userId, userEmail: addressOf('fani') });
            expect(await sees('fani')).toEqual(['quay']);
        });

        it('ended while they are given another project: they keep the one or the other, never a membership with neither', async () => {
            const userId = await letIn('gina', project.bridge, 'READ');
            const [ended, given] = await Promise.all([refused(endGuestAccess(admin, project.bridge, userId)), refused(inviteProjectGuest(owner, project.quay, { email: addressOf('gina'), level: 'READ' }))]);
            expect([ended.status ?? 200, given.status ?? 200]).toEqual([expect.any(Number), 200]);
            const membership = await membershipOf('gina');
            const places = await prisma.projectMember.count({ where: { tenantId: w.tenantId, userId } });
            expect(membership === null ? places === 0 : places > 0).toBe(true);
        });

        it('in both of their projects at the same moment: neither end takes the other for a project they keep', async () => {
            const both = ['kala', 'lora', 'mira'];
            for (const key of both) {
                await letIn(key, project.bridge, 'READ');
                await inviteProjectGuest(owner, project.quay, { email: addressOf(key), level: 'READ' });
            }
            const ends = await Promise.all(both.map((key) => Promise.all([endGuestAccess(owner, project.bridge, w.users[key]!), endGuestAccess(admin, project.quay, w.users[key]!)])));
            expect(ends.map((of) => of.filter((e) => e.ends.leavesWorkspace).length)).toEqual([1, 1, 1]);
            expect(await Promise.all(both.map((key) => membershipOf(key)))).toEqual([null, null, null]);
        });

        it('removed on the Members page, every project of theirs ends', async () => {
            const userId = await letIn('hugo', project.bridge, 'READ');
            await inviteProjectGuest(owner, project.quay, { email: addressOf('hugo'), level: 'READ' });
            const { id } = await prisma.tenantMembership.findUniqueOrThrow({ where: { tenantId_userId: { tenantId: w.tenantId, userId } } });
            await removeTenantMember(owner, { membershipId: id });
            expect([await sees('hugo'), await prisma.projectMember.count({ where: { tenantId: w.tenantId, userId } })]).toEqual([[], 0]);
        });

        it('a review of access turns a guest off with the rest; their projects say they are away, and only a removal and a new invitation bring them back', async () => {
            const userId = await letIn('rada', project.bridge, 'COMMENT');
            const { id } = await prisma.tenantMembership.findUniqueOrThrow({ where: { tenantId_userId: { tenantId: w.tenantId, userId } } });
            const review = await createAccessReview(owner, { name: 'Guests', scope: 'CUSTOM', reviewerUserId: owner.userId, customMembershipIds: [id] });
            const decision = await prisma.accessReviewDecision.findFirstOrThrow({ where: { accessReviewId: review.accessReviewId } });
            expect(await refused(submitDecision(owner, decision.id, { decision: 'MODIFY', modifiedToRole: 'READER' }))).toMatchObject({ status: 409, details: { reason: 'PROJECT_GUEST_MEMBERSHIP_STAYS_A_GUEST' } });
            await submitDecision(owner, decision.id, { decision: 'REVOKE' });
            await closeAccessReview(owner, review.accessReviewId);
            expect(await membershipOf('rada')).toEqual({ role: 'PROJECT_GUEST', status: 'DEACTIVATED' });
            expect((await getProjectGuests(owner, project.bridge)).guests.find((g) => g.userId === userId)).toMatchObject({ isAway: true });

            const invite = () => inviteProjectGuest(owner, project.quay, { email: addressOf('rada'), level: 'READ' });
            expect(await refused(invite())).toMatchObject({ status: 409, details: { reason: 'PROJECT_GUEST_WAS_DEACTIVATED' } });
            await removeTenantMember(owner, { membershipId: id });
            await redeemInvite({ token: tokenOf(await invite()), userId, userEmail: addressOf('rada') });
            expect([await membershipOf('rada'), await sees('rada')]).toEqual([{ role: 'PROJECT_GUEST', status: 'ACTIVE' }, ['quay']]);
        });
    });

    describe('what becomes of the project', () => {
        it('private, they stay; archived, they read on and nobody new comes in; deleted, they see nothing until it is back', async () => {
            const id = await newProject('changes');
            await letIn('iva', id, 'COMMENT');
            const ctx = { ...w.as('iva', 'GUEST'), projectGuest: { needs: 'READ' } } as RequestContext;
            const seen = () => runInPmReadContext(ctx, async (db) => (await import('@/app-layer/repositories/pm/ProjectRepository')).ProjectRepository.getVisible(db, ctx, await visibleProjects(ctx, db), id));
            await makeProjectPrivate(owner, id, { userIds: [w.users.member!] });
            expect((await seen())?.id).toBe(id);
            await setProjectArchived(owner, id, true);
            expect((await seen())?.archivedAt).toBeInstanceOf(Date);
            expect(await refused(inviteProjectGuest(owner, id, { email: addressOf('late'), level: 'READ' }))).toMatchObject({ status: 409, details: { reason: 'PROJECT_ARCHIVED' } });
            await setProjectArchived(owner, id, false);
            await deleteProject(owner, id);
            expect(await seen()).toBeNull();
            await restoreProject(owner, id);
            expect((await seen())?.id).toBe(id);
        });

        it('a move between two open projects asks first when a guest gains or loses it, and takes the guest off what they held', async () => {
            const from = await newProject('from');
            const to = await newProject('to');
            const userId = await letIn('jana', from, 'CONTRIBUTE');
            const asked = await createWorkItem(owner, { projectId: from, typeId: w.typeId, title: 'Drill', assigneeId: userId } as never);
            const err = await refused(moveWorkItemToProject(owner, asked.id, { projectId: to } as never));
            expect(err).toMatchObject({ status: 409, details: { reason: 'MOVE_CHANGES_WHO_SEES', losing: { count: 1, names: ['Guest jana'] }, gaining: 0, guests: { losing: 1, gaining: 0 }, held: { ASSIGNEE: 1 } } satisfies Partial<MoveChangesSight> });
            await moveWorkItemToProject(owner, asked.id, { projectId: to, confirmWhoSees: true } as never);
            expect(await prisma.workItem.findUnique({ where: { id: asked.id }, select: { projectId: true, assigneeId: true } })).toEqual({ projectId: to, assigneeId: null });
            // And the other way, before the eyes of another company.
            expect(await refused(moveWorkItemToProject(owner, asked.id, { projectId: from } as never))).toMatchObject({ status: 409, details: { gaining: 1, guests: { losing: 0, gaining: 1 } } });
        });
    });

    it('a guest of two workspaces is one in each by itself: another level, another end, and no way from the one into the other', async () => {
        const second = new PmAnalyticsWorld(prisma, 'pm-guests-second');
        await second.open();
        process.env.MODULE_PREVIEW_PM_TENANTS = `${w.tenantId},${second.tenantId}`;
        try {
            const theirs = second.as('owner');
            await saveGuestSettings(theirs, { guestsOn: true, levels: ['READ'] });
            const userId = await letIn('nena', project.bridge, 'COMMENT');
            const email = addressOf('nena');
            const done = await inviteProjectGuest(theirs, second.projectId, { email, level: 'READ' });
            expect(done.did).toBe('INVITED');
            await redeemInvite({ token: tokenOf(done), userId, userEmail: email });
            const seen = async (needs: PmGuestLevel) => {
                const ctx = { ...second.as('owner', 'GUEST'), userId, projectGuest: { needs } } as RequestContext;
                const v = await runInPmReadContext(ctx, (db) => visibleProjects(ctx, db));
                return [second.projectId, second.otherProjectId, project.bridge].filter((id) => seesProject(v, id));
            };
            expect([await seen('READ'), await seen('COMMENT'), await sees('nena', 'COMMENT')]).toEqual([[second.projectId], [], ['bridge']]);

            // Whoever invites there reaches nothing here, by a project's id, a person's or an invitation's.
            const here = await inviteProjectGuest(owner, project.tower, { email: addressOf('petya'), level: 'READ' });
            const { inviteId } = here.guests.waiting.find((i) => i.email === addressOf('petya'))!;
            const across = [
                changeGuestLevel(theirs, project.bridge, userId, 'READ'), endGuestAccess(theirs, project.bridge, userId), getProjectGuests(theirs, project.bridge),
                inviteProjectGuest(theirs, project.bridge, { email, level: 'READ' }), withdrawGuestInvitation(theirs, second.projectId, inviteId),
            ];
            expect((await Promise.all(across.map((act) => refused(act)))).map((r) => r.status)).toEqual([404, 404, 404, 404, 404]);

            expect((await endGuestAccess(theirs, second.projectId, userId)).ends.leavesWorkspace).toBe(true);
            expect([await membershipOf('nena', second.tenantId), await seen('READ')]).toEqual([null, []]);
            expect([await membershipOf('nena'), await sees('nena', 'COMMENT')]).toEqual([{ role: 'PROJECT_GUEST', status: 'ACTIVE' }, ['bridge']]);
        } finally {
            await prisma.tenantInvite.deleteMany({ where: { tenantId: second.tenantId } });
            await clearProjects(second);
            await second.close();
        }
    });

    describe('how many', () => {
        it('at most five to a paid seat, invitations that wait among them, and one that is sent again counts once', async () => {
            const terms = jest.spyOn(moduleGuests, 'readGuestTerms');
            const have = (await getGuestSettings(owner)).used;
            const max = Math.ceil((have + 1) / 5) * 5;
            terms.mockResolvedValue({ seats: max / 5, elsewhere: max - have - 1 });
            try {
                await inviteProjectGuest(owner, project.bridge, { email: addressOf('lim1'), level: 'READ' });
                await inviteProjectGuest(owner, project.quay, { email: addressOf('lim1'), level: 'READ' });
                expect(await refused(inviteProjectGuest(owner, project.bridge, { email: addressOf('lim2'), level: 'READ' }))).toMatchObject({ status: 409, details: { reason: 'GUESTS_LIMIT', max } });
                expect(await prisma.tenantInvite.count({ where: { tenantId: w.tenantId, email: addressOf('lim2') } })).toBe(0);
                // One more place, and two who are invited to it at the same moment, to two projects.
                terms.mockResolvedValue({ seats: max / 5, elsewhere: max - have - 2 });
                const both = await Promise.all([refused(inviteProjectGuest(owner, project.bridge, { email: addressOf('lim3'), level: 'READ' })), refused(inviteProjectGuest(admin, project.quay, { email: addressOf('lim4'), level: 'READ' }))]);
                expect(both.map((r) => r.status ?? 200).sort()).toEqual([200, 409]);
            } finally {
                terms.mockRestore();
            }
        });

        it('the seats are the organization\u2019s: its other workspaces\u2019 guests count, and those of nobody else', async () => {
            const { organizationId } = await prisma.tenant.findUniqueOrThrow({ where: { id: w.tenantId }, select: { organizationId: true } });
            const sister = `${w.tenantId}-sister`;
            await prisma.tenant.create({ data: { id: sister, name: sister, slug: sister, organizationId } });
            const guest = await outsider('sister');
            await prisma.tenantMembership.create({ data: { tenantId: sister, userId: guest.userId, role: 'PROJECT_GUEST' } });
            await prisma.tenantMembership.create({ data: { tenantId: sister, userId: w.users.owner!, role: 'OWNER' } });
            const invited = (key: string, over: object) => prisma.tenantInvite.create({ data: { tenantId: sister, email: addressOf(key), role: 'PROJECT_GUEST', tokenHash: hashForLookup(`${sister}-${key}`), invitedById: w.users.owner!, expiresAt: new Date(Date.now() + 86_400_000), ...over } });
            await invited('waits', {});
            await invited('late', { expiresAt: new Date(Date.now() - 1_000) });
            await invited('colleague', { role: 'EDITOR' });
            // As it will be once the module is sold (`billing/module-plans.ts`): today no subscription decides over it.
            const sold = COMMERCIALLY_GOVERNED_MODULES as GrantedModuleId[];
            await prisma.organizationModuleSubscription.create({ data: { organizationId: organizationId!, offer: 'PM', provider: 'OPERATOR', status: 'ACTIVE', seats: 3, lastEventAt: new Date() } });
            try {
                expect(await moduleGuests.readGuestTerms(owner)).toEqual({ seats: null, elsewhere: 0 });
                sold.push('PM');
                expect(await moduleGuests.readGuestTerms(owner)).toEqual({ seats: 3, elsewhere: 2 });
            } finally {
                if (sold.includes('PM')) sold.splice(sold.indexOf('PM'), 1);
                await prisma.organizationModuleSubscription.deleteMany({ where: { organizationId: organizationId! } });
                await prisma.tenantInvite.deleteMany({ where: { tenantId: sister } });
                await deleteAuditRowsForTenants(prisma, [sister]);
                await prisma.tenant.update({ where: { id: sister }, data: { deletedAt: new Date() } });
                await prisma.tenantMembership.deleteMany({ where: { tenantId: sister } });
                await prisma.tenant.delete({ where: { id: sister } });
            }
        });

        it('the Members page is told in how many projects each guest is', async () => {
            const of = (key: string) => prisma.projectMember.count({ where: { tenantId: w.tenantId, userId: w.users[key]! } });
            const places = await pmGuestInviteHook.places(w.tenantId, [w.users.ana!, w.users.emil!]);
            expect([places.get(w.users.ana!), places.get(w.users.emil!)]).toEqual([await of('ana'), await of('emil')]);
            expect(await of('ana')).toBeGreaterThan(0);
        });
    });

    it('turned off, no guest sees anything and nothing is accepted; turned on again, each is where they were', async () => {
        const { userId, email } = await outsider('kiril');
        const token = tokenOf(await inviteProjectGuest(owner, project.quay, { email, level: 'READ' }));
        expect(await sees('ana')).toEqual(['bridge']);
        await saveGuestSettings(owner, { guestsOn: false, levels: ['READ', 'COMMENT', 'CONTRIBUTE'] });
        expect([await sees('ana'), (await getProjectGuests(owner, project.quay)).on]).toEqual([[], false]);
        expect((await previewInviteByToken(token, email))?.projects).toEqual([]);
        await saveGuestSettings(owner, { guestsOn: true, levels: ['READ', 'COMMENT', 'CONTRIBUTE'] });
        expect(await sees('ana')).toEqual(['bridge']);
        await redeemInvite({ token, userId, userEmail: email });
        expect(await sees('kiril')).toEqual(['quay']);
    });
});
