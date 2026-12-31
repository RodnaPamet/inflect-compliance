/**
 * A POOR SKILL IS COUNTED AND BRAKED (Islestone module, plan of phase 9, H7), on a real
 * database with row-level security live.
 *
 *   1. THE COUNT: proposed, approved, edited, refused and waiting, for each skill and
 *      workspace. What ran out of time, what nobody could have approved any more, what an
 *      agent made by itself, what the guard held back and what nobody was shown is no
 *      refusal, and a workspace's rows are its own.
 *   2. THE BRAKE: at 20 decided and more than half refused, not one before; once, by two
 *      passes at the same time; with one notice to each Owner and Admin and one audit row;
 *      in that workspace alone; and one workspace that fails stops no other.
 *   3. THE LIFT: by a person who manages the workspace, once. The count begins afresh, so
 *      the next day's pass leaves the skill alone until people refuse it again.
 *   4. A FAILED READ opens and closes nothing: whoever asked gets the failure.
 *
 * What a pause closes is held where each door is tested: `module-skills.test.ts` (tool
 * list, call, `/api/mcp`, a run's start) and `module-answers.test.ts` (a question).
 */
import { randomUUID } from 'node:crypto';

import { Prisma, type AiHumanOutcome, type PrismaClient, type Role, type SuggestionItemStatus } from '@prisma/client';
import { NextRequest } from 'next/server';

import * as usageRoute from '@/app/api/t/[tenantSlug]/admin/module-agent-usage/route';
import type { RequestContext } from '@/app-layer/types';
import { readModuleAgentUsage } from '@/app-layer/usecases/module-agent-usage';
import { liftModuleSkillPause, pausePoorModuleSkills, readModuleSkills } from '@/app-layer/usecases/module-skill-brake';
import { isModuleSkillPaused, isPoorSkill, MODULE_SKILL_BRAKE, pausedProposeTools } from '@/lib/agentic/module-skill-brake';
import { runInTenantContext } from '@/lib/db-context';
import type { GrantedModuleId } from '@/lib/modules/gate';
import appPrisma from '@/lib/prisma';
import { hashForLookup } from '@/lib/security/encryption';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';

// Only the session is made up.
const getTenantCtxMock = jest.fn();
jest.mock('@/app-layer/context', () => ({ getTenantCtx: (params: unknown, req: unknown) => getTenantCtxMock(params, req) }));

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(180_000);

const SUITE = randomUUID().slice(0, 8);
const A = `skb-a-${SUITE}`;
const B = `skb-b-${SUITE}`;
const TENANTS = [A, B];
const DAY = 86_400_000;
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

describe('the rule', () => {
    it('asks for enough decisions, and for more than half of them refused', () => {
        expect(MODULE_SKILL_BRAKE).toEqual({ windowDays: 30, leastDecided: 20, refusedShare: 0.5 });
        expect(isPoorSkill({ decided: 19, refused: 19 })).toBe(false);
        expect(isPoorSkill({ decided: 20, refused: 10 })).toBe(false);
        expect(isPoorSkill({ decided: 20, refused: 11 })).toBe(true);
        expect(isPoorSkill({ decided: 0, refused: 0 })).toBe(false);
    });
});

describeFn('a poor skill of a module', () => {
    const prisma: PrismaClient = prismaTestClient();
    const users: Record<string, string> = {};
    let orgId = '';
    let agentId = '';

    const as = (key: string, role: Role, tenantId = A, over: Partial<RequestContext> = {}): RequestContext =>
        makeRequestContext(role, { tenantId, tenantSlug: tenantId, userId: users[key], heldModules: ['PM'], ...over });
    const olive = () => as('olive', 'OWNER');
    const adam = () => as('adam', 'ADMIN');

    const propose = (tenantId: string, moduleAction: string, status: SuggestionItemStatus, n: number, over: Partial<Prisma.AgentProposalCreateManyInput> = {}) =>
        prisma.agentProposal.createMany({
            data: Array.from({ length: n }, () => ({ tenantId, kind: 'MODULE' as const, sourceModule: 'PM' as const, moduleAction, status, payloadJson: '{}', ...(status === 'REJECTED' ? { overtaken: false } : {}), ...over })),
        });
    const answer = (tenantId: string, question: string, humanOutcome: AiHumanOutcome, n: number, createdAt = new Date()) =>
        prisma.aiDecisionLog.createMany({
            data: Array.from({ length: n }, () => ({ tenantId, feature: `module-answer:${question}`, provider: 'anthropic', inputDigest: 'sha256:x', humanOutcome, createdAt })),
        });
    const skill = async (name: string, tenantId = A, now = new Date()) => {
        const { module: _m, kind: _k, skill: _s, paused, ...counts } = (await runInTenantContext(as('olive', 'OWNER', tenantId), (db) => readModuleSkills(db, tenantId, ['PM'], now))).find((s) => s.skill === name)!;
        return { ...counts, paused: paused !== null };
    };
    const pauses = (tenantId = A) => prisma.moduleSkillPause.findMany({ where: { tenantId }, orderBy: { pausedAt: 'asc' } });
    const audited = (action: string, tenantId = A) => prisma.auditLog.findMany({ where: { tenantId, action }, orderBy: { createdAt: 'asc' } });
    const reasonOf = (p: Promise<unknown>) => p.then(() => 'no refusal', (e: { details?: { reason?: string }; message: string }) => e.details?.reason ?? e.message);
    const daysAgo = (n: number) => new Date(Date.now() - n * DAY);

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = TENANTS.join(',');
        orgId = (await prisma.organization.create({ data: { name: `skb-${SUITE}`, slug: `skb-${SUITE}` } })).id;
        await prisma.tenant.createMany({ data: TENANTS.map((id) => ({ id, name: id, slug: id, organizationId: orgId })) });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const [key, tenantId, role, status] of [
            ['olive', A, 'OWNER', 'ACTIVE'], ['adam', A, 'ADMIN', 'ACTIVE'], ['eli', A, 'EDITOR', 'ACTIVE'], ['gone', A, 'ADMIN', 'DEACTIVATED'], ['bea', B, 'OWNER', 'ACTIVE'],
        ] as const) {
            const email = `skb-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } })).id;
            await prisma.tenantMembership.create({ data: { tenantId, userId: users[key]!, role, status } });
        }
        const aiSystem = await prisma.aiSystem.create({ data: { tenantId: A, name: `Host ${SUITE}`, ownerUserId: users.olive! } });
        agentId = (await prisma.registeredAgent.create({
            data: { tenantId: A, aiSystemId: aiSystem.id, name: `Helper ${SUITE}`, autonomyLevel: 2, dataAccessScope: 'READ_TENANT_DATA', reversibility: 'REVERSIBLE', provenance: 'FIRST_PARTY', ownerUserId: users.olive! },
        })).id;
    });

    beforeEach(async () => {
        for (const table of [prisma.agentProposal, prisma.aiDecisionLog, prisma.moduleSkillPause, prisma.notification] as unknown as Array<{ deleteMany(a: object): Promise<unknown> }>) {
            await table.deleteMany({ where: { tenantId: { in: TENANTS } } });
        }
        await deleteAuditRowsForTenants(prisma, TENANTS);
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        const mine = { where: { tenantId: { in: TENANTS } } };
        await prisma.agentProposal.deleteMany(mine);
        await prisma.aiDecisionLog.deleteMany(mine);
        await prisma.moduleSkillPause.deleteMany(mine);
        await prisma.notification.deleteMany(mine);
        await deleteAuditRowsForTenants(prisma, TENANTS);
        await prisma.registeredAgent.deleteMany(mine);
        await prisma.aiSystem.deleteMany(mine);
        await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
        await prisma.tenantMembership.deleteMany(mine);
        await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, Object.values(users));
        await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
        await prisma.$disconnect();
    });

    describe('the count', () => {
        it('of a proposing action: what people decided, and nothing that they did not', async () => {
            await propose(A, 'comment', 'ACCEPTED', 4);
            await propose(A, 'comment', 'REJECTED', 3);
            await propose(A, 'comment', 'PENDING', 2, { expiresAt: new Date(Date.now() + DAY) });
            await propose(A, 'comment', 'PENDING', 1);
            // Proposed, and nobody's word on it: out of time, by the sweep or before it, overtaken, and refused by a release that did not ask.
            await propose(A, 'comment', 'EXPIRED', 5);
            await propose(A, 'comment', 'PENDING', 1, { expiresAt: new Date(Date.now() - 1000) });
            await propose(A, 'comment', 'REJECTED', 6, { overtaken: true });
            await propose(A, 'comment', 'REJECTED', 10, { overtaken: null });
            // Not a proposal that a person was asked about at all, or too long ago, or another skill's, or a neighbour's.
            await propose(A, 'comment', 'QUARANTINED', 7);
            await propose(A, 'comment', 'AUTOMATIC', 8, { agentId, automaticForUserId: users.eli, guardVerdict: 'CLEAN', requiredApprovals: 1 });
            await propose(A, 'comment', 'REJECTED', 9, { createdAt: daysAgo(31) });
            await propose(A, 'plan', 'REJECTED', 1);
            await propose(B, 'comment', 'ACCEPTED', 1);

            expect(await skill('comment')).toEqual({ proposed: 32, approved: 4, edited: 0, refused: 3, waiting: 3, paused: false });
            expect(await skill('plan')).toMatchObject({ proposed: 1, refused: 1 });
            expect(await skill('assignment')).toEqual({ proposed: 0, approved: 0, edited: 0, refused: 0, waiting: 0, paused: false });
            expect(await skill('comment', B)).toMatchObject({ proposed: 1, approved: 1, refused: 0 });
        });

        it('of a question: an answer used with edits is one of its own, and one that nobody was shown is none', async () => {
            await answer(A, 'pm-status-report', 'ACCEPTED', 1);
            await answer(A, 'pm-status-report', 'EDITED', 2);
            await answer(A, 'pm-status-report', 'REJECTED', 3);
            await answer(A, 'pm-status-report', 'PENDING', 4);
            await answer(A, 'pm-status-report', 'AUTONOMOUS', 5);
            await answer(A, 'pm-status-report', 'REJECTED', 6, daysAgo(31));
            await answer(A, 'pm-of-another-release', 'REJECTED', 7);
            await answer(B, 'pm-status-report', 'REJECTED', 8);
            expect(await skill('pm-status-report')).toEqual({ proposed: 10, approved: 1, edited: 2, refused: 3, waiting: 4, paused: false });
            expect(await skill('pm-status-report', B)).toMatchObject({ proposed: 8, refused: 8 });
        });
    });

    describe('the brake', () => {
        it('pauses at the threshold and not one before it, and leaves the workspace beside it alone', async () => {
            await propose(A, 'comment', 'ACCEPTED', 9);
            await propose(A, 'comment', 'REJECTED', 10);
            await propose(A, 'plan', 'ACCEPTED', 10);
            await propose(A, 'plan', 'REJECTED', 10);
            await propose(B, 'comment', 'ACCEPTED', 12);
            await propose(B, 'comment', 'REJECTED', 11);
            expect(await pausePoorModuleSkills()).toMatchObject({ paused: 0, failed: 0 });

            await propose(A, 'comment', 'REJECTED', 1);
            // What was overtaken tips nothing, however much of it there is.
            await propose(A, 'plan', 'REJECTED', 30, { overtaken: true });
            expect(await pausePoorModuleSkills()).toMatchObject({ paused: 1, failed: 0 });
            expect(await pauses()).toEqual([expect.objectContaining({ module: 'PM', skill: 'comment', decided: 20, refused: 11, liftedAt: null })]);
            expect(await pausedProposeTools(olive())).toEqual(['pm_propose_comment']);
            expect(await isModuleSkillPaused(A, 'PM', 'comment')).toBe(true);
            expect(await isModuleSkillPaused(A, 'PM', 'plan')).toBe(false);

            expect(await pauses(B)).toEqual([]);
            expect(await pausedProposeTools(as('bea', 'OWNER', B))).toEqual([]);
            // Without the module there is nothing to ask.
            expect(await pausedProposeTools({ ...olive(), heldModules: [] })).toEqual([]);
        });

        it('pauses a question by its answers, tells each Owner and Admin once, and says so in the trail', async () => {
            await answer(A, 'pm-request-triage', 'EDITED', 5);
            await answer(A, 'pm-request-triage', 'REJECTED', 15);
            expect(await pausePoorModuleSkills({ tenantId: A })).toEqual({ workspaces: 1, paused: 1, failed: 0 });
            // The next day's pass finds it paused, and has nothing to tell.
            expect(await pausePoorModuleSkills({ tenantId: A, now: new Date(Date.now() + DAY) })).toEqual({ workspaces: 1, paused: 0, failed: 0 });

            const [pause] = await pauses();
            const bells = await prisma.notification.findMany({ where: { tenantId: { in: TENANTS } } });
            expect(bells.map((b) => b.userId).sort()).toEqual([users.olive!, users.adam!].sort());
            expect(bells[0]).toMatchObject({ type: 'GENERAL', title: 'One kind of AI proposal in Islestone is paused', linkUrl: `/t/${A}/admin/ai-features` });
            const trail = await audited('MODULE_SKILL_PAUSED');
            expect(trail).toEqual([expect.objectContaining({ entityId: pause!.id, actorType: 'JOB', userId: null })]);
            expect(trail[0]!.detailsJson).toMatchObject({ after: { module: 'PM', skill: 'pm-request-triage', decided: 20, refused: 15 } });
        });

        it('two passes at the same moment pause once, tell once and write one audit row', async () => {
            await propose(A, 'comment', 'REJECTED', 20);
            await propose(A, 'answer', 'REJECTED', 20);
            const passes = await Promise.all(Array.from({ length: 4 }, () => pausePoorModuleSkills({ tenantId: A })));
            expect(passes.map((p) => p.failed)).toEqual([0, 0, 0, 0]);
            expect(passes.reduce((n, p) => n + p.paused, 0)).toBe(2);
            expect((await pauses()).map((p) => p.skill).sort()).toEqual(['answer', 'comment']);
            expect(await prisma.notification.count({ where: { tenantId: A } })).toBe(4);
            expect(await audited('MODULE_SKILL_PAUSED')).toHaveLength(2);
        });

        it('a workspace that fails is counted and stops no other', async () => {
            await propose(A, 'comment', 'REJECTED', 20);
            await propose(B, 'comment', 'REJECTED', 20);
            // The notice of A cannot be written: nothing of A's pause is left either.
            const real = appPrisma.$transaction.bind(appPrisma) as (...a: unknown[]) => Promise<unknown>;
            let first = true;
            const spy = jest.spyOn(appPrisma, '$transaction').mockImplementation(((...args: unknown[]) => {
                if (!first) return real(...args);
                first = false;
                const [run, ...rest] = args as [(tx: unknown) => Promise<unknown>, ...unknown[]];
                return real(async (tx: unknown) => { await run(tx); throw new Error('the connection was lost'); }, ...rest);
            }) as never);
            try {
                expect(await pausePoorModuleSkills()).toMatchObject({ paused: 1, failed: 1 });
            } finally {
                spy.mockRestore();
            }
            expect(await pauses(A)).toEqual([]);
            expect(await prisma.notification.count({ where: { tenantId: A } })).toBe(0);
            expect(await pauses(B)).toHaveLength(1);
            expect(await pausePoorModuleSkills()).toMatchObject({ paused: 1, failed: 0 });
            expect(await pauses(A)).toHaveLength(1);
        });

        it('the pause touches no proposal that waits', async () => {
            await propose(A, 'comment', 'REJECTED', 20);
            await propose(A, 'comment', 'PENDING', 3);
            await pausePoorModuleSkills({ tenantId: A });
            expect(await skill('comment')).toMatchObject({ waiting: 3, paused: true });
        });
    });

    describe('the lift', () => {
        const pauseComment = async () => {
            await propose(A, 'comment', 'REJECTED', 20, { createdAt: daysAgo(2) });
            await pausePoorModuleSkills({ tenantId: A });
        };
        const lift = (ctx: RequestContext, name = 'comment', module: GrantedModuleId = 'PM') => liftModuleSkillPause(ctx, { module, skill: name });

        it('is for a person who manages the workspace, once, and is in the trail', async () => {
            await pauseComment();
            for (const ctx of [as('eli', 'EDITOR'), { ...olive(), apiKeyId: 'key-1' }, { ...olive(), agentId: 'agent-1' }, { ...olive(), actorType: 'JOB' as const }]) {
                expect(await reasonOf(lift(ctx))).toBe('MODULE_SKILL_NEEDS_ADMIN');
            }
            // The neighbour's owner finds nothing of A's.
            expect(await reasonOf(lift(as('bea', 'OWNER', B)))).toBe('MODULE_SKILL_NOT_PAUSED');
            expect(await reasonOf(lift(adam(), 'plan'))).toBe('MODULE_SKILL_NOT_PAUSED');
            expect(await isModuleSkillPaused(A, 'PM', 'comment')).toBe(true);

            const both = await Promise.all([reasonOf(lift(adam())), reasonOf(lift(olive()))]);
            expect(both.sort()).toEqual(['MODULE_SKILL_NOT_PAUSED', 'no refusal']);
            expect(await isModuleSkillPaused(A, 'PM', 'comment')).toBe(false);
            const [row] = await pauses();
            expect([users.olive, users.adam]).toContain(row!.liftedByUserId);
            expect(await audited('MODULE_SKILL_RESUMED')).toEqual([expect.objectContaining({ entityId: row!.id, userId: row!.liftedByUserId, actorType: 'USER' })]);
        });

        it('begins the count afresh: the same refusals do not pause it again, new ones do', async () => {
            await pauseComment();
            await propose(A, 'comment', 'PENDING', 5, { createdAt: daysAgo(1) });
            await lift(adam());
            expect(await skill('comment')).toEqual({ proposed: 0, approved: 0, edited: 0, refused: 0, waiting: 0, paused: false });
            // Refused after the lift, and proposed before it: still what was judged already.
            await prisma.agentProposal.updateMany({ where: { tenantId: A, status: 'PENDING' }, data: { status: 'REJECTED' } });
            const tomorrow = new Date(Date.now() + DAY);
            expect(await pausePoorModuleSkills({ tenantId: A, now: tomorrow })).toMatchObject({ paused: 0 });

            await propose(A, 'comment', 'REJECTED', 20, { createdAt: new Date(Date.now() + 60_000) });
            expect(await pausePoorModuleSkills({ tenantId: A, now: tomorrow })).toMatchObject({ paused: 1 });
            expect((await pauses()).map((p) => p.liftedAt !== null)).toEqual([true, false]);
            // A second stop is told again.
            expect(await prisma.notification.count({ where: { tenantId: A, userId: users.olive } })).toBe(2);
        });

        it('the page shows each skill with the rule, and its button lets one propose again', async () => {
            await pauseComment();
            const page = await readModuleAgentUsage(adam());
            expect(page).toMatchObject({ skillRule: { windowDays: 30, leastDecided: 20, refusedPercent: 50 }, mayLiftSkills: true });
            const shown = page.modules[0]!.skills;
            expect(shown.find((s) => s.skill === 'comment')).toEqual({
                skill: 'comment', kind: 'ACTION', proposed: 20, approved: 0, edited: 0, refused: 20, waiting: 0, paused: { at: expect.any(String), decided: 20, refused: 20 },
            });
            expect(shown.filter((s) => s.kind === 'QUESTION').map((s) => s.skill).sort()).toEqual(['pm-request-triage', 'pm-status-report']);

            const post = async (ctx: RequestContext, body: unknown) => {
                getTenantCtxMock.mockResolvedValueOnce(ctx);
                const res = await (usageRoute.POST as unknown as (req: NextRequest, c: { params: Promise<Record<string, string>> }) => Promise<Response>)(
                    new NextRequest(`http://localhost/api/t/${A}/admin/module-agent-usage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
                    { params: Promise.resolve({ tenantSlug: A }) },
                );
                return res.status;
            };
            expect(await post(as('eli', 'EDITOR'), { module: 'PM', skill: 'comment' })).toBe(403);
            expect(await post(adam(), { module: 'PM', skill: 'comment', tenantId: B })).toBe(400);
            expect(await isModuleSkillPaused(A, 'PM', 'comment')).toBe(true);
            expect(await post(adam(), { module: 'PM', skill: 'comment' })).toBe(200);
            expect(await post(adam(), { module: 'PM', skill: 'comment' })).toBe(409);
            expect((await readModuleAgentUsage(adam())).modules[0]!.skills.find((s) => s.skill === 'comment')).toMatchObject({ proposed: 0, paused: null });
        });
    });

    describe('what the database holds', () => {
        const row = { tenantId: A, module: 'PM' as const, skill: 'comment', decided: 20, refused: 11 };

        it('one open pause of a skill, a lift by somebody, and no row of another workspace', async () => {
            await prisma.moduleSkillPause.create({ data: row });
            await expect(prisma.moduleSkillPause.create({ data: row })).rejects.toThrow(/Unique constraint/);
            await expect(prisma.moduleSkillPause.create({ data: { ...row, skill: 'plan', liftedAt: new Date() } })).rejects.toThrow(/ModuleSkillPause_lifted/);
            await expect(prisma.moduleSkillPause.create({ data: { ...row, skill: 'Not a name' } })).rejects.toThrow(/ModuleSkillPause_skill/);
            const bea = as('bea', 'OWNER', B);
            expect(await runInTenantContext(bea, (db) => db.moduleSkillPause.findMany({ take: 5 }))).toEqual([]);
            expect(await runInTenantContext(bea, (db) => db.moduleSkillPause.updateMany({ data: { decided: 1 } }))).toEqual({ count: 0 });
            await expect(runInTenantContext(bea, (db) => db.moduleSkillPause.create({ data: { ...row, skill: 'plan' } }))).rejects.toThrow(/row-level security/);
        });

        it('a read that fails says neither "paused" nor "not paused"', async () => {
            const lost = new Error('the connection was lost');
            const many = jest.spyOn(appPrisma.moduleSkillPause, 'findMany').mockRejectedValue(lost as never);
            const one = jest.spyOn(appPrisma.moduleSkillPause, 'findFirst').mockRejectedValue(lost as never);
            try {
                await expect(pausedProposeTools(olive())).rejects.toBe(lost);
                await expect(isModuleSkillPaused(A, 'PM', 'comment')).rejects.toBe(lost);
            } finally {
                many.mockRestore();
                one.mockRestore();
            }
        });
    });
});
