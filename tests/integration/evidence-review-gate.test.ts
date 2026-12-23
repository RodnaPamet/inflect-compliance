/**
 * ep1 evidence review gate (integration).
 *
 * Proves, against a real DB, that evidence approval is load-bearing and
 * segregation-of-duties is enforced on BOTH the single-item
 * (`reviewEvidence`) and bulk (`bulkApproveEvidence`) paths:
 *
 *   - an EDITOR (write, not reviewer) cannot approve — single throws,
 *     bulk throws (reviewer tier required);
 *   - bulk-approve on a DRAFT + SUBMITTED + REJECTED mix approves ONLY
 *     the SUBMITTED row and reports the skipped counts; DRAFT is never
 *     approved;
 *   - self-review is refused — a reviewer who submitted the evidence
 *     cannot approve it (single throws forbidden; bulk skips it into
 *     `skippedSelfReview`);
 *   - each approval writes an EvidenceReview row + a STATUS_CHANGE audit
 *     row;
 *   - whoever changes the content under review (the body, or the file) is a
 *     submitter of what is now under review, so they do not approve it, and
 *     the person who submitted it before them is still barred too.
 *
 * Hits a real DB (project convention).
 */
process.env.STORAGE_PROVIDER = 'local';
process.env.FILE_STORAGE_ROOT = process.env.FILE_STORAGE_ROOT || '/tmp/test-evidence-review-gate';

import { PrismaClient, Role, MembershipStatus } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'crypto';
import { DB_URL, DB_AVAILABLE } from './db-helper';
import { hashForLookup } from '@/lib/security/encryption';
import { makeRequestContext } from '../helpers/make-context';
import {
    bulkApproveEvidence,
    replaceEvidenceFile,
    reviewEvidence,
    updateEvidence,
    uploadEvidenceFile,
} from '@/app-layer/usecases/evidence';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';

const globalPrisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: DB_URL }),
    transactionOptions: TENANT_TX_OPTIONS,
});
const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(30_000);

const TAG = `ev-gate-${randomUUID().slice(0, 8)}`;
const TENANT_ID = `t-${TAG}`;

let reviewerId = ''; // ADMIN — approves
let authorId = ''; // EDITOR — submits
let secondReviewerId = ''; // ADMIN — neither submits nor edits
let adminCtx: ReturnType<typeof makeRequestContext>;
let secondAdminCtx: ReturnType<typeof makeRequestContext>;
let editorCtx: ReturnType<typeof makeRequestContext>;

async function makeUser(label: string, role: Role): Promise<string> {
    const email = `${TAG}-${label}@example.test`;
    const u = await globalPrisma.user.create({ data: { email, emailHash: hashForLookup(email) } });
    await globalPrisma.tenantMembership.create({
        data: { tenantId: TENANT_ID, userId: u.id, role, status: MembershipStatus.ACTIVE },
    });
    return u.id;
}

/** Create a DRAFT evidence row directly, owned by `ownerUserId`. */
async function makeEvidence(title: string, ownerUserId: string | null): Promise<string> {
    const ev = await globalPrisma.evidence.create({
        data: {
            tenantId: TENANT_ID,
            type: 'TEXT',
            title,
            status: 'DRAFT',
            ownerUserId,
        },
    });
    return ev.id;
}

describeFn('evidence review gate — integrity (integration)', () => {
    beforeAll(async () => {
        await globalPrisma.tenant.upsert({
            where: { id: TENANT_ID },
            update: {},
            create: { id: TENANT_ID, name: `t ${TAG}`, slug: TAG },
        });
        reviewerId = await makeUser('reviewer', Role.ADMIN);
        authorId = await makeUser('author', Role.EDITOR);
        secondReviewerId = await makeUser('second-reviewer', Role.ADMIN);
        adminCtx = makeRequestContext('ADMIN', { tenantId: TENANT_ID, tenantSlug: TAG, userId: reviewerId });
        secondAdminCtx = makeRequestContext('ADMIN', { tenantId: TENANT_ID, tenantSlug: TAG, userId: secondReviewerId });
        editorCtx = makeRequestContext('EDITOR', { tenantId: TENANT_ID, tenantSlug: TAG, userId: authorId });
    });

    afterAll(async () => {
        if (!DB_AVAILABLE) {
            await globalPrisma.$disconnect();
            return;
        }
        await globalPrisma.evidence.deleteMany({ where: { tenantId: TENANT_ID } });
        await globalPrisma.fileRecord.deleteMany({ where: { tenantId: TENANT_ID } });
        await deleteAuditRowsForTenants(globalPrisma, TENANT_ID);
        await globalPrisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.$executeRawUnsafe(`DELETE FROM "EvidenceReview" WHERE "tenantId" = $1`, TENANT_ID);
            await tx.$executeRawUnsafe(`DELETE FROM "Notification" WHERE "tenantId" = $1`, TENANT_ID);
            await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "tenantId" = $1`, TENANT_ID);
        });
        await globalPrisma.user.deleteMany({ where: { id: { in: [reviewerId, authorId, secondReviewerId] } } });
        await globalPrisma.tenant.deleteMany({ where: { id: TENANT_ID } });
        await globalPrisma.$disconnect();
    });

    it('EDITOR cannot approve — single path throws and bulk path throws', async () => {
        const id = await makeEvidence('editor-cannot-approve', authorId);
        await reviewEvidence(editorCtx, id, { action: 'SUBMITTED' }); // author submits

        // Single approve as EDITOR — reviewer tier required.
        await expect(reviewEvidence(editorCtx, id, { action: 'APPROVED' })).rejects.toThrow();
        // Bulk approve as EDITOR — same reviewer-tier gate.
        await expect(bulkApproveEvidence(editorCtx, [id])).rejects.toThrow();

        const after = await globalPrisma.evidence.findUniqueOrThrow({ where: { id } });
        expect(after.status).toBe('SUBMITTED'); // never approved
    });

    it('bulk-approve on DRAFT+SUBMITTED+REJECTED approves only SUBMITTED and reports skips', async () => {
        const evS = await makeEvidence('mix-submitted', authorId);
        const evD = await makeEvidence('mix-draft', authorId);
        const evR = await makeEvidence('mix-rejected', authorId);

        // evS → SUBMITTED (author submits).
        await reviewEvidence(editorCtx, evS, { action: 'SUBMITTED' });
        // evR → SUBMITTED then REJECTED (admin rejects — not the author, SoD ok).
        await reviewEvidence(editorCtx, evR, { action: 'SUBMITTED' });
        await reviewEvidence(adminCtx, evR, { action: 'REJECTED', comment: 'not good enough' });
        // evD stays DRAFT.

        const result = await bulkApproveEvidence(adminCtx, [evS, evD, evR]);
        expect(result).toEqual({
            approved: 1,
            skipped: 2,
            skippedNotSubmitted: 2,
            skippedSelfReview: 0,
            skippedChanged: 0,
        });

        const [rowS, rowD, rowR] = await Promise.all([
            globalPrisma.evidence.findUniqueOrThrow({ where: { id: evS } }),
            globalPrisma.evidence.findUniqueOrThrow({ where: { id: evD } }),
            globalPrisma.evidence.findUniqueOrThrow({ where: { id: evR } }),
        ]);
        expect(rowS.status).toBe('APPROVED');
        expect(rowD.status).toBe('DRAFT'); // DRAFT never approved
        expect(rowR.status).toBe('REJECTED'); // REJECTED never approved
    });

    it('self-review refused — submitter cannot approve their own evidence', async () => {
        // Admin both owns AND submits this evidence → self-review.
        const id = await makeEvidence('self-review', reviewerId);
        await reviewEvidence(adminCtx, id, { action: 'SUBMITTED' }); // admin submits

        await expect(reviewEvidence(adminCtx, id, { action: 'APPROVED' })).rejects.toThrow(
            /segregation of duties/i,
        );

        const bulk = await bulkApproveEvidence(adminCtx, [id]);
        expect(bulk).toEqual({
            approved: 0,
            skipped: 1,
            skippedNotSubmitted: 0,
            skippedSelfReview: 1,
            skippedChanged: 0,
        });

        const after = await globalPrisma.evidence.findUniqueOrThrow({ where: { id } });
        expect(after.status).toBe('SUBMITTED'); // still not approved
    });

    it('each approval writes an EvidenceReview row + a STATUS_CHANGE audit row', async () => {
        const id = await makeEvidence('audit-trail', authorId);
        await reviewEvidence(editorCtx, id, { action: 'SUBMITTED' });
        await reviewEvidence(adminCtx, id, { action: 'APPROVED' });

        const approvedReviews = await globalPrisma.evidenceReview.findMany({
            where: { tenantId: TENANT_ID, evidenceId: id, action: 'APPROVED' },
        });
        expect(approvedReviews.length).toBe(1);
        expect(approvedReviews[0].reviewerId).toBe(reviewerId);

        const auditRows = await globalPrisma.auditLog.findMany({
            where: { tenantId: TENANT_ID, entityId: id, action: 'STATUS_CHANGE' },
        });
        // At least the APPROVED transition (SUBMITTED transition also logs).
        expect(auditRows.length).toBeGreaterThanOrEqual(1);
    });

    // ─── The content changes while it is approved, or under review ───

    /** Each way an evidence item's content changes: its body, or its file. */
    const CHANGES = {
        body: {
            make: async (title: string) => {
                const id = await makeEvidence(title, authorId);
                await globalPrisma.evidence.update({ where: { id }, data: { content: 'first text' } });
                return id;
            },
            change: (ctx: typeof adminCtx, id: string) => updateEvidence(ctx, id, { content: `changed ${randomUUID()}` }),
        },
        file: {
            make: async (title: string) => {
                const ev = await uploadEvidenceFile(editorCtx, textFile(), { title });
                await globalPrisma.evidence.update({ where: { id: ev.id }, data: { ownerUserId: authorId } });
                return ev.id;
            },
            change: (ctx: typeof adminCtx, id: string) => replaceEvidenceFile(ctx, id, textFile()),
        },
    };
    const textFile = () => new File([`export ${randomUUID()}`], 'export.txt', { type: 'text/plain' });
    const statusOf = async (id: string) =>
        (await globalPrisma.evidence.findUniqueOrThrow({ where: { id } })).status;
    const SKIPPED_AS_OWN = { approved: 0, skipped: 1, skippedNotSubmitted: 0, skippedSelfReview: 1, skippedChanged: 0 };

    describe.each(Object.keys(CHANGES) as (keyof typeof CHANGES)[])('changing the %s', (kind) => {
        const { make, change } = CHANGES[kind];

        it('of approved evidence makes the person who changed it its submitter', async () => {
            const id = await make(`approved-${kind}`);
            await reviewEvidence(editorCtx, id, { action: 'SUBMITTED' });
            await reviewEvidence(secondAdminCtx, id, { action: 'APPROVED' });

            await change(adminCtx, id);
            expect(await statusOf(id)).toBe('SUBMITTED');

            // Nobody approves their own change, one at a time or in bulk.
            await expect(reviewEvidence(adminCtx, id, { action: 'APPROVED' })).rejects.toThrow(/segregation of duties/i);
            expect(await bulkApproveEvidence(adminCtx, [id])).toEqual(SKIPPED_AS_OWN);
            expect(await statusOf(id)).toBe('SUBMITTED');

            const latest = await globalPrisma.evidenceReview.findFirstOrThrow({
                where: { tenantId: TENANT_ID, evidenceId: id, action: 'SUBMITTED' },
                orderBy: { createdAt: 'desc' },
            });
            expect(latest.reviewerId).toBe(reviewerId);

            // Somebody else does.
            await reviewEvidence(secondAdminCtx, id, { action: 'APPROVED' });
            expect(await statusOf(id)).toBe('APPROVED');
        });

        it('of evidence under review bars both the person who changed it and its first submitter', async () => {
            const id = await make(`under-review-${kind}`);
            await reviewEvidence(adminCtx, id, { action: 'SUBMITTED' });
            await change(secondAdminCtx, id);

            for (const ctx of [adminCtx, secondAdminCtx]) {
                await expect(reviewEvidence(ctx, id, { action: 'APPROVED' })).rejects.toThrow(/segregation of duties/i);
                expect(await bulkApproveEvidence(ctx, [id])).toEqual(SKIPPED_AS_OWN);
            }
            expect(await statusOf(id)).toBe('SUBMITTED');
        });
    });

    it('an approval closes the round: a submitter of an earlier one may review the next', async () => {
        const id = await CHANGES.body.make('next-round');
        await reviewEvidence(adminCtx, id, { action: 'SUBMITTED' });
        await reviewEvidence(secondAdminCtx, id, { action: 'APPROVED' });
        await CHANGES.body.change(editorCtx, id);
        await reviewEvidence(adminCtx, id, { action: 'APPROVED' });
        expect(await statusOf(id)).toBe('APPROVED');
    });

    it('an edit that leaves the content alone submits nothing', async () => {
        const id = await CHANGES.body.make('metadata-only');
        await reviewEvidence(editorCtx, id, { action: 'SUBMITTED' });
        await reviewEvidence(secondAdminCtx, id, { action: 'APPROVED' });
        await updateEvidence(adminCtx, id, { content: 'first text', category: 'access' });
        expect(await statusOf(id)).toBe('APPROVED');
        expect(
            await globalPrisma.evidenceReview.count({ where: { tenantId: TENANT_ID, evidenceId: id, action: 'SUBMITTED' } }),
        ).toBe(1);
    });
});
