/**
 * P04.1 — CRM'S DEAL PIPELINE (Inflect Business), against the real database
 * with row-level security live.
 *
 * The release gate this part carries: a small company starts with five deals
 * worth €29,950. MOVING €1,250 FROM NEW TO NEGOTIATION YIELDS €0 AND €4,650;
 * WON STAYS €20,500, OPEN STAYS €9,450, AND ALL FIVE STILL TOTAL €29,950 AFTER
 * RELOAD. Around it, what the hardening review challenges (P04.H): two people
 * racing one deal (one version wins, the other reloads, one history row), a
 * retried command (the first result again), a changed command under an old id
 * (refused), one id reused for two deals (refused), stages reordered during
 * the retry, a move into another pipeline without a transfer, a stage retired
 * with deals in it, a second workspace with overlapping names where the
 * first workspace's manager is a seller, and a workspace without CRM. The
 * organization holding CRM holds nothing else (EXPLICIT, CRM only).
 */
import { randomUUID } from 'crypto';
import { PrismaClient, Role } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { withSeatsFor } from '../helpers/module-seats';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import type { RequestContext } from '@/app-layer/types';
import { createCrmAccount } from '@/app-layer/usecases/crm/accounts';
import {
    createCrmDeal,
    getCrmDeal,
    listCrmAccountDeals,
    listCrmDeals,
    summarizeCrmPipeline,
    updateCrmDeal,
    type CrmMoneyTotal,
} from '@/app-layer/usecases/crm/deals';
import { moveCrmDeal } from '@/app-layer/usecases/crm/deal-moves';
import { applyCrmDealStageChanged } from '@/app-layer/usecases/crm/deal-outcomes';
import {
    addCrmStage,
    createCrmPipeline,
    listCrmPipelines,
    reorderCrmStages,
    retireCrmStage,
    type CrmPipelineView,
} from '@/app-layer/usecases/crm/pipelines';
import { dispatchModuleOutbox } from '@/app-layer/jobs/module-outbox-dispatch';
import { executorRegistry } from '@/app-layer/jobs/executor-registry';
import type { ModuleEventJobPayload } from '@/app-layer/automation/module-outbox';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(240_000);

const SUITE = randomUUID().slice(0, 8);
const ORG_A = `cdl-a-${SUITE}`;
const ORG_B = `cdl-b-${SUITE}`;
const ORG_C = `cdl-c-${SUITE}`;
/** The small company: CRM alone (EXPLICIT policy, CRM granted, nothing else). */
const T1 = `cdl-t1-${SUITE}`;
/** Another organization's workspace holding CRM, with overlapping names. */
const T2 = `cdl-t2-${SUITE}`;
/** Flagged, but its organization holds no grant: CRM is off. */
const T3 = `cdl-t3-${SUITE}`;
const TENANTS = [T1, T2, T3];
const ORGS = [ORG_A, ORG_B, ORG_C];

const saved = process.env.MODULE_PREVIEW_CRM_TENANTS;
const orgId: Record<string, string> = {};
const user: Record<'owner' | 'manager' | 'seller' | 'seller2' | 'reader' | 'owner2' | 'seller3' | 'owner3', string> = {
    owner: '',
    manager: '',
    seller: '',
    seller2: '',
    reader: '',
    owner2: '',
    seller3: '',
    owner3: '',
};

async function ctxOf(tenantId: string, userId: string): Promise<RequestContext> {
    const t = await resolveTenantContext({ tenantId }, userId);
    return makeRequestContext(t.role, {
        requestId: randomUUID(),
        userId,
        tenantId: t.tenant.id,
        tenantSlug: t.tenant.slug,
        role: t.role,
        membershipRole: t.membership.role,
        permissions: t.permissions,
        appPermissions: t.appPermissions,
        heldModules: t.heldModules,
    });
}

const commandId = () => randomUUID();

/** A total in EUR, as the board shows it: an empty stage is €0. */
function eur(totals: readonly CrmMoneyTotal[]): string {
    return totals.find((t) => t.currency === 'EUR')?.sum ?? '0.00';
}

function stageNamed(pipeline: CrmPipelineView, name: string) {
    const stage = pipeline.stages.find((s) => s.name === name);
    if (!stage) throw new Error(`no stage ${name}`);
    return stage;
}

/** A new deal's view (the create also says whether it was a replay). */
async function newDeal(ctx: RequestContext, input: Parameters<typeof createCrmDeal>[1]) {
    return (await createCrmDeal(ctx, input)).deal;
}

/** The five deals of the small company, keyed by title. */
const fixture: Record<string, { id: string }> = {};
let pipeline: CrmPipelineView;

beforeAll(async () => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = TENANTS.join(',');
    orgId[ORG_A] = (await prisma.organization.create({ data: { name: ORG_A, slug: ORG_A, modulePolicy: 'EXPLICIT' } })).id;
    orgId[ORG_B] = (await prisma.organization.create({ data: { name: ORG_B, slug: ORG_B } })).id;
    orgId[ORG_C] = (await prisma.organization.create({ data: { name: ORG_C, slug: ORG_C } })).id;
    await prisma.organizationModuleGrant.createMany({
        data: [
            { organizationId: orgId[ORG_A], module: 'CRM' },
            { organizationId: orgId[ORG_B], module: 'CRM' },
        ],
    });
    const orgOf: Record<string, string> = { [T1]: ORG_A, [T2]: ORG_B, [T3]: ORG_C };
    for (const t of TENANTS) {
        await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId[orgOf[t]] } });
    }
    for (const k of Object.keys(user) as (keyof typeof user)[]) {
        const email = `cdl-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `CDL ${k}` } })).id;
    }
    await prisma.tenantMembership.createMany({
        data: [
            { tenantId: T1, userId: user.owner, role: Role.OWNER },
            // One person: a sales manager here, a seller in the second workspace.
            { tenantId: T1, userId: user.manager, role: Role.ADMIN },
            { tenantId: T1, userId: user.seller, role: Role.EDITOR },
            { tenantId: T1, userId: user.seller2, role: Role.EDITOR },
            { tenantId: T1, userId: user.reader, role: Role.READER },
            { tenantId: T2, userId: user.owner2, role: Role.OWNER },
            { tenantId: T2, userId: user.manager, role: Role.EDITOR },
            { tenantId: T2, userId: user.seller3, role: Role.EDITOR },
            { tenantId: T3, userId: user.owner3, role: Role.OWNER },
        ],
    });

    // The small company: five deals worth €29,950, all the seller's.
    const seller = await ctxOf(T1, user.seller);
    const accounts: Record<string, string> = {};
    for (const name of ['Albatross Holdings', 'Brightwater Supply', 'Cedar Partners']) {
        accounts[name] = (await createCrmAccount(seller, { name })).id;
    }
    pipeline = (await listCrmPipelines(seller))[0];
    const won = stageNamed(pipeline, 'Won');
    const seed: Array<[string, string, string, string]> = [
        ['Albatross renewal', 'Albatross Holdings', '1250', 'New'],
        ['Brightwater fit-out', 'Brightwater Supply', '4800.00', 'Quote'],
        ['Cedar support', 'Cedar Partners', '3400', 'Negotiation'],
        ['Albatross licences', 'Albatross Holdings', '12000', 'Negotiation'],
        ['Brightwater rollout', 'Brightwater Supply', '8500', 'Quote'],
    ];
    for (const [title, account, amount, stage] of seed) {
        const deal = await newDeal(seller, {
            accountId: accounts[account],
            title,
            amount,
            stageId: stageNamed(pipeline, stage).id,
            expectedCloseDate: '2027-03-31',
        });
        fixture[title] = { id: deal.id };
    }
    for (const title of ['Albatross licences', 'Brightwater rollout']) {
        const deal = await getCrmDeal(seller, fixture[title].id);
        await moveCrmDeal(seller, deal.deal.id, { toStageId: won.id, expectedVersion: deal.deal.version, commandId: commandId() });
    }

    // The second workspace: the same names, and the first workspace's manager
    // is a seller here.
    const asSellerThere = await ctxOf(T2, user.manager);
    const there = await createCrmAccount(asSellerThere, { name: 'Albatross Holdings' });
    await createCrmDeal(asSellerThere, { accountId: there.id, title: 'Albatross renewal', amount: '999' });
});

afterAll(async () => {
    if (saved === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = saved;
    const inTenants = { where: { tenantId: { in: TENANTS } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.moduleOutboxEvent.deleteMany(inTenants);
    await prisma.crmStageChange.deleteMany(inTenants);
    await prisma.crmDeal.deleteMany(inTenants);
    await prisma.crmStage.deleteMany(inTenants);
    await prisma.crmPipeline.deleteMany(inTenants);
    await prisma.crmTimelineEvent.deleteMany(inTenants);
    await prisma.crmAccount.deleteMany(inTenants);
    await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany(inTenants);
    await prisma.user.deleteMany({ where: { id: { in: TENANTS.map((t) => `sys_${t}`) } } });
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgId) } } });
    const userIds = Object.values(user);
    await deleteAuditRowsForUsers(prisma, userIds);
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
});

describe('the five-deal gate', () => {
    it('moving €1,250 from New to Negotiation yields €0 and €4,650, and every total holds after reload', async () => {
        const seller = await ctxOf(T1, user.seller);
        const before = await summarizeCrmPipeline(seller);
        expect(eur(before.totals.all)).toBe('29950.00');
        expect(before.totals.all).toEqual([{ currency: 'EUR', count: 5, sumMinor: '2995000', sum: '29950.00' }]);
        expect(eur(before.totals.open)).toBe('9450.00');
        expect(eur(before.totals.won)).toBe('20500.00');
        expect(before.totals.lost).toEqual([]);
        const stageOf = (s: typeof before, name: string) => s.stages.find((x) => x.name === name)!;
        expect(eur(stageOf(before, 'New').totals)).toBe('1250.00');
        expect(eur(stageOf(before, 'Negotiation').totals)).toBe('3400.00');

        const deal = await getCrmDeal(seller, fixture['Albatross renewal'].id);
        const moved = await moveCrmDeal(seller, deal.deal.id, {
            toStageId: stageNamed(pipeline, 'Negotiation').id,
            expectedVersion: deal.deal.version,
            commandId: commandId(),
        });
        expect(moved.replayed).toBe(false);
        expect(moved.result).toEqual({ stageId: stageNamed(pipeline, 'Negotiation').id, version: deal.deal.version + 1 });

        // Reload: a new request, a new context.
        const again = await ctxOf(T1, user.seller);
        const after = await summarizeCrmPipeline(again);
        expect(stageOf(after, 'New').count).toBe(0);
        expect(eur(stageOf(after, 'New').totals)).toBe('0.00');
        expect(eur(stageOf(after, 'Negotiation').totals)).toBe('4650.00');
        expect(eur(after.totals.won)).toBe('20500.00');
        expect(eur(after.totals.open)).toBe('9450.00');
        expect(eur(after.totals.all)).toBe('29950.00');
        expect(after.totals.all[0].count).toBe(5);

        // The board and the list agree: a stage's drill-down lists exactly the
        // deals its total counts, from the same filters.
        const negotiation = stageOf(after, 'Negotiation');
        const listed = await listCrmDeals(again, { ...after.filters, stageId: negotiation.stageId });
        expect(listed.items).toHaveLength(negotiation.count);
        const listedSum = listed.items.reduce((n, d) => n + d.amountMinor, 0);
        expect(String(listedSum)).toBe(negotiation.totals[0].sumMinor);
        const everything = await listCrmDeals(again, {});
        expect(everything.items).toHaveLength(5);
        expect(everything.items.every((d) => d.currency === 'EUR')).toBe(true);
    });
});

describe('two people move one deal at once', () => {
    it('one version wins, the other is told the deal as it is now, and one history row persists', async () => {
        const seller = await ctxOf(T1, user.seller);
        const manager = await ctxOf(T1, user.manager);
        const { deal } = await getCrmDeal(seller, fixture['Brightwater fit-out'].id);
        const sellersCommand = commandId();
        const managersCommand = commandId();
        const results = await Promise.allSettled([
            moveCrmDeal(seller, deal.id, { toStageId: stageNamed(pipeline, 'Negotiation').id, expectedVersion: deal.version, commandId: sellersCommand }),
            moveCrmDeal(manager, deal.id, { toStageId: stageNamed(pipeline, 'New').id, expectedVersion: deal.version, commandId: managersCommand }),
        ]);
        const won = results.filter((r) => r.status === 'fulfilled');
        const lost = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
        expect(won).toHaveLength(1);
        expect(lost).toHaveLength(1);
        expect(lost[0].reason).toMatchObject({
            status: 409,
            details: { reason: 'CRM_STALE_VERSION', currentVersion: deal.version + 1, latest: { id: deal.id, version: deal.version + 1 } },
        });

        // The winner retries its command: the first result again, nothing new.
        const winnerIndex = results[0].status === 'fulfilled' ? 0 : 1;
        const winner = (results[winnerIndex] as PromiseFulfilledResult<Awaited<ReturnType<typeof moveCrmDeal>>>).value;
        const retried = await moveCrmDeal(winnerIndex === 0 ? seller : manager, deal.id, {
            toStageId: winner.result.stageId,
            expectedVersion: deal.version,
            commandId: winnerIndex === 0 ? sellersCommand : managersCommand,
        });
        expect(retried.replayed).toBe(true);
        expect(retried.change.id).toBe(winner.change.id);
        expect(retried.result).toEqual(winner.result);

        const changes = await prisma.crmStageChange.findMany({ where: { tenantId: T1, dealId: deal.id, kind: 'MOVED' } });
        expect(changes).toHaveLength(1);
        const events = await prisma.moduleOutboxEvent.count({ where: { tenantId: T1, entityType: 'CrmStageChange', entityId: changes[0].id } });
        expect(events).toBe(1);
    });
});

describe('a retried move (P04.H)', () => {
    it('replays the same command, refuses a changed one, refuses one id on two deals, and survives a reorder', async () => {
        const seller = await ctxOf(T1, user.seller);
        const manager = await ctxOf(T1, user.manager);
        const { deal } = await getCrmDeal(seller, fixture['Cedar support'].id);
        const id = commandId();
        const input = { toStageId: stageNamed(pipeline, 'Quote').id, expectedVersion: deal.version, commandId: id };

        const first = await moveCrmDeal(seller, deal.id, input);
        const second = await moveCrmDeal(seller, deal.id, input);
        expect(second.replayed).toBe(true);
        expect(second.change.id).toBe(first.change.id);
        expect(second.result).toEqual(first.result);

        // Stages reordered while the client retries: the recorded result stands.
        const current = (await listCrmPipelines(manager)).find((p) => p.id === pipeline.id)!;
        const open = current.stages.filter((s) => s.kind === 'OPEN').map((s) => s.id);
        await reorderCrmStages(manager, pipeline.id, { stageIds: [...open].reverse(), expectedVersion: current.version });
        const third = await moveCrmDeal(seller, deal.id, input);
        expect(third.replayed).toBe(true);
        expect(third.change.id).toBe(first.change.id);

        // A changed destination under the old id is refused.
        await expect(
            moveCrmDeal(seller, deal.id, { ...input, toStageId: stageNamed(pipeline, 'New').id }),
        ).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_DEAL_COMMAND_REUSED' } });
        // So is the same id on another deal, and the same id from another person.
        const other = await getCrmDeal(seller, fixture['Albatross renewal'].id);
        await expect(
            moveCrmDeal(seller, other.deal.id, { toStageId: stageNamed(pipeline, 'Quote').id, expectedVersion: other.deal.version, commandId: id }),
        ).rejects.toMatchObject({ status: 409, details: { reason: 'CRM_DEAL_COMMAND_REUSED' } });
        await expect(moveCrmDeal(manager, deal.id, input)).rejects.toMatchObject({ details: { reason: 'CRM_DEAL_COMMAND_REUSED' } });

        // One transition and one outbox event for the command.
        const changes = await prisma.crmStageChange.findMany({ where: { tenantId: T1, commandId: id } });
        expect(changes).toHaveLength(1);
        expect(await prisma.moduleOutboxEvent.count({ where: { tenantId: T1, entityId: changes[0].id } })).toBe(1);

        // Put the order back for the tests after this one.
        const reordered = (await listCrmPipelines(manager)).find((p) => p.id === pipeline.id)!;
        await reorderCrmStages(manager, pipeline.id, { stageIds: open, expectedVersion: reordered.version });
    });

    it('refuses a reorder that leaves out a stage, and a malformed command id', async () => {
        const manager = await ctxOf(T1, user.manager);
        const current = (await listCrmPipelines(manager)).find((p) => p.id === pipeline.id)!;
        const open = current.stages.filter((s) => s.kind === 'OPEN').map((s) => s.id);
        await expect(
            reorderCrmStages(manager, pipeline.id, { stageIds: open.slice(1), expectedVersion: current.version }),
        ).rejects.toMatchObject({ details: { reason: 'CRM_STAGE_ORDER_INCOMPLETE' } });
        const { deal } = await getCrmDeal(manager, fixture['Cedar support'].id);
        await expect(
            moveCrmDeal(manager, deal.id, { toStageId: stageNamed(pipeline, 'New').id, expectedVersion: deal.version, commandId: 'short' }),
        ).rejects.toMatchObject({ details: { reason: 'CRM_COMMAND_ID_INVALID' } });
    });
});

describe('the transition rules', () => {
    it('refuses a move into another pipeline without an explicit transfer', async () => {
        const manager = await ctxOf(T1, user.manager);
        const partners = await createCrmPipeline(manager, { name: 'Partners' });
        const { deal } = await getCrmDeal(manager, fixture['Albatross renewal'].id);
        const target = stageNamed(partners, 'Quote');
        await expect(
            moveCrmDeal(manager, deal.id, { toStageId: target.id, expectedVersion: deal.version, commandId: commandId() }),
        ).rejects.toMatchObject({ details: { reason: 'CRM_DEAL_MOVE_ACROSS_PIPELINES' } });
        // A transfer flag on a move inside one pipeline is refused, so the flag
        // is part of what a retry repeats.
        await expect(
            moveCrmDeal(manager, deal.id, {
                toStageId: stageNamed(pipeline, 'Quote').id,
                expectedVersion: deal.version,
                commandId: commandId(),
                transfer: true,
            }),
        ).rejects.toMatchObject({ details: { reason: 'CRM_DEAL_TRANSFER_UNEXPECTED' } });
        const transferId = commandId();
        const moved = await moveCrmDeal(manager, deal.id, {
            toStageId: target.id,
            expectedVersion: deal.version,
            commandId: transferId,
            transfer: true,
        });
        expect(moved.change.kind).toBe('TRANSFERRED');
        expect(moved.deal.pipelineId).toBe(partners.id);
        await expect(
            moveCrmDeal(manager, deal.id, { toStageId: target.id, expectedVersion: deal.version, commandId: transferId }),
        ).rejects.toMatchObject({ details: { reason: 'CRM_DEAL_COMMAND_REUSED' } });
        const again = await moveCrmDeal(manager, deal.id, {
            toStageId: target.id,
            expectedVersion: deal.version,
            commandId: transferId,
            transfer: true,
        });
        expect(again).toMatchObject({ replayed: true, change: { id: moved.change.id } });
        // And back, so the gate's company stays whole in its own pipeline.
        await moveCrmDeal(manager, deal.id, {
            toStageId: stageNamed(pipeline, 'Negotiation').id,
            expectedVersion: moved.deal.version,
            commandId: commandId(),
            transfer: true,
        });
        const total = await summarizeCrmPipeline(manager);
        expect(eur(total.totals.all)).toBe('29950.00');
    });

    it('a lost deal carries a reason, and a reopen or a correction says why', async () => {
        const seller = await ctxOf(T1, user.seller);
        const account = await createCrmAccount(seller, { name: 'Dunmore Freight' });
        const created = await newDeal(seller, { accountId: account.id, title: 'Dunmore pilot', amount: '700.50' });
        expect(created.amount).toBe('700.50');
        expect(created.amountMinor).toBe(70050);
        const lost = stageNamed(pipeline, 'Lost');
        await expect(
            moveCrmDeal(seller, created.id, { toStageId: lost.id, expectedVersion: created.version, commandId: commandId() }),
        ).rejects.toMatchObject({ details: { reason: 'CRM_DEAL_LOST_REASON_REQUIRED' } });
        await expect(
            moveCrmDeal(seller, created.id, {
                toStageId: stageNamed(pipeline, 'Quote').id,
                expectedVersion: created.version,
                commandId: commandId(),
                lostReason: 'PRICE',
            }),
        ).rejects.toMatchObject({ details: { reason: 'CRM_DEAL_LOST_REASON_UNEXPECTED' } });
        const closed = await moveCrmDeal(seller, created.id, {
            toStageId: lost.id,
            expectedVersion: created.version,
            commandId: commandId(),
            lostReason: 'PRICE',
        });
        expect(closed.deal.lostReason).toBe('PRICE');
        expect(closed.deal.closedAt).not.toBeNull();

        await expect(
            moveCrmDeal(seller, created.id, { toStageId: stageNamed(pipeline, 'Quote').id, expectedVersion: closed.deal.version, commandId: commandId() }),
        ).rejects.toMatchObject({ details: { reason: 'CRM_DEAL_REOPEN_REASON_REQUIRED' } });
        const reopened = await moveCrmDeal(seller, created.id, {
            toStageId: stageNamed(pipeline, 'Quote').id,
            expectedVersion: closed.deal.version,
            commandId: commandId(),
            moveNote: 'The customer came back with a new budget.',
        });
        expect(reopened.deal.lostReason).toBeNull();
        expect(reopened.deal.closedAt).toBeNull();

        // A mistaken move is put right by a recorded correction, never an edit.
        const mistaken = await moveCrmDeal(seller, created.id, {
            toStageId: stageNamed(pipeline, 'New').id,
            expectedVersion: reopened.deal.version,
            commandId: commandId(),
        });
        await expect(
            moveCrmDeal(seller, created.id, {
                toStageId: stageNamed(pipeline, 'Quote').id,
                expectedVersion: mistaken.deal.version,
                commandId: commandId(),
                correctsChangeId: mistaken.change.id,
            }),
        ).rejects.toMatchObject({ details: { reason: 'CRM_DEAL_CORRECTION_REASON_REQUIRED' } });
        const corrected = await moveCrmDeal(seller, created.id, {
            toStageId: stageNamed(pipeline, 'Quote').id,
            expectedVersion: mistaken.deal.version,
            commandId: commandId(),
            correctsChangeId: mistaken.change.id,
            moveNote: 'Moved by mistake.',
        });
        expect(corrected.change.kind).toBe('CORRECTED');
        const history = await getCrmDeal(seller, created.id);
        expect(history.history.map((h) => h.kind)).toEqual(['CORRECTED', 'MOVED', 'MOVED', 'MOVED', 'CREATED']);
        expect(history.history[0].moveNote).toBe('Moved by mistake.');
    });

    it('retires a stage only by moving its deals, each move recorded', async () => {
        const manager = await ctxOf(T1, user.manager);
        const seller = await ctxOf(T1, user.seller);
        const current = (await listCrmPipelines(manager)).find((p) => p.id === pipeline.id)!;
        const withProposal = await addCrmStage(manager, pipeline.id, { name: 'Proposal', expectedVersion: current.version });
        const proposal = stageNamed(withProposal, 'Proposal');
        const account = await createCrmAccount(seller, { name: 'Elmfield Labs' });
        const deal = await newDeal(seller, { accountId: account.id, title: 'Elmfield trial', amount: '300', stageId: proposal.id });

        await expect(
            retireCrmStage(manager, proposal.id, { expectedVersion: withProposal.version }),
        ).rejects.toMatchObject({ details: { reason: 'CRM_STAGE_HAS_DEALS' } });
        await expect(
            retireCrmStage(manager, stageNamed(withProposal, 'Won').id, { expectedVersion: withProposal.version }),
        ).rejects.toMatchObject({ details: { reason: 'CRM_STAGE_OUTCOME_FIXED' } });

        const retired = await retireCrmStage(manager, proposal.id, {
            expectedVersion: withProposal.version,
            moveDealsToStageId: stageNamed(withProposal, 'Quote').id,
        });
        expect(retired.migratedDeals).toBe(1);
        expect(retired.pipeline.stages.map((s) => s.name)).not.toContain('Proposal');
        expect(retired.pipeline.retiredStages.map((s) => s.name)).toContain('Proposal');
        const after = await getCrmDeal(seller, deal.id);
        expect(after.deal.stageId).toBe(stageNamed(withProposal, 'Quote').id);
        expect(after.deal.version).toBe(deal.version + 1);
        expect(after.history[0]).toMatchObject({ kind: 'MIGRATED', fromStageId: proposal.id });

        // Nothing enters a retired stage.
        await expect(
            moveCrmDeal(seller, deal.id, { toStageId: proposal.id, expectedVersion: after.deal.version, commandId: commandId() }),
        ).rejects.toMatchObject({ details: { reason: 'CRM_STAGE_RETIRED' } });
    });
});

describe('who may work a deal', () => {
    it("a seller works their own deals; a manager works anybody's; a reader works none", async () => {
        const seller2 = await ctxOf(T1, user.seller2);
        const reader = await ctxOf(T1, user.reader);
        const { deal } = await getCrmDeal(seller2, fixture['Cedar support'].id);
        await expect(
            moveCrmDeal(seller2, deal.id, { toStageId: stageNamed(pipeline, 'New').id, expectedVersion: deal.version, commandId: commandId() }),
        ).rejects.toMatchObject({ status: 403 });
        await expect(updateCrmDeal(seller2, deal.id, { expectedVersion: deal.version, title: 'Renamed' })).rejects.toMatchObject({ status: 403 });
        // A change that repeats the owner is no choice of one: it goes through when their seat went (#6939).
        const manager = await ctxOf(T1, user.manager);
        const { deal: worked } = await getCrmDeal(manager, deal.id);
        const same = { ownerUserId: worked.ownerUserId, title: worked.title };
        await withSeatsFor(prisma, T1, 'CRM', [user.manager], async () => {
            expect(worked.ownerUserId).not.toBe(user.manager);
            const renamed = await updateCrmDeal(manager, deal.id, { ...same, expectedVersion: worked.version, title: 'Renamed' });
            expect(renamed).toMatchObject({ title: 'Renamed', ownerUserId: worked.ownerUserId });
            await updateCrmDeal(manager, deal.id, { ...same, expectedVersion: renamed.version });
            await expect(updateCrmDeal(manager, deal.id, { expectedVersion: renamed.version + 1, ownerUserId: user.seller2 }))
                .rejects.toMatchObject({ details: { reason: 'CRM_PERSON_WITHOUT_SEAT' } });
        });
        await expect(
            createCrmDeal(reader, { accountId: deal.accountId, title: 'Not mine to make', amount: '1' }),
        ).rejects.toMatchObject({ status: 403 });
        await expect(
            reorderCrmStages(seller2, pipeline.id, { stageIds: [], expectedVersion: 1 }),
        ).rejects.toMatchObject({ status: 403 });
    });

    it("a deal at a private account is its owner's alone, in lists and totals", async () => {
        const seller = await ctxOf(T1, user.seller);
        const manager = await ctxOf(T1, user.manager);
        const before = await summarizeCrmPipeline(manager);
        const secret = await createCrmAccount(seller, { name: 'Foxglove Private', visibility: 'PRIVATE' });
        const deal = await newDeal(seller, { accountId: secret.id, title: 'Foxglove quiet deal', amount: '5000' });
        await expect(getCrmDeal(manager, deal.id)).rejects.toMatchObject({ status: 404 });
        const after = await summarizeCrmPipeline(manager);
        expect(after.totals.all).toEqual(before.totals.all);
        expect((await listCrmDeals(manager, { q: 'foxglove' })).items).toHaveLength(0);
        expect((await listCrmDeals(seller, { q: 'FOXGLOVE' })).items.map((d) => d.id)).toEqual([deal.id]);
        // The account's Deals tab (P04.3) reads under the same visibility.
        expect(await listCrmAccountDeals(manager, secret.id)).toEqual({ items: [], truncated: false });
        expect((await listCrmAccountDeals(seller, secret.id)).items.map((d) => d.id)).toEqual([deal.id]);
    });

    it("an account's Deals tab lists its deals newest first, and says when it holds more", async () => {
        const seller = await ctxOf(T1, user.seller);
        const account = await createCrmAccount(seller, { name: 'Juniper Tab' });
        const first = await newDeal(seller, { accountId: account.id, title: 'Juniper first', amount: '100' });
        const second = await newDeal(seller, { accountId: account.id, title: 'Juniper second', amount: '200' });
        expect((await listCrmAccountDeals(seller, account.id)).items.map((d) => d.id)).toEqual([second.id, first.id]);
        expect(await listCrmAccountDeals(seller, account.id, { limit: 1 })).toMatchObject({ items: [{ id: second.id }], truncated: true });
        expect(await listCrmAccountDeals(seller, "nope'; --")).toEqual({ items: [], truncated: false });
    });

    it('amounts keep their currency, and every total is per currency', async () => {
        const seller = await ctxOf(T1, user.seller);
        const account = await createCrmAccount(seller, { name: 'Gorse Trading' });
        await expect(createCrmDeal(seller, { accountId: account.id, title: 'Too precise', amount: '1.001' })).rejects.toMatchObject({
            details: { reason: 'CRM_DEAL_AMOUNT_PRECISION' },
        });
        await expect(
            createCrmDeal(seller, { accountId: account.id, title: 'Yen with cents', amount: '10.5', currency: 'JPY' }),
        ).rejects.toMatchObject({ details: { reason: 'CRM_DEAL_AMOUNT_PRECISION' } });
        const usd = await newDeal(seller, { accountId: account.id, title: 'Gorse dollars', amount: '0.10', currency: 'usd' });
        expect(usd.currency).toBe('USD');
        const summary = await summarizeCrmPipeline(seller, { accountId: account.id });
        expect(summary.totals.all).toEqual([{ currency: 'USD', count: 1, sumMinor: '10', sum: '0.10' }]);
        // The currency filter, shared by the list and the report.
        expect((await listCrmDeals(seller, { accountId: account.id, currency: 'usd' })).items.map((d) => d.id)).toEqual([usd.id]);
        expect((await listCrmDeals(seller, { accountId: account.id, currency: 'EUR' })).items).toEqual([]);
        expect((await summarizeCrmPipeline(seller, { accountId: account.id, currency: 'EUR' })).totals.all).toEqual([]);
        await expect(listCrmDeals(seller, { currency: 'euro' })).rejects.toMatchObject({
            details: { reason: 'CRM_DEAL_CURRENCY_INVALID' },
        });
    });

    it('a total past what one deal may hold is still exact', async () => {
        const seller = await ctxOf(T1, user.seller);
        const account = await createCrmAccount(seller, { name: 'Heather Holdings' });
        await newDeal(seller, { accountId: account.id, title: 'Largest allowed one', amount: '20000000.00', currency: 'CHF' });
        await newDeal(seller, { accountId: account.id, title: 'Largest allowed two', amount: '20000000.00', currency: 'CHF' });
        const summary = await summarizeCrmPipeline(seller, { accountId: account.id });
        expect(summary.totals.all).toEqual([{ currency: 'CHF', count: 2, sumMinor: '4000000000', sum: '40000000.00' }]);
    });
});

describe("the pipeline report's time", () => {
    it('answers now, refuses a time to come, and answers an earlier time only when nothing changed since', async () => {
        const seller = await ctxOf(T1, user.seller);
        const account = await createCrmAccount(seller, { name: 'Ivy Logistics' });
        const before = new Date();
        await new Promise((r) => setTimeout(r, 20));
        const deal = await newDeal(seller, { accountId: account.id, title: 'Ivy crane hire', amount: '700' });
        const now = await summarizeCrmPipeline(seller, { accountId: account.id });
        expect(now.watermark?.getTime()).toBe(new Date(deal.updatedAt).getTime());
        expect(now.asOf.getTime()).toBeGreaterThanOrEqual(new Date(deal.updatedAt).getTime());

        await expect(
            summarizeCrmPipeline(seller, { accountId: account.id, asOf: new Date(Date.now() + 60_000) }),
        ).rejects.toMatchObject({ details: { reason: 'CRM_REPORT_AS_OF_FUTURE' } });
        // A deal the seller may see changed after `before`: its earlier state is not kept.
        await expect(summarizeCrmPipeline(seller, { accountId: account.id, asOf: before })).rejects.toMatchObject({
            status: 409,
            details: { reason: 'CRM_REPORT_HISTORY_UNAVAILABLE' },
        });
        // After every visible deal's last change, the deals as they are now are the deals as they were.
        const latest = await prisma.crmDeal.aggregate({ where: { tenantId: T1 }, _max: { updatedAt: true } });
        const quiet = new Date((latest._max.updatedAt as Date).getTime() + 1);
        await new Promise((r) => setTimeout(r, 5));
        const then = await summarizeCrmPipeline(seller, { accountId: account.id, asOf: quiet });
        expect(then.asOf.getTime()).toBe(quiet.getTime());
        expect(then.totals).toEqual(now.totals);
    });
});

describe('the second workspace, with overlapping names', () => {
    it("keeps its own deals and totals, and the first workspace's manager is a seller there", async () => {
        const asSellerThere = await ctxOf(T2, user.manager);
        const summary = await summarizeCrmPipeline(asSellerThere);
        expect(summary.totals.all).toEqual([{ currency: 'EUR', count: 1, sumMinor: '99900', sum: '999.00' }]);
        await expect(getCrmDeal(asSellerThere, fixture['Albatross renewal'].id)).rejects.toMatchObject({ status: 404 });
        const there = (await listCrmPipelines(asSellerThere))[0];
        await expect(
            reorderCrmStages(asSellerThere, there.id, { stageIds: there.stages.filter((s) => s.kind === 'OPEN').map((s) => s.id), expectedVersion: there.version }),
        ).rejects.toMatchObject({ status: 403 });
        // Another seller there cannot move the manager's deal.
        const [own] = (await listCrmDeals(asSellerThere, {})).items;
        const other = await ctxOf(T2, user.seller3);
        await expect(
            moveCrmDeal(other, own.id, { toStageId: stageNamed(there, 'Quote').id, expectedVersion: own.version, commandId: commandId() }),
        ).rejects.toMatchObject({ status: 403 });
        // Each workspace has its own pipeline and stages.
        expect(there.id).not.toBe(pipeline.id);
        await expect(
            moveCrmDeal(asSellerThere, own.id, { toStageId: stageNamed(pipeline, 'Quote').id, expectedVersion: own.version, commandId: commandId() }),
        ).rejects.toMatchObject({ status: 404 });
    });
});

describe('a workspace without CRM', () => {
    it('answers not found for every deal read and write', async () => {
        const owner3 = await ctxOf(T3, user.owner3);
        await expect(listCrmDeals(owner3, {})).rejects.toMatchObject({ status: 404 });
        await expect(summarizeCrmPipeline(owner3)).rejects.toMatchObject({ status: 404 });
        await expect(listCrmPipelines(owner3)).rejects.toMatchObject({ status: 404 });
        await expect(getCrmDeal(owner3, fixture['Albatross renewal'].id)).rejects.toMatchObject({ status: 404 });
        await expect(listCrmAccountDeals(owner3, fixture['Albatross renewal'].id)).rejects.toMatchObject({ status: 404 });
        expect(await prisma.crmPipeline.count({ where: { tenantId: T3 } })).toBe(0);
    });
});

describe("CRM's outbox: a won deal makes a prospect a customer, once", () => {
    it('publishes each move to the CRM consumer, which applies it once and never reaches ERP', async () => {
        // The queue runs a job after the pass that published it has committed
        // its stamp, so the test runs each one after its pass, as a worker would.
        const ran: ModuleEventJobPayload[] = [];
        const queued: Array<{ jobName: string; payload: ModuleEventJobPayload }> = [];
        const deps = {
            isConsumer: async (jobName: string) => executorRegistry.has(jobName),
            publish: async (jobName: string, payload: ModuleEventJobPayload) => {
                queued.push({ jobName, payload });
            },
        };
        let published = 100;
        while (published === 100) {
            published = (await dispatchModuleOutbox({ tenantId: T1 }, deps)).published;
            for (const { jobName, payload } of queued.splice(0)) {
                ran.push(payload);
                const result = await executorRegistry.execute(jobName as 'crm-deal-stage-changed', payload);
                expect(result.success).toBe(true);
            }
        }
        expect(ran.length).toBeGreaterThan(0);
        expect(await prisma.moduleOutboxEvent.count({ where: { tenantId: T1, consumedAt: null } })).toBe(0);
        expect(await prisma.moduleOutboxEvent.count({ where: { tenantId: { in: TENANTS }, module: 'ERP' } })).toBe(0);

        const won = await prisma.crmAccount.findMany({ where: { tenantId: T1, status: 'CUSTOMER' }, select: { name: true } });
        expect(won.map((a) => a.name).sort()).toEqual(['Albatross Holdings', 'Brightwater Supply']);
        const prospects = await prisma.crmAccount.findMany({ where: { tenantId: T1, name: 'Cedar Partners' }, select: { status: true } });
        expect(prospects[0].status).toBe('PROSPECT');

        // Delivered again: nothing more happens.
        const timelineBefore = await prisma.crmTimelineEvent.count({ where: { tenantId: T1, kind: 'ACCOUNT_BECAME_CUSTOMER' } });
        expect(timelineBefore).toBe(2);
        const again = await executorRegistry.execute('crm-deal-stage-changed', ran[0]);
        expect(again.details).toMatchObject({ outcome: 'ALREADY_CONSUMED' });
        for (const payload of ran) expect(await applyCrmDealStageChanged(payload)).toBe('ALREADY_CONSUMED');
        expect(await prisma.crmTimelineEvent.count({ where: { tenantId: T1, kind: 'ACCOUNT_BECAME_CUSTOMER' } })).toBe(2);
    });
});

describe('the database keeps the history one-way', () => {
    it('refuses rewriting a stage change, a lost reason on an open deal, and an amount past the cap', async () => {
        const [change] = await prisma.crmStageChange.findMany({ where: { tenantId: T1 }, take: 1 });
        await expect(
            prisma.crmStageChange.update({ where: { id: change.id }, data: { commandId: `rewritten-${SUITE}` } }),
        ).rejects.toThrow();
        const open = await prisma.crmDeal.findFirstOrThrow({ where: { tenantId: T1, closedAt: null } });
        await expect(prisma.crmDeal.update({ where: { id: open.id }, data: { lostReason: 'PRICE' } })).rejects.toThrow();
        await expect(prisma.crmDeal.update({ where: { id: open.id }, data: { amountMinor: 2_000_000_001 } })).rejects.toThrow();
    });
});
