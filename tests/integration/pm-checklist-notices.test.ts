/**
 * Whom the PM module tells about a checklist record (Islestone module A33d), against
 * a real database, as `app_user`: a section's named signer once it is ready, in the
 * bell and by email at once, never about what they made ready themselves; once per
 * sign-off, again for the one a move wrote anew; and, once a member's removal leaves
 * a sign-off with nobody to give it, the record's starter or else the module's
 * Owners. The evidence that makes a section ready is `pm-checklist-evidence.test.ts`'s.
 *
 * Islestone's `tests/integration/checklist-records.test.ts` (4.5b), same licensor; its
 * owner decisions 475, 540 and 541.
 */
import type { PrismaClient } from '@prisma/client';

import { createChecklist, saveChecklistVersion } from '@/app-layer/usecases/pm/checklist';
import { getChecklistRecord, moveChecklistRecordToVersion, nameChecklistRecordSigner, recordCheckResult, signChecklistRecordSection, startChecklistRecord } from '@/app-layer/usecases/pm/checklist-record';
import { listPmInbox } from '@/app-layer/usecases/pm/inbox';
import { updateMyPmNotificationPreferences } from '@/app-layer/usecases/pm/notification-preferences';
import { setProjectArchived } from '@/app-layer/usecases/pm/project';
import { removeTenantMember } from '@/app-layer/usecases/tenant-admin';
import type { RequestContext } from '@/app-layer/types';
import type { ChecklistRecordData } from '@/lib/pm/checklists/record-types';
import type { ChecklistContentInput, ChecklistData } from '@/lib/pm/checklists/types';

import { prismaTestClient } from '../helpers/db';
import { asChecklistInput, makeChecklistWorld, type ChecklistWorld } from '../helpers/pm-checklist-world';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SIGN_OFF = 'PM_CHECKLIST_SIGN_OFF_REQUESTED' as const;

/** Two sections that ask for a sign-off, then one that does not. */
const CONTENT: ChecklistContentInput = {
    name: 'Opening',
    sections: [
        { title: 'Outside', signOffRequired: true, checks: [{ title: 'Gate locked' }, { title: 'Lights on' }] },
        { title: 'Inside', signOffRequired: true, checks: [{ title: 'Alarm set' }] },
        { title: 'Paperwork', checks: [{ title: 'Log filled' }] },
    ],
};

describeFn("a checklist record's notices", () => {
    let world: ChecklistWorld;
    let checklist: ChecklistData;
    const member = () => world.member();
    const signer = () => world.as('mia');

    /** Everybody's bells of one record, by who and what they say. */
    const bells = async (recordId: string) =>
        (await prisma.notification.findMany({ where: { tenantId: world.a, linkUrl: { endsWith: `/pm/checklists/records/${recordId}` } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })).map((n) => ({
            who: Object.entries(world.users).find(([, id]) => id === n.userId)?.[0],
            title: n.title,
            message: n.message,
        }));
    const mails = (type: typeof SIGN_OFF) => prisma.notificationOutbox.findMany({ where: { tenantId: world.a, type }, orderBy: { createdAt: 'asc' } });
    const answer = async (ctx: RequestContext, recordId: string, title: string, value: 'PASSED' | 'FAILED' = 'PASSED') => {
        const check = (await getChecklistRecord(ctx, recordId)).sections.flatMap((s) => s.checks).find((c) => c.title === title)!;
        return recordCheckResult(ctx, recordId, check.id, { value, remark: 'The hinge is loose' }, check.result?.version);
    };
    const sectionOf = (r: ChecklistRecordData, title: string) => r.sections.find((s) => s.title === title)!;
    const start = (ctx: RequestContext, signers: Partial<Record<'Outside' | 'Inside', string>> = {}, name: string | null = null) =>
        startChecklistRecord(ctx, {
            checklistId: checklist.id,
            projectId: world.projectId,
            name,
            signers: Object.fromEntries(checklist.current.sections.filter((s) => s.signOffRequired).map((s) => [s.sectionKey, signers[s.title as 'Outside'] ?? world.users.mia!])),
        });

    beforeAll(async () => {
        world = await makeChecklistWorld(prisma, 'chkn');
        checklist = (await createChecklist(member(), world.projectId, CONTENT)).checklist;
    });

    beforeEach(async () => {
        await prisma.notification.deleteMany({ where: { tenantId: world.a } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: world.a } });
    });

    afterAll(async () => {
        await world.end();
        await prisma.$disconnect();
    });

    it('the named signer hears once that a section is ready, in the bell and by email, with no remark', async () => {
        const r = await start(member(), {}, 'Monday');
        await answer(member(), r.id, 'Gate locked');
        expect(await bells(r.id)).toEqual([]);
        await answer(member(), r.id, 'Lights on');
        const asked = { who: 'mia', title: 'Sign-off requested', message: 'The section "Outside" of the checklist record "Monday" (Opening, Depot) is ready for your sign-off.' };
        expect(await bells(r.id)).toEqual([asked]);
        const [mail, ...more] = await mails(SIGN_OFF);
        expect(more).toEqual([]);
        expect(mail).toMatchObject({ subject: 'Your sign-off is requested: Outside', sourceModules: ['PM'], toEmail: expect.stringContaining('-mia-') });
        expect(mail!.bodyText).toContain(`/pm/checklists/records/${r.id}`);
        expect(`${mail!.bodyText}${mail!.bodyHtml}`).not.toContain('hinge');

        // Changed back and forth, it asks once.
        await answer(member(), r.id, 'Lights on', 'FAILED');
        expect(await bells(r.id)).toEqual([asked]);
        expect(await mails(SIGN_OFF)).toHaveLength(1);

        // It is in the signer's Inbox, and in nobody else's.
        expect((await listPmInbox(signer(), { view: 'unread' })).items.map((i) => i.type)).toEqual([SIGN_OFF]);
        expect((await listPmInbox(member(), { view: 'unread' })).items).toEqual([]);
    });

    it("a signed section asks for the next one's sign-off when that was waiting for it, never of whoever signed", async () => {
        const r = await start(member(), { Inside: world.users.owner! });
        await answer(member(), r.id, 'Gate locked');
        await answer(member(), r.id, 'Lights on');
        await signChecklistRecordSection(signer(), r.id, sectionOf(r, 'Outside').id);
        expect((await bells(r.id)).map((b) => b.who)).toEqual(['mia']);
        await answer(member(), r.id, 'Alarm set');
        expect((await bells(r.id)).map((b) => [b.who, b.message])).toEqual([
            ['mia', 'The section "Outside" of the checklist record Opening (Depot) is ready for your sign-off.'],
            ['owner', 'The section "Inside" of the checklist record Opening (Depot) is ready for your sign-off.'],
        ]);
    });

    it('nobody is rung about a section their own act made ready; a signer named later is', async () => {
        const r = await start(member(), { Outside: world.users.max! });
        await answer(member(), r.id, 'Gate locked');
        await answer(member(), r.id, 'Lights on');
        expect(await bells(r.id)).toEqual([]);
        await nameChecklistRecordSigner(member(), r.id, sectionOf(r, 'Outside').id, world.users.mia!);
        expect((await bells(r.id)).map((b) => b.who)).toEqual(['mia']);
    });

    it('the move onto a newer version asks again for the sign-off it wrote anew', async () => {
        const own = (await createChecklist(member(), world.projectId, { ...CONTENT, name: 'Closing' })).checklist;
        const r = await startChecklistRecord(member(), { checklistId: own.id, projectId: world.projectId, signers: Object.fromEntries(own.current.sections.filter((s) => s.signOffRequired).map((s) => [s.sectionKey, world.users.mia!])) });
        await answer(member(), r.id, 'Gate locked');
        await answer(member(), r.id, 'Lights on');
        const signed = await signChecklistRecordSection(signer(), r.id, sectionOf(r, 'Outside').id);
        const input = asChecklistInput(own);
        input.sections[0]!.title = 'Outside the doors';
        await saveChecklistVersion(member(), world.projectId, own.id, input, 1);
        await moveChecklistRecordToVersion(member(), r.id, { toVersionNumber: 2, withdrawSignOffs: true }, signed.version);
        expect((await bells(r.id)).map((b) => [b.who, b.message])).toEqual([
            ['mia', 'The section "Outside" of the checklist record Closing (Depot) is ready for your sign-off.'],
            ['mia', 'The section "Outside the doors" of the checklist record Closing (Depot) is ready for your sign-off.'],
        ]);
    });

    it("each signer's own choice is asked: a bell without an email, or neither", async () => {
        await updateMyPmNotificationPreferences(signer(), [{ type: SIGN_OFF, inApp: true, email: 'OFF' }]);
        const r = await start(member());
        await answer(member(), r.id, 'Gate locked');
        await answer(member(), r.id, 'Lights on');
        expect((await bells(r.id)).map((b) => b.who)).toEqual(['mia']);
        expect(await mails(SIGN_OFF)).toEqual([]);
        await updateMyPmNotificationPreferences(signer(), [{ type: SIGN_OFF, inApp: false, email: 'IMMEDIATE' }]);
        const again = await start(member());
        await answer(member(), again.id, 'Gate locked');
        await answer(member(), again.id, 'Lights on');
        expect(await bells(again.id)).toEqual([]);
        expect(await mails(SIGN_OFF)).toHaveLength(1);
        await updateMyPmNotificationPreferences(signer(), [{ type: SIGN_OFF, reset: true }]);
    });

    it('a signer who is removed leaves a sign-off whose record\'s starter, or else the Owners, may name another', async () => {
        const [lee, sam] = [await world.addUser('lee', 'EDITOR'), await world.addUser('sam', 'EDITOR')];
        const byMax = await start(member(), { Outside: lee });
        const bySam = await start(world.as('sam'), { Outside: lee });
        // Nobody could name a signer in an archived project, so nobody is asked to.
        const yard = (await createChecklist(world.owner(), world.otherProjectId, { ...CONTENT, name: 'Yard' })).checklist;
        const archived = await startChecklistRecord(member(), { checklistId: yard.id, projectId: world.otherProjectId, signers: Object.fromEntries(yard.current.sections.filter((x) => x.signOffRequired).map((x) => [x.sectionKey, lee])) });
        await setProjectArchived(world.owner(), world.otherProjectId, true);
        await prisma.tenantMembership.updateMany({ where: { tenantId: world.a, userId: sam }, data: { status: 'DEACTIVATED' } });
        const membership = await prisma.tenantMembership.findFirstOrThrow({ where: { tenantId: world.a, userId: lee } });
        await removeTenantMember(world.owner(), { membershipId: membership.id });
        const said = { title: 'A sign-off needs a signer', message: 'The section "Outside" of the checklist record Opening (Depot) has nobody to sign it off. Name a signer.' };
        expect(await bells(byMax.id)).toEqual([{ who: 'max', ...said }]);
        expect(await bells(bySam.id)).toEqual([{ who: 'owner', ...said }]);
        expect(await bells(archived.id)).toEqual([]);
        // In the bell alone.
        expect(await mails(SIGN_OFF)).toEqual([]);
    });

    it('a signer who left the workspace is not asked', async () => {
        const r = await start(member());
        await answer(member(), r.id, 'Gate locked');
        const role = { tenantId: world.a, userId: world.users.mia! };
        await prisma.tenantMembership.updateMany({ where: role, data: { status: 'DEACTIVATED' } });
        await answer(member(), r.id, 'Lights on');
        expect(await bells(r.id)).toEqual([]);
        await prisma.tenantMembership.updateMany({ where: role, data: { status: 'ACTIVE' } });
    });
});
