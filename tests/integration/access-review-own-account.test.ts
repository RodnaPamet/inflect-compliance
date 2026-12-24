/**
 * Nobody decides the row that is their own account, in a connected-app or a
 * legacy campaign — the rule a member campaign already holds.
 *
 * Against a real database, because "whose account is this" is answered from
 * three places: the frozen subject, the live directory link and a confirmed
 * alias.
 */
import type { PrismaClient } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { makeRequestContext } from '../helpers/make-context';
import { hashForLookup } from '@/lib/security/encryption';
import {
    closeConnectedAccessReview,
    createConnectedAccessReview,
    submitConnectedDecision,
} from '@/app-layer/usecases/access-review-connected';
import { getAccessReviewWithActivity } from '@/app-layer/usecases/access-review';
import { ownAccountRowIds } from '@/app-layer/usecases/access-review-own-account';

const prisma: PrismaClient = prismaTestClient();
const T = 'ar-own-account';
const DOMAIN = 'ar-own-account.test';
const REASON = 'CAMPAIGN_SUBJECT_MAY_NOT_DECIDE_OWN_ACCESS';

const reviewer = makeRequestContext('ADMIN', { userId: 'aroa-reviewer', tenantId: T, tenantSlug: T });
const other = makeRequestContext('ADMIN', { userId: 'aroa-other', tenantId: T, tenantSlug: T });

let connectionId = '';

async function clearOwnRows() {
    const t = { tenantId: T };
    await prisma.accessReviewConnectedDecision.deleteMany({ where: t });
    await prisma.accessReview.deleteMany({ where: t });
    await prisma.task.deleteMany({ where: t });
    await prisma.fileRecord.deleteMany({ where: t });
    await prisma.legacyIdentityAlias.deleteMany({ where: t });
    await prisma.identityAccountLink.deleteMany({ where: t });
    await prisma.connectedIdentityAccount.deleteMany({ where: t });
    await prisma.employee.deleteMany({ where: t });
    await prisma.integrationConnection.deleteMany({ where: t });
}

beforeAll(async () => {
    await prisma.tenant.upsert({ where: { id: T }, update: {}, create: { id: T, name: T, slug: T } });
    for (const id of ['aroa-reviewer', 'aroa-other']) {
        const email = `${id}@${DOMAIN}`;
        await prisma.user.upsert({ where: { id }, update: {}, create: { id, email, emailHash: hashForLookup(email) } });
        await prisma.tenantMembership.upsert({
            where: { tenantId_userId: { tenantId: T, userId: id } },
            update: {},
            create: { tenantId: T, userId: id, role: 'ADMIN' },
        });
    }
});

beforeEach(async () => {
    await clearOwnRows();
    const connection = await prisma.integrationConnection.create({
        data: { tenantId: T, provider: 'entra-id', name: 'Directory', isEnabled: true, configJson: {} },
    });
    connectionId = connection.id;
});

afterAll(async () => {
    await clearOwnRows();
    await prisma.tenantMembership.deleteMany({ where: { tenantId: T } });
    await deleteAuditRowsForTenants(prisma, [T]);
    await prisma.tenant.deleteMany({ where: { id: T } });
    await prisma.user.deleteMany({ where: { id: { in: ['aroa-reviewer', 'aroa-other'] } } });
    await prisma.$disconnect();
});

const account = (externalUserId: string, email: string) =>
    prisma.connectedIdentityAccount.create({
        data: { tenantId: T, provider: 'entra-id', connectionId, externalUserId, email, syncedAt: new Date() },
    });

const employee = (workEmail: string) =>
    prisma.employee.create({ data: { tenantId: T, fullName: 'A Person', workEmail } });

const link = (employeeId: string, connectedAccountId: string, contradictedAt: Date | null = null) =>
    prisma.identityAccountLink.create({
        data: { tenantId: T, employeeId, connectedAccountId, matchMethod: 'EMAIL_EXACT', lastVerifiedAt: new Date(), contradictedAt },
    });

async function connectedCampaign() {
    const { accessReviewId } = await createConnectedAccessReview(other, { name: 'Directory', reviewerUserId: 'aroa-reviewer' });
    const rows = await prisma.accessReviewConnectedDecision.findMany({ where: { accessReviewId } });
    return { accessReviewId, rowOf: (accountId: string) => rows.find((r) => r.connectedAccountId === accountId)!.id };
}

/** A LEGACY_APP campaign over one application account, frozen as the create path freezes it. */
async function legacyCampaign(snapshot: { email: string | null; outcome: string; hrWorkEmail?: string }) {
    const review = await prisma.accessReview.create({
        data: { tenantId: T, name: 'Legacy', scope: 'LEGACY_APP', reviewerUserId: 'aroa-reviewer', createdByUserId: 'aroa-other' },
    });
    const row = await prisma.accessReviewConnectedDecision.create({
        data: {
            tenantId: T,
            accessReviewId: review.id,
            subjectRef: `${connectionId}:login1`,
            snapshotJson: {
                accountKey: 'login1',
                email: snapshot.email,
                resolution: { outcome: snapshot.outcome, method: 'EMPLOYEE_NUMBER' },
                hr: snapshot.hrWorkEmail ? { workEmail: snapshot.hrWorkEmail } : null,
                provenance: { connectionId },
            },
        },
    });
    return row.id;
}

const confirm = { decision: 'CONFIRM' };
const refusal = { status: 403, details: { reason: REASON } };

describe('a connected-app campaign', () => {
    it('refuses the reviewer’s own account, whatever its casing, and lets another admin decide it', async () => {
        const own = await account('ext-own', `ARoa-Reviewer@${DOMAIN}`);
        const { rowOf } = await connectedCampaign();
        await expect(submitConnectedDecision(reviewer, rowOf(own.id), confirm)).rejects.toMatchObject(refusal);
        expect((await prisma.accessReviewConnectedDecision.findUniqueOrThrow({ where: { id: rowOf(own.id) } })).decision).toBeNull();
        await expect(submitConnectedDecision(other, rowOf(own.id), confirm)).resolves.toMatchObject({ decision: 'CONFIRM' });
    });

    it('refuses an admin deciding as backup on their own account', async () => {
        const own = await account('ext-other', `aroa-other@${DOMAIN}`);
        const { rowOf } = await connectedCampaign();
        await expect(submitConnectedDecision(other, rowOf(own.id), confirm)).rejects.toMatchObject(refusal);
    });

    it('refuses an account under another address that is linked to the reviewer’s employee record', async () => {
        const admin = await account('ext-adm', `adm-7@${DOMAIN}`);
        await link((await employee(`aroa-reviewer@${DOMAIN}`)).id, admin.id);
        const { rowOf } = await connectedCampaign();
        await expect(submitConnectedDecision(reviewer, rowOf(admin.id), confirm)).rejects.toMatchObject(refusal);
    });

    it('decides an unlinked account and one whose link a sync contradicted', async () => {
        const service = await account('ext-svc', `svc-backup@${DOMAIN}`);
        const moved = await account('ext-moved', `moved@${DOMAIN}`);
        await link((await employee(`aroa-reviewer@${DOMAIN}`)).id, moved.id, new Date());
        const { rowOf } = await connectedCampaign();
        await expect(submitConnectedDecision(reviewer, rowOf(service.id), confirm)).resolves.toMatchObject({ decision: 'CONFIRM' });
        await expect(submitConnectedDecision(reviewer, rowOf(moved.id), confirm)).resolves.toMatchObject({ decision: 'CONFIRM' });
    });

    it('is not closed over a verdict its own subject recorded', async () => {
        const own = await account('ext-own', `aroa-reviewer@${DOMAIN}`);
        const { accessReviewId, rowOf } = await connectedCampaign();
        await prisma.accessReviewConnectedDecision.update({
            where: { id: rowOf(own.id) },
            data: { decision: 'CONFIRM', decidedAt: new Date(), decidedByUserId: 'aroa-reviewer' },
        });
        await expect(closeConnectedAccessReview(other, accessReviewId)).rejects.toMatchObject({
            status: 409,
            details: { reason: REASON, decisionIds: [rowOf(own.id)] },
        });
        expect((await prisma.accessReview.findUniqueOrThrow({ where: { id: accessReviewId } })).status).not.toBe('CLOSED');
    });

    it('closes when somebody else decided every row', async () => {
        const own = await account('ext-own', `aroa-reviewer@${DOMAIN}`);
        const { accessReviewId, rowOf } = await connectedCampaign();
        await submitConnectedDecision(other, rowOf(own.id), confirm);
        await expect(closeConnectedAccessReview(other, accessReviewId, new Date(), [])).resolves.toMatchObject({ executed: 1 });
    });

    it('tells the page which row is the viewer’s own', async () => {
        const own = await account('ext-own', `aroa-reviewer@${DOMAIN}`);
        const service = await account('ext-svc', `svc-backup@${DOMAIN}`);
        const { accessReviewId, rowOf } = await connectedCampaign();
        const seen = await getAccessReviewWithActivity(reviewer, accessReviewId);
        expect(new Map(seen.connectedDecisions.map((d) => [d.id, d.isViewersOwn]))).toEqual(
            new Map([[rowOf(own.id), true], [rowOf(service.id), false]]),
        );
    });
});

describe('a legacy campaign', () => {
    it.each([
        ['by the account’s own address', { email: `aroa-reviewer@${DOMAIN}`, outcome: 'UNMATCHED' }],
        ['by the employee it was matched to', { email: null, outcome: 'LINKED', hrWorkEmail: `aroa-reviewer@${DOMAIN}` }],
    ])('refuses the reviewer’s own login, known %s', async (_label, snapshot) => {
        const row = await legacyCampaign(snapshot);
        await expect(submitConnectedDecision(reviewer, row, confirm)).rejects.toMatchObject(refusal);
        await expect(submitConnectedDecision(other, row, confirm)).resolves.toMatchObject({ decision: 'CONFIRM' });
    });

    it('refuses a login a confirmed alias gives to the reviewer after the campaign was created', async () => {
        const row = await legacyCampaign({ email: null, outcome: 'UNMATCHED' });
        await prisma.legacyIdentityAlias.create({
            data: {
                tenantId: T,
                connectionId,
                accountKey: 'login1',
                employeeId: (await employee(`aroa-reviewer@${DOMAIN}`)).id,
                method: 'MANUAL',
                confirmedAt: new Date(),
                signalsJson: [],
            },
        });
        await expect(submitConnectedDecision(reviewer, row, confirm)).rejects.toMatchObject(refusal);
    });

    it('decides a login that is only suggested to be the reviewer’s', async () => {
        const row = await legacyCampaign({ email: null, outcome: 'SUGGESTED', hrWorkEmail: `aroa-reviewer@${DOMAIN}` });
        await expect(submitConnectedDecision(reviewer, row, confirm)).resolves.toMatchObject({ decision: 'CONFIRM' });
    });
});

describe('the question asked of many rows at once', () => {
    it('answers each row for its own person, and never for a row nobody decided', async () => {
        const rows = [
            { id: 'mine', userId: 'aroa-reviewer', email: `aroa-reviewer@${DOMAIN}` },
            { id: 'theirs', userId: 'aroa-other', email: `aroa-reviewer@${DOMAIN}` },
            { id: 'undecided', userId: null, email: `aroa-reviewer@${DOMAIN}` },
            { id: 'no-address', userId: 'aroa-reviewer', email: null },
        ].map(({ email, ...row }) => ({ ...row, connectedAccountId: null, snapshotJson: { email } }));
        await expect(ownAccountRowIds(prisma, reviewer, rows)).resolves.toEqual(new Set(['mine']));
    });

    it('reads a link only in the workspace that asks', async () => {
        const admin = await account('ext-adm', `adm-7@${DOMAIN}`);
        await link((await employee(`aroa-reviewer@${DOMAIN}`)).id, admin.id);
        const row = { id: 'row', userId: 'aroa-reviewer', connectedAccountId: admin.id, snapshotJson: {} };
        const elsewhere = makeRequestContext('ADMIN', { userId: 'aroa-reviewer', tenantId: 'another-workspace' });
        await expect(ownAccountRowIds(prisma, reviewer, [row])).resolves.toEqual(new Set(['row']));
        await expect(ownAccountRowIds(prisma, elsewhere, [row])).resolves.toEqual(new Set());
    });
});
