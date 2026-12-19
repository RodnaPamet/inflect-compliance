/**
 * Step 5b: creating a legacy recertification campaign.
 *
 * Five refusals, each with its own test, because each is a different way the
 * campaign's central claim — "somebody certified a known population at a known
 * moment" — could be false, and a shared assertion would pass on the wrong one.
 *
 * Plus the FREEZE: a later pull must change nothing in an open campaign. That
 * one is asserted by actually pulling again, not by reading the code.
 *
 * And #3325: the snapshot's population coverage travels from the row, through
 * the frozen subjects, to the close audit row and the evidence PDF's TEXT —
 * captured as it reaches `addParagraph`, through the real generator.
 */
const mockParagraphs: string[] = [];
jest.mock('@/lib/pdf/sections', () => {
    const actual = jest.requireActual('@/lib/pdf/sections');
    return {
        ...actual,
        addParagraph: (doc: unknown, text: string, ...rest: unknown[]) => {
            mockParagraphs.push(text);
            return actual.addParagraph(doc, text, ...rest);
        },
    };
});

import { PrismaClient } from '@prisma/client';
import { prismaTestClient, resetDatabase } from '../helpers/db';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { makeRequestContext } from '../helpers/make-context';
import {
    LEGACY_CAMPAIGN_REFUSALS,
    SNAPSHOT_FRESHNESS_MS,
    createLegacyAccessReview,
} from '@/app-layer/usecases/access-review-legacy';
import { closeConnectedAccessReview } from '@/app-layer/usecases/access-review-connected';
import { populationCoverageStatement } from '@/app-layer/reports/pdf/accessReview';
import { reportWording } from '@/lib/pdf/wording';
import { verifySnapshotPayloadHash } from '@/app-layer/usecases/legacy-access-verify';
import { computePayloadHash } from '@/lib/legacy-access/canonical';

const prisma: PrismaClient = prismaTestClient();
const T = 'lar-tenant';
const ctx = (role = 'ADMIN') => makeRequestContext(role, { userId: 'lar-user-1', tenantId: T });

let connectionId = '';
let reviewerId = '';
let employeeId = '';

async function clearOwnRows(): Promise<void> {
    const t = { tenantId: T };
    await prisma.evidenceControlLink.deleteMany({ where: t });
    await prisma.controlRequirementLink.deleteMany({ where: t });
    await prisma.control.deleteMany({ where: t });
    await prisma.accessReviewConnectedDecision.deleteMany({ where: t });
    await prisma.accessReview.deleteMany({ where: t });
    await prisma.legacyIdentityAlias.deleteMany({ where: t });
    await prisma.legacyAccountResolution.deleteMany({ where: t });
    await prisma.legacyAccount.deleteMany({ where: t });
    await prisma.legacyAccessSnapshot.deleteMany({ where: t });
    await prisma.integrationExecution.deleteMany({ where: t });
    await prisma.employee.deleteMany({ where: t });
    await prisma.integrationConnection.deleteMany({ where: t });
    await deleteAuditRowsForTenants(prisma, [T]);
}

/** A COMPLETE, fresh snapshot with one account and one resolution. */
async function seedHappyPath(opts: {
    status?: 'COMPLETE' | 'PARTIAL';
    completedAt?: Date | null;
    withAccounts?: boolean;
    withResolution?: boolean;
    /**
     * Left unnamed by default, as the pull leaves it, so the schema default
     * decides. VERIFIED stands in for a transport that observed the whole table
     * itself — none exists today (#3325).
     */
    populationCoverage?: 'VERIFIED';
} = {}) {
    const snap = await prisma.legacyAccessSnapshot.create({
        data: {
            tenantId: T, connectionId, remoteSnapshotId: `snap-${Date.now()}`,
            mappingVersion: 3, columnSetFingerprint: 'f'.repeat(64),
            payloadHash: 'a'.repeat(64), rowCount: 1, rowsReceived: 1,
            status: opts.status ?? 'COMPLETE',
            completedAt: opts.completedAt === undefined ? new Date() : opts.completedAt,
            ...(opts.populationCoverage ? { populationCoverage: opts.populationCoverage } : {}),
        },
    });
    if (opts.withAccounts !== false) {
        await prisma.legacyAccount.create({
            data: {
                tenantId: T, snapshotId: snap.id, accountKey: 'jsmith',
                displayName: 'Jane Smith', email: 'jane@lar.test',
                department: 'Finance', status: 'ACTIVE', accountType: 'HUMAN',
                isPrivileged: true, entitlements: ['admin'],
                lastLoginAt: new Date(),
            },
        });
    }
    if (opts.withResolution !== false) {
        const exec = await prisma.integrationExecution.create({
            data: {
                tenantId: T, connectionId, status: 'PASSED',
                provider: 'legacy-mcp', automationKey: 'legacy-mcp.reconcile',
                executedAt: new Date(), completedAt: new Date(),
            },
        });
        await prisma.legacyAccountResolution.create({
            data: {
                tenantId: T, executionId: exec.id, snapshotId: snap.id,
                accountKey: 'jsmith', outcome: 'LINKED', method: 'EMAIL_EXACT',
                employeeId, signalsJson: [], candidatesJson: [], vetoesJson: [],
            },
        });
    }
    return snap;
}

const create = (over: Record<string, unknown> = {}) =>
    createLegacyAccessReview(ctx(), {
        name: 'Q4 legacy recertification',
        connectionId,
        reviewerUserId: reviewerId,
        ...over,
    });

beforeAll(async () => {
    await resetDatabase(prisma);
    await clearOwnRows();
    await prisma.tenant.upsert({
        where: { id: T }, update: {},
        create: { id: T, name: 'Legacy Review Tenant', slug: T },
    });
    await prisma.user.upsert({
        where: { id: 'lar-user-1' }, update: {},
        create: { id: 'lar-user-1', email: 'reviewer@lar.test', name: 'Reviewer' },
    });
    // A campaign's reviewer must be an ACTIVE member of its tenant, on every
    // create path (`assertReviewerIsActiveMember`).
    await prisma.tenantMembership.upsert({
        where: { tenantId_userId: { tenantId: T, userId: 'lar-user-1' } },
        update: { status: 'ACTIVE' },
        create: { tenantId: T, userId: 'lar-user-1', role: 'ADMIN', status: 'ACTIVE' },
    });
    reviewerId = 'lar-user-1';
});

beforeEach(async () => {
    await clearOwnRows();
    connectionId = (await prisma.integrationConnection.create({
        data: { tenantId: T, provider: 'legacy-mcp', name: 'legacy', configJson: {} },
    })).id;
    employeeId = (await prisma.employee.create({
        data: {
            tenantId: T, fullName: 'Jane Smith', workEmail: 'jane@lar.test',
            status: 'ACTIVE', department: 'Finance',
        },
    })).id;
});

afterAll(async () => {
    await clearOwnRows();
    await prisma.$disconnect();
});

describe('the five refusals, each named', () => {
    it('NO_SNAPSHOT — the application has never been pulled', async () => {
        await expect(create()).rejects.toThrow(/NO_SNAPSHOT/);
    });

    it('SNAPSHOT_INCOMPLETE — the pull did not cover the population', async () => {
        await seedHappyPath({ status: 'PARTIAL' });
        await expect(create()).rejects.toThrow(/SNAPSHOT_INCOMPLETE/);
    });

    it('SNAPSHOT_STALE — the pull is outside the freshness window', async () => {
        await seedHappyPath({
            completedAt: new Date(Date.now() - SNAPSHOT_FRESHNESS_MS * 2),
        });
        await expect(create()).rejects.toThrow(/SNAPSHOT_STALE/);
    });

    it('INCOMPLETE is reported BEFORE staleness, not after', async () => {
        // A torn pull usually has no completedAt, so asking about freshness
        // first would report staleness and send somebody to re-pull rather
        // than to look at why the pull tore.
        await seedHappyPath({ status: 'PARTIAL', completedAt: null });
        await expect(create()).rejects.toThrow(/SNAPSHOT_INCOMPLETE/);
    });

    it('NOT_RECONCILED — no resolution exists for the snapshot', async () => {
        await seedHappyPath({ withResolution: false });
        await expect(create()).rejects.toThrow(/NOT_RECONCILED/);
    });

    it('NO_SUBJECTS — the snapshot holds no accounts', async () => {
        await seedHappyPath({ withAccounts: false, withResolution: false });
        // Reconcile it so the subject check is what fires, not NOT_RECONCILED.
        const snap = await prisma.legacyAccessSnapshot.findFirstOrThrow({ where: { tenantId: T } });
        const exec = await prisma.integrationExecution.create({
            data: {
                tenantId: T, connectionId, status: 'PASSED', provider: 'legacy-mcp',
                automationKey: 'legacy-mcp.reconcile', executedAt: new Date(), completedAt: new Date(),
            },
        });
        await prisma.legacyAccountResolution.create({
            data: {
                tenantId: T, executionId: exec.id, snapshotId: snap.id,
                accountKey: 'ghost', outcome: 'UNMATCHED', method: 'NO_CANDIDATES',
                signalsJson: [], candidatesJson: [], vetoesJson: [],
            },
        });
        await expect(create()).rejects.toThrow(/NO_SUBJECTS/);
    });

    it('every declared refusal is reachable', async () => {
        // The denominator: a sixth refusal added to the union with no test
        // would otherwise sit there unexercised.
        expect(LEGACY_CAMPAIGN_REFUSALS).toHaveLength(5);
        expect([...LEGACY_CAMPAIGN_REFUSALS].sort()).toEqual([
            'NOT_RECONCILED', 'NO_SNAPSHOT', 'NO_SUBJECTS',
            'SNAPSHOT_INCOMPLETE', 'SNAPSHOT_STALE',
        ]);
    });
});

describe('a created campaign', () => {
    it('freezes the subject with its canonical fields, resolution, HR and findings', async () => {
        const snap = await seedHappyPath();
        const r = await create();

        expect(r.subjectCount).toBe(1);
        expect(r.snapshotId).toBe(snap.id);
        expect(r.snapshotTruncated).toBe(false);

        const d = await prisma.accessReviewConnectedDecision.findFirstOrThrow({
            where: { tenantId: T, accessReviewId: r.accessReviewId },
        });
        expect(d.subjectRef).toBe(`${connectionId}:jsmith`);
        // NULL on purpose — a legacy account has no ConnectedIdentityAccount,
        // and inventing one would put a row in the directory tables.
        expect(d.connectedAccountId).toBeNull();

        const s = d.snapshotJson as Record<string, unknown>;
        expect(s.accountKey).toBe('jsmith');
        expect(s.department).toBe('Finance');
        expect((s.resolution as Record<string, unknown>).method).toBe('EMAIL_EXACT');
        expect((s.hr as Record<string, unknown>).employmentStatus).toBe('ACTIVE');
        // The provenance an auditor ties the campaign to.
        expect((s.provenance as Record<string, unknown>).payloadHash).toBe('a'.repeat(64));
        expect((s.provenance as Record<string, unknown>).mappingVersion).toBe(3);
        // PRIVILEGED, from the fixture's isPrivileged.
        expect(s.findings).toContain('PRIVILEGED');
    });

    it('measures a mover against THIS application’s last closed campaign, not another one’s (#5254)', async () => {
        // A closed campaign of a different legacy application, where a login
        // that happens to be `jsmith` sat in Sales.
        const other = await prisma.integrationConnection.create({
            data: { tenantId: T, provider: 'legacy-mcp', name: 'other legacy', configJson: {} },
        });
        const otherCampaign = await prisma.accessReview.create({
            data: {
                tenantId: T, name: 'other app', scope: 'LEGACY_APP', status: 'CLOSED',
                reviewerUserId: reviewerId, createdByUserId: reviewerId,
            },
        });
        await prisma.accessReviewConnectedDecision.create({
            data: {
                tenantId: T, accessReviewId: otherCampaign.id, subjectRef: `${other.id}:jsmith`,
                snapshotJson: { accountKey: 'jsmith', department: 'Sales', managerRef: null },
            },
        });
        await seedHappyPath();

        const r = await create();

        const d = await prisma.accessReviewConnectedDecision.findFirstOrThrow({
            where: { tenantId: T, accessReviewId: r.accessReviewId },
        });
        // No prior campaign of THIS application: a first sighting, not a move.
        expect((d.snapshotJson as Record<string, unknown>).findings).not.toContain('MOVER_SUSPECT');
    });

    it('a department or manager change since THIS application’s last closed campaign is MOVER_SUSPECT', async () => {
        const prior = await prisma.accessReview.create({
            data: {
                tenantId: T, name: 'last quarter', scope: 'LEGACY_APP', status: 'CLOSED',
                reviewerUserId: reviewerId, createdByUserId: reviewerId,
            },
        });
        await prisma.accessReviewConnectedDecision.createMany({
            data: [
                // Jane sat in Sales when last certified; she is in Finance now.
                { tenantId: T, accessReviewId: prior.id, subjectRef: `${connectionId}:jsmith`,
                    snapshotJson: { accountKey: 'jsmith', department: 'Sales', managerRef: 'mgr-1' } },
                // A recorded subject whose snapshot names no account is no prior record of anybody.
                { tenantId: T, accessReviewId: prior.id, subjectRef: `${connectionId}:keyless`,
                    snapshotJson: { department: 'Sales' } },
            ],
        });
        await seedHappyPath();

        const r = await create();

        const d = await prisma.accessReviewConnectedDecision.findFirstOrThrow({
            where: { tenantId: T, accessReviewId: r.accessReviewId },
        });
        expect((d.snapshotJson as Record<string, unknown>).findings).toContain('MOVER_SUSPECT');
        expect(r.findingCounts.MOVER_SUSPECT).toBe(1);
    });

    it('a prior record that carried no department or manager is a first sighting of those, not a move', async () => {
        const prior = await prisma.accessReview.create({
            data: {
                tenantId: T, name: 'last quarter', scope: 'LEGACY_APP', status: 'CLOSED',
                reviewerUserId: reviewerId, createdByUserId: reviewerId,
            },
        });
        await prisma.accessReviewConnectedDecision.create({
            data: {
                tenantId: T, accessReviewId: prior.id, subjectRef: `${connectionId}:jsmith`,
                snapshotJson: { accountKey: 'jsmith', department: 42, managerRef: ['not', 'a', 'ref'] },
            },
        });
        await seedHappyPath();

        const r = await create();

        expect(r.findingCounts.MOVER_SUSPECT).toBeUndefined();
    });

    it('an account the latest run left unresolved is frozen UNMATCHED, with HR recorded as nobody', async () => {
        const snap = await seedHappyPath();
        await prisma.legacyAccount.create({
            data: {
                tenantId: T, snapshotId: snap.id, accountKey: 'zz-batch',
                displayName: 'Nightly batch', status: 'ACTIVE', accountType: 'SERVICE',
                isPrivileged: false, entitlements: [],
            },
        });

        const r = await create();

        expect(r.subjectCount).toBe(2);
        const d = await prisma.accessReviewConnectedDecision.findFirstOrThrow({
            where: { tenantId: T, accessReviewId: r.accessReviewId, subjectRef: `${connectionId}:zz-batch` },
        });
        const s = d.snapshotJson as Record<string, unknown>;
        expect(s.resolution).toMatchObject({ outcome: 'UNMATCHED', method: 'NO_CANDIDATES', employeeId: null });
        expect(s.hr).toBeNull();
        expect(s.classification).toBeNull();
        expect(s.lastLoginAt).toBeNull();
        expect(s.findings).toContain('ORPHAN');
    });

    it('freezes the manager from HR, a reviewer’s standing classification, and the campaign’s own dates', async () => {
        const manager = await prisma.employee.create({
            data: { tenantId: T, fullName: 'Mona Manager', workEmail: 'mona@lar.test', status: 'ACTIVE' },
        });
        await prisma.employee.update({ where: { id: employeeId }, data: { managerEmployeeId: manager.id } });
        await prisma.legacyIdentityAlias.create({
            data: {
                tenantId: T, connectionId, accountKey: 'jsmith', classification: 'EMPLOYEE', employeeId,
                method: 'CONFIRMED_ALIAS', confirmedAt: new Date(), signalsJson: [], ownerUserId: reviewerId,
            },
        });
        await seedHappyPath();
        const dueAt = new Date('2027-01-31T00:00:00.000Z');

        const r = await create({
            description: '<b>Quarterly</b> recertification',
            periodStartAt: new Date('2026-10-01T00:00:00.000Z'),
            periodEndAt: new Date('2026-12-31T00:00:00.000Z'),
            dueAt,
        });

        const d = await prisma.accessReviewConnectedDecision.findFirstOrThrow({
            where: { tenantId: T, accessReviewId: r.accessReviewId },
        });
        const s = d.snapshotJson as Record<string, unknown>;
        expect(s.hr).toMatchObject({ managerName: 'Mona Manager', managerEmail: 'mona@lar.test' });
        expect(s.classification).toEqual({ kind: 'EMPLOYEE', method: 'CONFIRMED_ALIAS', ownerUserId: reviewerId });
        const review = await prisma.accessReview.findUniqueOrThrow({ where: { id: r.accessReviewId } });
        expect(review.dueAt?.toISOString()).toBe(dueAt.toISOString());
        expect(review.periodStartAt?.toISOString()).toBe('2026-10-01T00:00:00.000Z');
        expect(review.periodEndAt?.toISOString()).toBe('2026-12-31T00:00:00.000Z');
    });

    it('reports the finding counts to the creator', async () => {
        await seedHappyPath();
        const r = await create();
        expect(r.findingCounts.PRIVILEGED).toBe(1);
    });

    it('records the payload hash in a hash-chained audit row', async () => {
        await seedHappyPath();
        const r = await create();
        const row = await prisma.auditLog.findFirstOrThrow({
            where: { tenantId: T, action: 'LEGACY_ACCESS_REVIEW_CREATED' },
        });
        const d = row.detailsJson as Record<string, unknown>;
        expect(d.payloadHash).toBe('a'.repeat(64));
        expect(d.snapshotId).toBe(r.snapshotId);
        expect(d.scope).toBe('LEGACY_APP');
    });

    it('is FROZEN: a later pull changes nothing in the open campaign', async () => {
        await seedHappyPath();
        const r = await create();
        const before = await prisma.accessReviewConnectedDecision.findFirstOrThrow({
            where: { tenantId: T, accessReviewId: r.accessReviewId },
        });

        // A second pull that says something different about the same account.
        const snap2 = await prisma.legacyAccessSnapshot.create({
            data: {
                tenantId: T, connectionId, remoteSnapshotId: 'snap-later',
                mappingVersion: 4, columnSetFingerprint: 'f'.repeat(64),
                payloadHash: 'b'.repeat(64), rowCount: 1, rowsReceived: 1,
                status: 'COMPLETE', completedAt: new Date(),
            },
        });
        await prisma.legacyAccount.create({
            data: {
                tenantId: T, snapshotId: snap2.id, accountKey: 'jsmith',
                displayName: 'Jane Smith-Jones', department: 'Engineering',
                status: 'DISABLED', accountType: 'HUMAN', isPrivileged: false,
                entitlements: [],
            },
        });

        const after = await prisma.accessReviewConnectedDecision.findFirstOrThrow({
            where: { tenantId: T, accessReviewId: r.accessReviewId },
        });
        // Byte-identical. The decision is against the state somebody SAW.
        expect(after.snapshotJson).toEqual(before.snapshotJson);
        expect((after.snapshotJson as Record<string, unknown>).department).toBe('Finance');
    });

    it('refuses a non-admin', async () => {
        await seedHappyPath();
        await expect(
            createLegacyAccessReview(ctx('READER'), {
                name: 'nope', connectionId, reviewerUserId: reviewerId,
            })
        ).rejects.toThrow();
    });
});

describe('closing a LEGACY_APP campaign', () => {
    /** Decide every subject so the pending guard does not fire. */
    async function decideAll(accessReviewId: string, decision: 'CONFIRM' | 'REVOKE') {
        await prisma.accessReviewConnectedDecision.updateMany({
            where: { tenantId: T, accessReviewId },
            data: { decision, decidedAt: new Date(), decidedByUserId: reviewerId },
        });
    }

    it('routes through the connected close rather than a third implementation', async () => {
        await seedHappyPath();
        const r = await create();
        await decideAll(r.accessReviewId, 'CONFIRM');

        const closed = await closeConnectedAccessReview(ctx(), r.accessReviewId);
        expect(closed).toBeTruthy();
        const review = await prisma.accessReview.findFirstOrThrow({
            where: { id: r.accessReviewId, tenantId: T },
        });
        expect(review.status).toBe('CLOSED');
    });

    it('a REVOKE raises one task, and closing twice raises no second one', async () => {
        await seedHappyPath();
        const r = await create();
        await decideAll(r.accessReviewId, 'REVOKE');

        await closeConnectedAccessReview(ctx(), r.accessReviewId);
        const first = await prisma.task.count({ where: { tenantId: T } });
        expect(first).toBe(1);

        // A second close is refused outright, which is the strongest form of
        // idempotence available here — but the executedAt stamps are what make
        // a PARTIAL re-entry safe, so assert the task count either way.
        await expect(closeConnectedAccessReview(ctx(), r.accessReviewId)).rejects.toThrow();
        expect(await prisma.task.count({ where: { tenantId: T } })).toBe(first);
    });

    it("the revoke task tells the reviewer to act in the LEGACY app, not a directory", async () => {
        // Wording is an instruction. "in the identity provider" would invite
        // somebody to wait for an automation that will never run — nothing of
        // ours writes to a legacy application.
        await seedHappyPath();
        const r = await create();
        await decideAll(r.accessReviewId, 'REVOKE');
        await closeConnectedAccessReview(ctx(), r.accessReviewId);

        // `Task.description` is in the encryption manifest, so the raw client
        // returns ciphertext. Assert it was WRITTEN and is encrypted here; the
        // wording itself is asserted against `remediationDescription` in
        // tests/unit/legacy-findings.test.ts, where it is plaintext.
        const task = await prisma.task.findFirstOrThrow({ where: { tenantId: T } });
        expect(task.description).not.toBeNull();
        expect(task.description).toMatch(/^v\d+:/);
        expect(task.title).toContain('jsmith');
    });

    it('#3716 — files the evidence against the control the tenant mapped in the SEEDED catalogue, once', async () => {
        // The suggestion asked for `iso27001` / `A.5.18` and `soc2`, so against
        // the catalogue every environment seeds (`ISO27001` numbers Annex A
        // `5.18`) it matched nothing and the close filed its evidence against
        // no control. One control satisfying TWO obligations is the case that
        // also proves the close counts it once.
        //
        // Seed-shaped rows, as `prisma/fixtures/*-control-templates.json`
        // writes them; `legacy-evidence-controls.test.ts` applies the real
        // fixtures through the real applier.
        const iso = await prisma.framework.upsert({
            where: { key: 'ISO27001' }, update: {},
            create: { key: 'ISO27001', name: 'ISO/IEC 27001', version: '2022', sourceUrn: 'urn:inflect:library:iso27001-2022' },
        });
        const soc2 = await prisma.framework.upsert({
            where: { key: 'SOC2' }, update: {},
            create: { key: 'SOC2', name: 'SOC 2', version: '2017', sourceUrn: 'urn:inflect:library:soc2-2017' },
        });
        const reqs = await Promise.all([
            [iso.id, '5.18'], [soc2.id, 'CC6.1'],
        ].map(([frameworkId, code]) => prisma.frameworkRequirement.upsert({
            where: { frameworkId_code: { frameworkId, code } }, update: {},
            create: { frameworkId, code, title: `LAR ${code}` },
        })));
        const control = await prisma.control.create({ data: { tenantId: T, name: 'User access reviews', code: 'AC-2' } });
        await prisma.controlRequirementLink.createMany({
            data: reqs.map((r) => ({ tenantId: T, controlId: control.id, requirementId: r.id })),
        });

        await seedHappyPath();
        const r = await create();
        await decideAll(r.accessReviewId, 'CONFIRM');
        await closeConnectedAccessReview(ctx(), r.accessReviewId);

        const links = await prisma.evidenceControlLink.findMany({ where: { tenantId: T, controlId: control.id } });
        expect(links).toHaveLength(1);
        const filed = await prisma.auditLog.findFirstOrThrow({
            where: { tenantId: T, action: 'ACCESS_REVIEW_EVIDENCE_FILED' },
            orderBy: { createdAt: 'desc' },
            select: { detailsJson: true },
        });
        expect(filed.detailsJson).toMatchObject({ requested: 1, linked: 1 });
    });

    it('the stored payload hash re-derives from the stored rows', async () => {
        // The hardening item, through the usecase an AUDITOR would use rather
        // than a re-implementation of the derivation in the test — which would
        // only prove the test agrees with itself.
        const accounts = [
            {
                accountKey: 'aaa', username: 'aaa', displayName: 'A A', givenName: 'A',
                familyName: 'A', email: 'a@lar.test', employeeNumber: null,
                department: 'Finance', title: null, managerRef: null, status: 'ACTIVE' as const,
                lastLoginAt: new Date('2026-10-01T00:00:00.000Z'), sourceCreatedAt: null,
                expiresAt: null, entitlements: ['reader'], isPrivileged: false,
                accountType: 'HUMAN' as const,
            },
            {
                accountKey: 'bbb', username: 'bbb', displayName: 'B B', givenName: 'B',
                familyName: 'B', email: 'b@lar.test', employeeNumber: null,
                department: 'Ops', title: null, managerRef: null, status: 'ACTIVE' as const,
                lastLoginAt: new Date('2026-10-02T00:00:00.000Z'), sourceCreatedAt: null,
                expiresAt: null, entitlements: [], isPrivileged: true,
                accountType: 'HUMAN' as const,
            },
        ];
        const realHash = computePayloadHash(accounts as never);

        const snap = await prisma.legacyAccessSnapshot.create({
            data: {
                tenantId: T, connectionId, remoteSnapshotId: 'snap-hash',
                mappingVersion: 7, columnSetFingerprint: 'f'.repeat(64),
                payloadHash: realHash, rowCount: accounts.length,
                rowsReceived: accounts.length, status: 'COMPLETE', completedAt: new Date(),
            },
        });
        await prisma.legacyAccount.createMany({
            data: accounts.map((a) => ({ tenantId: T, snapshotId: snap.id, ...a })),
        });

        const verdict = await verifySnapshotPayloadHash(ctx('OWNER'), snap.id);
        // `verified`, and the two hashes equal. Asserting the boolean alone
        // would pass against a verifier that returned true unconditionally.
        expect(verdict).toMatchObject({ verified: true, reason: null });
        expect(verdict.recomputedHash).toBe(realHash);
        expect(verdict.storedHash).toBe(verdict.recomputedHash);
        expect(verdict.rowCount).toBe(accounts.length);
    });

    it('and that same hash reaches the campaign subjects as provenance', async () => {
        // The join an auditor makes: the artefact's provenance must name the
        // hash that re-derives, not some other snapshot's.
        const accounts = [{
            accountKey: 'ccc', username: 'ccc', displayName: 'C C', givenName: 'C',
            familyName: 'C', email: 'c@lar.test', employeeNumber: null,
            department: 'Finance', title: null, managerRef: null, status: 'ACTIVE' as const,
            lastLoginAt: new Date('2026-10-03T00:00:00.000Z'), sourceCreatedAt: null,
            expiresAt: null, entitlements: [], isPrivileged: false, accountType: 'HUMAN' as const,
        }];
        const realHash = computePayloadHash(accounts as never);
        const snap = await prisma.legacyAccessSnapshot.create({
            data: {
                tenantId: T, connectionId, remoteSnapshotId: 'snap-prov',
                mappingVersion: 9, columnSetFingerprint: 'f'.repeat(64),
                payloadHash: realHash, rowCount: 1, rowsReceived: 1,
                status: 'COMPLETE', completedAt: new Date(),
            },
        });
        await prisma.legacyAccount.createMany({
            data: accounts.map((a) => ({ tenantId: T, snapshotId: snap.id, ...a })),
        });
        const exec = await prisma.integrationExecution.create({
            data: {
                tenantId: T, connectionId, status: 'PASSED', provider: 'legacy-mcp',
                automationKey: 'legacy-mcp.reconcile', executedAt: new Date(), completedAt: new Date(),
            },
        });
        await prisma.legacyAccountResolution.create({
            data: {
                tenantId: T, executionId: exec.id, snapshotId: snap.id,
                accountKey: 'ccc', outcome: 'LINKED', method: 'MANUAL',
                employeeId, signalsJson: [], candidatesJson: [], vetoesJson: [],
            },
        });

        const r = await create({ name: 'hash provenance campaign' });
        const d = await prisma.accessReviewConnectedDecision.findFirstOrThrow({
            where: { tenantId: T, accessReviewId: r.accessReviewId },
        });
        const prov = (d.snapshotJson as Record<string, unknown>).provenance as Record<string, unknown>;
        expect(prov.payloadHash).toBe(realHash);
        expect(prov.mappingVersion).toBe(9);
        // And the resolution METHOD, which is what the PDF's "Attributed by"
        // column renders — an auditor is entitled to know whether a person said
        // so or a similarity scorer did.
        expect((d.snapshotJson as Record<string, unknown>).resolution)
            .toMatchObject({ method: 'MANUAL' });
    });
});

describe('#3325 — a campaign does not read as a review of the whole application', () => {
    async function decideAllConfirm(accessReviewId: string) {
        await prisma.accessReviewConnectedDecision.updateMany({
            where: { tenantId: T, accessReviewId },
            data: { decision: 'CONFIRM', decidedAt: new Date(), decidedByUserId: reviewerId },
        });
    }

    /** The close's hash-chained row for one campaign. */
    async function closeRow(accessReviewId: string) {
        const row = await prisma.auditLog.findFirstOrThrow({
            where: { tenantId: T, action: 'ACCESS_REVIEW_DECISION_EXECUTED', entityId: accessReviewId },
            select: { detailsJson: true },
        });
        return row.detailsJson as { summary: string; after: Record<string, unknown> };
    }

    it('an UNKNOWN snapshot still makes a campaign — coverage is a label, not a gate', async () => {
        // Refusing UNKNOWN would refuse every legacy campaign there is: no
        // transport can observe a whole application today.
        await seedHappyPath();
        const r = await create();
        expect(r.subjectCount).toBe(1);
        expect(r.populationCoverage).toBe('UNKNOWN');
    });

    it('freezes the coverage into every subject, beside the hash, and into the create row', async () => {
        await seedHappyPath();
        const r = await create();

        const d = await prisma.accessReviewConnectedDecision.findFirstOrThrow({
            where: { tenantId: T, accessReviewId: r.accessReviewId },
        });
        expect((d.snapshotJson as Record<string, unknown>).provenance).toMatchObject({
            payloadHash: 'a'.repeat(64),
            populationCoverage: 'UNKNOWN',
        });

        const created = await prisma.auditLog.findFirstOrThrow({
            where: { tenantId: T, action: 'LEGACY_ACCESS_REVIEW_CREATED', entityId: r.accessReviewId },
            select: { detailsJson: true },
        });
        expect(created.detailsJson).toMatchObject({ populationCoverage: 'UNKNOWN' });
    });

    it('the close says "coverage unverified" in its hash-chained row AND in the evidence text', async () => {
        await seedHappyPath();
        const r = await create();
        await decideAllConfirm(r.accessReviewId);

        mockParagraphs.length = 0;
        const closed = await closeConnectedAccessReview(ctx(), r.accessReviewId);
        expect(closed.populationCoverage).toBe('UNKNOWN');
        expect(closed.evidenceFileRecordId).not.toBeNull();

        const row = await closeRow(r.accessReviewId);
        expect(row.after.populationCoverage).toBe('UNKNOWN');
        expect(row.summary).toContain('POPULATION COVERAGE UNVERIFIED');

        // The artefact an auditor is handed, as rendered by the real generator.
        expect(mockParagraphs).toContain(populationCoverageStatement('UNKNOWN', await reportWording('en')));
        expect(mockParagraphs).not.toContain(populationCoverageStatement('VERIFIED', await reportWording('en')));

        const generated = await prisma.auditLog.findFirstOrThrow({
            where: { tenantId: T, action: 'ACCESS_REVIEW_EVIDENCE_GENERATED', entityId: r.accessReviewId },
            select: { detailsJson: true },
        });
        expect((generated.detailsJson as { after: Record<string, unknown> }).after.populationCoverage)
            .toBe('UNKNOWN');
    });

    it('the coverage is read from the FROZEN subjects, not the snapshot row at close', async () => {
        // A snapshot changed after create must not change what the campaign
        // claims — the freeze exists to remove exactly that drift. VERIFIED is
        // written straight to the row only to prove the close does not read it.
        const snap = await seedHappyPath();
        const r = await create();
        await prisma.legacyAccessSnapshot.update({
            where: { id: snap.id },
            data: { populationCoverage: 'VERIFIED' },
        });
        await decideAllConfirm(r.accessReviewId);

        const closed = await closeConnectedAccessReview(ctx(), r.accessReviewId);
        expect(closed.populationCoverage).toBe('UNKNOWN');
    });

    it('a snapshot a transport had VERIFIED carries no caveat — the label follows the data', async () => {
        await seedHappyPath({ populationCoverage: 'VERIFIED' });
        const r = await create();
        expect(r.populationCoverage).toBe('VERIFIED');
        await decideAllConfirm(r.accessReviewId);

        mockParagraphs.length = 0;
        const closed = await closeConnectedAccessReview(ctx(), r.accessReviewId);
        expect(closed.populationCoverage).toBe('VERIFIED');

        const row = await closeRow(r.accessReviewId);
        expect(row.after.populationCoverage).toBe('VERIFIED');
        expect(row.summary).not.toContain('POPULATION COVERAGE UNVERIFIED');
        expect(mockParagraphs).toContain(populationCoverageStatement('VERIFIED', await reportWording('en')));
        expect(mockParagraphs).not.toContain(populationCoverageStatement('UNKNOWN', await reportWording('en')));
    });
});
