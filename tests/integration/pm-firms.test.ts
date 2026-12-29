/**
 * The firms people come from, and an item that waits on one, on real rows with row
 * policies on (Islestone module 8.4h). The acts are the use cases the pages call, and an
 * invitation is accepted by Platform's own redemption. What the database holds by itself
 * is `pm-firm-tables.test.ts`; the figures are `pm-analytics-waiting.test.ts`.
 */
import type { PrismaClient } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import { addDays } from '@/app-layer/domain/pm/cycle';
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { cycleToday } from '@/app-layer/usecases/pm/cycle';
import { createFirm, getFirms, putPersonInFirm, takePersonOutOfFirm, updateFirm } from '@/app-layer/usecases/pm/firms';
import { saveGuestSettings } from '@/app-layer/usecases/pm/guest-settings';
import { readPmExportPage } from '@/app-layer/usecases/pm/owner-export';
import { createProject } from '@/app-layer/usecases/pm/project';
import { getProjectAccess, makeProjectPrivate } from '@/app-layer/usecases/pm/project-access';
import { getProjectGuests, inviteProjectGuest } from '@/app-layer/usecases/pm/project-guests';
import { setWorkItemRecurrence } from '@/app-layer/usecases/pm/recurrence';
import { runWorkspaceRecurrences } from '@/app-layer/usecases/pm/recurrence-run';
import { createWorkItem, getWorkItem, listWorkItems, setWorkItemState, setWorkItemWaitingOn } from '@/app-layer/usecases/pm/work-item';
import { getWorkItemActivity } from '@/app-layer/usecases/pm/work-item-collab';
import { sendWorkItemReview, setWorkItemReviewSteps } from '@/app-layer/usecases/pm/work-item-review';
import { getPmWorkItemViewConfig, listPmMembers } from '@/app-layer/usecases/pm/work-item-views';
import { listTenantMembers } from '@/app-layer/usecases/tenant-admin';
import { redeemInvite } from '@/app-layer/usecases/tenant-invites';
import { pmGuestPermissions, type PmGuestLevel } from '@/lib/modules/pm/contract/guest-routes';
import { getPermissionsForRole } from '@/lib/permissions';
import { runInPmReadContext } from '@/lib/pm/db-context';
import { firmKey } from '@/lib/pm/firms/firm';
import { hashForLookup } from '@/lib/security/encryption';

import { prismaTestClient } from '../helpers/db';
import { inviteTokenOf } from '../helpers/invite-link';
import { PmAnalyticsWorld } from '../helpers/pm-analytics-world';
import { clearProjects } from '../helpers/pm-holdings';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(300_000);

type Refused = { status?: number; message: string; details?: Record<string, unknown> };
const refused = (act: Promise<unknown>) => act.then(() => 'done', (err: Refused) => (err.details?.reason as string | undefined) ?? `${err.status}: ${err.message}`);

describeFn('firms', () => {
    const prisma: PrismaClient = prismaTestClient();
    const w = new PmAnalyticsWorld(prisma, 'pm-firms');
    const saved = process.env.PM_PROJECT_GUESTS;
    const firm: Record<string, string> = {};
    let owner: RequestContext;
    let admin: RequestContext;
    let hidden = '';

    const make = async (name: string) => (firm[name] = (await createFirm(owner, { name })).firmId);
    /** A person of another company in a project, the whole way by the acts themselves. */
    async function letIn(key: string, projectId: string, level: PmGuestLevel, firmId?: string): Promise<string> {
        const email = `${key}-${w.suite}@partner.test`;
        const userId = (w.users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `Guest ${key}` } })).id);
        const done = await inviteProjectGuest(owner, projectId, { email, level, ...(firmId ? { firmId } : {}) });
        await redeemInvite({ token: inviteTokenOf((done as unknown as { url: string }).url), userId, userEmail: email });
        return userId;
    }
    const guest = (key: string, needs: PmGuestLevel = 'READ') => ({ ...w.as(key, 'GUEST'), projectGuest: { needs }, appPermissions: { ...getPermissionsForRole('PROJECT_GUEST'), ...pmGuestPermissions({ needs }) } }) as RequestContext;
    const item = async (title: string, extra: Record<string, unknown> = {}) => createWorkItem(owner, { projectId: w.projectId, typeId: w.typeId, title, ...extra });
    const audits = (action: string) => prisma.auditLog.findMany({ where: { tenantId: w.tenantId, action }, orderBy: { createdAt: 'asc' } });

    beforeAll(async () => {
        process.env.PM_PROJECT_GUESTS = '1';
        await w.open();
        owner = w.as('owner');
        admin = w.as('admin');
        await saveGuestSettings(owner, { guestsOn: true, levels: ['READ', 'COMMENT', 'CONTRIBUTE'] });
        hidden = (await createProject(owner, { teamId: w.teamId, name: 'Hidden', keyPrefix: 'HID' })).id;
        await makeProjectPrivate(owner, hidden, { userIds: [w.users.member!] });
        await make('Acme');
        await make('Globex');
    });
    afterAll(async () => {
        if (saved === undefined) delete process.env.PM_PROJECT_GUESTS;
        else process.env.PM_PROJECT_GUESTS = saved;
        await prisma.tenantInvite.deleteMany({ where: { tenantId: w.tenantId } });
        // Not the projects first: the workspace goes with items that wait on its firms.
        await prisma.workItemRecurrence.deleteMany({ where: { tenantId: w.tenantId } });
        await clearProjects(w);
        await w.close();
        expect(await prisma.firm.count({ where: { tenantId: w.tenantId } })).toBe(0);
    });

    describe('the records', () => {
        it('are made, renamed, retired and brought back by whoever lets people in, and read by whoever reads the settings', async () => {
            expect((await createFirm(admin, { name: '  Initech \n Ltd ' })).firms.firms.map((f) => f.name)).toEqual(['Acme', 'Globex', 'Initech Ltd']);
            const id = (firm.Initech = (await getFirms(admin)).firms.find((f) => f.name === 'Initech Ltd')!.id);
            expect((await updateFirm(admin, id, { name: 'Initech' })).firms.map((f) => f.name)).toEqual(['Acme', 'Globex', 'Initech']);
            // A retired firm stands last, and keeps its name to itself.
            await updateFirm(admin, firm.Acme!, { retired: true });
            expect((await getFirms(admin)).firms.map((f) => [f.name, f.retired])).toEqual([['Globex', false], ['Initech', false], ['Acme', true]]);
            expect(await refused(createFirm(owner, { name: 'ACME' }))).toBe('FIRM_NAME_RETIRED');
            expect(await refused(updateFirm(owner, id, { name: ' globex' }))).toBe('FIRM_NAME_TAKEN');
            await updateFirm(admin, firm.Acme!, { retired: false });
            // Its own name in another case is only a new way to write it.
            await updateFirm(admin, id, { name: 'INITECH' });

            for (const who of ['member', 'viewer'] as const) {
                expect(await refused(createFirm(w.as(who), { name: 'Theirs' }))).toBe('PM_PROJECTS_MANAGE_MEMBERS_REQUIRED');
                expect(await refused(getFirms(w.as(who)))).toBe('PM_ADMIN_VIEW_REQUIRED');
            }
            expect(await refused(createFirm({ ...owner, apiKeyId: 'key-1' }, { name: 'Theirs' }))).toBe('NOT_A_PERSON');
            expect(await refused(createFirm(owner, { name: ' \u200b ' }))).toMatch(/^400: /);
            expect(await refused(createFirm(owner, { name: 'Glo\u200bbex' }))).toBe('FIRM_NAME_TAKEN');
        });

        it('keep a name sealed at rest and out of the audit log, which says what was done and by whom', async () => {
            const rows = await prisma.$queryRaw<Array<{ firmName: string }>>`SELECT "firmName" FROM "pm"."Firm" WHERE "tenantId" = ${w.tenantId}`;
            expect(rows.filter((r) => !/^v[12]:/.test(r.firmName))).toEqual([]);
            const log = await prisma.auditLog.findMany({ where: { tenantId: w.tenantId, entity: 'Firm' } });
            expect(log.map((e) => e.action)).toEqual(expect.arrayContaining(['FIRM_CREATED', 'FIRM_RENAMED', 'FIRM_RETIRED', 'FIRM_BROUGHT_BACK']));
            // Without the ids, whose random letters spell a name now and then.
            const text = JSON.stringify(log).replace(/\b[a-z0-9]{20,}\b/g, '');
            expect(text).toContain('FIRM_RENAMED');
            expect(/acme|globex|initech/i.test(text)).toBe(false);
        });

        it('of two people who add one firm at once, one does and the other is told that it is there', async () => {
            const both = await Promise.all([createFirm(owner, { name: 'Hooli' }), createFirm(admin, { name: 'hooli' })].map((act) => refused(act)));
            expect(both.sort()).toEqual(['FIRM_NAME_TAKEN', 'done']);
            expect((await getFirms(owner)).firms.filter((f) => /hooli/i.test(f.name))).toHaveLength(1);
        });
    });

    describe('a person', () => {
        it('is put into one, moved and taken out, and it stands beside their name wherever people are picked or listed', async () => {
            await putPersonInFirm(owner, firm.Acme!, w.users.viewer!);
            const after = await putPersonInFirm(owner, firm.Globex!, w.users.viewer!);
            expect(after.firms.map((f) => [f.name, f.people.map((p) => p.name)])).toEqual(expect.arrayContaining([['Acme', []], ['Globex', ['viewer']]]));
            expect(after.without.map((p) => p.name)).not.toContain('viewer');
            const beside = async (ctx: RequestContext) => (await listPmMembers(ctx)).filter((m) => m.firm).map((m) => [m.name, m.firm]);
            expect(await beside(w.as('member'))).toEqual([['viewer', 'Globex']]);
            expect((await listTenantMembers(owner)).filter((m) => 'firm' in m).map((m) => [m.user.name, (m as { firm?: string }).firm])).toEqual([['viewer', 'Globex']]);
            await putPersonInFirm(owner, firm.Globex!, w.users.member!);
            expect((await getProjectAccess(owner, hidden)).people.map((p) => [p.name, p.firm])).toEqual([['member', 'Globex'], ['owner', null]]);

            await takePersonOutOfFirm(owner, firm.Globex!, w.users.member!);
            expect(await refused(takePersonOutOfFirm(owner, firm.Globex!, w.users.member!))).toMatch(/^404: /);
            expect((await audits('FIRM_PERSON_CHANGED')).map((e) => e.metadataJson).slice(0, 2)).toEqual([
                expect.objectContaining({ personUserId: w.users.viewer, fromFirmId: null, toFirmId: firm.Acme }),
                expect.objectContaining({ personUserId: w.users.viewer, fromFirmId: firm.Acme, toFirmId: firm.Globex }),
            ]);
            // Nobody is moved into a retired firm, nor is somebody who is not here.
            await updateFirm(owner, firm.Initech!, { retired: true });
            expect(await refused(putPersonInFirm(owner, firm.Initech!, w.users.member!))).toBe('FIRM_NOT_OFFERED');
            expect(await refused(putPersonInFirm(owner, firm.Acme!, 'nobody'))).toMatch(/^404: /);
        });

        it('invited with a firm is from it once in, and one who is a guest already is from the one said last', async () => {
            const ana = await letIn('ana', w.projectId, 'CONTRIBUTE', firm.Acme);
            const waiting = await inviteProjectGuest(owner, w.projectId, { email: `late-${w.suite}@partner.test`, level: 'READ', firmId: firm.Globex });
            expect(waiting.guests.guests.map((g) => [g.name, g.firm])).toEqual([['Guest ana', 'Acme']]);
            expect(waiting.guests.waiting.map((g) => g.firm)).toEqual(['Globex']);
            // Whoever may invite nobody is offered no firm, and still reads who the guests are from.
            const seen = await getProjectGuests(w.as('member'), w.projectId);
            expect([seen.firms, seen.guests.map((g) => g.firm), seen.waiting]).toEqual([[], ['Acme'], []]);
            expect(await refused(inviteProjectGuest(owner, w.projectId, { email: `x-${w.suite}@partner.test`, level: 'READ', firmId: firm.Initech }))).toBe('FIRM_NOT_OFFERED');

            const other = await inviteProjectGuest(owner, w.otherProjectId, { email: `ana-${w.suite}@partner.test`, level: 'READ', firmId: firm.Globex });
            expect(other.did).toBe('ADDED');
            expect((await getProjectGuests(owner, w.projectId)).guests.find((g) => g.userId === ana)!.firm).toBe('Globex');
            // Said nothing, nothing changes.
            await inviteProjectGuest(owner, hidden, { email: `ana-${w.suite}@partner.test`, level: 'READ' });
            expect((await getProjectGuests(owner, hidden)).guests.find((g) => g.userId === ana)!.firm).toBe('Globex');
        });

        it('who is a guest of a private project is told on the Firms page to whoever sees that project, and to no Admin who does not', async () => {
            const cleo = await letIn('cleo', hidden, 'READ', firm.Acme);
            const told = async (ctx: RequestContext) => { const all = await getFirms(ctx); return [...all.firms.flatMap((f) => f.people), ...all.without].some((p) => p.userId === cleo); };
            expect([await told(owner), await told(admin)]).toEqual([true, false]);
            // Nor does an Admin who guesses an id learn that somebody is behind it.
            const [guessed, nobody] = await Promise.all([refused(putPersonInFirm(admin, firm.Globex!, cleo)), refused(putPersonInFirm(admin, firm.Globex!, 'nobody'))]);
            expect(guessed).toBe(nobody);
        });
    });

    describe('an item', () => {
        it('waits on a firm in a person’s place, is found by it, and its history names the firm', async () => {
            const made = await item('Drawings', { waitingOnUserId: w.users.member });
            const on = await setWorkItemWaitingOn(w.as('member'), made.id, { firmId: firm.Acme! }, made.version);
            expect(on).toMatchObject({ waitingOnUserId: null, waitingOnFirm: { id: firm.Acme, name: 'Acme' }, version: made.version + 1 });
            // The same again writes nothing.
            expect((await setWorkItemWaitingOn(w.as('member'), made.id, { firmId: firm.Acme! })).version).toBe(on.version);
            const person = await item('A person', { waitingOnUserId: w.users.viewer });
            const nobody = await item('Nobody');
            const found = async (waitingOnId: string) => (await listWorkItems(owner, { projectId: w.projectId, waitingOnId, limit: 100 })).items.map((i) => i.title).filter((t) => ['Drawings', 'A person', 'Nobody'].includes(t)).sort();
            expect(await found(firmKey(firm.Acme!))).toEqual(['Drawings']);
            expect(await found(firmKey(firm.Globex!))).toEqual([]);
            expect(await found(`${firmKey(firm.Acme!)},${w.users.viewer}`)).toEqual(['A person', 'Drawings']);
            expect(await found('none')).toEqual(['Nobody']);
            expect(await found(`none,${firmKey(firm.Acme!)}`)).toEqual(['Drawings', 'Nobody']);
            expect(nobody.waitingOnFirm).toBeNull();
            expect(person.waitingOnFirm).toBeNull();

            await setWorkItemWaitingOn(owner, made.id, { firmId: firm.Globex! });
            // Another name does not make another firm: the history says what it is called now.
            await setWorkItemState(owner, made.id, { stateId: w.states.DONE });
            expect(await getWorkItem(owner, made.id)).toMatchObject({ waitingOnFirm: null, waitingOnUserId: null });
            const history = async (ctx: RequestContext) => (await getWorkItemActivity(ctx, made.id)).items.flatMap((e) => (e.kind === 'change' && 'firmWait' in e ? [[e.action, (e as { firmWait?: unknown }).firmWait]] : [])).reverse();
            expect(await history(owner)).toEqual([
                ['WORK_ITEM_WAITING_ON_CHANGED', { from: null, to: 'Acme', toPerson: false }],
                ['WORK_ITEM_WAITING_ON_CHANGED', { from: 'Acme', to: 'Globex', toPerson: false }],
                ['WORK_ITEM_STATE_CHANGED', { from: 'Globex', to: null, toPerson: false }],
            ]);
            // A guest reads that it changed, and of no firm that it was.
            expect(await history(guest('ana'))).toEqual([]);
            expect(/acme|globex/i.test(JSON.stringify(await getWorkItemActivity(guest('ana'), made.id)))).toBe(false);
        });

        it('waits on one of the two, on a firm that is offered, and not once it is closed', async () => {
            expect(await refused(item('Both', { waitingOnUserId: w.users.member, waitingOnFirmId: firm.Acme }))).toBe('WAITING_ON_BOTH');
            expect(await refused(item('Closed at birth', { waitingOnFirmId: firm.Acme, stateId: w.states.DONE }))).toBe('ITEM_CLOSED');
            expect(await refused(item('A retired firm', { waitingOnFirmId: firm.Initech }))).toBe('FIRM_NOT_OFFERED');
            const made = await item('Until it is retired', { waitingOnFirmId: firm.Hooli ?? (firm.Hooli = (await getFirms(owner)).firms.find((f) => /hooli/i.test(f.name))!.id) });
            await updateFirm(owner, firm.Hooli!, { retired: true });
            // It goes on waiting, and may be moved on; another may not begin to.
            expect((await getWorkItem(owner, made.id)).waitingOnFirm).toMatchObject({ id: firm.Hooli });
            const other = await item('Too late');
            expect(await refused(setWorkItemWaitingOn(owner, other.id, { firmId: firm.Hooli! }))).toBe('FIRM_NOT_OFFERED');
            expect((await setWorkItemWaitingOn(owner, made.id, { userId: w.users.member! })).waitingOnFirm).toBeNull();
        });

        it('is told to a guest and changed by none, who are offered no list of the firms', async () => {
            const made = await item('Theirs to answer', { waitingOnFirmId: firm.Globex });
            const ana = guest('ana', 'CONTRIBUTE');
            expect((await getWorkItem(ana, made.id)).waitingOnFirm).toEqual({ id: firm.Globex, name: 'Globex' });
            expect(await refused(setWorkItemWaitingOn(ana, made.id, { userId: null }))).toBe('FIRM_WAIT_GUEST');
            expect(await refused(setWorkItemWaitingOn(ana, made.id, { userId: ana.userId! }))).toBe('FIRM_WAIT_GUEST');
            // A firm that is there and one that is not are the same refusal.
            for (const id of [firm.Acme!, 'made-up']) expect(await refused(setWorkItemWaitingOn(ana, made.id, { firmId: id }))).toBe('FIRM_WAIT_GUEST');
            expect((await getWorkItem(owner, made.id)).waitingOnFirm).toMatchObject({ id: firm.Globex });
            expect(await refused(createWorkItem(ana, { projectId: w.projectId, typeId: w.typeId, title: 'From a guest', waitingOnFirmId: firm.Acme }))).toBe('FIRM_WAIT_GUEST');
            expect('firms' in (await getPmWorkItemViewConfig(ana))).toBe(false);
            expect((await getPmWorkItemViewConfig(w.as('viewer'))).firms!.map((f) => f.name)).toContain('Acme');
        });

        it('gives its wait up as a review opens, and its next copy takes it while the firm is offered', async () => {
            const reviewed = await item('To be reviewed', { waitingOnFirmId: firm.Acme });
            await setWorkItemReviewSteps(owner, reviewed.id, { steps: [{ name: 'Review', mode: 'ALL', dueInWorkingDays: 3, memberIds: [w.users.member!], recipientListIds: [] }] });
            await sendWorkItemReview(owner, reviewed.id);
            expect((await getWorkItem(owner, reviewed.id)).waitingOnFirm).toBeNull();

            const today = cycleToday();
            const source = await item('Every day', { dueDate: today.toISOString().slice(0, 10), waitingOnFirmId: firm.Acme });
            const rule = await setWorkItemRecurrence(owner, source.id, { frequency: 'DAILY', interval: 1, weekdays: [], leadDays: 0 });
            const run = async (n: number) => {
                await runWorkspaceRecurrences(await buildTenantSystemJobContext({ tenantId: w.tenantId, job: 'pm-work-item-recurrence' }), addDays(today, n));
                return prisma.workItem.findFirstOrThrow({ where: { tenantId: w.tenantId, recurrenceId: rule.id }, orderBy: { occurrenceOn: 'desc' }, select: { waitingOnFirmId: true } });
            };
            expect((await run(1)).waitingOnFirmId).toBe(firm.Acme);
            await updateFirm(owner, firm.Acme!, { retired: true });
            expect((await run(2)).waitingOnFirmId).toBeNull();
            await updateFirm(owner, firm.Acme!, { retired: false });
        });
    });

    it('goes with the workspace’s export: each firm by name with its people, and the wait on every item', async () => {
        const page = await runInPmReadContext(owner, (db) => readPmExportPage(db, { tenantId: w.tenantId, userId: owner.userId }, 'firms', null, 50));
        expect((page.rows as unknown as Array<{ name: string; people: Array<{ name: string }> }>).map((f) => [f.name, f.people.map((p) => p.name).sort()]).sort()).toEqual(expect.arrayContaining([['Acme', ['Guest cleo']], ['Globex', ['Guest ana', 'viewer']]]));
        expect(JSON.stringify(page)).not.toMatch(/nameHash|firmName/);
    });
});
