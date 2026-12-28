/**
 * A guest in one project (module map, 8.4f), against a real database and through the
 * routes' own handlers: what each LEVEL may do, where, and what a guest is told.
 *
 * Three guests, one of each level, are in the project "Bridge". Each reads a second one,
 * "Quay", where they have the lowest level, and none is in "Tower". So a request that
 * writes must do so in the Bridge from its own level on, and be answered in the Quay as
 * in the Tower: with the 404 of a project that is not there.
 *
 * Every write the list gives a guest is asked (`PM_GUEST_API`), and one that is added
 * there fails here until it is. That every other route refuses is the edge's test
 * (`project-guest-edge-allowlist.test.ts`) and the matrix's
 * (`pm-permission-matrix.test.ts`); that nothing of a hidden project comes back is the
 * canary's (`pm-project-canary.test.ts`).
 *
 * How somebody becomes a guest is `pm-project-guests.test.ts`'s (8.4g): the rows are
 * written here as it leaves them, and the workspace admits guests.
 */
const mockSession = jest.fn();
jest.mock('@/lib/auth', () => ({ __esModule: true, ...jest.requireActual('@/lib/auth'), getSessionOrThrow: (...a: unknown[]) => mockSession(...a) }));
const mockSessionId = jest.fn(async (): Promise<string | null> => null);
jest.mock('@/lib/security/session-tracker', () => ({ __esModule: true, ...jest.requireActual('@/lib/security/session-tracker'), currentSessionIdOf: () => mockSessionId(), boundSessionOf: async () => ({ userSessionId: await mockSessionId(), sessionVersion: 0 }) }));
const mockMail = jest.fn(async (_mail: { to: string; subject: string; text: string; html?: string }): Promise<{ delivered: boolean }> => ({ delivered: true }));
jest.mock('@/lib/mailer', () => ({ __esModule: true, ...jest.requireActual('@/lib/mailer'), sendEmail: (mail: { to: string; subject: string; text: string; html?: string }) => mockMail(mail) }));
jest.mock('@/app-layer/jobs/queue', () => ({ ...jest.requireActual('@/app-layer/jobs/queue'), enqueue: async () => ({ id: 'job' }) }));

import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { PrismaClient } from '@prisma/client';
import { NextRequest } from 'next/server';

import { buildTenantSystemJobContext, resolveMemberContext } from '@/app-layer/context-system';
import { FileRepository } from '@/app-layer/repositories/pm/FileRepository';
import type { RequestContext } from '@/app-layer/types';
import { commentMailInTx } from '@/app-layer/usecases/pm/comment-mail';
import { createCustomField } from '@/app-layer/usecases/pm/custom-field';
import { createCycle } from '@/app-layer/usecases/pm/cycle';
import { setFileSettings } from '@/app-layer/usecases/pm/file-settings';
import { attachFileInTx } from '@/app-layer/usecases/pm/file-upload';
import { offeredIn } from '@/app-layer/usecases/pm/guest-offers';
import { createLabel } from '@/app-layer/usecases/pm/label';
import { createMilestone } from '@/app-layer/usecases/pm/milestone';
import { createPage } from '@/app-layer/usecases/pm/page';
import { addPageComment } from '@/app-layer/usecases/pm/page-comment';
import { createProject } from '@/app-layer/usecases/pm/project';
import { getProjectAccess, makeProjectPrivate, previewProjectAccess } from '@/app-layer/usecases/pm/project-access';
import { cleanUpAfterLostSight, SETTLED_AFTER_MS } from '@/app-layer/usecases/pm/project-outsiders';
import { draftStatusReport, fileStatusReport, saveStatusReportTexts } from '@/app-layer/usecases/pm/status-report';
import { createStatusReportDefinition } from '@/app-layer/usecases/pm/status-report-definition';
import { createTeam, updateTeam } from '@/app-layer/usecases/pm/team';
import { assignWorkItem, createWorkItem, getWorkItem } from '@/app-layer/usecases/pm/work-item';
import { addComment, addWorkItemLink } from '@/app-layer/usecases/pm/work-item-collab';
import { addWorkItemRelation } from '@/app-layer/usecases/pm/work-item-relations';
import { getPmWorkItemViewConfig, listPmMembers, workItemAffordances } from '@/app-layer/usecases/pm/work-item-views';
import { isPmGuestLevel, PM_GUEST_API, PM_GUEST_LEVELS, pmGuestLevelsFrom, pmGuestPermissions, type PmGuestLevel } from '@/lib/modules/pm/contract/guest-routes';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { resetScannerHealthForTests } from '@/lib/pm/files/scanner';
import { resetTusServerForTests } from '@/lib/pm/files/tus';
import { GUEST_FILE_SHARE } from '@/lib/pm/guests/config';
import { encryptField } from '@/lib/security/encryption';
import { clearAllRateLimits } from '@/lib/security/rate-limit-middleware';

import { prismaTestClient } from '../helpers/db';
import { PmAnalyticsWorld } from '../helpers/pm-analytics-world';
import { LocalClamd } from '../helpers/pm-files-clamd';
import { clearProjects } from '../helpers/pm-holdings';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(300_000);

type Handler = (req: NextRequest, args: { params: Promise<Record<string, string>> }) => Promise<Response>;
type Guest = 'reads' | 'comments' | 'contributes';
const LEVEL_OF: Readonly<Record<Guest, PmGuestLevel>> = { reads: 'READ', comments: 'COMMENT', contributes: 'CONTRIBUTE' };
const GUESTS = Object.keys(LEVEL_OF) as Guest[];

/** What a write is made on, new for each call: an item of the project, and what hangs from it. */
interface On {
    readonly projectId: string;
    readonly item: string;
    readonly other: string;
    readonly page: string;
    readonly milestone: string;
    readonly field: string;
    readonly doing: string;
    /** Whoever asks, whose own comments and uploads they are. */
    readonly by: string;
}
interface Write {
    readonly params?: (on: On) => Record<string, string> | Promise<Record<string, string>>;
    readonly body?: (on: On) => unknown;
    readonly headers?: (on: On) => Record<string, string>;
}

describeFn('a guest in one project', () => {
    const prisma: PrismaClient = prismaTestClient();
    const w = new PmAnalyticsWorld(prisma, 'pm-guest');
    const sessions: Record<string, string> = {};
    const project = {} as Record<'bridge' | 'quay' | 'tower', string>;
    const about = {} as Record<'bridge' | 'quay' | 'tower', { milestone: string; field: string; page: string }>;
    let owner: RequestContext;
    let typeId = '';
    let savedFiles: Record<string, string | undefined> = {};
    const store = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-guest-files-'));
    const clamd = new LocalClamd();

    async function call(who: string, method: string, route: string, params: Record<string, string> = {}, over: { body?: unknown; bytes?: string; query?: string; headers?: Record<string, string> } = {}) {
        const userId = w.users[who]!;
        mockSession.mockResolvedValue({ userId, user: { id: userId } });
        mockSessionId.mockResolvedValue(sessions[who]!);
        const handler = ((await import(path.join(process.cwd(), 'src/app/api/t/[tenantSlug]/pm', route, 'route.ts'))) as Record<string, Handler>)[method]!;
        const at = route.replaceAll(/\[(\w+)\]/g, (_m, name: string) => params[name]!);
        const req = new NextRequest(`http://localhost/api/t/${w.tenantId}/pm/${at}${over.query ? `?${over.query}` : ''}`, {
            method,
            headers: { 'x-request-id': randomUUID(), 'sec-fetch-site': 'same-origin', ...(over.body === undefined ? {} : { 'content-type': 'application/json' }), ...over.headers },
            ...(over.body === undefined ? {} : { body: JSON.stringify(over.body) }),
            ...(over.bytes === undefined ? {} : { body: over.bytes }),
        });
        const res = await handler(req, { params: Promise.resolve({ tenantSlug: w.tenantId, ...params }) });
        const text = await res.text();
        return { status: res.status, headers: res.headers, text, json: <T,>() => JSON.parse(text) as T };
    }

    async function addGuest(key: string, levels: Partial<Record<keyof typeof project, PmGuestLevel>>): Promise<void> {
        await w.addMember(key, 'PROJECT_GUEST', `Guest ${key}`);
        for (const [name, guestLevel] of Object.entries(levels)) await prisma.projectMember.create({ data: { tenantId: w.tenantId, projectId: project[name as keyof typeof project], userId: w.users[key]!, addedById: w.users.owner!, guestLevel } });
    }

    async function on(where: keyof typeof project, by: string): Promise<On> {
        const item = await createWorkItem(owner, { projectId: project[where], typeId, title: 'Pour the deck' } as never);
        const other = await createWorkItem(owner, { projectId: project[where], typeId, title: 'Cure the deck' } as never);
        return { projectId: project[where], item: item.id, other: other.id, ...about[where], doing: w.states.STARTED, by: w.users[by]! };
    }

    /** A clean file of an item, by the owner. */
    async function fileOn(item: string): Promise<string> {
        return runInPmContext(owner, async (db) => {
            const id = randomUUID();
            const month = new Date().toISOString().slice(0, 7).replace('-', '/');
            const stored = await db.storedFile.create({
                data: {
                    id, tenantId: w.tenantId, provider: 'LOCAL', fileName: 'plan.txt', byteCount: BigInt(4), uploadedByUserId: w.users.owner!, check: 'CLEAN', checkedAt: new Date(), checkEngine: 'test', contentType: 'text/plain', sha256: 'a'.repeat(64),
                    storageKey: `tenants/${w.tenantId}/pm-files/${month}/${id}`,
                },
            });
            return (await attachFileInTx(db, owner, stored, { parent: 'WORK_ITEM', workItemId: item, pageId: null, checkResultId: null, checklistRecordId: null, commentId: null, placement: 'LISTED' })).id;
        });
    }
    /** A comment by whoever asks: written as a row, since a guest whose level is too low could not write it. */
    const commentOf = async (at: { workItemId: string } | { pageId: string }, by: string) => {
        const made = 'pageId' in at ? await addPageComment(owner, at.pageId, { body: 'Before' } as never) : await addComment(owner, at.workItemId, { body: 'Before' } as never);
        await prisma.pmComment.update({ where: { id: made.id }, data: { authorUserId: by } });
        return made.id;
    };
    const uploadOf = async (o: On) => (await prisma.fileUpload.create({ data: { tenantId: w.tenantId, uploadedByUserId: o.by, parent: 'WORK_ITEM', workItemId: o.item, fileName: encryptField('plan.txt'), byteCount: 4, expiresAt: new Date(Date.now() + 86_400_000) } })).id;
    /** A bell of theirs about an item, as an assignment rings it. */
    const bellOf = async (o: Pick<On, 'item' | 'by'>) => (await prisma.notification.create({ data: { tenantId: w.tenantId, userId: o.by, sourceModule: 'PM', type: 'PM_WORK_ITEM_ASSIGNED', title: 'Assigned', message: 'Assigned', dedupeKey: `${w.tenantId}:PM_WORK_ITEM_ASSIGNED:${o.item}:${o.by}:${randomUUID()}` } })).id;
    const b64 = (s: string) => Buffer.from(s).toString('base64');
    const onItem = (o: On) => ({ workItemId: o.item });

    /** One good call of each write a guest is listed for. */
    const WRITES: Readonly<Record<string, Write>> = {
        'POST work-items': { body: (o) => ({ projectId: o.projectId, typeId, title: 'Strike the formwork', assigneeId: o.by }) },
        'PATCH work-items/[workItemId]': { params: onItem, body: () => ({ title: 'Pour the east deck' }), headers: () => ({ 'if-match': '"1"' }) },
        'POST work-items/[workItemId]/state': { params: onItem, body: (o) => ({ stateId: o.doing }) },
        'POST work-items/[workItemId]/assign': { params: onItem, body: (o) => ({ assigneeId: o.by }) },
        'PUT work-items/[workItemId]/waiting-on': { params: onItem, body: (o) => ({ userId: o.by }) },
        'PUT work-items/[workItemId]/estimate': { params: onItem, body: () => ({ value: null }) },
        'PUT work-items/[workItemId]/milestone': { params: onItem, body: (o) => ({ milestoneId: o.milestone }) },
        'PUT work-items/[workItemId]/custom-fields/[fieldId]': { params: (o) => ({ ...onItem(o), fieldId: o.field }), body: () => ({ value: 'C30/37' }) },
        'POST work-items/[workItemId]/comments': { params: onItem, body: () => ({ body: 'It is poured.' }) },
        'PATCH work-items/[workItemId]/comments/[commentId]': { params: async (o) => ({ ...onItem(o), commentId: await commentOf({ workItemId: o.item }, o.by) }), body: () => ({ body: 'It is poured and cured.' }) },
        'DELETE work-items/[workItemId]/comments/[commentId]': { params: async (o) => ({ ...onItem(o), commentId: await commentOf({ workItemId: o.item }, o.by) }) },
        'POST work-items/[workItemId]/links': { params: onItem, body: () => ({ type: 'URL', location: 'https://example.com/plan' }) },
        'DELETE work-items/[workItemId]/links/[linkId]': { params: async (o) => ({ ...onItem(o), linkId: (await addWorkItemLink(owner, o.item, { type: 'URL', location: 'https://example.com/old' } as never)).id }) },
        'POST work-items/[workItemId]/relations': { params: onItem, body: (o) => ({ type: 'BLOCKS', toId: o.other }) },
        'DELETE work-items/[workItemId]/relations/[relationId]': {
            params: async (o) => {
                await addWorkItemRelation(owner, o.item, { type: 'BLOCKS', toId: o.other });
                return { ...onItem(o), relationId: (await prisma.workItemRelation.findFirstOrThrow({ where: { fromId: o.item } })).id };
            },
        },
        'DELETE work-items/[workItemId]/attachments/[attachmentId]': { params: async (o) => ({ ...onItem(o), attachmentId: await fileOn(o.item) }) },
        'POST uploads': { headers: (o) => ({ 'tus-resumable': '1.0.0', 'upload-length': '4', 'upload-metadata': `filename ${b64('plan.txt')},parent ${b64('WORK_ITEM')},workItemId ${b64(o.item)}` }) },
        // One's own upload alone, by its id. An upload lives a day, so the level is asked as it begins, with each part of it and as it is attached; only stopping one asks nothing.
        'PATCH uploads/[uploadId]': { params: async (o) => ({ uploadId: await uploadOf(o) }) },
        'DELETE uploads/[uploadId]': { params: async (o) => ({ uploadId: await uploadOf(o) }) },
        'POST pages/[pageId]/comments': { params: (o) => ({ pageId: o.page }), body: () => ({ body: 'Read.' }) },
        'PATCH pages/[pageId]/comments/[commentId]': { params: async (o) => ({ pageId: o.page, commentId: await commentOf({ pageId: o.page }, o.by) }), body: () => ({ body: 'Read twice.' }) },
        'DELETE pages/[pageId]/comments/[commentId]': { params: async (o) => ({ pageId: o.page, commentId: await commentOf({ pageId: o.page }, o.by) }) },
        // Their own Inbox and what they are told: every row is found by the person (8.4g).
        'POST inbox/mark-all-read': {},
        'PATCH inbox/[notificationId]': { params: async (o) => ({ notificationId: await bellOf(o) }), body: () => ({ read: true }) },
        'PUT notification-preferences': { body: () => ({ rows: [{ type: 'PM_WORK_ITEM_ASSIGNED', inApp: true, email: 'OFF' }] }) },
    };
    /** By the person and not the project, see above. */
    const THEIR_OWN = ['DELETE uploads/[uploadId]', 'POST inbox/mark-all-read', 'PATCH inbox/[notificationId]', 'PUT notification-preferences'];
    const LISTED = Object.entries(PM_GUEST_API).flatMap(([route, methods]) => Object.entries(methods).filter(([m]) => m !== 'GET').map(([method, { needs }]) => ({ name: `${method} ${route}`, method, route, needs })));

    beforeAll(async () => {
        const files = { PM_FILES: '1', STORAGE_PROVIDER: 'local', FILE_STORAGE_ROOT: path.join(store, 'store'), PM_FILE_UPLOAD_STAGING_PATH: path.join(store, 'staging'), CLAMAV_HOST: `127.0.0.1:${await clamd.start()}` };
        savedFiles = Object.fromEntries(Object.keys(files).map((k) => [k, process.env[k]]));
        Object.assign(process.env, files);
        resetScannerHealthForTests();
        resetTusServerForTests();
        await w.open();
        await prisma.tenantGuestSettings.create({ data: { tenantId: w.tenantId, guestsOn: true, levels: [...PM_GUEST_LEVELS] } });
        await prisma.tenantModuleRole.deleteMany({ where: { tenantId: w.tenantId } });
        owner = w.as('owner');
        typeId = w.typeId;
        await updateTeam(owner, w.teamId, { estimateUnit: 'POINTS' });
        for (const [name, keyPrefix] of [['bridge', 'BRG'], ['quay', 'QUY'], ['tower', 'TWR']] as const) {
            const projectId = (await createProject(owner, { teamId: w.teamId, name: `The ${name}`, keyPrefix })).id;
            project[name] = projectId;
            about[name] = {
                milestone: (await createMilestone(owner, projectId, { name: `${name} opens` })).id,
                field: (await createCustomField(owner, projectId, { name: 'Concrete', type: 'TEXT' })).id,
                page: (await createPage(owner, { projectId, title: `${name} log` })).id,
            };
        }
        for (const who of GUESTS) await addGuest(who, { bridge: LEVEL_OF[who], quay: 'READ' });
        // A Member nothing in the guests' projects names, and one it does who gave no name.
        await w.addMember('stranger', 'EDITOR', 'The stranger');
        await w.addMember('nameless', 'EDITOR');
        await prisma.user.update({ where: { id: w.users.nameless! }, data: { name: null } });
        for (const who of Object.keys(w.users)) sessions[who] = (await prisma.userSession.create({ data: { sessionId: `${who}-${randomUUID()}`, userId: w.users[who]!, expiresAt: new Date(Date.now() + 86_400_000) } })).sessionId;
    });
    afterAll(async () => {
        for (const [k, was] of Object.entries(savedFiles)) {
            if (was === undefined) delete process.env[k];
            else process.env[k] = was;
        }
        await clamd.stop();
        fs.rmSync(store, { recursive: true, force: true });
        await prisma.userSession.deleteMany({ where: { userId: { in: Object.values(w.users) } } });
        await prisma.tenantInvite.deleteMany({ where: { tenantId: w.tenantId } });
        await clearProjects(w);
        await w.close();
    });

    // ─── What each level may do, and where ──────────────────────────────────

    it('every write on the list has a call here', () => {
        expect(LISTED.map((l) => l.name).sort()).toEqual(Object.keys(WRITES).sort());
        expect(PM_GUEST_LEVELS).toEqual(GUESTS.map((g) => LEVEL_OF[g]));
    });

    it.each(LISTED)('$name is done in the project from its level on, and finds no other project', async ({ name, method, route, needs }) => {
        const write = WRITES[name]!;
        const answers: Record<string, number> = {};
        const expected: Record<string, number> = {};
        for (const who of GUESTS)
            for (const where of ['bridge', 'quay', 'tower'] as const) {
                const o = await on(where, who);
                const { status, text } = await call(who, method, route, await write.params?.(o), { body: write.body?.(o), headers: write.headers?.(o) });
                const cell = `${who} in the ${where}`;
                const may = THEIR_OWN.includes(name) || (where === 'bridge' && pmGuestLevelsFrom(needs).includes(LEVEL_OF[who]));
                // Not a refusal of the level: a project where it is too low is one the request does not find.
                answers[cell] = status < 400 ? 200 : name === 'PATCH uploads/[uploadId]' && status === 412 ? 200 : status;
                expected[cell] = may ? 200 : 404;
                if (!may) expect(text).not.toMatch(/The (quay|tower|bridge)|QUY|TWR|BRG/);
            }
        expect(answers).toEqual(expected);
    });

    it('a guest’s item is made by them, is theirs, and leads back to their project alone', async () => {
        const made = await call('contributes', 'POST', 'work-items', {}, { body: { projectId: project.bridge, typeId, title: 'Order the bearings' } });
        expect(made.status).toBe(201);
        const { id } = made.json<{ id: string }>();
        expect(await getWorkItem(owner, id)).toMatchObject({ createdByUserId: w.users.contributes });
        // Not to somebody who is not of the workspace, nor to a guest of another project.
        for (const assigneeId of ['nobody']) expect((await call('contributes', 'POST', 'work-items/[workItemId]/assign', { workItemId: id }, { body: { assigneeId } })).status).toBe(400);
        // Nor under a parent, or beside an item, of a project they are not in: neither is there.
        const elsewhere = await on('tower', 'owner');
        for (const [route, body] of [['work-items', { projectId: project.bridge, typeId, title: 'Part', parentId: elsewhere.item }]] as const) expect((await call('contributes', 'POST', route, {}, { body })).status).toBeGreaterThanOrEqual(400);
        expect((await call('contributes', 'POST', 'work-items/[workItemId]/relations', { workItemId: id }, { body: { type: 'BLOCKS', toId: elsewhere.item } })).status).toBe(404);
        // A goal is not theirs to name, nor is a cycle.
        const cycle = await createCycle(owner, { teamId: w.teamId, startsOn: '2031-06-02', endsOn: '2031-06-13' } as never);
        for (const named of [{ goalId: 'goal' }, { cycleId: cycle.id }]) expect((await call('contributes', 'POST', 'work-items', {}, { body: { projectId: project.bridge, typeId, title: 'Aim', ...named } })).status).toBe(403);
    });

    // ─── Who is there ───────────────────────────────────────────────────────

    it('a guest is told who their projects name, by name alone, and nobody else', async () => {
        const o = await on('bridge', 'owner');
        await assignWorkItem(owner, o.item, { assigneeId: w.users.nameless! });
        const elsewhere = await on('tower', 'owner');
        await assignWorkItem(owner, elsewhere.item, { assigneeId: w.users.stranger! });

        const people = (await call('reads', 'GET', 'members')).json<Array<{ id: string; name: string | null; email: string; image: string | null }>>();
        const ids = people.map((p) => p.id);
        // Who made the items, whose they are, and the guests who are in the project.
        for (const key of ['owner', 'nameless', ...GUESTS]) expect({ key, told: ids.includes(w.users[key]!) }).toEqual({ key, told: true });
        for (const key of ['stranger', 'viewer', 'admin', 'guest']) expect({ key, told: ids.includes(w.users[key]!) }).toEqual({ key, told: false });
        expect(people.find((p) => p.id === w.users.nameless)!.name).toBeNull();
        expect(people.map(({ email, image }) => [email, image])).toEqual(people.map(() => ['', null]));
        // The same of one project, and of none they are not in.
        expect((await call('reads', 'GET', 'members', {}, { query: `projectId=${project.bridge}` })).status).toBe(200);
        expect((await call('reads', 'GET', 'members', {}, { query: `projectId=${project.tower}` })).status).toBe(404);
        // A Member's list has everybody with a role in the module and no guest.
        const all = (await listPmMembers(w.as('member'))).map((m) => m.id);
        expect([all.includes(w.users.stranger!), GUESTS.some((g) => all.includes(w.users[g]!))]).toEqual([true, false]);
    });

    it('no read of theirs holds an address, whoever gave no name', async () => {
        const o = await on('bridge', 'owner');
        const nameless = { ...w.as('member'), userId: w.users.nameless! } as RequestContext;
        await addComment(nameless, o.item, { body: 'Checked on site' } as never);
        await addPageComment(nameless, o.page, { body: 'Read' } as never);
        await assignWorkItem(owner, o.item, { assigneeId: w.users.nameless! });
        const item = { workItemId: o.item };
        for (const [route, params, query] of [
            ['work-items', {}, ''], ['work-items/[workItemId]', item, ''], ['work-items/[workItemId]/activity', item, ''], ['work-items/[workItemId]/comments', item, ''], ['work-items/rows', {}, `ids=${o.item}`],
            ['work-items/refs', {}, `ids=${o.item}`], ['work-items/timeline', {}, `projectId=${project.bridge}`], ['pages/[pageId]', { pageId: o.page }, ''], ['pages/[pageId]/comments', { pageId: o.page }, ''], ['projects', {}, ''], ['projects/[projectId]', { projectId: project.bridge }, ''],
        ] as Array<[string, Record<string, string>, string]>) {
            const { status, text } = await call('reads', 'GET', route, params, { query });
            expect({ route, status, address: text.includes('@') }).toEqual({ route, status: 200, address: false });
        }
    });

    it('their projects are the ones that name them, and what the workspace has beside is not told', async () => {
        const steel = await createLabel(owner, { name: 'Steel' });
        await createLabel(owner, { name: 'Payroll' });
        await createWorkItem(owner, { projectId: project.bridge, typeId, title: 'Weld', labelIds: [steel.id] } as never);
        const names = async (who: string) => (await call(who, 'GET', 'projects')).json<Array<{ name: string }>>().map((p) => p.name).sort();
        for (const who of GUESTS) expect(await names(who)).toEqual(['The bridge', 'The quay']);
        // One who is in none sees none, and is told so and not refused: `guest` is the world's.
        expect(await names('guest')).toEqual([]);
        expect((await call('guest', 'GET', 'work-items')).json<{ items: unknown[] }>().items).toEqual([]);
        const list = (await call('reads', 'GET', 'work-items')).text;
        expect([list.includes('BRG-'), list.includes('TWR-'), list.includes('PLT-')]).toEqual([true, false, false]);
    });

    it('a status report is read once it is filed, and a draft is not there', async () => {
        const definition = await createStatusReportDefinition(owner, project.bridge, { name: 'Weekly', frequency: 'WEEKLY', sections: ['SUMMARY'], ownerUserId: w.users.owner, recipientListId: null, autoDraft: false } as never);
        const from = new Date(Date.now() - 86_400_000 * (7 + ((new Date().getUTCDay() + 6) % 7)));
        const period = { from: from.toISOString().slice(0, 10), to: new Date(from.getTime() + 6 * 86_400_000).toISOString().slice(0, 10) };
        const draft = await draftStatusReport(owner, project.bridge, { definitionId: definition.id, ...period } as never);
        const written = await saveStatusReportTexts(owner, draft.id, { sections: [{ key: 'SUMMARY', text: 'On time' }] } as never, draft.version);
        const list = async () => (await call('reads', 'GET', 'projects/[projectId]/status-reports', { projectId: project.bridge })).text;
        const read = () => call('reads', 'GET', 'status-reports/[reportId]', { reportId: draft.id });
        expect([(await list()).includes(draft.id), (await read()).status]).toEqual([false, 404]);
        await fileStatusReport(owner, draft.id, written.version);
        expect([(await list()).includes(draft.id), (await read()).status]).toEqual([true, 200]);
        expect((await read()).text).toContain('On time');
    });

    // ─── A guest and the people of the workspace ────────────────────────────

    it('a project that is made private keeps its guests: they are of another list, and lose nothing', async () => {
        const o = await on('bridge', 'owner');
        await assignWorkItem(owner, o.item, { assigneeId: w.users.contributes! });
        const change = { to: 'PRIVATE' as const, userIds: [w.users.member!] };
        const { losing } = await previewProjectAccess(owner, project.bridge, change);
        expect(losing.people.map((p) => p.userId).filter((id) => GUESTS.some((g) => w.users[g] === id))).toEqual([]);
        await makeProjectPrivate(owner, project.bridge, { userIds: [w.users.member!] });
        const system = await buildTenantSystemJobContext({ tenantId: w.tenantId, tenantSlug: w.tenantId, job: 'pm-guest-test', discriminator: 'x' });
        await cleanUpAfterLostSight(system, { projectId: project.bridge }, new Date(Date.now() + SETTLED_AFTER_MS));

        expect((await call('contributes', 'GET', 'work-items/[workItemId]', { workItemId: o.item })).status).toBe(200);
        expect(await getWorkItem(owner, o.item)).toMatchObject({ assigneeId: w.users.contributes });
        // The people of a private project are its members; the guests are another list (`getProjectGuests`).
        const access = await getProjectAccess(owner, project.bridge);
        expect(access.people.map((p) => p.userId).sort()).toEqual([w.users.member, w.users.owner].sort());
        // The levels are what they were.
        const levels = await prisma.projectMember.findMany({ where: { projectId: project.bridge, guestLevel: { not: null } }, select: { guestLevel: true } });
        expect(levels.map((l) => l.guestLevel).filter(isPmGuestLevel).sort()).toEqual([...PM_GUEST_LEVELS].sort());
    });

    it('whatever builds a guest’s context another way finds no project: a job, a rule, an agent’s run', async () => {
        const ctx = (await resolveMemberContext({ tenantId: w.tenantId, userId: w.users.contributes!, job: 'test' }))!;
        expect(ctx.moduleRoles).toEqual({ PM: 'GUEST' });
        const most = { ...ctx, appPermissions: owner.appPermissions } as RequestContext;
        const o = await on('bridge', 'owner');
        // Refused before anything is read; and one that carried the mark along with a key finds no project.
        await expect(getWorkItem(most, o.item)).rejects.toMatchObject({ status: 403 });
        await expect(getWorkItem({ ...most, projectGuest: { needs: 'READ' }, apiKeyId: 'key' } as RequestContext, o.item)).rejects.toMatchObject({ status: 404 });
        // The same with what a listed request holds is there.
        await expect(getWorkItem({ ...most, projectGuest: { needs: 'READ' } } as RequestContext, o.item)).resolves.toMatchObject({ id: o.item });
    });

    it('their Inbox holds what happened to them in projects they are still in, and their choices offer no digest', async () => {
        const [seen, gone] = [await on('bridge', 'owner'), await on('tower', 'owner')];
        const by = w.users.comments!;
        await prisma.notification.deleteMany({ where: { tenantId: w.tenantId, userId: by } });
        const mine = await bellOf({ item: seen.item, by });
        await bellOf({ item: gone.item, by });
        const inbox = (await call('comments', 'GET', 'inbox', {}, { query: 'view=all' })).json<{ items: Array<{ id: string }>; unreadCount: number }>();
        // The other is about a project they are not in (any more): neither shown nor counted.
        expect([inbox.items.map((i) => i.id), inbox.unreadCount]).toEqual([[mine], 1]);
        expect((await call('comments', 'GET', 'inbox/unread-count')).text).toContain('1');
        // Somebody else's bell is changed by nobody but them.
        expect((await call('reads', 'PATCH', 'inbox/[notificationId]', { notificationId: mine }, { body: { read: true } })).json<{ updated: number }>().updated).toBe(0);

        const { rows } = (await call('comments', 'GET', 'notification-preferences')).json<{ rows: Array<{ type: string; email: string; emailChoices: string[] }> }>();
        expect(rows.map((r) => r.type)).not.toEqual(expect.arrayContaining(['PM_TIMESHEET_REMINDER']));
        expect(rows.map((r) => r.type)).toEqual(expect.arrayContaining(['PM_WORK_ITEM_ASSIGNED', 'PM_WORK_ITEM_MENTIONED']));
        expect(rows.flatMap((r) => [r.email, ...r.emailChoices])).not.toContain('DAILY');
        const daily = await call('comments', 'PUT', 'notification-preferences', {}, { body: { rows: [{ type: 'PM_WORK_ITEM_DUE', inApp: true, email: 'DAILY' }] } });
        expect([daily.status, daily.text.includes('DAILY_NOT_OFFERED')]).toEqual([400, true]);
        expect((await call('comments', 'PUT', 'notification-preferences', {}, { body: { rows: [{ type: 'PM_TIMESHEET_REMINDER', inApp: true, email: 'OFF' }] } })).status).toBe(400);
    });

    it('the email of a comment holds nobody\'s address once a guest is among those it goes to', async () => {
        const o = await on('bridge', 'owner');
        const nameless = w.users.insider ?? w.users.owner!;
        const { name, email } = await prisma.user.findUniqueOrThrow({ where: { id: nameless }, select: { name: true, email: true } });
        await prisma.user.update({ where: { id: nameless }, data: { name: null } });
        const kept = process.env.PM_EMAIL_COMMENTS;
        process.env.PM_EMAIL_COMMENTS = '1';
        try {
            const comment = await addComment(owner, o.item, { body: `<@${nameless}> Ready on Monday` });
            const said = async (to: string[]) => (await runInPmContext(owner, (db) => commentMailInTx(db, owner, { id: o.item, projectId: o.projectId }, comment.id, to))).text!.text;
            expect(await said([w.users.owner!])).toContain(email);
            const withGuest = await said([w.users.owner!, w.users.comments!]);
            // The `@` of the mention itself stays, before the word for somebody without a name.
            expect([withGuest.includes('Ready on Monday'), withGuest.includes(email), /\S@\S/.test(withGuest)]).toEqual([true, false, false]);
        } finally {
            if (kept === undefined) delete process.env.PM_EMAIL_COMMENTS;
            else process.env.PM_EMAIL_COMMENTS = kept;
            await prisma.user.update({ where: { id: nameless }, data: { name } });
        }
    });

    it('what a page offers follows the level in each project, though the page only asks to read', async () => {
        const reading = async (who: Guest) => {
            const ctx = (await resolveMemberContext({ tenantId: w.tenantId, userId: w.users[who]!, job: 'test' }))!;
            return { ...ctx, appPermissions: { ...ctx.appPermissions, ...pmGuestPermissions({ needs: 'READ' }) }, projectGuest: { needs: 'READ' as const } } as RequestContext;
        };
        const offers = async (who: Guest, projectKeyPrefix?: string) => {
            const ctx = await reading(who);
            const config = await getPmWorkItemViewConfig(ctx, { projectKeyPrefix });
            const { create, edit, assign, comment, delete: may } = workItemAffordances(ctx, { config, projectKeyPrefix });
            return { create, edit, assign, comment, delete: may };
        };
        const nothing = { create: false, edit: false, assign: false, comment: false, delete: false };
        expect(await offers('reads', 'BRG')).toEqual(nothing);
        expect(await offers('comments', 'BRG')).toEqual({ ...nothing, comment: true });
        expect(await offers('contributes', 'BRG')).toEqual({ ...nothing, create: true, edit: true, assign: true, comment: true });
        // In the other project they read, and on a list of both what both give.
        for (const at of ['QUY', undefined]) expect(await offers('contributes', at)).toEqual(nothing);
        // One thing asks its own project, and a colleague is offered what their request may do.
        const mayEdit = async (ctx: RequestContext, projectId: string) => (await runInPmContext(ctx, (db) => offeredIn(db, ctx, projectId))).appPermissions.pm_work_items.edit;
        const ctx = await reading('contributes');
        expect(await Promise.all([project.bridge, project.quay, project.tower].map((id) => mayEdit(ctx, id)))).toEqual([true, false, false]);
        expect(await runInPmContext(owner, (db) => offeredIn(db, owner, project.quay))).toBe(owner);

        // Their own comment is theirs to change where they may comment, and nowhere else.
        for (const [who, may] of [['reads', false], ['comments', true]] as const) {
            const o = await on('bridge', who);
            await commentOf({ workItemId: o.item }, o.by);
            const [comment] = (await call(who, 'GET', 'work-items/[workItemId]/comments', { workItemId: o.item })).json<{ items: Array<{ affordances: { edit: boolean; delete: boolean } }> }>().items;
            expect([who, comment!.affordances.edit, comment!.affordances.delete]).toEqual([who, may, may]);
        }
    });

    it('another project’s milestone is not named to whoever does not see it, on the way in or on an item', async () => {
        const o = await on('bridge', 'contributes');
        const { milestone } = about.tower;
        const asked = [
            await call('contributes', 'PUT', 'work-items/[workItemId]/milestone', { workItemId: o.item }, { body: { milestoneId: milestone } }),
            await call('contributes', 'POST', 'work-items', {}, { body: { projectId: project.bridge, typeId, title: 'Set the bearings', milestoneId: milestone } }),
        ];
        const nowhere = await call('contributes', 'PUT', 'work-items/[workItemId]/milestone', { workItemId: o.item }, { body: { milestoneId: 'nowhere' } });
        const said = (r: { status: number; text: string }) => ({ status: r.status, named: r.text.includes('tower opens') });
        expect(asked.map(said)).toEqual([said(nowhere), said(nowhere)]);
    });

    it('another team’s status, label and cycle are as if they were not there: whoever is of the workspace is told whose they are', async () => {
        const team = await createTeam(owner, { name: 'The vault team' });
        const state = await prisma.workflowState.create({ data: { tenantId: w.tenantId, teamId: team.id, name: 'Vault sealed', category: 'STARTED', sortKey: 'zz' } });
        const label = await createLabel(owner, { name: 'Vault works', teamId: team.id });
        const cycle = await createCycle(owner, { teamId: team.id, name: 'Vault sprint', startsOn: '2031-05-05', endsOn: '2031-05-16' });
        const o = await on('bridge', 'contributes');
        const make = (body: Record<string, unknown>) => ['POST', 'work-items', {}, { projectId: project.bridge, typeId, title: 'Set the bearings', ...body }] as const;
        const move = (stateId: string) => ['POST', 'work-items/[workItemId]/state', { workItemId: o.item }, { stateId }] as const;
        const asked = [
            { of: move(state.id), nowhere: move('nowhere') },
            { of: make({ stateId: state.id }), nowhere: make({ stateId: 'nowhere' }) },
            { of: make({ labelIds: [label.id] }), nowhere: make({ labelIds: ['nowhere'] }) },
            { of: make({ cycleId: cycle.id }), nowhere: make({ cycleId: 'nowhere' }) },
        ];
        // What an answer says, but for the number of the request.
        const said = async (who: string, [method, route, params, body]: ReturnType<typeof make> | ReturnType<typeof move>) => {
            const { status, json } = await call(who, method, route, params, { body });
            const { error } = json<{ error: { requestId?: string } }>();
            return { status, error: { ...error, requestId: undefined } };
        };
        for (const { of, nowhere } of asked) {
            expect(await said('contributes', of)).toEqual(await said('contributes', nowhere));
            expect(JSON.stringify(await said('owner', of))).toContain('Vault');
        }
    });

    it('a write that lost to another says of the item what reading it says', async () => {
        const o = await on('bridge', 'contributes');
        const cycle = await createCycle(owner, { teamId: w.teamId, startsOn: '2031-03-03', endsOn: '2031-03-14' } as never);
        await prisma.workItem.update({ where: { id: o.item }, data: { cycleId: cycle.id } });
        expect((await call('contributes', 'GET', 'work-items/[workItemId]', { workItemId: o.item })).text).not.toContain(cycle.id);
        const lost = await call('contributes', 'PATCH', 'work-items/[workItemId]', { workItemId: o.item }, { body: { title: 'Pour the west deck' }, headers: { 'if-match': '"99"' } });
        expect([lost.status, lost.text.includes('VERSION_CONFLICT'), lost.text.includes(cycle.id)]).toEqual([409, true, false]);
    });

    it('a file whose upload began in time is not attached once the level was lowered, or the project is no longer theirs', async () => {
        const mine = { projectId: project.bridge, userId: w.users.contributes! };
        const ends = {
            LOWERED: () => prisma.projectMember.updateMany({ where: mine, data: { guestLevel: 'READ' } }),
            TAKEN_OUT: () => prisma.projectMember.deleteMany({ where: mine }),
        };
        for (const [how, end] of Object.entries(ends)) {
            const o = await on('bridge', 'contributes');
            const begun = await call('contributes', 'POST', 'uploads', {}, { headers: { 'tus-resumable': '1.0.0', 'upload-length': '4', 'upload-metadata': `filename ${b64('plan.txt')},parent ${b64('WORK_ITEM')},workItemId ${b64(o.item)}` } });
            const uploadId = begun.headers.get('location')!.split('/').pop()!;
            await end();
            try {
                const sent = await call('contributes', 'PATCH', 'uploads/[uploadId]', { uploadId }, { bytes: 'plan', headers: { 'tus-resumable': '1.0.0', 'upload-offset': '0', 'content-type': 'application/offset+octet-stream' } });
                expect({ how, status: sent.status, attached: await prisma.attachment.count({ where: { workItemId: o.item } }) }).toEqual({ how, status: 404, attached: 0 });
            } finally {
                await prisma.projectMember.deleteMany({ where: mine });
                await prisma.projectMember.create({ data: { ...mine, tenantId: w.tenantId, addedById: w.users.owner!, guestLevel: 'CONTRIBUTE' } });
            }
        }
    });

    it('a guest’s files take a tenth of the workspace’s space at most, also when two start at once, and leave the rest to its people', async () => {
        const o = await on('bridge', 'contributes');
        const start = async (who: string) => {
            const r = await call(who, 'POST', 'uploads', {}, { headers: { 'tus-resumable': '1.0.0', 'upload-length': '4', 'upload-metadata': `filename ${b64('plan.txt')},parent ${b64('WORK_ITEM')},workItemId ${b64(o.item)}` } });
            return r.status === 201 ? 'started' : `${r.status} ${/[A-Z_]*LIMIT_REACHED/.exec(r.text)?.[0]}`;
        };
        const used = Number(await runInPmReadContext(owner, (db) => FileRepository.bytesOf(db, owner, w.users.contributes!)));
        await setFileSettings(owner, { maxFileBytes: 4, maxWorkspaceBytes: (used + 7) * GUEST_FILE_SHARE, attachmentsOn: true });
        try {
            expect((await Promise.all([start('contributes'), start('contributes')])).sort()).toEqual(['413 GUEST_FILE_LIMIT_REACHED', 'started']);
            expect([await start('contributes'), await start('owner')]).toEqual(['413 GUEST_FILE_LIMIT_REACHED', 'started']);
        } finally {
            await setFileSettings(owner, { maxFileBytes: null, maxWorkspaceBytes: null, attachmentsOn: true });
        }
        expect(await start('contributes')).toBe('started');
    });

    it('a guest who is taken out of the project, or whose membership ends, finds nothing from the next request on', async () => {
        const o = await on('quay', 'owner');
        const read = () => call('reads', 'GET', 'work-items/[workItemId]', { workItemId: o.item });
        expect((await read()).status).toBe(200);
        await prisma.projectMember.deleteMany({ where: { projectId: project.quay, userId: w.users.reads! } });
        expect((await read()).status).toBe(404);
        await prisma.tenantMembership.updateMany({ where: { tenantId: w.tenantId, userId: w.users.reads! }, data: { status: 'DEACTIVATED' } });
        expect((await read()).status).toBe(403);
    });

    describe('the requests that invite and change', () => {
        const invite = (email: string, headers: Record<string, string> = {}) => call('owner', 'POST', 'projects/[projectId]/guest-invites', { projectId: project.tower }, { body: { email, level: 'COMMENT' }, headers });
        beforeEach(() => mockMail.mockClear());

        it('send the invitation, in the language of whoever invites, and give its link away only when no email went out', async () => {
            const to = `post-${w.suite}@partner.test`;
            const sent = await invite(to, { cookie: 'inflect_locale=bg' });
            expect([sent.status, sent.json()]).toEqual([201, expect.objectContaining({ did: 'INVITED', emailSent: true, link: null })]);
            const mail = mockMail.mock.calls[0]![0];
            expect([mail.to, mail.subject]).toEqual([to, expect.stringContaining('Покана')]);
            const path = /\/invite\/([\w-]+)/.exec(mail.text)![1]!;
            expect([mail.html!.includes(path), sent.text.includes(path)]).toEqual([true, false]);

            mockMail.mockResolvedValueOnce({ delivered: false });
            const byHand = (await invite(to)).json<{ emailSent: boolean; link: string }>();
            expect(byHand).toMatchObject({ emailSent: false, link: expect.stringMatching(/^https?:\/\/.+\/invite\/[\w-]+$/) });
            mockMail.mockRejectedValueOnce(new Error('the mail server is away'));
            expect((await invite(to)).json()).toMatchObject({ emailSent: false, link: expect.stringContaining('/invite/') });
        });

        it('tell a guest of another level, with the way to the project and no invitation, and nothing when nothing changed', async () => {
            await addGuest('told', { tower: 'READ' });
            const change = (level: string) => call('owner', 'PATCH', 'projects/[projectId]/guests/[userId]', { projectId: project.tower, userId: w.users.told! }, { body: { level } });
            expect((await change('COMMENT')).json()).toMatchObject({ emailSent: true });
            const { keyPrefix } = await prisma.project.findUniqueOrThrow({ where: { id: project.tower }, select: { keyPrefix: true } });
            expect(mockMail.mock.calls[0]![0].text).toContain(`/pm/projects/${keyPrefix}`);
            expect(mockMail.mock.calls[0]![0].text).not.toContain('/invite/');
            expect((await change('COMMENT')).json()).toMatchObject({ emailSent: false });
            expect(mockMail).toHaveBeenCalledTimes(1);
        });

        it('spend the hourly budget of invitations, which a refused one spends too', async () => {
            const was = process.env.RATE_LIMIT_ENABLED;
            process.env.RATE_LIMIT_ENABLED = '1';
            clearAllRateLimits();
            try {
                const statuses: number[] = [];
                for (let i = 0; i < 21; i++) statuses.push((await invite('not an address')).status);
                expect(statuses).toEqual([...Array(20).fill(400), 429]);
                expect(mockMail).not.toHaveBeenCalled();
            } finally {
                if (was === undefined) delete process.env.RATE_LIMIT_ENABLED;
                else process.env.RATE_LIMIT_ENABLED = was;
                clearAllRateLimits();
            }
        });
    });
});
