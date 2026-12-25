/**
 * An earlier review round is never rewritten (Islestone module A13a): a
 * model-based sequence test against a real database.
 *
 * `pm-review-record.test.ts` pins one history byte for byte after two more
 * rounds and refuses every raw write to an ended round as `app_user`. What it
 * cannot show is that NO sequence of the product's own writes rewrites an
 * ended round. Here fast-check draws sequences of commands, each a real
 * usecase as a real person: edit the steps, send, respond (and change a
 * response while the step is open), return, skip, add a reviewer, withdraw,
 * remove a member, make a pending reviewer the assignee, close the item and
 * reopen it, delete it and restore it, and rotate the workspace's DEK with its
 * sweep. After every command, every row of every ended round of the item is
 * compared with the snapshot taken when that round was first seen ended:
 * equal column for column, `responseText` as its decrypted text (the sweep
 * re-wraps the ciphertext, the one change the triggers admit), and no ended
 * round ever disappears.
 *
 * The same sequences prove what the lists read of a review (A41d): after every
 * command, the item's mark (`ReviewRepository.glanceOf`) says what its rounds
 * read whole say, and `itemIdsAsking` finds the item for exactly the people
 * the filter "reviewer" finds it for.
 *
 * A command a person could be refused (a typed 4xx) is a no-op for the
 * sequence; anything else, a trigger refusing the product's own write
 * included, fails the property. Islestone's
 * `tests/integration/review-rounds-history.test.ts` (its ADR 0009), same
 * licensor.
 */
import type { PrismaClient, Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import fc from 'fast-check';

// The DEK rotation enqueues its sweep; the test runs the sweep itself.
jest.mock('@/app-layer/jobs/queue', () => ({
    ...jest.requireActual('@/app-layer/jobs/queue'),
    enqueue: async () => ({ id: 'review-history-job' }),
    getQueue: () => ({ getJob: async () => null }),
}));

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { elapseDekHold } from '../helpers/dek-rotation';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';
import { runTenantDekRotation } from '@/app-layer/jobs/tenant-dek-rotation';
import { reviewSummaryOf } from '@/app-layer/domain/pm/review-steps';
import { ReviewRepository } from '@/app-layer/repositories/pm/ReviewRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import { createProject } from '@/app-layer/usecases/pm/project';
import { createRecipientList } from '@/app-layer/usecases/pm/recipient-list';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { assignWorkItem, createWorkItem, deleteWorkItem, restoreWorkItem, setWorkItemState } from '@/app-layer/usecases/pm/work-item';
import {
    addReviewStepReviewer,
    respondToReviewStep,
    sendWorkItemReview,
    setWorkItemReviewSteps,
    skipReviewStep,
    withdrawWorkItemReview,
} from '@/app-layer/usecases/pm/work-item-review';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { listWorkflowStates } from '@/app-layer/usecases/pm/workflow-state';
import { removeTenantMember } from '@/app-layer/usecases/tenant-admin';
import { verifyAuditChain } from '@/lib/audit';
import { AppError } from '@/lib/errors/types';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { runInPmContext } from '@/lib/pm/db-context';
import { hashForLookup } from '@/lib/security/encryption';
import { createTenantWithDek, rotateTenantDek } from '@/lib/security/tenant-key-manager';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-rhist-${SUITE}`;
let orgId = '';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;
const REVIEWERS = ['R1', 'R2', 'R3', 'R4'] as const;
type Reviewer = (typeof REVIEWERS)[number];
const ENDED = new Set(['COMPLETED', 'RETURNED', 'WITHDRAWN']);

interface Model {
    item: string;
    /** One DEK rotation per sequence: a second is refused until the sweep clears the first. */
    rotated: boolean;
}

describeFn('an earlier round is never rewritten, whatever the sequence', () => {
    let projectId = '';
    let typeId = '';
    let listId = '';
    const states: Record<'STARTED' | 'DONE' | 'CANCELLED', string> = { STARTED: '', DONE: '', CANCELLED: '' };
    const users: Record<'OWNER' | 'ANN' | Reviewer, string> = { OWNER: '', ANN: '', R1: '', R2: '', R3: '', R4: '' };
    const as = (who: keyof typeof users): RequestContext => {
        const role: Role = who === 'OWNER' ? 'OWNER' : 'EDITOR';
        const moduleRoles = { PM: who === 'OWNER' ? 'OWNER' : 'MEMBER' };
        return makeRequestContext(role, {
            tenantId: A,
            tenantSlug: A,
            userId: users[who],
            heldModules: ['PM'],
            moduleRoles,
            appPermissions: withModuleRoles(getPermissionsForRole(role), moduleRoles as never),
        });
    };

    beforeAll(async () => {
        orgId = (await prisma.organization.create({ data: { name: `${A}-org`, slug: `${A}-org` } })).id;
        await createTenantWithDek({ id: A, name: A, slug: A, organization: { connect: { id: orgId } } });
        process.env.MODULE_PREVIEW_PM_TENANTS = A;
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const who of Object.keys(users) as (keyof typeof users)[]) {
            const email = `pm-rhist-${who.toLowerCase()}-${SUITE}@example.com`;
            users[who] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: who } })).id;
            await prisma.tenantMembership.create({ data: { tenantId: A, userId: users[who], role: who === 'OWNER' ? 'OWNER' : 'EDITOR' } });
        }
        const owner = as('OWNER');
        const team = await createTeam(owner, { name: 'History' });
        const live = await listWorkflowStates(owner, team.id);
        for (const cat of Object.keys(states) as (keyof typeof states)[]) states[cat] = live.find((s) => s.category === cat)!.id;
        projectId = (await createProject(owner, { teamId: team.id, name: 'History', keyPrefix: 'HIS' })).id;
        typeId = (await listWorkItemTypes(owner))[0]!.id;
        listId = (await createRecipientList(owner, null, { name: 'History reviewers', userIds: [users.R3, users.R4] })).id;
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        await deleteAuditRowsForTenants(prisma, [A]);
        await prisma.tenant.updateMany({ where: { id: A }, data: { deletedAt: new Date() } });
        await prisma.workItem.updateMany({ where: { tenantId: A }, data: { assigneeId: null, waitingOnUserId: null } });
        await prisma.notification.deleteMany({ where: { tenantId: A } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: A } });
        await prisma.tenantModuleRole.deleteMany({ where: { tenantId: A } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: A } });
        await prisma.tenant.deleteMany({ where: { id: A } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, Object.values(users));
        await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
        await prisma.$disconnect();
    });

    /** Run a person's write; a typed refusal (4xx) is a no-op for the sequence, anything else fails it. */
    async function attempt(write: () => Promise<unknown>): Promise<void> {
        try {
            await write();
        } catch (err) {
            if (err instanceof AppError && err.status >= 400 && err.status < 500) return;
            throw err;
        }
    }

    async function live(item: string) {
        const rows = await prisma.workItemReviewRound.findMany({ where: { workItemId: item, status: { in: ['PLANNED', 'OPEN'] } }, select: { id: true, status: true } });
        const open = rows.find((r) => r.status === 'OPEN');
        const step = open ? await prisma.workItemReviewStep.findFirst({ where: { roundId: open.id, status: { in: ['OPEN', 'PENDING'] } }, orderBy: { position: 'asc' } }) : null;
        return { planned: rows.some((r) => r.status === 'PLANNED'), open, step };
    }

    /** Every row of one round: raw (ciphertext dropped) and the response texts as the app decrypts them. */
    async function roundRows(roundId: string) {
        const raw = {
            round: await prisma.workItemReviewRound.findUniqueOrThrow({ where: { id: roundId } }),
            steps: await prisma.workItemReviewStep.findMany({ where: { roundId }, orderBy: { position: 'asc' } }),
            lists: await prisma.workItemReviewStepList.findMany({ where: { step: { roundId } }, orderBy: [{ stepId: 'asc' }, { recipientListId: 'asc' }] }),
            reviewers: (await prisma.workItemReviewer.findMany({ where: { roundId }, orderBy: { id: 'asc' } })).map(({ responseText, ...rest }) => ({ ...rest, hasText: responseText !== null })),
        };
        const texts = await runInPmContext(as('OWNER'), (db) => db.workItemReviewer.findMany({ where: { roundId }, orderBy: { id: 'asc' }, select: { id: true, responseText: true } }));
        return { raw, texts };
    }

    /** The invariant, after every command: each ended round is what it was when it ended. */
    async function checkHistory(item: string, ended: Map<string, unknown>): Promise<void> {
        const rounds = await prisma.workItemReviewRound.findMany({ where: { workItemId: item }, select: { id: true, status: true } });
        const present = new Set(rounds.map((r) => r.id));
        for (const id of ended.keys()) expect({ endedRound: id, present: present.has(id) }).toEqual({ endedRound: id, present: true });
        for (const r of rounds.filter((x) => ENDED.has(x.status))) {
            const now = await roundRows(r.id);
            if (!ended.has(r.id)) ended.set(r.id, now);
            else expect(now).toEqual(ended.get(r.id));
        }
    }

    /** The marks the lists' read answered, by state (`none` for an item without a review). */
    const marks = new Set<string>();

    /** The lists' two review reads (A41d) against the rows read whole. */
    async function checkGlance(item: string): Promise<void> {
        const rounds = await prisma.workItemReviewRound.findMany({
            where: { workItemId: item },
            orderBy: { number: 'desc' },
            select: { number: true, status: true, steps: { orderBy: { position: 'asc' }, select: { status: true, name: true, dueOn: true, reviewers: { where: { outcome: null, withdrawnAt: null }, select: { userId: true } } } } },
        });
        const day = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;
        const open = (r: (typeof rounds)[number]) => r.steps.filter((s) => s.status === 'OPEN');
        const whole = reviewSummaryOf(rounds.map((r) => ({ number: r.number, status: r.status, stepCount: r.steps.length, steps: open(r).map((s) => ({ name: s.name, dueOn: day(s.dueOn), pendingCount: s.reviewers.length })) })));
        const everyone = Object.values(users);
        const asked = everyone.filter((u) => rounds.some((r) => open(r).some((s) => s.reviewers.some((v) => v.userId === u))));
        await runInPmContext(as('OWNER'), async (db) => {
            const c = as('OWNER');
            const glance = (await ReviewRepository.glanceOf(db, c, [item, 'no-such-item'])).get(item) ?? [];
            const mark = reviewSummaryOf(glance.map((r) => ({ ...r, steps: r.steps.map((s) => ({ ...s, dueOn: day(s.dueOn) })) })));
            expect(mark).toEqual(whole);
            marks.add(mark?.state ?? 'none');
            const found = await Promise.all(everyone.map(async (u) => ((await ReviewRepository.itemIdsAsking(db, c, [u])) ?? []).includes(item)));
            expect(everyone.filter((_, i) => found[i])).toEqual(asked);
            // The filter the lists keep past the bound finds the same items.
            const filtered = WorkItemRepository._buildWhere(c, { kind: 'ALL' }, { reviewerId: everyone.join(',') });
            expect((await db.workItem.count({ where: { AND: [filtered, { id: item }] } })) === 1).toBe(asked.length > 0 && (await db.workItem.count({ where: { id: item, deletedAt: null } })) === 1);
        });
    }

    /** The commands, each a real usecase as a real person. */
    const C = {
        edit: (a: Reviewer, useList: boolean) =>
            cmd(`edit steps naming ${a}${useList ? ' and a list' : ''}`, (m) =>
                attempt(async () => {
                    const planned = await prisma.workItemReviewRound.findFirst({ where: { workItemId: m.item, status: { in: ['PLANNED', 'OPEN'] } }, select: { version: true } });
                    return setWorkItemReviewSteps(
                        as('OWNER'),
                        m.item,
                        {
                            steps: [
                                { name: 'First', mode: 'ALL', dueInWorkingDays: 2, memberIds: [users[a]], recipientListIds: [] },
                                { name: 'Second', mode: 'ANY', dueInWorkingDays: 3, memberIds: useList ? [] : [users[a === 'R1' ? 'R2' : 'R1'], users.R3], recipientListIds: useList ? [listId] : [] },
                            ],
                        },
                        planned?.version,
                    );
                }),
            ),
        send: (a: Reviewer) =>
            cmd(`send (planning one step naming ${a} first if nothing is planned)`, async (m) => {
                const { planned, open } = await live(m.item);
                if (!planned && !open) await attempt(() => setWorkItemReviewSteps(as('OWNER'), m.item, { steps: [{ name: 'Only', mode: 'ALL', dueInWorkingDays: 1, memberIds: [users[a]], recipientListIds: [listId] }] }));
                await attempt(() => sendWorkItemReview(as('OWNER'), m.item));
            }),
        respond: (k: number, outcome: 'SIGNED_OFF' | 'RETURNED', text: string) =>
            cmd(`the open step's reviewer #${k} responds ${outcome} (again, if they already have)`, async (m) => {
                const { step } = await live(m.item);
                if (!step) return;
                const asked = await prisma.workItemReviewer.findMany({ where: { stepId: step.id, withdrawnAt: null }, orderBy: { id: 'asc' }, select: { userId: true } });
                const who = (Object.keys(users) as (keyof typeof users)[]).find((u) => users[u] === asked[k % Math.max(asked.length, 1)]?.userId);
                if (who) await attempt(() => respondToReviewStep(as(who), m.item, step.id, { outcome, text: `${outcome} ${text}` }));
            }),
        skip: () =>
            cmd('skip the open step', async (m) => {
                const { step } = await live(m.item);
                if (step) await attempt(() => skipReviewStep(as('OWNER'), m.item, step.id));
            }),
        add: (r: Reviewer) =>
            cmd(`add ${r} to the open step`, async (m) => {
                const { step } = await live(m.item);
                if (step) await attempt(() => addReviewStepReviewer(as('OWNER'), m.item, step.id, { userId: users[r] }));
            }),
        withdraw: () => cmd('withdraw the round', (m) => attempt(() => withdrawWorkItemReview(as('OWNER'), m.item))),
        remove: (r: Reviewer) =>
            cmd(`remove ${r} from the workspace, then let them rejoin`, async () => {
                const membership = await prisma.tenantMembership.findUniqueOrThrow({ where: { tenantId_userId: { tenantId: A, userId: users[r] } } });
                await attempt(() => removeTenantMember(as('OWNER'), { membershipId: membership.id }));
                await prisma.tenantMembership.upsert({ where: { tenantId_userId: { tenantId: A, userId: users[r] } }, create: { tenantId: A, userId: users[r], role: 'EDITOR' }, update: {} });
            }),
        assign: (r: Reviewer) => cmd(`make ${r} the assignee`, (m) => attempt(() => assignWorkItem(as('OWNER'), m.item, { assigneeId: users[r] }))),
        giveBack: () => cmd('give the item back to Ann', (m) => attempt(() => assignWorkItem(as('OWNER'), m.item, { assigneeId: users.ANN }))),
        close: (cat: 'DONE' | 'CANCELLED') => cmd(`close the item (${cat})`, (m) => attempt(() => setWorkItemState(as('OWNER'), m.item, { stateId: states[cat] }))),
        reopen: () => cmd('reopen the item', (m) => attempt(() => setWorkItemState(as('OWNER'), m.item, { stateId: states.STARTED }))),
        deleteRestore: () =>
            cmd('delete the item and restore it', async (m) => {
                await attempt(() => deleteWorkItem(as('OWNER'), m.item));
                await attempt(() => restoreWorkItem(as('OWNER'), m.item));
            }),
        rotate: () =>
            cmd(
                "rotate the workspace's DEK and run its sweep",
                async (m) => {
                    await rotateTenantDek({ tenantId: A, initiatedByUserId: users.OWNER });
                    await elapseDekHold(prisma, A);
                    const swept = await runTenantDekRotation({ tenantId: A, initiatedByUserId: users.OWNER });
                    expect(swept.previousEncryptedDekCleared).toBe(true);
                    m.rotated = true;
                },
                (m) => !m.rotated,
            ),
    };

    const reviewer = fc.constantFrom(...REVIEWERS);
    const outcome = fc.constantFrom('SIGNED_OFF', 'SIGNED_OFF', 'RETURNED') as fc.Arbitrary<'SIGNED_OFF' | 'RETURNED'>;
    const commands = [
        fc.tuple(reviewer, fc.boolean()).map(([a, useList]) => C.edit(a, useList)),
        reviewer.map(C.send),
        fc.tuple(fc.nat(7), outcome, fc.string({ minLength: 1, maxLength: 20 })).map(([k, o, text]) => C.respond(k, o, text)),
        fc.constant(C.skip()),
        reviewer.map(C.add),
        fc.constant(C.withdraw()),
        reviewer.map(C.remove),
        reviewer.map(C.assign),
        fc.constant(C.giveBack()),
        fc.constantFrom('DONE', 'CANCELLED').map((cat) => C.close(cat as 'DONE' | 'CANCELLED')),
        fc.constant(C.reopen()),
        fc.constant(C.deleteRestore()),
        fc.constant(C.rotate()),
    ];

    /** A command: its write, then the history check. */
    function cmd(label: string, write: (m: Model) => Promise<void>, applies: (m: Model) => boolean = () => true): fc.AsyncCommand<Model, Map<string, unknown>> {
        return {
            check: applies,
            run: async (m, ended) => {
                await write(m);
                await checkHistory(m.item, ended);
                await checkGlance(m.item);
            },
            toString: () => label,
        };
    }

    async function freshRun(cmds: Iterable<fc.AsyncCommand<Model, Map<string, unknown>>>): Promise<Map<string, unknown>> {
        const item = await createWorkItem(as('OWNER'), { projectId, typeId, title: `history ${Math.random()}`, assigneeId: users.ANN, stateId: states.STARTED });
        const ended = new Map<string, unknown>();
        await fc.asyncModelRun(() => ({ model: { item: item.id, rotated: false }, real: ended }), cmds);
        return ended;
    }

    it('a scripted sequence ends rounds of every kind, rotates the key and keeps each as it ended (the property is not vacuous)', async () => {
        const ended = await freshRun([
            C.edit('R1', false),
            C.send('R1'),
            C.respond(0, 'RETURNED', 'not yet'),
            C.send('R1'),
            C.respond(0, 'SIGNED_OFF', 'fine'),
            C.respond(0, 'SIGNED_OFF', 'fine too'),
            C.send('R3'),
            C.respond(0, 'SIGNED_OFF', 'first thoughts'),
            C.withdraw(),
            C.rotate(),
            C.remove('R1'),
            C.send('R4'),
            C.assign('R4'),
            C.close('DONE'),
            C.reopen(),
            C.deleteRestore(),
            C.giveBack(),
            C.send('R2'),
            C.skip(),
        ]);
        const statuses = await prisma.workItemReviewRound.findMany({ where: { id: { in: [...ended.keys()] } }, select: { status: true } });
        expect(new Set(statuses.map((r) => r.status))).toEqual(new Set(['RETURNED', 'COMPLETED', 'WITHDRAWN']));
        // Every state a mark can say was compared.
        expect([...marks].sort()).toEqual(['open', 'planned', 'returned', 'signedOff', 'withdrawn']);
        const texts = await prisma.workItemReviewer.count({ where: { roundId: { in: [...ended.keys()] }, responseText: { not: null } } });
        expect(texts).toBeGreaterThanOrEqual(3);
    });

    // Random sequences: each test is a few, so each stays inside the integration project's 30 s per test.
    it.each([1, 2, 3, 4])('random sequence batch %i: every ended round stays as it ended', async () => {
        await fc.assert(
            fc.asyncProperty(fc.commands(commands, { maxCommands: 18, size: 'max' }), async (cmds) => {
                await freshRun(cmds);
            }),
            { numRuns: 3 },
        );
    });

    it('the audit chain verifies', async () => {
        expect((await verifyAuditChain(A)).valid).toBe(true);
    });
});
