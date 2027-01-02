/**
 * The company papers list against a real database (Inflect Business P38): set
 * up in one act, a round finished opens the next, a leaver's papers go to
 * somebody, a missed one is told, evidence names nobody's health or number, and
 * the list can be archived without losing what was gathered.
 *
 * The failure case the plan names is "A finished task reads as legal proof".
 *
 * RUN: npx jest tests/integration/company-papers.test.ts
 */
process.env.STORAGE_PROVIDER = 'local';
process.env.FILE_STORAGE_ROOT = process.env.FILE_STORAGE_ROOT || '/tmp/test-company-papers';

import { randomUUID } from 'crypto';
import type { PrismaClient, Role } from '@prisma/client';

import { runCompanyPapersSweep } from '@/app-layer/jobs/company-papers-sweep';
import type { OrgContext, RequestContext } from '@/app-layer/types';
import { archiveCompanyPapers, getCompanyPapers, setCompanyPaperStanding, startCompanyPapers, type CompanyPaperView } from '@/app-layer/usecases/company-papers';
import { exportCompanyPapers } from '@/app-layer/usecases/company-papers-export';
import { assertLinkedPaperEvidenceNamesNobody, assertPaperEvidenceNamesNobody } from '@/app-layer/usecases/company-papers-evidence';
import { paperToday } from '@/app-layer/usecases/company-papers-tasks';
import { replaceEvidenceFile, updateEvidence, uploadEvidenceFile } from '@/app-layer/usecases/evidence';
import { addTaskLink, bulkSetTaskStatus, createTask, deleteTask, getTask, linkTaskEvidence, setTaskStatus, updateTask } from '@/app-layer/usecases/task';
import { removeOrgMember } from '@/app-layer/usecases/org-members';
import { deactivateTenantMember, removeTenantMember } from '@/app-layer/usecases/tenant-admin';
import { COMPANY_PAPERS, COMPANY_PAPER_KEYS, type CompanyPaperKey } from '@/lib/company-papers/catalogue';
import { daysAfter, dueAtOf, monthsAfter } from '@/lib/company-papers/standing';
import { runInTenantContext } from '@/lib/db-context';
import { getOrgPermissions } from '@/lib/permissions';
import { hashForLookup } from '@/lib/security/encryption';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';

const prisma: PrismaClient = prismaTestClient();
const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(120_000);

const TODAY = paperToday();
/** A well-formed personal number for a birth day nobody here has. */
const EGN = '0001010019';

describeFn('the company papers', () => {
    const run = randomUUID().slice(0, 8);
    const tenants: string[] = [];
    const users: string[] = [];
    const orgs: string[] = [];
    let seq = 0;

    async function person(tenantId: string, slug: string, role: Role): Promise<{ ctx: RequestContext; membershipId: string }> {
        const email = `p${++seq}-${run}@papers.test`;
        const { id } = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `Person ${seq}` } });
        users.push(id);
        const membership = await prisma.tenantMembership.create({ data: { tenantId, userId: id, role } });
        return { ctx: makeRequestContext(role, { userId: id, tenantId, tenantSlug: slug, requestId: `req-${seq}-${run}` }), membershipId: membership.id };
    }

    async function workspace(opts: { locale?: 'bg'; policy?: 'EXPLICIT' } = {}) {
        const slug = `papers-${++seq}-${run}`;
        const org = await prisma.organization.create({ data: { name: slug, slug, ...(opts.policy ? { modulePolicy: opts.policy } : {}) } });
        orgs.push(org.id);
        const tenant = await prisma.tenant.create({ data: { name: slug, slug, organizationId: org.id, ...(opts.locale ? { defaultLocale: opts.locale } : {}) } });
        tenants.push(tenant.id);
        const owner = await person(tenant.id, slug, 'OWNER');
        const editor = await person(tenant.id, slug, 'EDITOR');
        return { tenantId: tenant.id, slug, org: { id: org.id, slug }, owner: owner.ctx, editor: editor.ctx, editorMembership: editor.membershipId };
    }
    type Workspace = Awaited<ReturnType<typeof workspace>>;

    const paperOf = async (ctx: RequestContext, paper: CompanyPaperKey): Promise<CompanyPaperView> =>
        (await getCompanyPapers(ctx)).papers.find((p) => p.paper === paper)!;
    const started = async (people = 12, opts: Parameters<typeof workspace>[0] = {}): Promise<Workspace> => {
        const w = await workspace(opts);
        await startCompanyPapers(w.owner, { ownerUserId: w.editor.userId, people });
        return w;
    };
    /** Put a paper's open task past its day, as time would. */
    const overdueBy = async (ctx: RequestContext, paper: CompanyPaperKey, days: number) => {
        const { open } = await paperOf(ctx, paper);
        await prisma.task.update({ where: { id: open!.taskId }, data: { dueAt: dueAtOf(daysAfter(TODAY, -days)) } });
        return open!.taskId;
    };
    const bells = (w: Workspace, title: string) =>
        prisma.notification.findMany({ where: { tenantId: w.tenantId, title }, select: { userId: true, message: true, linkUrl: true }, orderBy: { userId: 'asc' } });

    afterAll(async () => {
        const where = { tenantId: { in: tenants } };
        await prisma.notification.deleteMany({ where });
        await prisma.notificationOutbox.deleteMany({ where });
        await prisma.evidence.deleteMany({ where });
        await prisma.fileRecord.deleteMany({ where });
        await prisma.taskLink.deleteMany({ where });
        await prisma.task.deleteMany({ where });
        await prisma.taskKeySequence.deleteMany({ where });
        await deleteAuditRowsForTenants(prisma, tenants);
        await deleteAuditRowsForUsers(prisma, users);
        await deleteOrgAuditRowsForOrganizations(prisma, orgs);
        await prisma.tenant.updateMany({ where: { id: { in: tenants } }, data: { deletedAt: new Date() } });
        await prisma.tenantMembership.deleteMany({ where });
        await prisma.tenant.deleteMany({ where: { id: { in: tenants } } });
        await prisma.organization.deleteMany({ where: { id: { in: orgs } } });
        await prisma.user.deleteMany({ where: { id: { in: users } } });
        await prisma.$disconnect();
    });

    describe('setting it up', () => {
        it('opens the whole list in one act, each paper with an owner, a date and its source', async () => {
            const w = await workspace();
            expect((await getCompanyPapers(w.owner)).running).toBe(false);
            const { opened } = await startCompanyPapers(w.owner, { ownerUserId: w.editor.userId, people: 12 });
            expect(opened).toEqual([...COMPANY_PAPER_KEYS]);

            const view = await getCompanyPapers(w.owner);
            expect(view).toMatchObject({ running: true, review: 'NOT_REVIEWED', summary: { overdue: 0, withoutOwner: 0, notWatched: 0, doneWithoutEvidence: 0 } });
            for (const paper of view.papers) {
                expect(paper.open?.dueOn).toMatch(/^\d{4}-/);
                expect(paper.open!.dueOn! > TODAY).toBe(true);
                expect(paper.owner).toMatchObject({ userId: w.editor.userId, problem: null });
            }
            const task = await getTask(w.editor, view.papers[0].open!.taskId);
            expect(task).toMatchObject({ companyPaper: 'riskAssessment', source: 'TEMPLATE', title: 'Workplace risk assessment', assigneeUserId: w.editor.userId });
            expect(task.description).toContain('чл. 16 ал. 1 т. 1');
            expect(task.description).toContain('does not prove that the law is met');
            expect(await bells(w, 'Company papers are now yours')).toEqual([{ userId: w.editor.userId, message: `You now look after this many company papers: ${COMPANY_PAPERS.length}.`, linkUrl: `/t/${w.slug}/company-papers` }]);
        });

        it('marks what a small company is not asked for, with a day to ask again', async () => {
            const w = await started(4);
            for (const [paper, from] of [['whistleblowing', 50], ['workingConditionsGroup', 5]] as const) {
                expect(await paperOf(w.owner, paper)).toMatchObject({ state: 'NOT_APPLICABLE', standing: 'NOT_APPLICABLE', belowPeople: from, open: { dueOn: monthsAfter(TODAY, 12) } });
            }
            expect(await paperOf(w.owner, 'riskAssessment')).toMatchObject({ standing: 'APPLIES' });
            const big = await started(50);
            expect(await paperOf(big.owner, 'whistleblowing')).toMatchObject({ standing: 'APPLIES', belowPeople: null });
        });

        it('writes the tasks in the workspace’s language', async () => {
            const w = await started(12, { locale: 'bg' });
            const { open } = await paperOf(w.owner, 'workRules');
            const task = await prisma.task.findUniqueOrThrow({ where: { id: open!.taskId } });
            expect(task.title).toBe('Правилник за вътрешния трудов ред');
        });

        it('doubles nothing, clicked twice at the same moment or run again', async () => {
            const w = await workspace();
            const input = { ownerUserId: w.editor.userId, people: 12 };
            const both = await Promise.all([startCompanyPapers(w.owner, input), startCompanyPapers(w.owner, input)]);
            expect(both.map((r) => r.opened.length).sort((a, b) => a - b)).toEqual([0, COMPANY_PAPERS.length]);
            expect((await startCompanyPapers(w.owner, input)).opened).toEqual([]);
            expect(await prisma.task.count({ where: { tenantId: w.tenantId } })).toBe(COMPANY_PAPERS.length);
        });

        it('takes only an owner who could finish a paper', async () => {
            const w = await workspace();
            const reader = await person(w.tenantId, w.slug, 'READER');
            const stranger = (await workspace()).editor;
            for (const ownerUserId of [reader.ctx.userId, stranger.userId, 'nobody']) {
                await expect(startCompanyPapers(w.owner, { ownerUserId, people: 3 })).rejects.toMatchObject({ details: { reason: 'COMPANY_PAPERS_OWNER_CANNOT_FINISH' } });
            }
            expect(await prisma.task.count({ where: { tenantId: w.tenantId } })).toBe(0);
        });
    });

    describe('rounds', () => {
        it('opens the next round when one is finished, due the paper’s own period from today', async () => {
            const w = await started();
            for (const paper of ['riskAssessment', 'applicantsData'] as const) {
                const first = (await paperOf(w.owner, paper)).open!;
                await setTaskStatus(w.editor, first.taskId, 'RESOLVED', 'Done');
                const after = await paperOf(w.owner, paper);
                const months = COMPANY_PAPERS.find((p) => p.key === paper)!.renewMonths;
                expect(after.open!.taskId).not.toBe(first.taskId);
                expect(after).toMatchObject({ open: { dueOn: monthsAfter(TODAY, months) }, owner: { userId: w.editor.userId }, last: { taskId: first.taskId, doneOn: TODAY } });
                // Closing what was resolved is bookkeeping, and opens nothing more.
                await setTaskStatus(w.editor, first.taskId, 'CLOSED', 'Done');
                expect((await paperOf(w.owner, paper)).rounds.map((r) => r.round)).toEqual([2, 1]);
            }
        });

        it('opens one round when two people finish at the same moment, or one says it does not apply', async () => {
            const w = await started();
            const first = (await paperOf(w.owner, 'processorDuties')).open!.taskId;
            const results = await Promise.allSettled([
                setTaskStatus(w.editor, first, 'RESOLVED', 'Done'),
                bulkSetTaskStatus(w.owner, [first], 'RESOLVED', 'Done'),
                setCompanyPaperStanding(w.editor, 'processorDuties', { standing: 'NOT_APPLICABLE', taskId: first, dueOn: monthsAfter(TODAY, 2), reason: 'None' }),
            ]);
            // Whoever came late is refused in words, never by a deadlock.
            for (const r of results) if (r.status === 'rejected') expect([400, 409]).toContain(r.reason.status);
            expect((await paperOf(w.owner, 'processorDuties')).rounds).toHaveLength(2);
        });

        it('opens no second round when an old one is reopened and finished again', async () => {
            const w = await started();
            const first = (await paperOf(w.owner, 'workRules')).open!.taskId;
            await setTaskStatus(w.editor, first, 'RESOLVED', 'Done');
            await setTaskStatus(w.editor, first, 'IN_PROGRESS');
            expect((await paperOf(w.owner, 'workRules')).open!.taskId).toBe(first);
            await setTaskStatus(w.editor, first, 'RESOLVED', 'Done again');
            expect((await paperOf(w.owner, 'workRules')).rounds).toHaveLength(2);
        });

        it('says when a cancelled or deleted paper has nothing open, and opens it again', async () => {
            const w = await started();
            const cancelled = (await paperOf(w.owner, 'privacyNotices')).open!.taskId;
            await setTaskStatus(w.editor, cancelled, 'CANCELED', 'By mistake');
            await deleteTask(w.owner, (await paperOf(w.owner, 'attendanceRules')).open!.taskId);
            const view = await getCompanyPapers(w.owner);
            expect(view.summary.notWatched).toBe(2);
            expect(view.papers.filter((p) => p.state === 'NO_TASK').map((p) => p.paper)).toEqual(['privacyNotices', 'attendanceRules']);

            const { opened } = await startCompanyPapers(w.owner, { ownerUserId: w.owner.userId, people: 12, papers: ['attendanceRules'] });
            expect(opened).toEqual(['attendanceRules']);
            // The deleted round keeps its number: the new one is the second.
            expect((await paperOf(w.owner, 'attendanceRules')).rounds.map((r) => r.round)).toEqual([2]);
        });

        it('counts a paper whose date was cleared as one nobody watches', async () => {
            const w = await started();
            await updateTask(w.editor, (await paperOf(w.owner, 'safetyOfficer')).open!.taskId, { dueAt: null });
            expect(await paperOf(w.owner, 'safetyOfficer')).toMatchObject({ state: 'NO_DATE' });
            expect((await getCompanyPapers(w.owner)).summary.notWatched).toBe(1);
        });

        it('leaves every other task of the workspace alone', async () => {
            const w = await started();
            const plain = await createTask(w.editor, { title: 'Call the landlord' });
            await setTaskStatus(w.editor, plain.id, 'RESOLVED', 'Called');
            expect(await prisma.task.count({ where: { tenantId: w.tenantId } })).toBe(COMPANY_PAPERS.length + 1);
            expect((await getTask(w.editor, plain.id)).companyPaper).toBeNull();
        });
    });

    describe('a paper that does not apply', () => {
        it('keeps its task, its reason and its day, through the next round too', async () => {
            const w = await started();
            const { taskId } = (await paperOf(w.owner, 'processorDuties')).open!;
            await setCompanyPaperStanding(w.editor, 'processorDuties', { standing: 'NOT_APPLICABLE', taskId, dueOn: monthsAfter(TODAY, 6), reason: 'No <b>customers</b> yet' });
            expect(await paperOf(w.owner, 'processorDuties')).toMatchObject({ state: 'NOT_APPLICABLE', reason: 'No customers yet', open: { taskId, dueOn: monthsAfter(TODAY, 6) } });
            await setTaskStatus(w.editor, taskId, 'RESOLVED', 'Still none');
            const next = await paperOf(w.owner, 'processorDuties');
            expect(next).toMatchObject({ standing: 'NOT_APPLICABLE', reason: 'No customers yet' });
            await setCompanyPaperStanding(w.editor, 'processorDuties', { standing: 'APPLIES', taskId: next.open!.taskId, dueOn: daysAfter(TODAY, 5) });
            expect(await paperOf(w.owner, 'processorDuties')).toMatchObject({ state: 'DUE_SOON', standing: 'APPLIES', reason: null });
        });

        it('refuses a day out of range, another paper’s task and a round that is over', async () => {
            const w = await started();
            const { taskId } = (await paperOf(w.owner, 'processorDuties')).open!;
            const not = { standing: 'NOT_APPLICABLE' as const, taskId, reason: 'None' };
            for (const dueOn of [TODAY, daysAfter(monthsAfter(TODAY, 24), 1)]) {
                await expect(setCompanyPaperStanding(w.editor, 'processorDuties', { ...not, dueOn })).rejects.toMatchObject({ details: { reason: 'COMPANY_PAPER_DAY_OUT_OF_RANGE' } });
            }
            const dueOn = monthsAfter(TODAY, 3);
            await expect(setCompanyPaperStanding(w.editor, 'workRules', { ...not, dueOn })).rejects.toMatchObject({ status: 409 });
            const other = await started();
            await expect(setCompanyPaperStanding(other.editor, 'processorDuties', { ...not, dueOn })).rejects.toMatchObject({ status: 404 });
            await setTaskStatus(w.editor, taskId, 'RESOLVED', 'Done');
            await expect(setCompanyPaperStanding(w.editor, 'processorDuties', { ...not, dueOn })).rejects.toMatchObject({ status: 409 });
        });
    });

    describe('somebody leaves', () => {
        it.each(['removed', 'deactivated'] as const)('their papers go to an owner at once when they are %s', async (how) => {
            const w = await started();
            const colleague = await person(w.tenantId, w.slug, 'EDITOR');
            const kept = (await paperOf(w.owner, 'beneficialOwners')).open!.taskId;
            await prisma.task.update({ where: { id: kept }, data: { assigneeUserId: colleague.ctx.userId } });
            const plain = await createTask(w.owner, { title: 'Not a paper', assigneeUserId: w.editor.userId });

            const end = how === 'removed' ? removeTenantMember : deactivateTenantMember;
            await end(w.owner, { membershipId: w.editorMembership });

            const view = await getCompanyPapers(w.owner);
            expect(view.summary.withoutOwner).toBe(0);
            for (const p of view.papers) expect(p.owner!.userId).toBe(p.paper === 'beneficialOwners' ? colleague.ctx.userId : w.owner.userId);
            expect((await prisma.task.findUniqueOrThrow({ where: { id: plain.id } })).assigneeUserId).toBe(w.editor.userId);
            expect((await bells(w, 'Company papers are now yours')).filter((b) => b.userId === w.owner.userId)).toHaveLength(1);
            const rows = await prisma.auditLog.findMany({ where: { tenantId: w.tenantId, action: 'TASK_ASSIGNED' }, select: { detailsJson: true } });
            expect(rows).toHaveLength(COMPANY_PAPERS.length - 1);
            expect(rows[0].detailsJson).toMatchObject({ event: 'company_paper_handed_over', because: 'MEMBER_LEFT', fromUserId: w.editor.userId, targetUserId: w.owner.userId });
        });

        it('the same when an organization ends the membership, in its own transaction', async () => {
            const w = await started();
            const orgCtx: OrgContext = {
                requestId: `org-${run}`, userId: w.owner.userId, organizationId: w.org.id, orgSlug: w.org.slug, orgRole: 'ORG_OWNER',
                permissions: getOrgPermissions('ORG_OWNER'), edition: 'COMPLIANCE',
            };
            await prisma.orgMembership.createMany({ data: [{ organizationId: w.org.id, userId: w.owner.userId, role: 'ORG_OWNER' }, { organizationId: w.org.id, userId: w.editor.userId, role: 'ORG_ADMIN' }] });
            await prisma.tenantMembership.update({ where: { id: w.editorMembership }, data: { role: 'ADMIN', provisionedByOrgId: w.org.id } });
            await removeOrgMember(orgCtx, { userId: w.editor.userId });
            expect(await prisma.tenantMembership.count({ where: { tenantId: w.tenantId, userId: w.editor.userId, status: 'ACTIVE' } })).toBe(0);
            for (const p of (await getCompanyPapers(w.owner)).papers) expect(p.owner!.userId).toBe(w.owner.userId);
        });

        it('a role that can no longer finish a task loses its papers on the next sweep', async () => {
            const w = await started();
            await prisma.tenantMembership.update({ where: { id: w.editorMembership }, data: { role: 'READER' } });
            expect(await paperOf(w.owner, 'workRules')).toMatchObject({ owner: { problem: 'CANNOT_FINISH' } });
            expect(await runCompanyPapersSweep(prisma, { tenantId: w.tenantId })).toMatchObject({ handedOver: COMPANY_PAPERS.length });
            expect((await getCompanyPapers(w.owner)).summary.withoutOwner).toBe(0);
        });

        it('shows one that reached nobody, and the daily sweep gives it an owner', async () => {
            const w = await started();
            // Ended without the product's own act, as a membership from before this existed.
            await prisma.tenantMembership.update({ where: { id: w.editorMembership }, data: { status: 'REMOVED' } });
            const open = (await paperOf(w.owner, 'workRules')).open!.taskId;
            await prisma.task.update({ where: { id: open }, data: { assigneeUserId: null } });
            expect((await getCompanyPapers(w.owner)).summary.withoutOwner).toBe(COMPANY_PAPERS.length);
            expect(await paperOf(w.owner, 'riskAssessment')).toMatchObject({ owner: { problem: 'LEFT' } });

            expect(await runCompanyPapersSweep(prisma, { tenantId: w.tenantId })).toMatchObject({ handedOver: COMPANY_PAPERS.length, failed: 0 });
            expect((await getCompanyPapers(w.owner)).summary.withoutOwner).toBe(0);
            expect(await runCompanyPapersSweep(prisma, { tenantId: w.tenantId })).toMatchObject({ handedOver: 0 });
        });
    });

    describe('a missed renewal', () => {
        it('is told to its owner and the workspace’s owners once a step, and not again', async () => {
            const w = await started();
            const reader = await person(w.tenantId, w.slug, 'READER');
            const taskId = await overdueBy(w.owner, 'riskAssessment', 1);
            expect(await runCompanyPapersSweep(prisma, { tenantId: w.tenantId })).toMatchObject({ overdue: 1, notified: 2 });
            const told = await bells(w, 'A company paper is overdue');
            expect(told.map((b) => b.userId).sort()).toEqual([w.owner.userId, w.editor.userId].sort());
            expect(told.map((b) => b.userId)).not.toContain(reader.ctx.userId);
            expect(told[0]).toMatchObject({ linkUrl: `/t/${w.slug}/tasks/${taskId}`, message: expect.stringContaining(`was due on ${daysAfter(TODAY, -1)}`) });

            expect(await runCompanyPapersSweep(prisma, { tenantId: w.tenantId })).toMatchObject({ overdue: 1, notified: 0 });
            const inAWeek = new Date(`${daysAfter(TODAY, 8)}T10:00:00Z`);
            expect(await runCompanyPapersSweep(prisma, { tenantId: w.tenantId, now: inAWeek })).toMatchObject({ notified: 2 });
        });

        it('tells the owners of papers nothing would ever say are late, again only when they change', async () => {
            const w = await started();
            await setTaskStatus(w.editor, (await paperOf(w.owner, 'privacyNotices')).open!.taskId, 'CANCELED', 'By mistake');
            await updateTask(w.editor, (await paperOf(w.owner, 'safetyOfficer')).open!.taskId, { dueAt: null });
            expect(await runCompanyPapersSweep(prisma, { tenantId: w.tenantId })).toMatchObject({ overdue: 0, notified: 1 });
            expect(await runCompanyPapersSweep(prisma, { tenantId: w.tenantId })).toMatchObject({ notified: 0 });
            expect(await bells(w, 'Company papers nothing reminds you of')).toEqual([
                { userId: w.owner.userId, message: 'This many company papers have no open task or no date: 2.', linkUrl: `/t/${w.slug}/company-papers` },
            ]);
            await deleteTask(w.owner, (await paperOf(w.owner, 'workRules')).open!.taskId);
            expect(await runCompanyPapersSweep(prisma, { tenantId: w.tenantId })).toMatchObject({ notified: 1 });
        });

        it('says nothing of a removed workspace', async () => {
            const w = await started();
            await overdueBy(w.owner, 'riskAssessment', 3);
            await prisma.tenant.update({ where: { id: w.tenantId }, data: { deletedAt: new Date() } });
            expect(await runCompanyPapersSweep(prisma, { tenantId: w.tenantId })).toMatchObject({ scanned: 0, notified: 0 });
        });
    });

    describe('evidence', () => {
        const link = (ctx: RequestContext, taskId: string, note: string) => linkTaskEvidence(ctx, taskId, { url: 'https://files.example/one', note });

        it('takes no sick note and no personal number, by any way in', async () => {
            const w = await started();
            const { taskId } = (await paperOf(w.owner, 'occupationalHealth')).open!;
            await expect(link(w.editor, taskId, `Преглед ${EGN}`)).rejects.toMatchObject({ details: { reason: 'COMPANY_PAPER_PERSONAL_NUMBER' } });
            await expect(link(w.editor, taskId, 'Болничен лист')).rejects.toMatchObject({ details: { reason: 'COMPANY_PAPER_MEDICAL' } });
            const good = await link(w.editor, taskId, 'Contract with the service');
            await expect(updateEvidence(w.editor, good.id, { title: `Contract ${EGN}` })).rejects.toMatchObject({ details: { reason: 'COMPANY_PAPER_PERSONAL_NUMBER' } });
            await updateEvidence(w.editor, good.id, { title: 'Contract 2027' });

            // The same words stay allowed on any other task, and cannot then be linked to a paper.
            const plain = await createTask(w.editor, { title: 'HR' });
            const sick = await link(w.editor, plain.id, 'Болничен лист');
            await expect(addTaskLink(w.editor, taskId, 'EVIDENCE', sick.id)).rejects.toMatchObject({ details: { reason: 'COMPANY_PAPER_MEDICAL' } });
            // A clean record linked to a paper stays clean: a later rename is asked the same.
            const linked = await link(w.editor, plain.id, 'Yearly summary');
            await addTaskLink(w.editor, taskId, 'EVIDENCE', linked.id);
            await expect(updateEvidence(w.editor, linked.id, { title: 'Болничен лист' })).rejects.toMatchObject({ details: { reason: 'COMPANY_PAPER_MEDICAL' } });
            await updateEvidence(w.editor, sick.id, { title: 'Болничен лист март' });
            await addTaskLink(w.editor, taskId, 'EVIDENCE', good.id);
            // Uploaded and linked is one piece of evidence.
            expect((await paperOf(w.owner, 'occupationalHealth')).rounds[0].evidence).toBe(2);
        });

        it('reads the name of an uploaded and of a replaced file, and keeps neither', async () => {
            const w = await started();
            const { taskId } = (await paperOf(w.owner, 'safetyInstruction')).open!;
            const file = (name: string) => new File([`log ${name} ${randomUUID()}`], name, { type: 'text/plain' });
            await expect(uploadEvidenceFile(w.editor, file(`${EGN}.txt`), { taskId })).rejects.toMatchObject({ details: { reason: 'COMPANY_PAPER_PERSONAL_NUMBER' } });
            await expect(uploadEvidenceFile(w.editor, file('log.txt'), { taskId, description: 'Болничен лист' })).rejects.toMatchObject({ details: { reason: 'COMPANY_PAPER_MEDICAL' } });
            expect(await prisma.fileRecord.count({ where: { tenantId: w.tenantId } })).toBe(0);
            const kept = await uploadEvidenceFile(w.editor, file('log page 4.txt'), { taskId });
            await expect(replaceEvidenceFile(w.editor, kept.id, file('болничен.txt'))).rejects.toMatchObject({ details: { reason: 'COMPANY_PAPER_MEDICAL' } });
            expect(await prisma.fileRecord.count({ where: { tenantId: w.tenantId } })).toBe(1);
        });

        it('asks nothing of a task that is no paper, and refuses a record by what it already says', async () => {
            const w = await started();
            const plain = await createTask(w.editor, { title: 'HR' });
            const sick = await link(w.editor, plain.id, 'Болничен лист');
            const { taskId } = (await paperOf(w.owner, 'workRules')).open!;
            await runInTenantContext(w.editor, async (db) => {
                await expect(assertPaperEvidenceNamesNobody(db, w.editor, plain.id, [EGN])).resolves.toBeUndefined();
                await expect(assertPaperEvidenceNamesNobody(db, w.editor, null, [EGN])).resolves.toBeUndefined();
                await expect(assertLinkedPaperEvidenceNamesNobody(db, w.editor, taskId, sick.id)).rejects.toMatchObject({ details: { reason: 'COMPANY_PAPER_MEDICAL' } });
            });
        });

        it('no refusal repeats the number', async () => {
            const w = await started();
            const { taskId } = (await paperOf(w.owner, 'occupationalHealth')).open!;
            const refusal = await link(w.editor, taskId, `Преглед ${EGN}`).catch((e: Error) => e);
            expect(JSON.stringify(refusal) + (refusal as Error).message).not.toContain(EGN);
            expect(await prisma.auditLog.count({ where: { tenantId: w.tenantId, details: { contains: EGN } } })).toBe(0);
        });
    });

    /** The failure case the plan names: "A finished task reads as legal proof". */
    it('a finished task never reads as proof: one done with nothing attached, one late, one whose owner left', async () => {
        const w = await started();
        const auditor = await person(w.tenantId, w.slug, 'AUDITOR');
        await setTaskStatus(w.editor, (await paperOf(w.owner, 'safetyInstruction')).open!.taskId, 'RESOLVED', 'Done');
        const late = await overdueBy(w.owner, 'riskAssessment', 40);
        await removeTenantMember(w.owner, { membershipId: w.editorMembership });

        const view = await getCompanyPapers(auditor.ctx);
        expect(view.review).toBe('NOT_REVIEWED');
        expect(view.summary).toMatchObject({ overdue: 1, doneWithoutEvidence: 1, withoutOwner: 0 });
        expect(view.papers.find((p) => p.paper === 'safetyInstruction')).toMatchObject({ last: { doneOn: TODAY, evidence: 0 } });
        expect(view.papers.find((p) => p.paper === 'riskAssessment')).toMatchObject({ state: 'OVERDUE', open: { taskId: late }, owner: { userId: w.owner.userId } });
        expect(view.can).toEqual({ start: false, change: false });

        // And what is handed to somebody outside says it on every line, late first.
        const { rows } = await exportCompanyPapers(auditor.ctx, 'en');
        expect(rows).toHaveLength(COMPANY_PAPERS.length + 1);
        expect(rows[1].slice(0, 4)).toEqual(['Workplace risk assessment', 'Workplace', 'Overdue', daysAfter(TODAY, -40)]);
        for (const row of rows.slice(1)) expect(row.at(-1)).toContain('does not prove that the law is met');
        expect(rows.flat().join(' ')).not.toMatch(/compliant|complies/i);

        // Somebody from outside the company has no way to this list at all.
        for (const role of ['EXTERNAL_AUDITOR', 'CLIENT'] as const) {
            await expect(getCompanyPapers(makeRequestContext(role, { tenantId: w.tenantId }))).rejects.toMatchObject({ status: 403 });
        }
    });

    describe('who may, and where', () => {
        it('a reader reads and changes nothing, and is not told a number they may not see', async () => {
            const w = await started();
            const reader = (await person(w.tenantId, w.slug, 'READER')).ctx;
            await setTaskStatus(w.editor, (await paperOf(w.owner, 'workRules')).open!.taskId, 'RESOLVED', 'Done');
            await expect(startCompanyPapers(reader, { ownerUserId: w.owner.userId, people: 3 })).rejects.toMatchObject({ status: 403 });
            await expect(archiveCompanyPapers(reader)).rejects.toMatchObject({ status: 403 });
            const open = (await paperOf(w.owner, 'workRules')).open!.taskId;
            await expect(setCompanyPaperStanding(reader, 'workRules', { standing: 'APPLIES', taskId: open, dueOn: monthsAfter(TODAY, 1) })).rejects.toMatchObject({ status: 403 });

            const blind = { ...reader, appPermissions: { ...reader.appPermissions, evidence: { ...reader.appPermissions.evidence, view: false } } };
            const view = await getCompanyPapers(blind);
            expect(view.summary.doneWithoutEvidence).toBeNull();
            expect(view.papers.find((p) => p.paper === 'workRules')!.last!.evidence).toBeNull();
            const noTasks = { ...reader, appPermissions: { ...reader.appPermissions, tasks: { ...reader.appPermissions.tasks, view: false } } };
            await expect(getCompanyPapers(noTasks)).rejects.toMatchObject({ status: 403 });
        });

        it('reads the same with CRM and ERP off, and with each on', async () => {
            const w = await started();
            const off = await getCompanyPapers(w.owner);
            for (const heldModules of [[], ['CRM'], ['ERP'], ['CRM', 'ERP']] as const) {
                expect(await getCompanyPapers({ ...w.owner, heldModules })).toEqual(off);
            }
        });

        it('is refused, and left alone, in an organization that holds no compliance records', async () => {
            const w = await workspace({ policy: 'EXPLICIT' });
            await expect(getCompanyPapers(w.owner)).rejects.toMatchObject({ details: { reason: 'COMPLIANCE_NOT_IN_WORKSPACE' } });
            await expect(startCompanyPapers(w.owner, { ownerUserId: w.owner.userId, people: 3 })).rejects.toMatchObject({ details: { reason: 'COMPLIANCE_NOT_IN_WORKSPACE' } });
            expect(await prisma.task.count({ where: { tenantId: w.tenantId } })).toBe(0);
        });

        it('shows one workspace nothing of another', async () => {
            await started();
            const other = await workspace();
            expect((await getCompanyPapers(other.owner)).papers.every((p) => p.rounds.length === 0)).toBe(true);
        });
    });

    it('is archived in one act: what was finished and every piece of evidence stay, and it can be set up again', async () => {
        const w = await started();
        const done = (await paperOf(w.owner, 'riskAssessment')).open!.taskId;
        await linkTaskEvidence(w.editor, done, { url: 'https://files.example/two', note: 'Assessment' });
        await setTaskStatus(w.editor, done, 'RESOLVED', 'Done');
        expect(await archiveCompanyPapers(w.editor)).toEqual({ cancelled: COMPANY_PAPERS.length });
        expect(await archiveCompanyPapers(w.editor)).toEqual({ cancelled: 0 });

        const view = await getCompanyPapers(w.owner);
        expect(view).toMatchObject({ running: false, known: true, summary: { notWatched: 0 } });
        expect(view.papers.find((p) => p.paper === 'riskAssessment')).toMatchObject({ last: { taskId: done, evidence: 1 } });
        expect(await runCompanyPapersSweep(prisma, { tenantId: w.tenantId })).toMatchObject({ scanned: 0 });
        expect((await startCompanyPapers(w.owner, { ownerUserId: w.owner.userId, people: 12 })).opened).toHaveLength(COMPANY_PAPERS.length);

        // Finished by a colleague while it comes down, it still comes down whole.
        const now = (await paperOf(w.owner, 'workRules')).open!.taskId;
        await Promise.allSettled([setTaskStatus(w.editor, now, 'RESOLVED', 'Done'), archiveCompanyPapers(w.owner)]);
        if ((await getCompanyPapers(w.owner)).running) await archiveCompanyPapers(w.owner);
        expect((await getCompanyPapers(w.owner)).running).toBe(false);
        expect((await paperOf(w.owner, 'riskAssessment')).rounds.map((r) => r.round)).toEqual([3, 2, 1]);
    });
});
