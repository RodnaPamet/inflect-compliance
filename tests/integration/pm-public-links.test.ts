/**
 * The life of a public link (Islestone module 8.4e), against a real database, as
 * `app_user`, with the anonymous side read as an anonymous reader reads it:
 *
 *   - THE SWITCH: none until an Owner of the module turns them on, and turning them off
 *     ends every one, once and for all;
 *   - MAKING ONE: who may, for what, until when; one for each subject; the cap; the
 *     address in one answer and nowhere else, not in the row, the list or the audit log;
 *   - WHAT ENDS ONE, each cause by its own act: afterwards the address answers what an
 *     address that never was answers, and undoing the act does not bring it back;
 *   - THE DOOR ASKS FOR ITSELF: with the row still there and only the project, the page,
 *     the switch or the module changed underneath, the address answers nothing;
 *   - TWO AT ONCE: a link being made while its project is archived, its switch turned off
 *     or its twin made;
 *   - PICTURES: those that stand in the page's text now, by their preview copies, and no
 *     other file whatever is asked.
 *
 * What an address shows of a project full of other things: `pm-public-link-canary.test.ts`.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const STORE = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-public-links-'));
// Platform's local store reads its root once, when it is loaded.
process.env.FILE_STORAGE_ROOT = STORE;

import type { PrismaClient } from '@prisma/client';
import { NextRequest } from 'next/server';
import * as Y from 'yjs';

import type { PublicView } from '@/app-layer/domain/pm/public-view';
import type { RequestContext } from '@/app-layer/types';
import { stopLeaverAccessInTx } from '@/app-layer/usecases/leaver-access';
import { setOrganizationModuleGrantAsPlatform, setWorkspaceModuleOptOut } from '@/app-layer/usecases/org-module-grants';
import { attachFileInTx } from '@/app-layer/usecases/pm/file-upload';
import { createMilestone, setWorkItemMilestone } from '@/app-layer/usecases/pm/milestone';
import { createPage, deletePage, movePage, restorePage } from '@/app-layer/usecases/pm/page';
import { storePageContent } from '@/app-layer/usecases/pm/page-content-store';
import { createProject, deleteProject, restoreProject, setProjectArchived, updateProject } from '@/app-layer/usecases/pm/project';
import { makeProjectPrivate, openPrivateProject, previewProjectAccess } from '@/app-layer/usecases/pm/project-access';
import { endPublicLinks } from '@/app-layer/usecases/pm/public-link-end';
import { endPublicLink, getPublicLinkSettings, getPublicLinkState, makePublicLink, setPublicLinksOn } from '@/app-layer/usecases/pm/public-link';
import { openPublicLink, openPublicPicture } from '@/app-layer/usecases/pm/public-link-read';
import { updateWorkItem } from '@/app-layer/usecases/pm/work-item';
import { deactivateTenantMember, removeTenantMember } from '@/app-layer/usecases/tenant-admin';
import { GET as getPicture } from '@/app/api/pm-share/[token]/pictures/[ref]/route';
import { runInPmContext } from '@/lib/pm/db-context';
import { derivedKey, storedFileKey } from '@/lib/pm/files/keys';
import { providerOf } from '@/lib/pm/files/storage';
import { replaceDocContent } from '@/lib/pm/pages/projection';
import { PUBLIC_LINK_MAX_DAYS, PUBLIC_LINKS_PER_WORKSPACE } from '@/lib/pm/public-links/config';

import { prismaTestClient } from '../helpers/db';
import { duringUncommitted } from '../helpers/during-uncommitted';
import { PmAnalyticsWorld } from '../helpers/pm-analytics-world';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(120_000);

const DAY = 86_400_000;
const day = (offset: number) => new Date(Date.now() + offset * DAY).toISOString().slice(0, 10);
const hashOf = (token: string) => createHash('sha256').update(token).digest('hex');
const tokenOf = (address: string) => address.slice(address.indexOf('/pm-share/') + '/pm-share/'.length);

/** The error's `details.reason`, or its status. */
const refusal = (p: Promise<unknown>) =>
    p.then(
        () => 'done',
        (e: { status?: number; details?: { reason?: string } }) => e.details?.reason ?? String(e.status),
    );
/** The key an act asks, as its refusal names it. */
const NEEDS = { switch: 'PM_ADMIN_PUBLIC_LINKS_REQUIRED', settings: 'PM_ADMIN_VIEW_REQUIRED', share: 'PM_PROJECTS_MANAGE_MEMBERS_REQUIRED', read: 'PM_PROJECTS_VIEW_REQUIRED' } as const;

describeFn('public links', () => {
    const prisma: PrismaClient = prismaTestClient();
    const w = new PmAnalyticsWorld(prisma, 'pm-pl');
    const other = new PmAnalyticsWorld(prisma, 'pm-plo');
    const saved = { files: process.env.PM_FILES, links: process.env.PM_PUBLIC_LINKS };
    let owner: RequestContext;
    let n = 0;

    beforeAll(async () => {
        await other.open();
        await w.open();
        process.env.MODULE_PREVIEW_PM_TENANTS = `${w.tenantId},${other.tenantId}`;
        process.env.PM_FILES = '1';
        process.env.PM_PUBLIC_LINKS = '1';
        owner = w.as('owner');
    });
    afterAll(async () => {
        for (const [name, was] of [['PM_FILES', saved.files], ['PM_PUBLIC_LINKS', saved.links]] as const) {
            if (was === undefined) delete process.env[name];
            else process.env[name] = was;
        }
        await w.close();
        await other.close();
        fs.rmSync(STORE, { recursive: true, force: true });
    });

    // ─── What the tests do to a workspace ──────────────────────────────────

    const project = async (name = `Project ${(n += 1)}`) => createProject(owner, { teamId: w.teamId, name, keyPrefix: `PL${(n += 1)}` });
    const doc = (...content: unknown[]) => ({ type: 'doc', content });
    const words = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
    const image = (attachmentId: string) => ({ type: 'image', attrs: { attachmentId } });
    async function write(pageId: string, content: unknown): Promise<void> {
        const y = new Y.Doc();
        if (!replaceDocContent(y, content as never)) throw new Error('the page text does not project');
        await storePageContent({ tenantId: w.tenantId, pageId, state: Y.encodeStateAsUpdate(y), auditFor: [] });
    }
    const page = async (projectId: string | null, title = 'Handbook', text = 'Hard hats on site.') => {
        const { id } = await createPage(owner, { projectId, title });
        await write(id, doc(words(text)));
        return id;
    };
    const share = async (of: { projectId: string } | { pageId: string }, by = owner, lastDay = day(30)) => tokenOf((await makePublicLink(by, of, { lastDay })).address);
    const shown = async (token: string): Promise<PublicView | null> => (await openPublicLink(token))?.view ?? null;
    const links = (where: Record<string, unknown> = {}) => prisma.publicLink.count({ where: { tenantId: w.tenantId, ...where } });
    const audited = (action: string) => prisma.auditLog.findMany({ where: { tenantId: w.tenantId, action }, orderBy: { createdAt: 'asc' } });

    beforeEach(async () => {
        await prisma.publicLink.deleteMany({ where: { tenantId: w.tenantId } });
        await prisma.tenantPublicLinkSettings.upsert({ where: { tenantId: w.tenantId }, create: { tenantId: w.tenantId, linksOn: true }, update: { linksOn: true } });
    });

    // ─── The switch ────────────────────────────────────────────────────────

    describe('the switch', () => {
        it('is off until an Owner turns it on: before, no link is made, and no page speaks of one', async () => {
            await prisma.tenantPublicLinkSettings.delete({ where: { tenantId: w.tenantId } });
            const { id: projectId } = await project();
            expect(await getPublicLinkSettings(owner)).toEqual({ linksOn: false, version: 0, mayChange: true, links: [] });
            expect(await refusal(makePublicLink(owner, { projectId }, { lastDay: day(1) }))).toBe('PUBLIC_LINKS_OFF');
            expect(await getPublicLinkState(owner, { projectId })).toBeNull();

            // An Admin reads the page and may not turn them on; a Member may do neither.
            expect((await getPublicLinkSettings(w.as('admin'))).mayChange).toBe(false);
            expect(await refusal(setPublicLinksOn(w.as('admin'), true))).toBe(NEEDS.switch);
            expect(await refusal(getPublicLinkSettings(w.as('member')))).toBe(NEEDS.settings);

            expect(await setPublicLinksOn(owner, true, 0)).toMatchObject({ linksOn: true, version: 1 });
            expect(await getPublicLinkState(owner, { projectId })).toEqual({ link: null, mayShare: true, days: { today: day(0), suggested: day(30), latest: day(PUBLIC_LINK_MAX_DAYS) } });
            // Asked for again, nothing is written; made on an old copy, it is refused.
            expect(await setPublicLinksOn(owner, true, 1)).toMatchObject({ version: 1 });
            expect(await refusal(setPublicLinksOn(owner, false, 7))).toBe('VERSION_CONFLICT');
        });

        it('turned off, ends every link; turned on again, brings none back', async () => {
            const [{ id: projectId }, pageId] = [await project(), await page(null)];
            const tokens = [await share({ projectId }), await share({ pageId })];
            expect((await Promise.all(tokens.map(shown))).every(Boolean)).toBe(true);
            await setPublicLinksOn(owner, false);
            expect(await links()).toBe(0);
            expect((await audited('PUBLIC_LINKS_ENDED')).at(-1)!.metadataJson).toMatchObject({ because: 'SWITCHED_OFF', links: expect.arrayContaining([expect.objectContaining({ projectId }), expect.objectContaining({ pageId })]) });
            await setPublicLinksOn(owner, true);
            expect(await Promise.all(tokens.map(shown))).toEqual([null, null]);
        });

        it('the deployment closed: no address opens, none is made, and no page speaks of them; ending one still works', async () => {
            const { id: projectId } = await project();
            const token = await share({ projectId });
            process.env.PM_PUBLIC_LINKS = '0';
            try {
                expect(await shown(token)).toBeNull();
                expect(await refusal(makePublicLink(owner, { projectId }, { lastDay: day(1) }))).toBe('404');
                expect(await refusal(getPublicLinkSettings(owner))).toBe('404');
                expect(await refusal(setPublicLinksOn(owner, true))).toBe('404');
                expect(await getPublicLinkState(owner, { projectId })).toBeNull();
                expect(await endPublicLink(owner, { projectId })).toEqual({ ended: true });
            } finally {
                process.env.PM_PUBLIC_LINKS = '1';
            }
            expect(await shown(token)).toBeNull();
        });
    });

    // ─── Making one ────────────────────────────────────────────────────────

    describe('making one', () => {
        it("shows a project's name, its dates and its milestones, and nothing else; the address is in the answer alone", async () => {
            const { id: projectId } = await project('Spring opening');
            await updateProject(owner, projectId, { dueDate: day(40) } as never);
            const [first, second] = [await createMilestone(owner, projectId, { name: 'Doors open', dueDate: day(20) }), await createMilestone(owner, projectId, { name: 'Walls painted', dueDate: day(10) })];
            await createMilestone(owner, projectId, { name: 'One day' });
            const item = await w.item('Secret supplier talks', 'STARTED', projectId);
            const painted = await w.item('Secret paint', 'DONE', projectId);
            for (const [id, milestoneId, startDate, dueDate] of [[item, first.id, 1, 12], [painted, second.id, -8, -2]] as const) {
                await setWorkItemMilestone(owner, id, { milestoneId });
                await updateWorkItem(owner, id, { startDate: day(startDate), dueDate: day(dueDate) } as never);
            }
            const made = await makePublicLink(owner, { projectId }, { lastDay: day(14) });
            const token = tokenOf(made.address);
            expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
            expect(made.link).toEqual({ lastDay: day(14), madeAt: expect.any(String), madeBy: 'owner', lastOpenedOn: null });

            const opened = await openPublicLink(token);
            expect(opened).toEqual({
                locale: 'en',
                view: {
                    shows: 'roadmap',
                    name: 'Spring opening',
                    planned: { start: expect.stringMatching(/^\d{4}-\d\d-\d\d$/), end: expect.stringMatching(/^\d{4}-\d\d-\d\d$/) },
                    due: day(40),
                    milestones: [
                        { name: 'Walls painted', due: day(10), state: 'done' },
                        { name: 'Doors open', due: day(20), state: 'started' },
                        { name: 'One day', due: null, state: 'planned' },
                    ],
                },
            });

            // The address: its hash in the row, and it itself nowhere at all.
            const row = await prisma.publicLink.findFirstOrThrow({ where: { projectId } });
            expect(row).toMatchObject({ tokenHash: hashOf(token), createdByUserId: w.users.owner, pageId: null });
            expect(row.lastOpenedOn?.toISOString().slice(0, 10)).toBe(day(0));
            const log = await prisma.auditLog.findMany({ where: { tenantId: w.tenantId } });
            const [entry] = (await audited('PUBLIC_LINK_MADE')).slice(-1);
            expect(entry).toMatchObject({ entity: 'PublicLink', entityId: row.id, userId: w.users.owner, metadataJson: { projectId, lastDay: day(14) } });
            const everywhere = JSON.stringify([row, log, await getPublicLinkSettings(owner), await getPublicLinkState(owner, { projectId })]);
            expect(everywhere).not.toContain(token);
            expect(JSON.stringify(log)).not.toContain(hashOf(token));
            // The log is read outside the project: it names records by their ids.
            expect(JSON.stringify(entry)).not.toContain('Spring opening');
        });

        it('is for Owners and Admins who are signed in; everybody who reads the project is told of it', async () => {
            const { id: projectId } = await project();
            expect(await refusal(makePublicLink(w.as('member'), { projectId }, { lastDay: day(1) }))).toBe(NEEDS.share);
            expect(await refusal(makePublicLink(w.as('viewer'), { projectId }, { lastDay: day(1) }))).toBe(NEEDS.share);
            expect(await refusal(makePublicLink(w.as('guest'), { projectId }, { lastDay: day(1) }))).toBe(NEEDS.read);
            expect(await refusal(makePublicLink({ ...owner, apiKeyId: 'a-key' } as RequestContext, { projectId }, { lastDay: day(1) }))).toBe('NOT_A_PERSON');
            expect(await getPublicLinkState(w.as('member'), { projectId })).toBeNull();
            const token = await share({ projectId }, w.as('admin'));
            for (const who of ['member', 'viewer'] as const) {
                expect(await getPublicLinkState(w.as(who), { projectId })).toEqual({ link: expect.objectContaining({ madeBy: 'admin', lastDay: day(30) }), mayShare: false, days: null });
                expect(await refusal(endPublicLink(w.as(who), { projectId }))).toBe(NEEDS.share);
            }
            expect(await shown(token)).not.toBeNull();
            expect((await getPublicLinkSettings(w.as('admin'))).links).toEqual([expect.objectContaining({ shows: 'roadmap', madeBy: 'admin', lastOpenedOn: day(0) })]);
        });

        it("is refused for another workspace's records, a private or archived project, a canvas, and what is not there", async () => {
            const { id: projectId } = await project();
            const { id: hidden } = await project();
            await prisma.project.update({ where: { id: hidden }, data: { isPrivate: true } });
            const { id: shelved } = await project();
            const inShelved = await page(shelved);
            await setProjectArchived(owner, shelved, true);
            const canvas = await createPage(owner, { projectId, title: 'Sketch', kind: 'CANVAS' } as never);
            const inHidden = await page(hidden);
            const cases: Array<[string, { projectId: string } | { pageId: string }]> = [
                ['PROJECT_PRIVATE', { projectId: hidden }],
                ['PROJECT_PRIVATE', { pageId: inHidden }],
                ['PROJECT_ARCHIVED', { projectId: shelved }],
                ['PROJECT_ARCHIVED', { pageId: inShelved }],
                ['NOT_A_TEXT_PAGE', { pageId: canvas.id }],
                ['404', { projectId: other.projectId }],
                ['404', { projectId: 'nothing' }],
                ['PAGE_NOT_FOUND', { pageId: 'nothing' }],
            ];
            for (const [reason, of] of cases) expect([await refusal(makePublicLink(owner, of, { lastDay: day(1) })), of]).toEqual([reason, of]);
            expect(await links()).toBe(0);
            // And the page of such a project does not offer it.
            expect(await getPublicLinkState(owner, { projectId: hidden })).toBeNull();
        });

        it.each([
            ['2027-02-30', 'LAST_DAY_INVALID'],
            ['tomorrow', 'LAST_DAY_INVALID'],
            [day(-1), 'LAST_DAY_PASSED'],
            [day(PUBLIC_LINK_MAX_DAYS + 1), 'LAST_DAY_TOO_FAR'],
        ])('refuses %s as the last day: %s', async (lastDay, reason) => {
            expect(await refusal(makePublicLink(owner, { projectId: w.projectId }, { lastDay }))).toBe(reason);
        });

        it('opens on its last day, in the calendar of the workspace, and not on the day after', async () => {
            const token = await share({ projectId: w.projectId }, owner, day(0));
            expect(await shown(token)).not.toBeNull();
            const today = new Date(`${day(0)}T00:00:00Z`).getTime();
            await prisma.publicLink.updateMany({ where: { tokenHash: hashOf(token) }, data: { lastDay: new Date(today - DAY) } });
            expect(await shown(token)).toBeNull();
            expect(await getPublicLinkState(owner, { projectId: w.projectId })).toMatchObject({ link: null });
            expect((await getPublicLinkSettings(owner)).links).toEqual([]);
            // The next link takes the old row away.
            await share({ pageId: await page(null) });
            expect(await links({ projectId: w.projectId })).toBe(0);
        });

        it('holds one link for a subject: a new one ends the old address', async () => {
            const { id: projectId } = await project();
            const [before, after] = [await share({ projectId }), await share({ projectId }, w.as('admin'), day(3))];
            expect(await shown(before)).toBeNull();
            expect(await shown(after)).not.toBeNull();
            expect(await links({ projectId })).toBe(1);
            expect((await audited('PUBLIC_LINKS_ENDED')).at(-1)!.metadataJson).toMatchObject({ because: 'REPLACED' });
        });

        it(`holds ${PUBLIC_LINKS_PER_WORKSPACE} links a workspace, exactly, also for two made at once`, async () => {
            const { id: projectId } = await project();
            const ids = Array.from({ length: PUBLIC_LINKS_PER_WORKSPACE - 1 }, () => randomUUID());
            await prisma.page.createMany({ data: ids.map((id, i) => ({ id, tenantId: w.tenantId, projectId, title: `Page ${i}`, sortKey: `a${String(i).padStart(4, '0')}`, createdByUserId: w.users.owner! })) as never });
            await prisma.publicLink.createMany({ data: ids.map((pageId) => ({ tenantId: w.tenantId, pageId, tokenHash: hashOf(pageId), lastDay: new Date(day(9)), createdByUserId: w.users.owner! })) });
            const [one, two] = [await page(null, 'One'), await page(null, 'Two')];
            const answers = await Promise.all([one, two].map((pageId) => refusal(makePublicLink(owner, { pageId }, { lastDay: day(1) }))));
            expect(answers.sort()).toEqual(['TOO_MANY_PUBLIC_LINKS', 'done']);
            expect(await links()).toBe(PUBLIC_LINKS_PER_WORKSPACE);
            // At the cap, a link can still be put in the place of its own.
            expect(await refusal(makePublicLink(owner, { pageId: ids[0]! }, { lastDay: day(1) }))).toBe('done');
            await deleteProject(owner, projectId);
        });
    });

    // ─── What ends one ─────────────────────────────────────────────────────

    describe('what ends one', () => {
        /** A link by `make`, ended by `act`, and still ended after `undo`. */
        async function ends(of: { projectId: string } | { pageId: string }, because: string, act: () => Promise<unknown>, undo?: () => Promise<unknown>, by = owner): Promise<void> {
            const token = await share(of, by);
            expect(await shown(token)).not.toBeNull();
            await act();
            expect(await shown(token)).toBeNull();
            expect(await links(of)).toBe(0);
            const entry = (await audited('PUBLIC_LINKS_ENDED')).at(-1)!;
            expect(entry.metadataJson).toMatchObject({ because, links: [{ ...of, id: expect.any(String) }] });
            if (!undo) return;
            await undo();
            expect(await shown(token)).toBeNull();
            // The same subject may have a new one then.
            expect(await shown(await share(of))).not.toBeNull();
        }

        it('ending it by hand', async () => {
            const { id: projectId } = await project();
            await ends({ projectId }, 'BY_HAND', () => endPublicLink(w.as('admin'), { projectId }));
            expect(await endPublicLink(owner, { projectId })).toEqual({ ended: false });
            expect((await audited('PUBLIC_LINKS_ENDED')).at(-1)).toMatchObject({ userId: w.users.admin });
        });

        it('archiving its project, also for a page of it', async () => {
            const { id: projectId } = await project();
            const act = [() => setProjectArchived(owner, projectId, true), () => setProjectArchived(owner, projectId, false)] as const;
            await ends({ projectId }, 'PROJECT_ARCHIVED', ...act);
            await endPublicLink(owner, { projectId });
            await ends({ pageId: await page(projectId) }, 'PROJECT_ARCHIVED', ...act);
        });

        it('deleting its project', async () => {
            const { id: projectId } = await project();
            await ends({ projectId }, 'PROJECT_DELETED', () => deleteProject(owner, projectId), () => restoreProject(owner, projectId));
        });

        it('deleting its page, or the page above it', async () => {
            const { id: projectId } = await project();
            const pageId = await page(projectId);
            await ends({ pageId }, 'PAGE_DELETED', () => deletePage(owner, pageId), () => restorePage(owner, pageId));
            await endPublicLink(owner, { pageId });
            const below = await createPage(owner, { projectId, title: 'Part', parentId: pageId } as never);
            await ends({ pageId: below.id }, 'PAGE_DELETED', () => deletePage(owner, pageId));
        });

        it('moving its page into a private project; a move into an open one ends nothing', async () => {
            const [{ id: open }, { id: hidden }] = [await project(), await project()];
            await prisma.project.update({ where: { id: hidden }, data: { isPrivate: true } });
            const pageId = await page(null);
            const token = await share({ pageId });
            await movePage(owner, pageId, { target: { scope: 'project', projectId: open }, projectId: open, parentId: null } as never);
            expect(await shown(token)).not.toBeNull();
            await endPublicLink(owner, { pageId });
            await ends({ pageId }, 'PAGE_MOVED_INTO_PRIVATE_PROJECT', () => movePage(owner, pageId, { target: { scope: 'project', projectId: hidden }, projectId: hidden, parentId: null, confirmWhoSees: true } as never));
        });

        it('making its project private, which says first how many; opened again it has none', async () => {
            const { id: projectId } = await project();
            const pageId = await page(projectId);
            const tokens = [await share({ projectId }), await share({ pageId }), await share({ pageId: await page(null) })];
            const before = await links();
            expect((await previewProjectAccess(owner, projectId, { to: 'PRIVATE', userIds: [] })).workspace!.publicLinks).toBe(2);
            expect((await makeProjectPrivate(owner, projectId, { userIds: [] })).ends.workspace!.publicLinks).toBe(2);
            expect(await links()).toBe(before - 2);
            expect((await audited('PUBLIC_LINKS_ENDED')).at(-1)!.metadataJson).toMatchObject({ because: 'PROJECT_PRIVATE' });
            expect((await openPrivateProject(owner, projectId)).ends.workspace!.publicLinks).toBe(0);
            // With no link left there is nothing to end, and the audit log says nothing.
            const entries = (await audited('PUBLIC_LINKS_ENDED')).length;
            expect(await runInPmContext(owner, (db) => endPublicLinks(db, owner, { projectId }))).toEqual([]);
            expect(await audited('PUBLIC_LINKS_ENDED')).toHaveLength(entries);
            expect((await Promise.all(tokens.map(shown))).map((v) => v !== null)).toEqual([false, false, true]);
        });

        it('its maker leaving the workspace; whoever only lost the right leaves it open', async () => {
            const userId = await w.addMember('leaver', 'ADMIN');
            const [{ id: projectId }, pageId] = [await project(), await page(null)];
            const kept = await share({ pageId });
            const membership = await prisma.tenantMembership.findFirstOrThrow({ where: { tenantId: w.tenantId, userId } });
            await ends({ projectId }, 'MAKER_LEFT', () => removeTenantMember(owner, { membershipId: membership.id }), undefined, w.as('leaver', 'ADMIN'));
            expect(await shown(kept)).not.toBeNull();
            // Removed a moment ago, with a request still on its way.
            expect(await refusal(makePublicLink(w.as('leaver', 'ADMIN'), { projectId }, { lastDay: day(1) }))).toBe('MAKER_NOT_A_MEMBER');
        });

        it('its maker being deactivated; back in the workspace, no address of theirs opens again', async () => {
            const userId = await w.addMember('resting', 'ADMIN');
            const { id: projectId } = await project();
            const { id: membershipId } = await prisma.tenantMembership.findFirstOrThrow({ where: { tenantId: w.tenantId, userId } });
            await ends(
                { projectId },
                'MAKER_LEFT',
                () => deactivateTenantMember(owner, { membershipId }),
                () => prisma.tenantMembership.update({ where: { id: membershipId }, data: { status: 'ACTIVE', deactivatedAt: null } }),
                w.as('resting', 'ADMIN'),
            );
        });

        it('the module switched off for the workspace, or withdrawn from its organization; given back, no address opens again', async () => {
            const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: w.tenantId }, select: { organizationId: true, organization: { select: { slug: true } } } });
            const organization = { organizationId: tenant.organizationId!, userId: w.users.owner!, requestId: randomUUID(), permissions: { canManageModules: true } } as never;
            const flag = process.env.MODULE_PREVIEW_PM_TENANTS;
            const { id: projectId } = await project();
            const optOut = (optedOut: boolean) => setWorkspaceModuleOptOut(organization, { tenantSlug: w.tenantId, module: 'PM', optedOut });
            await ends({ projectId }, 'MODULE_LOST', () => optOut(true), () => optOut(false));
            await endPublicLink(owner, { projectId });
            const grant = (granted: boolean) => setOrganizationModuleGrantAsPlatform({ organizationSlug: tenant.organization!.slug, module: 'PM', granted });
            await ends({ projectId }, 'MODULE_LOST', () => grant(false), () => grant(true));
            expect(process.env.MODULE_PREVIEW_PM_TENANTS).toBe(flag);
        });
    });

    // ─── The door asks for itself ──────────────────────────────────────────

    describe('the door asks for itself, with the row still there', () => {
        /** Changed underneath by a row, as something that forgot to end the link would; put back, the address opens again, so it is the change that closed it. */
        const underneath: Array<[string, (of: { projectId: string; pageId: string }, closed: boolean) => Promise<unknown>]> = [
            ['the project is private', ({ projectId }, closed) => prisma.project.update({ where: { id: projectId }, data: { isPrivate: closed } })],
            ['the project is archived', ({ projectId }, closed) => prisma.project.update({ where: { id: projectId }, data: { archivedAt: closed ? new Date() : null } })],
            ['the project is deleted', ({ projectId }, closed) => prisma.project.update({ where: { id: projectId }, data: { deletedAt: closed ? new Date() : null } })],
            ['the workspace has them switched off', (_of, closed) => prisma.tenantPublicLinkSettings.update({ where: { tenantId: w.tenantId }, data: { linksOn: !closed } })],
            ['the workspace is deleted', (_of, closed) => prisma.tenant.update({ where: { id: w.tenantId }, data: { deletedAt: closed ? new Date() : null } })],
            ['the workspace does not hold the module', async (_of, closed) => (closed ? prisma.tenantModuleOptOut.create({ data: { tenantId: w.tenantId, module: 'PM' } }) : prisma.tenantModuleOptOut.deleteMany({ where: { tenantId: w.tenantId } }))],
        ];
        it.each(underneath)('%s', async (_what, set) => {
            const { id: projectId } = await project();
            const pageId = await page(projectId);
            const tokens = [await share({ projectId }), await share({ pageId })];
            const open = async () => (await Promise.all(tokens.map(shown))).map((v) => v !== null);
            expect(await open()).toEqual([true, true]);
            await set({ projectId, pageId }, true);
            try {
                expect(await open()).toEqual([false, false]);
                expect(await links()).toBe(2);
            } finally {
                await set({ projectId, pageId }, false);
            }
            expect(await open()).toEqual([true, true]);
        });

        it('a page that is deleted, or is no text', async () => {
            const pageId = await page(null);
            const token = await share({ pageId });
            await prisma.page.update({ where: { id: pageId }, data: { deletedAt: new Date(), deletionId: randomUUID() } });
            expect(await shown(token)).toBeNull();
            const canvas = await createPage(owner, { projectId: null, title: 'Sketch', kind: 'CANVAS' } as never);
            const planted = randomBytes(32).toString('base64url');
            await prisma.publicLink.create({ data: { tenantId: w.tenantId, pageId: canvas.id, tokenHash: hashOf(planted), lastDay: new Date(day(3)), createdByUserId: w.users.owner! } });
            expect(await shown(planted)).toBeNull();
        });

        it('what is no token is not looked up, and the hash of one opens nothing', async () => {
            const token = await share({ projectId: w.projectId });
            for (const guess of ['', 'x', `${token}x`, token.slice(1), hashOf(token), `${token}\n`, `${token}%00`, 'a'.repeat(100_000), randomBytes(32).toString('base64url'), undefined as never, { toString: () => token } as never]) {
                expect(await openPublicLink(guess)).toBeNull();
            }
        });
    });

    // ─── Two at once ───────────────────────────────────────────────────────

    describe('two at once', () => {
        const race = async (of: { projectId: string }, close: () => Promise<unknown>) => {
            const [made] = await Promise.all([makePublicLink(owner, of, { lastDay: day(1) }).then((m) => tokenOf(m.address), () => null), close()]);
            // Whichever was first, nothing is open afterwards.
            expect(await links(of)).toBe(0);
            if (made) expect(await shown(made)).toBeNull();
            return made !== null;
        };

        it('a link being made while its project is archived, or the switch turned off: none stays open', async () => {
            for (let i = 0; i < 6; i += 1) {
                const { id: projectId } = await project();
                await race({ projectId }, () => setProjectArchived(owner, projectId, true));
            }
            for (let i = 0; i < 6; i += 1) {
                const { id: projectId } = await project();
                await race({ projectId }, () => setPublicLinksOn(owner, false));
                await setPublicLinksOn(owner, true);
            }
        });

        it('a link being made while its maker is being deactivated is not made, or is ended with the rest', async () => {
            const userId = await w.addMember('going', 'ADMIN');
            const { id: projectId } = await project();
            const made = duringUncommitted(
                prisma,
                async (tx) => {
                    await tx.tenantMembership.update({ where: { tenantId_userId: { tenantId: w.tenantId, userId } }, data: { status: 'DEACTIVATED' } });
                    await stopLeaverAccessInTx(tx, owner, { tenantIds: [w.tenantId], userIds: [userId] });
                },
                () => makePublicLink(w.as('going', 'ADMIN'), { projectId }, { lastDay: day(1) }),
            );
            expect(await refusal(made)).toBe('MAKER_NOT_A_MEMBER');
            expect(await links({ createdByUserId: userId })).toBe(0);
        });

        it('made five times at once, a project has one link, and one address opens', async () => {
            const { id: projectId } = await project();
            const made = await Promise.all(Array.from({ length: 5 }, () => makePublicLink(owner, { projectId }, { lastDay: day(1) }).then((m) => tokenOf(m.address))));
            expect(await links({ projectId })).toBe(1);
            expect((await Promise.all(made.map(shown))).filter(Boolean)).toHaveLength(1);
        });
    });

    // ─── Pictures ──────────────────────────────────────────────────────────

    describe('pictures', () => {
        const PREVIEW = Buffer.from('the preview copy');
        /** A picture of a page as an upload, its check and its thumbnails leave it. */
        async function picture(pageId: string, over: { placement?: 'EMBEDDED' | 'LISTED'; ready?: boolean; contentType?: string } = {}): Promise<string> {
            const { placement = 'EMBEDDED', ready = true, contentType = 'image/png' } = over;
            const id = randomUUID();
            const at = { tenantId: w.tenantId, storedFileId: id, createdAt: new Date() };
            const keys = { storageKey: storedFileKey(at, 'pm-files'), previewKey: derivedKey(at, 'preview'), thumbnailKey: derivedKey(at, 'thumbnail') };
            const store = providerOf('LOCAL');
            for (const [key, body] of [[keys.storageKey, 'THE ORIGINAL'], [keys.previewKey, PREVIEW], [keys.thumbnailKey, 'THE THUMBNAIL']] as const) await store.write(key, Buffer.from(body), { mimeType: 'application/octet-stream' });
            const isImage = contentType.startsWith('image/');
            return runInPmContext(owner, async (db) => {
                const stored = await db.storedFile.create({
                    data: {
                        id, tenantId: w.tenantId, provider: 'LOCAL', fileName: 'secret-plan.png', byteCount: BigInt(12), uploadedByUserId: w.users.owner!, check: 'CLEAN', checkedAt: new Date(), checkEngine: 'test', contentType, sha256: 'a'.repeat(64), storageKey: keys.storageKey, createdAt: at.createdAt,
                    } as never,
                });
                if (isImage && ready) await db.storedFile.update({ where: { id }, data: { previewKey: keys.previewKey, thumbnailKey: keys.thumbnailKey, imageWidth: 640, imageHeight: 480 } });
                return (await attachFileInTx(db, owner, stored as never, { parent: 'PAGE', workItemId: null, pageId, checkResultId: null, checklistRecordId: null, commentId: null, placement } as never)).id;
            });
        }
        const refsOf = async (token: string) => ((await shown(token)) as { blocks: Array<{ is: string; ref?: string }> }).blocks.flatMap((b) => b.ref ?? []);
        const bytes = async (token: string, ref: string) => {
            const found = await openPublicPicture(token, ref);
            if (!found) return null;
            const chunks: Buffer[] = [];
            for await (const chunk of found.body) chunks.push(Buffer.from(chunk as Uint8Array));
            return Buffer.concat(chunks).toString();
        };
        const ask = (token: string, ref: string) => getPicture(new NextRequest(`http://localhost/api/pm-share/${token}/pictures/${ref}`), { params: Promise.resolve({ token, ref }) });

        it('serves what stands in the text now, as its preview copy, until it is taken out of the text', async () => {
            const pageId = await page(null);
            const [plan, listed] = [await picture(pageId), await picture(pageId, { placement: 'LISTED' })];
            const second = await picture(pageId);
            await write(pageId, doc(words('The plan:'), image(plan), image(second), image(listed)));
            const token = await share({ pageId });
            expect(await refsOf(token)).toHaveLength(2);
            // A listed file is not a picture of the text, wherever the text names it: neither one stored so nor one that became so.
            await prisma.attachment.update({ where: { id: second }, data: { placement: 'LISTED' } });
            const view = await shown(token);
            expect(view).toMatchObject({ blocks: [{ is: 'paragraph' }, { is: 'picture', ref: expect.any(String), width: 640, height: 480 }, { is: 'missingPicture' }] });
            expect(JSON.stringify(view)).not.toMatch(new RegExp(`${plan}|${listed}|secret-plan`));
            const [ref] = await refsOf(token);
            expect(await bytes(token, ref!)).toBe(PREVIEW.toString());

            const res = await ask(token, ref!);
            expect(res.status).toBe(200);
            expect(Object.fromEntries(res.headers)).toMatchObject({
                'content-type': 'image/png', 'cache-control': 'private, no-store', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex, nofollow, noarchive', 'x-content-type-options': 'nosniff', 'content-disposition': 'inline',
            });
            expect([...res.headers.values()].join()).not.toContain('secret-plan');

            // Taken out of the text, it is still a file of the page: the word that opened it opens nothing, and the one beside it goes on.
            const other = await picture(pageId);
            await write(pageId, doc(words('The plan was withdrawn.'), image(other)));
            expect(await bytes(token, ref!)).toBeNull();
            const [left, ...more] = await refsOf(token);
            expect(more).toEqual([]);
            expect(await bytes(token, left!)).toBe(PREVIEW.toString());
        });

        it('opens no other file with a good link: by its id, by a guess, by the word of another link, or of another page', async () => {
            const [mine, theirs] = [await page(null, 'Mine'), await page(null, 'Theirs')];
            const [a, b] = [await picture(mine), await picture(theirs)];
            await write(mine, doc(image(a)));
            // The text of one page names a picture of another: not this page's own.
            await write(theirs, doc(image(b), image(a)));
            const [mineToken, theirsToken] = [await share({ pageId: mine }), await share({ pageId: theirs })];
            const [[ref], refs] = [await refsOf(mineToken), await refsOf(theirsToken)];
            expect(refs).toHaveLength(1);
            expect(refs[0]).not.toBe(ref);
            for (const guess of [a, b, refs[0]!, '', `${ref}x`, '../../etc/passwd', 'A'.repeat(22), 'x'.repeat(50_000)]) expect(await bytes(mineToken, guess)).toBeNull();
            // The same picture under a new link of the same page has another word.
            const again = await share({ pageId: mine });
            expect((await refsOf(again))[0]).not.toBe(ref);
            expect(await bytes(again, ref!)).toBeNull();
            expect(await bytes(mineToken, ref!)).toBeNull();
        });

        it('every refusal is one 404 that says nothing: a picture, a link, a workspace that is not there', async () => {
            const pageId = await page(null);
            const plan = await picture(pageId);
            await write(pageId, doc(image(plan)));
            const token = await share({ pageId });
            const [ref] = await refsOf(token);
            const said = async (t: string, r: string) => {
                const res = await ask(t, r);
                const { error } = (await res.json()) as { error: Record<string, unknown> };
                return { status: res.status, code: error.code, message: error.message, details: error.details };
            };
            const answers = [await said(token, 'B'.repeat(22)), await said(randomBytes(32).toString('base64url'), ref!), await said('short', ref!)];
            await prisma.tenantPublicLinkSettings.update({ where: { tenantId: w.tenantId }, data: { linksOn: false } });
            answers.push(await said(token, ref!));
            expect(answers[0]!.status).toBe(404);
            for (const answer of answers) expect(answer).toEqual(answers[0]);
        });

        // A copy is made only of a file that was found clean, which the file table itself holds (`StoredFile_derived_clean_only`).
        it('shows none that has no preview copy, is no picture, or while the deployment has no files', async () => {
            const pageId = await page(null);
            const ids = [await picture(pageId, { contentType: 'application/pdf' }), await picture(pageId, { ready: false })];
            const plan = await picture(pageId);
            await write(pageId, doc(...ids.map(image), image(plan)));
            const token = await share({ pageId });
            expect(await refsOf(token)).toHaveLength(1);
            process.env.PM_FILES = '0';
            try {
                expect(await refsOf(token)).toEqual([]);
            } finally {
                process.env.PM_FILES = '1';
            }
        });
    });
});
